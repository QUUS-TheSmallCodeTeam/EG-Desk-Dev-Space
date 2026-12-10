import { compileDream } from './egdesk-membrain-dream-schema.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isOwnedAndPrivate } from './egdesk-private-files.mjs';
import { assertPatchedSqliteRuntime } from './egdesk-sqlite-runtime.mjs';
import { planSeedImport } from './egdesk-ontology-seed-plan.mjs';
import { findNearDuplicateSubjects, normalizeSubjectKey } from './egdesk-ontology-lint.mjs';

export const ONTOLOGY_STORE_SCHEMA_VERSION = 1;
const APPLICATION_ID = 0x45474f4e; // EGON; separate from the imported graph's schemaVersion.
const COLLECTIONS = {
  nodes: ['ontology_concepts', { id: 'id', type: 'type', layer: 'layer', source_path: 'path', body: 'body' }],
  edges: ['ontology_edges', { id: 'id', source: 'source', target: 'target', relation: 'relation', declared_by: 'declaredBy' }],
  snapshots: ['ontology_snapshots', { snapshot_id: 'snapshotId', document_id: 'id', subject_id: 'subjectId', time_slice: 'timeSlice', status: 'status', root_ref: 'rootRef', continues_from: 'continuesFrom' }],
  occurrences: ['ontology_occurrences', { ref_id: 'refId', concept_id: 'conceptId', snapshot_id: 'snapshotId', parent_ref: 'parentRef', layer: 'layer', relation: 'relation' }],
  referenceEdges: ['ontology_reference_edges', { id: 'id', source_ref: 'sourceRef', target_ref: 'targetRef', relation: 'relation', declared_by: 'declaredBy' }],
};
const MAX_BODY_CHARS = 20000;
const MAX_LOG_ENTRIES = 200;
const MAX_CONCEPT_LABEL = 40;
const MAX_DISPLAY_FACT_CHARS = 300;
const DISPLAY_FACT_CTRL_RE = /[\x00-\x1f\x7f\u2028\u2029]/;
// A new concept's id: the label as a slug (letters and digits of any script, '-' between), made unique among the existing concept ids.
// Tombstones outlive the bounded change log. Never store target text in them.
const normForbidValue = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
const factDigest = (salt, owner, about, value) => sha256(JSON.stringify([salt, owner ?? null, about, value.trim()]));
const factDigestsForValue = (salt, owner, about, value) => {
  if (typeof value !== 'string' || !value.trim()) return [];
  const exact = value.trim();
  const norm = normForbidValue(exact);
  const out = [factDigest(salt, owner, about, exact)];
  if (norm && norm !== exact) out.push(factDigest(salt, owner, about, norm));
  return out;
};
function forbidFactWrite(graph, owner, about, values, taken) {
  for (const rule of Array.isArray(graph.prohibitions) ? graph.prohibitions : []) {
    const id = typeof rule === 'string' ? rule : rule?.factId;
    if (id) taken.add(id);
    if (rule?.salt && values.some(v => typeof v === 'string' && [owner ?? null, ...(owner ? [null] : [])].some(scope => factDigestsForValue(rule.salt, scope, about, v).some(h => rule.hashes?.includes(h))))) fail('MEMORY_PROHIBITED', 'prohibited', 409);
  }
  // Pre-tombstone stores still have their original change records.
  for (const row of graph.membrainLog ?? []) if (row?.kind === 'forbid' && row.targetId) {
    taken.add(row.targetId);
    if (row.aboutConceptId !== about) continue;
    const old = graph.membrainLog.flatMap(r => r.added ?? []).find(a => a.key === row.targetId && a.record?.type === 'fact')?.record;
    if (old && (!old.scope || old.scope.agentProfileId === owner) && values.some(v => typeof v === 'string' && [old.value, old.displayFact].filter(x => typeof x === 'string').some(x => x.trim() === v.trim() || normForbidValue(x) === normForbidValue(v)))) fail('MEMORY_PROHIBITED', 'prohibited', 409);
  }
}
function conceptSlug(label, taken) {
  const base = label.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'concept';
  let id = base;
  for (let index = 2; taken.has(id); index++) id = `${base}-${index}`;
  return id;
}
// Round l (L112 + L117): the time record of a plan (plannedTime) or of a past state (pastTime): { expression, basis, unit, start, end }.
function validTimeRecord(value) {
  const day = text => text === null || (typeof text === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(text));
  return plain(value) && Object.keys(value).sort().join() === 'basis,end,expression,start,unit'
    && (value.expression === null || (typeof value.expression === 'string' && value.expression.length >= 1 && value.expression.length <= 80 && !/[\r\n\0]/.test(value.expression)))
    && ['sent_at', 'other_event', 'unknown'].includes(value.basis) && (value.unit === null || ['year', 'quarter', 'month', 'week', 'day'].includes(value.unit))
    && day(value.start) && day(value.end) && (value.start === null) === (value.end === null) && (value.start === null || value.start <= value.end)
    && (value.start === null || value.basis === 'sent_at');
}
const SLICE_WORD = { past: '과거', present: '현재', future: '미래' };
// '회사 서버 · 미래' → '회사 서버 · 현재': only a label that carries the old slice word in this pattern is renamed; any other label is left alone.
function relabel(label, from, to) {
  const tail = ` · ${SLICE_WORD[from]}`;
  return typeof label === 'string' && SLICE_WORD[from] && SLICE_WORD[to] && label.endsWith(tail) ? `${label.slice(0, -tail.length)} · ${SLICE_WORD[to]}` : label;
}
// The document's first heading follows its label. replaceAny: the new text's own first '# ' line (whatever it says) is replaced; otherwise only the old label's heading is.
function retitle(text, oldLabel, newLabel, replaceAny = false) {
  if (oldLabel === newLabel && !replaceAny) return text;
  const lines = text.replace(/^\s+/, '').split('\n');
  if (/^# /.test(lines[0]) && (replaceAny || lines[0] === `# ${oldLabel}`)) lines[0] = `# ${newLabel}`;
  else if (replaceAny) lines.unshift(`# ${newLabel}`, '');
  return lines.join('\n');
}
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const fail = (code, message, httpStatus = 400, cause) => { throw Object.assign(new Error(message, cause ? { cause } : undefined), { code, httpStatus }); };
const invalid = message => fail('INVALID_ONTOLOGY_GRAPH', message);
const textId = (value, name) => { if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid(`${name} must be a nonempty string`); };

// Reject values JSON.stringify would silently drop or alter. JSON object key order,
// array order, unknown properties, and redundant nested structures are preserved.
function jsonText(value) {
  const ancestors = new Set();
  function visit(item, depth) {
    if (depth > 200) invalid('JSON nesting exceeds 200 levels');
    if (item === null || typeof item === 'string' || typeof item === 'boolean') return;
    if (typeof item === 'number' && Number.isFinite(item) && !Object.is(item, -0)) return;
    if ((!Array.isArray(item) && !plain(item)) || ancestors.has(item)) invalid('Graph must contain only lossless finite JSON values');
    if (Reflect.ownKeys(item).some(key => typeof key === 'symbol')) invalid('JSON cannot preserve symbol properties');
    ancestors.add(item);
    if (Array.isArray(item)) {
      if (Object.keys(item).length !== item.length) invalid('Sparse arrays or array properties cannot be preserved');
      for (const child of item) visit(child, depth + 1);
    } else {
      for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(item))) {
        if (!descriptor.enumerable || !('value' in descriptor)) invalid('JSON properties must be enumerable data properties');
        visit(descriptor.value, depth + 1);
      }
    }
    ancestors.delete(item);
  }
  visit(value, 0);
  return JSON.stringify(value);
}

function indexed(records, key, name) {
  const result = new Map();
  for (const record of records) {
    if (!plain(record)) invalid(`${name} entries must be objects`);
    textId(record[key], `${name}.${key}`);
    if (result.has(record[key])) invalid(`Duplicate ${name}.${key}: ${record[key]}`);
    result.set(record[key], record);
  }
  return result;
}
function sameCore(left, right, fields, name) {
  for (const field of fields) if ((left[field] ?? null) !== (right[field] ?? null)) invalid(`${name}: inconsistent ${field}`);
}

export function validateOntologyGraph(graph) {
  if (!plain(graph)) invalid('Graph must be an object');
  const serialized = jsonText(graph);
  if (!Number.isSafeInteger(graph.schemaVersion) || graph.schemaVersion < 1) invalid('A positive graph schemaVersion is required');
  for (const [name, [, columns]] of Object.entries(COLLECTIONS)) {
    if (!Array.isArray(graph[name])) invalid(`${name} must be an array`);
    for (const record of graph[name]) {
      if (!plain(record)) invalid(`${name} entries must be objects`);
      for (const field of Object.values(columns)) if (record[field] != null && typeof record[field] !== 'string') invalid(`${name}.${field} must be text or null`);
    }
  }
  if (graph.nodeCount !== undefined && graph.nodeCount !== graph.nodes.length) invalid('nodeCount does not match nodes');
  if (graph.edgeCount !== undefined && graph.edgeCount !== graph.edges.length) invalid('edgeCount does not match edges');
  const concepts = indexed(graph.nodes, 'id', 'nodes');
  indexed(graph.edges, 'id', 'edges');
  const snapshots = indexed(graph.snapshots, 'snapshotId', 'snapshots');
  const documents = indexed(graph.snapshots, 'id', 'snapshot documents');
  const occurrences = indexed(graph.occurrences, 'refId', 'occurrences');
  indexed(graph.referenceEdges, 'id', 'referenceEdges');
  for (const edge of graph.edges) {
    textId(edge.relation, 'edge.relation');
    if (!concepts.has(edge.source) || !concepts.has(edge.target)) invalid(`Unknown concept edge endpoint: ${edge.id}`);
    if (edge.declaredBy != null && !concepts.has(edge.declaredBy)) invalid(`Unknown edge declaration: ${edge.id}`);
  }
  for (const snapshot of graph.snapshots) {
    for (const field of ['subjectId', 'timeSlice', 'status', 'rootRef']) textId(snapshot[field], `snapshot.${field}`);
    if (!concepts.has(snapshot.id)) invalid(`Unknown snapshot document: ${snapshot.id}`);
    if (snapshot.continuesFrom != null && !snapshots.has(snapshot.continuesFrom)) invalid(`Unknown continuesFrom: ${snapshot.snapshotId}`);
    if (!Array.isArray(snapshot.occurrences) || !Array.isArray(snapshot.referenceEdges)) invalid('Snapshot occurrences/referenceEdges must be arrays');
    const local = indexed(snapshot.occurrences, 'refId', 'snapshot occurrences');
    const root = local.get(snapshot.rootRef);
    if (!root || root.parentRef != null) invalid(`Invalid snapshot root: ${snapshot.snapshotId}`);
    const flat = graph.occurrences.filter(item => item.snapshotId === snapshot.snapshotId);
    if (flat.length !== local.size) invalid(`Snapshot occurrence membership differs: ${snapshot.snapshotId}`);
    for (const occurrence of local.values()) {
      const current = occurrences.get(occurrence.refId);
      if (!current || current.snapshotId !== snapshot.snapshotId) invalid(`Unknown snapshot occurrence: ${occurrence.refId}`);
      sameCore(occurrence, current, ['conceptId', 'parentRef', 'relation', 'layer'], occurrence.refId);
    }
    const node = concepts.get(snapshot.id);
    sameCore(node, snapshot, ['snapshotId', 'subjectId', 'timeSlice', 'rootRef', 'continuesFrom'], snapshot.id);
    if (node.snapshotStatus !== undefined && node.snapshotStatus !== snapshot.status) invalid(`Inconsistent snapshot status: ${snapshot.id}`);
    if (!Array.isArray(node.occurrences) || !Array.isArray(node.referenceEdges)) invalid(`Snapshot document lacks nested data: ${snapshot.id}`);
    const nested = indexed(node.occurrences, 'refId', 'document occurrences');
    if (nested.size !== local.size) invalid(`Document occurrence membership differs: ${snapshot.id}`);
    for (const [id, occurrence] of local) {
      if (!nested.has(id)) invalid(`Missing document occurrence: ${id}`);
      sameCore(nested.get(id), occurrence, ['conceptId', 'parentRef', 'relation', 'layer'], id);
    }
    const signature = edges => edges.map(edge => JSON.stringify([edge.sourceRef, edge.relation, edge.targetRef])).sort();
    const topEdges = graph.referenceEdges.filter(edge => edge.declaredBy === snapshot.id);
    if (JSON.stringify(signature(topEdges)) !== JSON.stringify(signature(snapshot.referenceEdges))
        || JSON.stringify(signature(node.referenceEdges)) !== JSON.stringify(signature(snapshot.referenceEdges))) invalid(`Reference edge membership differs: ${snapshot.id}`);
  }
  for (const occurrence of graph.occurrences) {
    const snapshot = snapshots.get(occurrence.snapshotId);
    if (!snapshot || !concepts.has(occurrence.conceptId)) invalid(`Unknown occurrence snapshot/concept: ${occurrence.refId}`);
    for (const field of ['layer', 'relation']) textId(occurrence[field], `occurrence.${field}`);
    sameCore(occurrence, { snapshotDocId: snapshot.id, subjectId: snapshot.subjectId, timeSlice: snapshot.timeSlice, status: snapshot.status }, ['snapshotDocId', 'subjectId', 'timeSlice', 'status'], occurrence.refId);
    if (occurrence.parentRef != null && occurrences.get(occurrence.parentRef)?.snapshotId !== occurrence.snapshotId) invalid(`Missing or cross-snapshot parent: ${occurrence.refId}`);
  }
  const done = new Set();
  for (const occurrence of graph.occurrences) {
    const visited = new Set();
    let current = occurrence;
    while (current && !done.has(current.refId)) {
      if (visited.has(current.refId)) invalid(`Occurrence parent cycle: ${current.refId}`);
      visited.add(current.refId);
      current = occurrences.get(current.parentRef);
    }
    for (const id of visited) done.add(id);
  }
  for (const edge of graph.referenceEdges) {
    textId(edge.relation, 'reference edge.relation');
    if (!occurrences.has(edge.sourceRef) || !occurrences.has(edge.targetRef) || !documents.has(edge.declaredBy)) invalid(`Invalid reference edge: ${edge.id}`);
  }
  for (const node of graph.nodes) {
    const homes = new Set();
    if (node.viewCells != null && !Array.isArray(node.viewCells)) invalid('viewCells must be an array');
    for (const cell of node.viewCells || []) {
      if (!plain(cell)) invalid('viewCells entries must be objects');
      const home = JSON.stringify([cell.view, cell.node]);
      if (homes.has(home)) invalid(`Duplicate home cell in ${node.id}`);
      homes.add(home);
    }
  }
  return serialized;
}

const PAYLOAD = 'position INTEGER NOT NULL UNIQUE CHECK(position >= 0), payload_json TEXT NOT NULL CHECK(json_valid(payload_json) AND json_type(payload_json) = \'object\')';
const SCHEMA = `
CREATE TABLE ontology_meta (id INTEGER PRIMARY KEY CHECK(id=1), envelope_json TEXT NOT NULL CHECK(json_valid(envelope_json)));
CREATE TABLE ontology_imports (id INTEGER PRIMARY KEY CHECK(id=1), graph_hash TEXT NOT NULL, raw_graph BLOB NOT NULL, raw_graph_hash TEXT NOT NULL, source_label TEXT, imported_at TEXT NOT NULL);
CREATE TABLE ontology_source_documents (path TEXT PRIMARY KEY, position INTEGER NOT NULL UNIQUE, bytes BLOB NOT NULL, sha256 TEXT NOT NULL);
CREATE TABLE ontology_concepts (id TEXT PRIMARY KEY NOT NULL, type TEXT, layer TEXT, source_path TEXT, body TEXT, ${PAYLOAD});
CREATE TABLE ontology_edges (id TEXT PRIMARY KEY NOT NULL, source TEXT NOT NULL REFERENCES ontology_concepts(id), target TEXT NOT NULL REFERENCES ontology_concepts(id), relation TEXT NOT NULL, declared_by TEXT REFERENCES ontology_concepts(id), ${PAYLOAD});
CREATE TABLE ontology_snapshots (snapshot_id TEXT PRIMARY KEY NOT NULL, document_id TEXT NOT NULL UNIQUE REFERENCES ontology_concepts(id), subject_id TEXT NOT NULL, time_slice TEXT NOT NULL, status TEXT NOT NULL, root_ref TEXT NOT NULL, continues_from TEXT REFERENCES ontology_snapshots(snapshot_id) DEFERRABLE INITIALLY DEFERRED, ${PAYLOAD}, FOREIGN KEY(snapshot_id,root_ref) REFERENCES ontology_occurrences(snapshot_id,ref_id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE ontology_occurrences (ref_id TEXT PRIMARY KEY NOT NULL, concept_id TEXT NOT NULL REFERENCES ontology_concepts(id), snapshot_id TEXT NOT NULL REFERENCES ontology_snapshots(snapshot_id) DEFERRABLE INITIALLY DEFERRED, parent_ref TEXT, layer TEXT NOT NULL, relation TEXT NOT NULL, ${PAYLOAD}, UNIQUE(snapshot_id,ref_id), FOREIGN KEY(snapshot_id,parent_ref) REFERENCES ontology_occurrences(snapshot_id,ref_id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE ontology_reference_edges (id TEXT PRIMARY KEY NOT NULL, source_ref TEXT NOT NULL REFERENCES ontology_occurrences(ref_id), target_ref TEXT NOT NULL REFERENCES ontology_occurrences(ref_id), relation TEXT NOT NULL, declared_by TEXT NOT NULL REFERENCES ontology_snapshots(document_id), ${PAYLOAD});
CREATE INDEX ontology_edges_out ON ontology_edges(source,relation,target);
CREATE INDEX ontology_edges_in ON ontology_edges(target,relation,source);
CREATE INDEX ontology_snapshots_subject_time ON ontology_snapshots(subject_id,time_slice);
CREATE INDEX ontology_occurrences_children ON ontology_occurrences(snapshot_id,parent_ref,position);
CREATE INDEX ontology_occurrences_concept ON ontology_occurrences(concept_id,snapshot_id);
CREATE INDEX ontology_refs_out ON ontology_reference_edges(source_ref,relation,target_ref);
CREATE INDEX ontology_refs_in ON ontology_reference_edges(target_ref,relation,source_ref);
`;

function safePath(dbPath) {
  if (dbPath === ':memory:') return { filename: dbPath, created: true };
  if (typeof dbPath !== 'string' || !path.isAbsolute(dbPath) || dbPath.includes('\0')) fail('INVALID_STORE_SCOPE', 'An absolute dbPath is required');
  const parent = path.dirname(dbPath);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const info = lstatSync(parent);
  const canonical = realpathSync.native(parent);
  if (!info.isDirectory() || info.isSymbolicLink() || !isOwnedAndPrivate(canonical, info, 0o077)) fail('INVALID_STORE_SCOPE', 'Ontology directory must be private and not a symlink');
  const filename = path.join(canonical, path.basename(dbPath));
  const check = target => {
    try {
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.nlink !== 1 || !isOwnedAndPrivate(target, stat, 0o077)) fail('INVALID_STORE_SCOPE', 'Ontology files must be private, unlinked regular files');
      return stat;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  for (const target of [filename, `${filename}-wal`, `${filename}-shm`]) check(target);
  let created = false;
  try {
    closeSync(openSync(filename, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | (constants.O_NOFOLLOW || 0), 0o600));
    created = true;
  } catch (cause) {
    if (cause.code !== 'EEXIST') throw cause;
    if (check(filename)?.size === 0) fail('ONTOLOGY_STORE_CORRUPT', 'Existing empty database was not initialized or reseeded', 500);
  }
  check(filename);
  return { filename, created };
}
function bytes(value, name) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (value instanceof Uint8Array) return Buffer.from(value);
  fail('INVALID_ONTOLOGY_SOURCE', `${name} must be UTF-8 text or bytes`);
}
function parseRaw(raw) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw).replace(/^\uFEFF/, '')); }
  catch (cause) { fail('INVALID_ONTOLOGY_SOURCE', 'Original graph bytes must contain UTF-8 JSON', 400, cause); }
}
function prepareDocuments(documents = []) {
  if (!Array.isArray(documents)) fail('INVALID_ONTOLOGY_SOURCE', 'sourceDocuments must be an array');
  const seen = new Set();
  return documents.map(document => {
    if (!plain(document) || typeof document.path !== 'string' || !document.path || document.path.includes('\0') || seen.has(document.path)) fail('INVALID_ONTOLOGY_SOURCE', 'Source document paths must be unique nonempty strings');
    seen.add(document.path);
    const content = bytes(document.bytes, `Source ${document.path}`);
    const hash = sha256(content);
    if (document.sha256 !== undefined && document.sha256 !== hash) fail('INVALID_ONTOLOGY_SOURCE', `Source hash mismatch: ${document.path}`);
    return { path: document.path, bytes: content, sha256: hash };
  });
}

function normalizeDeskTurns(turns, fallbackAt) {
  if (!Array.isArray(turns)) return [];
  const out = [];
  const seen = new Set();
  for (const item of turns) {
    if (!plain(item) || typeof item.turnId !== 'string' || !item.turnId || seen.has(item.turnId)) continue;
    seen.add(item.turnId);
    out.push({ turnId: item.turnId, at: Number.isFinite(item.at) ? item.at : fallbackAt });
  }
  return out.slice(-5);
}

function revertedPlaceEdgeHistory(membrainLog) {
  const map = new Map();
  if (!Array.isArray(membrainLog)) return map;
  const entryOf = edgeId => {
    let info = map.get(edgeId);
    if (!info) {
      info = { turns: new Set(), count: 0, maxLastAt: -Infinity, addedReverted: false };
      map.set(edgeId, info);
    }
    return info;
  };
  for (const entry of membrainLog) {
    if (!entry || entry.kind !== 'place_topics' || !entry.revertedAt) continue;
    const provTurn = typeof entry.provenance?.turnId === 'string' && entry.provenance.turnId ? entry.provenance.turnId : null;
    for (const item of entry.added ?? []) {
      if (item?.collection !== 'edges' || typeof item.key !== 'string' || !item.record) continue;
      if (item.record.relation !== 'discussed_at') continue;
      const info = entryOf(item.key);
      info.addedReverted = true;
      const recCount = Number.isSafeInteger(item.record.count) && item.record.count > 0 ? item.record.count : 1;
      info.count += recCount;
      if (Number.isFinite(item.record.lastAt) && item.record.lastAt > info.maxLastAt) info.maxLastAt = item.record.lastAt;
      if (Array.isArray(item.record.turns)) {
        for (const t of item.record.turns) if (typeof t?.turnId === 'string' && t.turnId) info.turns.add(t.turnId);
      }
      if (provTurn) info.turns.add(provTurn);
    }
    for (const change of entry.changes ?? []) {
      if (change?.collection !== 'edges' || typeof change.key !== 'string') continue;
      if (!change.key.includes(':discussed_at:')) continue;
      const info = entryOf(change.key);
      const beforeCount = Number.isSafeInteger(change.before?.count) ? change.before.count : null;
      const afterCount = Number.isSafeInteger(change.after?.count) ? change.after.count : null;
      if (beforeCount !== null && afterCount !== null) info.count += Math.max(0, afterCount - beforeCount);
      if (Number.isFinite(change.after?.lastAt) && change.after.lastAt > info.maxLastAt) info.maxLastAt = change.after.lastAt;
      const beforeTurnIds = new Set(
        Array.isArray(change.before?.turns) ? change.before.turns.map(t => t?.turnId).filter(id => typeof id === 'string' && id) : []
      );
      if (Array.isArray(change.after?.turns)) {
        for (const t of change.after.turns) {
          if (typeof t?.turnId === 'string' && t.turnId && !beforeTurnIds.has(t.turnId)) info.turns.add(t.turnId);
        }
      }
      if (provTurn) info.turns.add(provTurn);
    }
  }
  return map;
}

function mergeObservedTurns(existingTurns, deskTurns, revertedTurns) {
  const existing = Array.isArray(existingTurns) ? existingTurns.filter(t => plain(t) && typeof t.turnId === 'string' && t.turnId) : [];
  const desk = Array.isArray(deskTurns) ? deskTurns : [];
  if (!desk.length) return existing.slice(-5);
  const deskIds = new Set(desk.map(t => t.turnId));
  const older = [];
  for (const t of existing) {
    if (deskIds.has(t.turnId)) continue;
    if (revertedTurns && revertedTurns.has(t.turnId)) continue;
    older.push({ turnId: t.turnId, at: t.at });
  }
  const combined = [
    ...older.map((t, i) => ({ t, at: Number.isFinite(t.at) ? t.at : -Infinity, src: 0, idx: i })),
    ...desk.map((t, i) => ({ t, at: Number.isFinite(t.at) ? t.at : -Infinity, src: 1, idx: i })),
  ].sort((a, b) => (a.at - b.at) || (a.src - b.src) || (a.idx - b.idx));
  return combined.slice(-5).map(item => item.t);
}

function planFromDeskEdge(topic, existing, reverted, when) {
  const deskTurns = normalizeDeskTurns(topic.turns, when);
  const deskCount = Number.isSafeInteger(topic.count) && topic.count > 0 ? topic.count : (deskTurns.length || 1);
  const deskFirstAt = Number.isFinite(topic.firstAt) ? topic.firstAt : when;
  const deskLastAt = Number.isFinite(topic.lastAt) ? topic.lastAt : when;
  const revertedTurns = reverted?.turns ?? null;
  const revertedCount = reverted?.count ?? 0;
  const keptTurns = revertedTurns?.size ? deskTurns.filter(t => !revertedTurns.has(t.turnId)) : deskTurns;
  const effectiveCount = Math.max(0, deskCount - revertedCount);
  if (!existing) {
    if (reverted) {
      if (effectiveCount <= 0) return null;
      if (deskTurns.length > 0 && keptTurns.length === 0) return null;
      if (deskTurns.length === 0 && deskLastAt <= reverted.maxLastAt) return null;
    }
    const firstAt = reverted && keptTurns.length > 0 ? keptTurns[0].at : deskFirstAt;
    const lastAt = reverted && keptTurns.length > 0 ? keptTurns.at(-1).at : deskLastAt;
    return { mode: 'add', count: effectiveCount > 0 ? effectiveCount : 1, firstAt, lastAt, turns: keptTurns };
  }
  const existingCount = Number.isSafeInteger(existing.count) ? existing.count : 0;
  const existingFirstAt = Number.isFinite(existing.firstAt) ? existing.firstAt : when;
  const existingLastAt = Number.isFinite(existing.lastAt) ? existing.lastAt : when;
  const existingTurns = Array.isArray(existing.turns) ? existing.turns : [];
  const existingTurnIds = new Set(existingTurns.map(t => t?.turnId).filter(id => typeof id === 'string' && id));
  const missingTurns = keptTurns.filter(t => !existingTurnIds.has(t.turnId));
  const targetCount = Math.max(existingCount, effectiveCount);
  const targetLastAt = reverted
    ? Math.max(existingLastAt, keptTurns.length ? keptTurns.at(-1).at : (effectiveCount > existingCount ? deskLastAt : existingLastAt))
    : Math.max(existingLastAt, deskLastAt);
  const targetFirstAt = reverted
    ? (keptTurns.length ? Math.min(existingFirstAt, keptTurns[0].at) : existingFirstAt)
    : (deskFirstAt > 0 || existingFirstAt <= 0 ? Math.min(existingFirstAt, deskFirstAt) : existingFirstAt);
  const nextTurns = missingTurns.length ? mergeObservedTurns(existingTurns, keptTurns, revertedTurns) : existingTurns;
  const turnsChanged = JSON.stringify(nextTurns) !== JSON.stringify(existingTurns);
  const before = {};
  const after = {};
  if (targetCount !== existingCount) { before.count = existing.count; after.count = targetCount; }
  if (targetFirstAt !== existingFirstAt) { before.firstAt = existing.firstAt; after.firstAt = targetFirstAt; }
  if (targetLastAt !== existingLastAt) { before.lastAt = existing.lastAt; after.lastAt = targetLastAt; }
  if (turnsChanged) { before.turns = existing.turns; after.turns = nextTurns; }
  if (!Object.keys(after).length) return null;
  return { mode: 'update', before, after };
}

export class OntologyStore {
  #db;
  #runtime;
  #closed = false;
  constructor({ dbPath, fastOpen = false } = {}) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    // Must precede opening or creating any persistent file; never bypassed in tests.
    this.#runtime = assertPatchedSqliteRuntime();
    const location = safePath(dbPath);
    this.dbPath = location.filename;
    try {
      this.#db = new DatabaseSync(this.dbPath);
      this.#db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      this.#db.exec('BEGIN IMMEDIATE');
      const version = this.#db.prepare('PRAGMA user_version').get().user_version;
      const application = this.#db.prepare('PRAGMA application_id').get().application_id;
      const objects = this.#db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
      if (location.created && version === 0 && application === 0 && objects.length === 0) {
        this.#db.exec(SCHEMA);
        this.#db.exec(`PRAGMA user_version=${ONTOLOGY_STORE_SCHEMA_VERSION}; PRAGMA application_id=${APPLICATION_ID};`);
      } else if (version !== ONTOLOGY_STORE_SCHEMA_VERSION || application !== APPLICATION_ID) {
        fail('UNSUPPORTED_ONTOLOGY_STORE', 'Existing database is not a supported ontology store; it was not reset', 409);
      }
      this.#db.exec('COMMIT');
      const result = fastOpen === true ? this.quickIntegrity() : this.integrity(); // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
      if (!result.ok) fail('ONTOLOGY_STORE_CORRUPT', `Ontology store was not reset: ${result.issues.join('; ')}`, 500);
      if (this.dbPath !== ':memory:' && this.#db.prepare('PRAGMA journal_mode=WAL').get().journal_mode !== 'wal') fail('STORE_OPEN_FAILED', 'WAL could not be enabled', 500);
      this.#db.exec('PRAGMA synchronous=FULL;');
    } catch (cause) {
      try { this.#db?.exec('ROLLBACK'); } catch { /* no transaction, preserve original error */ }
      try { this.#db?.close(); } catch { /* preserve original error */ }
      this.#closed = true;
      if (cause.code && !cause.code.startsWith('ERR_')) throw cause;
      fail('ONTOLOGY_STORE_CORRUPT', 'Ontology store could not be opened; existing data was not reset', 500, cause);
    }
  }
  #open() { if (this.#closed) fail('ONTOLOGY_STORE_CLOSED', 'Ontology store is closed', 409); }
  #read(action) {
    const nested = this.#db.isTransaction;
    if (!nested) this.#db.exec('BEGIN');
    try {
      const result = action();
      if (!nested) this.#db.exec('COMMIT');
      return result;
    } catch (cause) {
      if (!nested) { try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ } }
      throw cause;
    }
  }
  #archiveRow() { return this.#db.prepare('SELECT * FROM ontology_imports WHERE id=1').get(); }
  #counts() { return Object.fromEntries(Object.entries(COLLECTIONS).map(([name, [table]]) => [name, this.#db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n])); }

  readGraph() {
    this.#open();
    return this.#read(() => { try {
      const row = this.#db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get();
      if (!row) return null;
      const graph = JSON.parse(row.envelope_json);
      for (const [name, [table]] of Object.entries(COLLECTIONS)) graph[name] = this.#db.prepare(`SELECT payload_json FROM ${table} ORDER BY position`).all().map(item => JSON.parse(item.payload_json));
      return graph;
    } catch (cause) { fail('ONTOLOGY_STORE_CORRUPT', 'Stored ontology graph is unreadable; it was not reset', 500, cause); } });
  }

  importGraph(graph, { sourceDocuments, sourceLabel = null, rawGraphJson } = {}) {
    this.#open();
    const graphJson = validateOntologyGraph(graph);
    const graphHash = sha256(graphJson);
    const raw = rawGraphJson === undefined ? Buffer.from(graphJson) : bytes(rawGraphJson, 'rawGraphJson');
    if (JSON.stringify(parseRaw(raw)) !== graphJson) fail('INVALID_ONTOLOGY_SOURCE', 'Original graph bytes differ from the supplied graph');
    const documents = prepareDocuments(sourceDocuments);
    if (sourceLabel !== null && typeof sourceLabel !== 'string') fail('INVALID_ONTOLOGY_SOURCE', 'sourceLabel must be a string or null');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Import refused: ${check.issues.join('; ')}`, 500);
      const existing = this.#archiveRow();
      if (existing) {
        const archivedDocuments = this.#db.prepare('SELECT path,sha256 FROM ontology_source_documents ORDER BY position').all();
        const sameDocuments = sourceDocuments === undefined || JSON.stringify(archivedDocuments.map(row => [row.path, row.sha256])) === JSON.stringify(documents.map(row => [row.path, row.sha256]));
        if (existing.graph_hash !== graphHash || !sameDocuments || (rawGraphJson !== undefined && existing.raw_graph_hash !== sha256(raw))) fail('ONTOLOGY_ALREADY_INITIALIZED', 'Ontology already has a canonical database; changed seed import was refused', 409);
        this.#db.exec('COMMIT');
        return { imported: false, unchanged: true, ...this.status() };
      }
      const envelope = { ...graph };
      for (const name of Object.keys(COLLECTIONS)) envelope[name] = [];
      this.#db.prepare('INSERT INTO ontology_meta VALUES (1,?)').run(JSON.stringify(envelope));
      this.#db.prepare('INSERT INTO ontology_imports VALUES (1,?,?,?,?,?)').run(graphHash, raw, sha256(raw), sourceLabel, new Date().toISOString());
      const insertSource = this.#db.prepare('INSERT INTO ontology_source_documents VALUES (?,?,?,?)');
      documents.forEach((document, position) => insertSource.run(document.path, position, document.bytes, document.sha256));
      for (const [name, [table, columns]] of Object.entries(COLLECTIONS)) {
        const names = [...Object.keys(columns), 'position', 'payload_json'];
        const insert = this.#db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`);
        graph[name].forEach((record, position) => insert.run(...Object.values(columns).map(key => record[key] ?? null), position, JSON.stringify(record)));
      }
      const result = this.integrity();
      if (!result.ok) fail('ONTOLOGY_STORE_CORRUPT', `Import validation failed: ${result.issues.join('; ')}`, 500);
      this.#db.exec('COMMIT');
      return { imported: true, unchanged: false, ...this.status() };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  status() {
    this.#open();
    return this.#read(() => {
    const archive = this.#archiveRow();
    const graph = this.readGraph();
    return {
      initialized: Boolean(archive), schemaVersion: ONTOLOGY_STORE_SCHEMA_VERSION,
      graphSchemaVersion: graph?.schemaVersion ?? null, sourceHash: graph?.sourceHash ?? null,
      graphHash: graph ? sha256(JSON.stringify(graph)) : null, counts: this.#counts(),
      sourceDocumentCount: this.#db.prepare('SELECT COUNT(*) AS n FROM ontology_source_documents').get().n,
      import: archive ? { graphHash: archive.graph_hash, rawGraphHash: archive.raw_graph_hash, sourceLabel: archive.source_label, importedAt: archive.imported_at } : null,
      runtime: { ...this.#runtime },
    };
    });
  }

  integrity() {
    this.#open();
    return this.#read(() => {
    const issues = [];
    try {
      for (const row of this.#db.prepare('PRAGMA integrity_check').all()) if (row.integrity_check !== 'ok') issues.push(row.integrity_check);
      for (const row of this.#db.prepare('PRAGMA foreign_key_check').all()) issues.push(`Foreign key violation in ${row.table}`);
      const archive = this.#archiveRow();
      const graph = this.readGraph();
      const sourceRows = this.#db.prepare('SELECT * FROM ontology_source_documents ORDER BY position').all();
      if (Boolean(archive) !== Boolean(graph)) issues.push('Import marker and current graph disagree');
      if (!graph && (sourceRows.length || Object.values(this.#counts()).some(Boolean))) issues.push('Uninitialized store contains data; reseeding refused');
      if (graph) {
        validateOntologyGraph(graph);
        for (const [name, [table, columns]] of Object.entries(COLLECTIONS)) {
          const rows = this.#db.prepare(`SELECT * FROM ${table} ORDER BY position`).all();
          rows.forEach((row, position) => {
            if (row.position !== position) issues.push(`Non-contiguous ${name} order`);
            for (const [column, field] of Object.entries(columns)) if (row[column] !== (graph[name][position][field] ?? null)) issues.push(`Normalized ${name}.${column} disagrees with payload`);
          });
        }
      }
      if (archive) {
        if (sha256(archive.raw_graph) !== archive.raw_graph_hash || sha256(JSON.stringify(parseRaw(archive.raw_graph))) !== archive.graph_hash) issues.push('Original graph archive hash mismatch');
      }
      for (const row of sourceRows) if (sha256(row.bytes) !== row.sha256) issues.push(`Source archive hash mismatch: ${row.path}`);
    } catch (cause) { issues.push(cause.message); }
    return { ok: issues.length === 0, issues };
    });
  }

  // EGDESK_PERF_FAST_BRIDGE_BOOT-BEGIN
  isInitialized() {
    this.#open();
    return this.#read(() => Boolean(this.#db.prepare('SELECT 1 FROM ontology_imports WHERE id=1').get()));
  }

  quickIntegrity() {
    this.#open();
    return this.#read(() => {
      const issues = [];
      try {
        for (const row of this.#db.prepare('PRAGMA quick_check').all()) if (row.quick_check !== 'ok') issues.push(row.quick_check);
        for (const row of this.#db.prepare('PRAGMA foreign_key_check').all()) issues.push(`Foreign key violation in ${row.table}`);
        const hasArchive = Boolean(this.#db.prepare('SELECT 1 FROM ontology_imports WHERE id=1').get());
        const hasMeta = Boolean(this.#db.prepare('SELECT 1 FROM ontology_meta WHERE id=1').get());
        if (hasArchive !== hasMeta) issues.push('Import marker and current graph disagree');
        if (!hasMeta) {
          const sourceCount = this.#db.prepare('SELECT COUNT(*) AS n FROM ontology_source_documents').get().n;
          if (sourceCount || Object.values(this.#counts()).some(Boolean)) issues.push('Uninitialized store contains data; reseeding refused');
        }
      } catch (cause) { issues.push(cause.message); }
      return { ok: issues.length === 0, issues };
    });
  }

  healthCacheKey() {
    this.#open();
    return `${this.#db.prepare('SELECT total_changes() AS n').get().n}:${this.#db.prepare('PRAGMA data_version').get().data_version}:${this.#db.prepare('PRAGMA schema_version').get().schema_version}`;
  }
  // EGDESK_PERF_FAST_BRIDGE_BOOT-END

  // Data-only export: caller chooses a destination and its own overwrite policy.
  exportArchive() {
    this.#open();
    return this.#read(() => {
    const archive = this.#archiveRow();
    if (!archive) return null;
    const sourceDocuments = this.#db.prepare('SELECT path,bytes,sha256 FROM ontology_source_documents ORDER BY position').all().map(row => ({ ...row, bytes: Buffer.from(row.bytes) }));
    if (sha256(archive.raw_graph) !== archive.raw_graph_hash || sha256(JSON.stringify(parseRaw(archive.raw_graph))) !== archive.graph_hash
        || sourceDocuments.some(document => sha256(document.bytes) !== document.sha256)) fail('ONTOLOGY_STORE_CORRUPT', 'Original archive checksum failed; export refused', 500);
    return {
      graph: parseRaw(archive.raw_graph), rawGraphJson: Buffer.from(archive.raw_graph),
      graphHash: archive.graph_hash, rawGraphHash: archive.raw_graph_hash,
      sourceLabel: archive.source_label, importedAt: archive.imported_at,
      sourceDocuments,
    };
    });
  }

  // ---- Write path (round j, L71; used only by the MemBrain job behind EGDESK_MEMBRAIN_ONTOLOGY) ----
  // One transaction: pre-write checks on a copy of the graph, a field-level patch of the existing rows (no new table, no schema or
  // user_version change), the same validation/integrity as an import, and a change record (previous values + provenance) in the
  // graph envelope's `membrainLog`. revertChange() puts the previous values back, but only while the rows still hold what this change wrote.
  // Internal only, never exposed as a patch or write endpoint to the engine.
  applyDream(args) {
    this.#open();
    const graph = this.readGraph();
    const { entry, transition, aligned } = compileDream({ ...args, graph, at: new Date().toISOString() });
    if (aligned) return { aligned: true };
    if (graph.membrainLog?.some(row => row.provenance?.confirmationId === entry.provenance.confirmationId)) return { duplicate: true };
    if (transition) return this.applySnapshotTransition({ ...transition, dream: true, expectedGraphHash: sha256(JSON.stringify(graph)) });
    return this.#commitDream(entry, graph);
  }
  dreamAudit(kind, provenance, reason) {
    if (!['failed','rejected','empty','timeout','gate'].includes(kind)) invalid('Unknown dream audit');
    return this.#commitDream({ changeId: 'chg-'+sha256(JSON.stringify(provenance)+Date.now()+Math.random()).slice(0,20), at: new Date().toISOString(), kind: 'dream_'+kind, provenance, ...(kind === 'gate' ? { reason: reason.reason, write: reason.write, steps: reason.steps } : { reason }), changes: [] });
  }
  #commitDream(entry, expected) {
    this.#open(); this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow() || !this.integrity().ok) invalid('Unavailable ontology');
      if (expected && JSON.stringify(expected) !== JSON.stringify(graph)) invalid('stale_graph');
      for (const { record } of entry.added ?? []) if (record?.type === 'fact') {
        const reserved = new Set();
        forbidFactWrite(graph, record.scope?.agentProfileId, record.about, [record.value, record.displayFact, record.body], reserved);
        if (reserved.has(record.id)) fail('MEMORY_PROHIBITED', 'prohibited', 409);
      }
      this.#writeChanges(graph, entry.changes, 'after', entry); this.#db.exec('COMMIT'); return { changeId: entry.changeId };
    } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  changeLog() {
    this.#open();
    return this.#read(() => {
      const row = this.#db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get();
      const log = row ? JSON.parse(row.envelope_json).membrainLog : null;
      return Array.isArray(log) ? log : [];
    });
  }

  // kind 'complete': the planned snapshot becomes the subject's present and the current present becomes past (its text is kept).
  // kind 'cancel': the planned snapshot goes to past with status 'cancelled'. body (complete only) is the new present's text.
  // kind 'change' (round j, L72): the plan stays planned (same id, same time slice, same label); only its document text is replaced by body.
  // The current present is not touched; the previous text lives in the change record and revertChange() restores it.
  // Round k (L76): kind 'change' may also carry structure = { refId, toConceptId } or { refId, newConcept: { label, body } }. The plan's occurrence
  // refId then points at another concept (an existing one of the same layer and type, or a new concept node this same transaction adds,
  // copying layer and type from the concept it replaces). The occurrence is patched in its three copies (flat list, snapshot, document node)
  // and the old and new values go into the change record; `added` records the new node so revertChange() can delete it again.
  applySnapshotTransition({ kind, snapshotId, body, provenance, expectedGraphHash, structure, plannedTime, dream = false } = {}) {
    this.#open();
    if (!['complete', 'cancel', 'change'].includes(kind)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown transition kind');
    textId(snapshotId, 'snapshotId');
    if (!plain(provenance) || typeof provenance.confirmationId !== 'string' || !provenance.confirmationId) fail('INVALID_ONTOLOGY_CHANGE', 'A confirmation id is required as provenance');
    if (kind === 'complete' || kind === 'change') {
      if (typeof body !== 'string' || !body.trim() || body.length > MAX_BODY_CHARS || body.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A new present text of 1..' + MAX_BODY_CHARS + ' characters is required');
    } else if (body !== undefined) fail('INVALID_ONTOLOGY_CHANGE', 'A cancelled plan takes no text');
    // Round l (L117): a plan CHANGE may carry a new plannedTime (replaces the plan's own; a plan that had none gets the field, and reverting takes it away again).
    if (plannedTime !== undefined && (kind !== 'change' || !validTimeRecord(plannedTime))) fail('INVALID_ONTOLOGY_CHANGE', 'Only a plan change takes a plannedTime { expression, basis, unit, start, end }');
    if (structure !== undefined) {
      if (kind !== 'change' && kind !== 'complete') fail('INVALID_ONTOLOGY_CHANGE', 'Only a plan change or a completion takes a structure change');
      if (!plain(structure)) fail('INVALID_ONTOLOGY_CHANGE', 'structure must be an object');
      textId(structure.refId, 'structure.refId');
      const existing = structure.toConceptId !== undefined, created = structure.newConcept !== undefined;
      if (existing === created) fail('INVALID_ONTOLOGY_CHANGE', 'structure needs exactly one of toConceptId or newConcept');
      if (existing) textId(structure.toConceptId, 'structure.toConceptId');
      else {
        const { label, body: conceptBody, summary } = structure.newConcept ?? {};
        if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
        if (typeof conceptBody !== 'string' || !conceptBody.trim() || conceptBody.length > MAX_BODY_CHARS || conceptBody.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept needs a short text');
        if (summary !== undefined && (typeof summary !== 'string' || summary.length > 400)) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept summary must be short text');
      }
    }
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const target = graph.snapshots.find(item => item.snapshotId === snapshotId);
      if (!target) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown snapshot', 404);
      if (target.timeSlice !== 'future' || target.status !== 'planned') fail('ONTOLOGY_CHANGE_REFUSED', 'Only a planned snapshot can change', 409);
      const patches = [], added = [];
      const slicePatch = (snap, timeSlice, status, newBody) => {
        const label = relabel(snap.label, snap.timeSlice, timeSlice);
        const doc = graph.nodes.find(node => node.id === snap.id);
        const bodyFields = newBody === undefined ? {} : { body: newBody };
        patches.push({ collection: 'snapshots', key: snap.snapshotId, fields: { timeSlice, status, ...(label !== snap.label ? { label } : {}) } });
        patches.push({ collection: 'nodes', key: snap.id, fields: { timeSlice, snapshotStatus: status, ...(label !== doc.label ? { label } : {}), ...bodyFields } });
        for (const occurrence of graph.occurrences) if (occurrence.snapshotId === snap.snapshotId) patches.push({ collection: 'occurrences', key: occurrence.refId, fields: { timeSlice, status } });
      };
      // Round l (L129): a structure change may also ride with a completion; each patch merges into the one already made for the same record
      const pushPatch = (collection, key, fields) => { const same = patches.find(item => item.collection === collection && item.key === key); if (same) Object.assign(same.fields, fields); else patches.push({ collection, key, fields }); };
      const moveStructure = (doc, docFields, pushPatch) => {
        const occurrence = graph.occurrences.find(item => item.refId === structure.refId && item.snapshotId === snapshotId);
        if (!occurrence) fail('ONTOLOGY_CHANGE_REFUSED', 'The occurrence is not in this plan', 409);
        const from = graph.nodes.find(node => node.id === occurrence.conceptId);
        if (!from) fail('ONTOLOGY_CHANGE_REFUSED', 'The occurrence concept is missing', 409);
        let to;
        if (structure.toConceptId !== undefined) {
          to = graph.nodes.find(node => node.id === structure.toConceptId);
          if (!to || to.snapshotId != null || to.timeSlice != null || to.scope != null) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown target concept', 409); // round l: an Agent-only record is never a common plan's concept
          if (to.id === from.id) fail('ONTOLOGY_CHANGE_REFUSED', 'The occurrence already points at that concept', 409);
          if (to.layer !== from.layer || to.type !== from.type) fail('ONTOLOGY_CHANGE_REFUSED', 'The target concept is not of the same layer and type', 409);
        } else {
          const { label, body: conceptBody, summary } = structure.newConcept;
          const id = conceptSlug(label, new Set(graph.nodes.map(node => node.id)));
          const firstLine = conceptBody.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? label;
          to = { id, label, type: from.type, layer: from.layer, summary: summary ?? (firstLine.length > 160 ? `${firstLine.slice(0, 159)}…` : firstLine),
            aliases: [], abbreviations: {}, path: `ontology/concepts/${id}.md`, ontologyPath: `concepts/${id}.md`, relations: {}, relationEdges: [], viewCells: [],
            subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: conceptBody };
          added.push({ collection: 'nodes', key: id, record: to });
        }
        const move = item => (item.refId === structure.refId ? { ...item, conceptId: to.id, ...('label' in item ? { label: to.label } : {}) } : item);
        pushPatch('occurrences', structure.refId, { conceptId: to.id, ...('label' in occurrence ? { label: to.label } : {}) });
        pushPatch('snapshots', target.snapshotId, { occurrences: target.occurrences.map(move) });
        docFields.occurrences = doc.occurrences.map(move);
      };
      if (kind === 'complete') {
        const presents = graph.snapshots.filter(item => item.subjectId === target.subjectId && item.timeSlice === 'present');
        if (presents.length !== 1 || presents[0].status !== 'observed') fail('ONTOLOGY_CHANGE_REFUSED', 'The subject needs exactly one observed present snapshot', 409);
        const old = presents[0];
        const doc = graph.nodes.find(node => node.id === target.id);
        const oldDoc = graph.nodes.find(node => node.id === old.id);
        const promoted = relabel(target.label, 'future', 'present');
        slicePatch(old, 'past', 'superseded', typeof oldDoc.body === 'string' ? retitle(oldDoc.body, old.label, relabel(old.label, 'present', 'past')) : undefined);
        slicePatch(target, 'present', 'observed', retitle(body, doc.label, promoted, true));
        if (structure !== undefined) { const docFields = {}; moveStructure(doc, docFields, pushPatch); pushPatch('nodes', target.id, docFields); }
      } else if (kind === 'change') {
        const doc = graph.nodes.find(node => node.id === target.id);
        if (!doc || typeof doc.body !== 'string') fail('ONTOLOGY_CHANGE_REFUSED', 'The planned snapshot has no document text', 409);
        const docFields = { body: retitle(body, doc.label, doc.label, true) };
        if (structure !== undefined) moveStructure(doc, docFields, pushPatch);
        patches.push({ collection: 'nodes', key: target.id, fields: docFields });
        if (plannedTime !== undefined) patches.push({ collection: 'snapshots', key: target.snapshotId, fields: { plannedTime: JSON.parse(jsonText(plannedTime)) } });
      } else slicePatch(target, 'past', 'cancelled');
      const changes = patches.map(patch => {
        const record = graph[patch.collection].find(item => item[Object.values(COLLECTIONS[patch.collection][1])[0]] === patch.key);
        const before = {}, after = {}, absentBefore = [];
        for (const [field, value] of Object.entries(patch.fields)) {
          // plannedTime is the one field a plan may not have had yet: it is added, and the change remembers that it was absent
          if (!(field in record) && !(field === 'plannedTime' && patch.collection === 'snapshots')) invalid(`Cannot change a field that does not exist: ${patch.collection}.${field}`);
          if (!(field in record)) { absentBefore.push(field); after[field] = value; continue; }
          if (record[field] === value) continue;
          before[field] = record[field]; after[field] = value;
        }
        return { collection: patch.collection, key: patch.key, before, after, ...(absentBefore.length ? { absentBefore } : {}) };
      }).filter(change => Object.keys(change.after).length);
      const entry = {
        changeId: `chg-${sha256(`${provenance.confirmationId}\0${snapshotId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: dream ? 'dream_plan_progress' : kind, subjectId: target.subjectId, snapshotId,
        provenance: JSON.parse(jsonText(provenance)), changes,
        ...(added.length ? { added } : {}),
      };
      this.#writeChanges(graph, changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind, subjectId: entry.subjectId, snapshotId, changed: changes.length + added.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round l (L104, flag EGDESK_ONTOLOGY_AGENT_SCOPE): an Agent-only record about a planned snapshot. One new concept node (type 'agent_note', scope
  // { agentProfileId, agentLabel }, about = the snapshot id) is added in one transaction; nothing common changes. The change record lists it in `added`,
  // so revertChange() deletes exactly that node again. The planned snapshot itself stays as it is.
  applyAgentNote({ agentProfileId, agentLabel = null, snapshotId, kind, label, body, summary, provenance, expectedGraphHash } = {}) {
    this.#open();
    textId(agentProfileId, 'agentProfileId');
    textId(snapshotId, 'snapshotId');
    if (!['complete', 'cancel', 'change'].includes(kind)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown transition kind');
    if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.length > 120 || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', 'An Agent record needs a one-line label');
    if (typeof body !== 'string' || !body.trim() || body.length > MAX_BODY_CHARS || body.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'An Agent record needs a text of 1..' + MAX_BODY_CHARS + ' characters');
    if (agentLabel !== null && (typeof agentLabel !== 'string' || agentLabel.length > 80 || /[\r\n\0]/.test(agentLabel))) fail('INVALID_ONTOLOGY_CHANGE', 'The Agent name must be one short line');
    if (!plain(provenance) || typeof provenance.confirmationId !== 'string' || !provenance.confirmationId) fail('INVALID_ONTOLOGY_CHANGE', 'A confirmation id is required as provenance');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const target = graph.snapshots.find(item => item.snapshotId === snapshotId);
      if (!target) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown snapshot', 404);
      const doc = graph.nodes.find(node => node.id === target.id);
      const id = conceptSlug(`agent-${label}`, new Set(graph.nodes.map(node => node.id)));
      const firstLine = body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? label;
      const record = { id, label, type: 'agent_note', layer: doc?.layer ?? 'virtual', summary: summary ?? (firstLine.length > 160 ? `${firstLine.slice(0, 159)}…` : firstLine),
        aliases: [], abbreviations: {}, path: `ontology/agent-notes/${id}.md`, ontologyPath: `agent-notes/${id}.md`, relations: {}, relationEdges: [], viewCells: [],
        subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
        body, scope: { agentProfileId, agentLabel }, about: snapshotId };
      const entry = {
        changeId: `chg-${sha256(`${provenance.confirmationId}\0${snapshotId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: 'agent_note', transition: kind, subjectId: target.subjectId, snapshotId,
        provenance: JSON.parse(jsonText({ ...provenance, scope: 'agent', agentProfileId })), changes: [], added: [{ collection: 'nodes', key: id, record }],
      };
      this.#writeChanges(graph, [], 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: 'agent_note', subjectId: entry.subjectId, snapshotId, changed: 1, nodeId: id };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round l (L114, flag EGDESK_MEMBRAIN_FACTS): a concrete fact the person said about a concept the graph already has. One new concept node (type 'fact', about = the concept's id,
  // value = the person's words verbatim) and one edge fact --about--> concept are added in one transaction; nothing else changes. With scope { agentProfileId, agentLabel } the
  // node is that Agent's own record (L104), else common. The change record lists both rows in `added`, so revertChange() deletes exactly them again.
  // Round m (L169, flag EGDESK_MEMBRAIN_NEW_THING): instead of aboutConceptId, newConcept { label, body } creates the thing the fact is about (a concept_handle node, layer runtime, scope as the fact's) in the
  // same transaction; the change record's `added` then lists the concept, the fact and the edge, so revertChange() removes all three.
  // Round o (lane ONTOCONFLICT, flag EGDESK_MEMBRAIN_CONFLICT): conflict { mode: 'replace'|'conflict', priors: [{ id, source }] } (aboutConceptId only, at most 3 earlier facts of the same thing and scope) adds, in the SAME change record,
  // one edge new fact --supersedes--> earlier fact (mode replace: the earlier node also gets supersededBy / supersededAt; its value and text stay) or --contradicts--> (mode conflict: both stay, nothing else changes).
  // The edge carries the date and both sources. Existing formats only (edge payload and node payload are free JSON); revertChange() puts the earlier node back byte for byte (absentBefore) and removes the edges.
  applyFactNote({ aboutConceptId, newConcept, label, text, displayFact, scope = null, provenance, expectedGraphHash, conflict = null } = {}) {
    this.#open();
    if (newConcept !== undefined) {
      if (aboutConceptId !== undefined) fail('INVALID_ONTOLOGY_CHANGE', 'give aboutConceptId or newConcept, not both');
      if (!plain(newConcept) || typeof newConcept.label !== 'string' || !newConcept.label.trim() || newConcept.label !== newConcept.label.trim() || newConcept.label.length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(newConcept.label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
      if (typeof newConcept.body !== 'string' || !newConcept.body.trim() || newConcept.body.length > MAX_BODY_CHARS || newConcept.body.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a short text');
    } else textId(aboutConceptId, 'aboutConceptId');
    if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.length > 120 || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', 'A fact needs a one-line label');
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_BODY_CHARS || text.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A fact needs a text of 1..' + MAX_BODY_CHARS + ' characters');
    let cleanDisplayFact = null;
    if (displayFact !== undefined) {
      if (typeof displayFact !== 'string' || !displayFact.trim() || displayFact.trim().length > MAX_DISPLAY_FACT_CHARS || DISPLAY_FACT_CTRL_RE.test(displayFact)) fail('INVALID_ONTOLOGY_CHANGE', 'displayFact must be one line of 1..' + MAX_DISPLAY_FACT_CHARS + ' characters');
      cleanDisplayFact = displayFact.trim();
    }
    if (scope !== null) {
      if (!plain(scope)) fail('INVALID_ONTOLOGY_CHANGE', 'scope must be an object');
      textId(scope.agentProfileId, 'scope.agentProfileId');
      if (scope.agentLabel !== null && scope.agentLabel !== undefined && (typeof scope.agentLabel !== 'string' || scope.agentLabel.length > 80 || /[\r\n\0]/.test(scope.agentLabel))) fail('INVALID_ONTOLOGY_CHANGE', 'The Agent name must be one short line');
    }
    if (!plain(provenance) || typeof provenance.confirmationId !== 'string' || !provenance.confirmationId) fail('INVALID_ONTOLOGY_CHANGE', 'A confirmation id is required as provenance');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', 'Change refused: ' + check.issues.join('; '), 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const taken = new Set(graph.nodes.map(node => node.id));
      let target, createdThing = null;
      if (newConcept !== undefined) {
        const thingId = conceptSlug(newConcept.label, taken); taken.add(thingId);
        const thingLine = newConcept.body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? newConcept.label;
        createdThing = { id: thingId, label: newConcept.label, type: 'concept_handle', layer: 'runtime', summary: thingLine.length > 160 ? thingLine.slice(0, 159) + '…' : thingLine, aliases: [], abbreviations: {},
          path: 'ontology/concepts/' + thingId + '.md', ontologyPath: 'concepts/' + thingId + '.md', relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null,
          continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: newConcept.body.trim(), ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
        target = createdThing; aboutConceptId = thingId;
      } else {
        target = graph.nodes.find(node => node.id === aboutConceptId);
        if (!target || target.snapshotId != null || target.timeSlice != null || target.type === 'fact' || target.type === 'agent_note') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
        if (target.scope != null && !(scope && target.scope.agentProfileId === scope.agentProfileId)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
      }
      forbidFactWrite(graph, scope?.agentProfileId, aboutConceptId, [text, cleanDisplayFact], taken);
      const id = conceptSlug('fact-' + label, taken);
      const firstLine = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? label;
      const record = { id, label, type: 'fact', layer: target.layer ?? 'virtual', summary: firstLine.length > 160 ? firstLine.slice(0, 159) + '…' : firstLine,
        aliases: [], abbreviations: {}, path: 'ontology/facts/' + id + '.md', ontologyPath: 'facts/' + id + '.md', relations: {}, relationEdges: [], viewCells: [],
        subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
        body: '# ' + label + '\n\n' + text.trim(), about: aboutConceptId, value: text.trim(),
        ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
      const edge = { id: id + ':about:' + aboutConceptId, source: id, target: aboutConceptId, relation: 'about', declaredBy: null, kind: 'fact' };
      const entry = {
        changeId: 'chg-' + sha256(provenance.confirmationId + '\0' + aboutConceptId + '\0' + Date.now() + '\0' + Math.random()).slice(0, 16),
        at: new Date().toISOString(), kind: 'fact_note', subjectId: null, snapshotId: null, aboutConceptId,
        provenance: JSON.parse(jsonText(scope ? { ...provenance, scope: 'agent', agentProfileId: scope.agentProfileId } : provenance)), changes: [],
        added: [...(createdThing ? [{ collection: 'nodes', key: createdThing.id, record: createdThing }] : []), { collection: 'nodes', key: id, record }, { collection: 'edges', key: edge.id, record: edge }],
      };
      if (conflict !== null) {
        if (!plain(conflict) || (conflict.mode !== 'replace' && conflict.mode !== 'conflict') || newConcept !== undefined || !Array.isArray(conflict.priors) || conflict.priors.length < 1 || conflict.priors.length > 3) fail('INVALID_ONTOLOGY_CHANGE', 'conflict needs a mode and 1..3 earlier facts of an existing thing');
        const relation = conflict.mode === 'replace' ? 'supersedes' : 'contradicts';
        for (const prior of conflict.priors) {
          textId(prior?.id, 'conflict.priors.id');
          const old = graph.nodes.find(node => node.id === prior.id);
          if (!old || old.type !== 'fact' || old.about !== aboutConceptId || old.supersededBy) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown earlier fact', 404);
          if ((old.scope?.agentProfileId ?? null) !== (scope?.agentProfileId ?? null)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown earlier fact', 404);
          const link = { id: id + ':' + relation + ':' + old.id, source: id, target: old.id, relation, declaredBy: null, kind: relation, at: entry.at,
            newSource: { changeId: entry.changeId }, oldSource: plain(prior.source) ? JSON.parse(jsonText(prior.source)) : null };
          entry.added.push({ collection: 'edges', key: link.id, record: link });
          if (conflict.mode === 'replace') entry.changes.push({ collection: 'nodes', key: old.id, before: {}, after: { supersededBy: id, supersededAt: entry.at }, absentBefore: ['supersededBy', 'supersededAt'] });
        }
      }
      this.#writeChanges(graph, entry.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: 'fact_note', aboutConceptId, changed: createdThing ? 3 : 2, nodeId: id, ...(createdThing ? { thingId: createdThing.id } : {}) };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round m (L182, flag EGDESK_MEMBRAIN_MULTI_THING): one message states facts about several things. things: [{ aboutConceptId } | { newConcept: { label, body } }, each with label and text], at most 6, written in
  // ONE transaction and ONE change record whose `added` lists every new concept, fact node and about edge, so revertChange() removes them all at once. A thing may be attached by id (an existing concept) or
  // created; two entries naming the same concept are refused. Scope and checks are those of applyFactNote.
  applyFactNotes({ things, scope = null, provenance, expectedGraphHash } = {}) {
    this.#open();
    if (!Array.isArray(things) || things.length < 1 || things.length > 6) fail('INVALID_ONTOLOGY_CHANGE', 'A multi-thing fact needs 1..6 things');
    for (const item of things) {
      if (!plain(item)) fail('INVALID_ONTOLOGY_CHANGE', 'Each thing must be an object');
      if (item.newConcept !== undefined) {
        const concept = item.newConcept;
        if (item.aboutConceptId !== undefined) fail('INVALID_ONTOLOGY_CHANGE', 'give aboutConceptId or newConcept, not both');
        if (!plain(concept) || typeof concept.label !== 'string' || !concept.label.trim() || concept.label !== concept.label.trim() || concept.label.length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(concept.label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
        if (typeof concept.body !== 'string' || !concept.body.trim() || concept.body.length > MAX_BODY_CHARS || concept.body.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a short text');
      } else textId(item.aboutConceptId, 'aboutConceptId');
      if (typeof item.label !== 'string' || !item.label.trim() || item.label !== item.label.trim() || item.label.length > 120 || /[\r\n\0]/.test(item.label)) fail('INVALID_ONTOLOGY_CHANGE', 'A fact needs a one-line label');
      if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > MAX_BODY_CHARS || item.text.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A fact needs a text of 1..' + MAX_BODY_CHARS + ' characters');
      if (item.displayFact !== undefined && (typeof item.displayFact !== 'string' || !item.displayFact.trim() || item.displayFact.trim().length > MAX_DISPLAY_FACT_CHARS || DISPLAY_FACT_CTRL_RE.test(item.displayFact))) fail('INVALID_ONTOLOGY_CHANGE', 'displayFact must be one line of 1..' + MAX_DISPLAY_FACT_CHARS + ' characters');
    }
    if (scope !== null) {
      if (!plain(scope)) fail('INVALID_ONTOLOGY_CHANGE', 'scope must be an object');
      textId(scope.agentProfileId, 'scope.agentProfileId');
      if (scope.agentLabel !== null && scope.agentLabel !== undefined && (typeof scope.agentLabel !== 'string' || scope.agentLabel.length > 80 || /[\r\n\0]/.test(scope.agentLabel))) fail('INVALID_ONTOLOGY_CHANGE', 'The Agent name must be one short line');
    }
    if (!plain(provenance) || typeof provenance.confirmationId !== 'string' || !provenance.confirmationId) fail('INVALID_ONTOLOGY_CHANGE', 'A confirmation id is required as provenance');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', 'Change refused: ' + check.issues.join('; '), 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const taken = new Set(graph.nodes.map(node => node.id));
      const added = [], aboutIds = [], seen = new Set();
      let createdCount = 0;
      for (const item of things) {
        let target, aboutConceptId;
        if (item.newConcept !== undefined) {
          const concept = item.newConcept;
          const thingId = conceptSlug(concept.label, taken); taken.add(thingId);
          const thingLine = concept.body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? concept.label;
          target = { id: thingId, label: concept.label, type: 'concept_handle', layer: 'runtime', summary: thingLine.length > 160 ? thingLine.slice(0, 159) + '…' : thingLine, aliases: [], abbreviations: {},
            path: 'ontology/concepts/' + thingId + '.md', ontologyPath: 'concepts/' + thingId + '.md', relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null,
            continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: concept.body.trim(), ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
          aboutConceptId = thingId;
          added.push({ collection: 'nodes', key: thingId, record: target }); createdCount += 1;
        } else {
          aboutConceptId = item.aboutConceptId;
          target = graph.nodes.find(node => node.id === aboutConceptId);
          if (!target || target.snapshotId != null || target.timeSlice != null || target.type === 'fact' || target.type === 'agent_note') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
          if (target.scope != null && !(scope && target.scope.agentProfileId === scope.agentProfileId)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
          if (seen.has(aboutConceptId)) fail('INVALID_ONTOLOGY_CHANGE', 'Two facts name the same thing; give one fact per thing');
        }
        seen.add(aboutConceptId); aboutIds.push(aboutConceptId);
        forbidFactWrite(graph, scope?.agentProfileId, aboutConceptId, [item.text, item.displayFact], taken);
        const id = conceptSlug('fact-' + item.label, taken); taken.add(id);
        const text = item.text.trim();
        const firstLine = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? item.label;
        const record = { id, label: item.label, type: 'fact', layer: target.layer ?? 'virtual', summary: firstLine.length > 160 ? firstLine.slice(0, 159) + '…' : firstLine,
          aliases: [], abbreviations: {}, path: 'ontology/facts/' + id + '.md', ontologyPath: 'facts/' + id + '.md', relations: {}, relationEdges: [], viewCells: [],
          subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
          body: '# ' + item.label + '\n\n' + text, about: aboutConceptId, value: text,
          ...(item.displayFact !== undefined ? { displayFact: item.displayFact.trim() } : {}),
          ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
        const edge = { id: id + ':about:' + aboutConceptId, source: id, target: aboutConceptId, relation: 'about', declaredBy: null, kind: 'fact' };
        added.push({ collection: 'nodes', key: id, record }, { collection: 'edges', key: edge.id, record: edge });
      }
      const entry = {
        changeId: 'chg-' + sha256(provenance.confirmationId + '\0' + aboutIds.join(',') + '\0' + Date.now() + '\0' + Math.random()).slice(0, 16),
        at: new Date().toISOString(), kind: 'fact_note', subjectId: null, snapshotId: null, aboutConceptId: aboutIds[0],
        provenance: JSON.parse(jsonText(scope ? { ...provenance, scope: 'agent', agentProfileId: scope.agentProfileId } : provenance)), changes: [], added,
      };
      this.#writeChanges(graph, [], 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: 'fact_note', aboutConceptId: aboutIds[0], aboutConceptIds: aboutIds, changed: added.length, nodeId: null, createdCount };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round l (L101, flag EGDESK_MEMBRAIN_CREATE; the MemBrain job is the only caller): a conversation creates what the ontology does not have yet, in one transaction.
  // mode 'present': a subject's present snapshot (status observed); if the subject already has one, it goes to past (superseded, text kept) and the new one continues from it,
  //   carrying the old composition over (inherit) with the new components added. mode 'plan': a future snapshot (status planned) that continues from the subject's present.
  // subject: { existingId } or { newConcept: { label, body } } (the new subject's concept node, also its subjectId slug).
  // components: [{ key, parentKey|null, relation, kind: 'hardware'|'software', conceptId } or { ..., newConcept: { label, body } }]. Everything added is recorded in the change's added list.
  // Round l (L114): links: [{ fromKey|null (null = the subject itself), toKey, relation: 'implemented_by'|'refers_to' }] become reference edges between the snapshot's occurrences (the
  //   same kinds the seed snapshots declare); a link follows containment (toKey's parent is fromKey). A present created over an old present carries the old present's reference edges over,
  //   and a snapshot that continues from a present declares continues_as (old root → new root). A new present also moves the subject's open plans' continues_from from the old present
  //   (now past) to itself; the move is a recorded change, so revertChange() puts it back.
  // Round l (L117): mode 'past' writes a past snapshot (time_slice past, status superseded, like a replaced present) with only the components given (nothing is carried over). If the subject has
  //   a present that continues from nothing, that present's continues_from now points at the new past (a recorded change); if the present already continues from another past the order cannot be
  //   decided, so the new past continues nowhere and the entry's pastContinuation says why. A subject with no snapshot yet is created with only the past.
  applySnapshotCreate({ mode, subject, components = [], links = [], body, provenance, expectedGraphHash, plannedTime, pastTime, drop } = {}) {
    this.#open();
    // Round l 6th pass (L141, flag EGDESK_MEMBRAIN_REPLACE): drop { refId } leaves that occurrence of the old present, and everything below it, out of the composition a new present carries over
    // (its reference edges go with them). Only a present over an existing present has something to drop; the old present itself keeps every part.
    if (drop !== undefined && (mode !== 'present' || !plain(drop) || typeof drop.refId !== 'string' || !drop.refId)) fail('INVALID_ONTOLOGY_CHANGE', 'drop must be { refId } of a present over an existing present');
    // Round l (L112): a plan snapshot may carry plannedTime { expression, basis, unit, start, end } inside its own record (no new column, user_version unchanged).
    if (plannedTime !== undefined && (mode !== 'plan' || !validTimeRecord(plannedTime))) fail('INVALID_ONTOLOGY_CHANGE', 'plannedTime must be a plan\'s { expression, basis, unit, start, end }');
    // Round l (L117, flag EGDESK_MEMBRAIN_PAST): a past snapshot may carry pastTime of the same shape.
    if (pastTime !== undefined && (mode !== 'past' || !validTimeRecord(pastTime))) fail('INVALID_ONTOLOGY_CHANGE', 'pastTime must be a past state\'s { expression, basis, unit, start, end }');
    if (!['present', 'plan', 'past'].includes(mode)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown create mode');
    if (!plain(provenance) || typeof provenance.confirmationId !== 'string' || !provenance.confirmationId) fail('INVALID_ONTOLOGY_CHANGE', 'A confirmation id is required as provenance');
    if (typeof body !== 'string' || !body.trim() || body.length > MAX_BODY_CHARS || body.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A snapshot text of 1..' + MAX_BODY_CHARS + ' characters is required');
    if (!plain(subject) || (subject.existingId === undefined) === (subject.newConcept === undefined)) fail('INVALID_ONTOLOGY_CHANGE', 'subject needs exactly one of existingId or newConcept');
    const checkNew = (item, what) => {
      const { label, body: text } = item ?? {};
      if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', what + ' needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
      if (typeof text !== 'string' || !text.trim() || text.length > MAX_BODY_CHARS || text.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', what + ' needs a short text');
    };
    if (subject.newConcept !== undefined) checkNew(subject.newConcept, 'A new subject'); else textId(subject.existingId, 'subject.existingId');
    if (!Array.isArray(components) || components.length > 24) fail('INVALID_ONTOLOGY_CHANGE', 'components must be a list of at most 24');
    if (!Array.isArray(links) || links.length > 48) fail('INVALID_ONTOLOGY_CHANGE', 'links must be a list of at most 48');
    const keys = new Set();
    for (const component of components) {
      if (!plain(component)) fail('INVALID_ONTOLOGY_CHANGE', 'component must be an object');
      textId(component.key, 'component.key');
      if (keys.has(component.key)) fail('INVALID_ONTOLOGY_CHANGE', 'Duplicate component key');
      if (component.parentKey != null && !keys.has(component.parentKey)) fail('INVALID_ONTOLOGY_CHANGE', 'A component\'s parent must come before it');
      keys.add(component.key);
      if (!['contains', 'runs_on', 'runs', 'composed_of', 'instance_of'].includes(component.relation)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown component relation');
      if (!['hardware', 'software'].includes(component.kind)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown component kind');
      if ((component.conceptId === undefined) === (component.newConcept === undefined)) fail('INVALID_ONTOLOGY_CHANGE', 'component needs exactly one of conceptId or newConcept');
      if (component.conceptId !== undefined) textId(component.conceptId, 'component.conceptId'); else checkNew(component.newConcept, 'A new component');
    }
    const linkSeen = new Set();
    for (const link of links) {
      if (!plain(link) || (link.fromKey !== null && !keys.has(link.fromKey)) || !keys.has(link.toKey) || link.fromKey === link.toKey) fail('INVALID_ONTOLOGY_CHANGE', 'A link needs known component keys');
      if (!['implemented_by', 'refers_to'].includes(link.relation)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown link relation');
      const parentKey = components.find(item => item.key === link.toKey).parentKey ?? null;
      if (parentKey !== link.fromKey) fail('INVALID_ONTOLOGY_CHANGE', 'A link must follow containment');
      const marker = JSON.stringify([link.fromKey, link.relation, link.toKey]);
      if (linkSeen.has(marker)) fail('INVALID_ONTOLOGY_CHANGE', 'Duplicate link');
      linkSeen.add(marker);
    }
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', 'Change refused: ' + check.issues.join('; '), 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const takenNodes = new Set(graph.nodes.map(node => node.id));
      const takenSubjects = new Set(graph.snapshots.map(item => item.subjectId));
      const takenSnapshots = new Set(graph.snapshots.map(item => item.snapshotId));
      const takenRefs = new Set(graph.occurrences.map(item => item.refId));
      const uniqueIn = (taken, base) => { let id = base; for (let index = 2; taken.has(id); index++) id = base + '-' + index; taken.add(id); return id; };
      const clip = text => { const first = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? text.trim(); return first.length > 160 ? first.slice(0, 159) + '…' : first; };
      const conceptRecord = (id, label, type, layer, text) => ({ id, label, type, layer, summary: clip(text), aliases: [], abbreviations: {}, path: 'ontology/concepts/' + id + '.md', ontologyPath: 'concepts/' + id + '.md',
        relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: text });
      const added = [], patches = [];
      let subjectId, subjectLabel, rootConceptId, previous = null, oldRoot = null;
      if (subject.newConcept !== undefined) {
        subjectLabel = subject.newConcept.label;
        subjectId = conceptSlug(subjectLabel, new Set([...takenNodes, ...takenSubjects]));
        takenNodes.add(subjectId); rootConceptId = subjectId;
        added.push({ collection: 'nodes', key: subjectId, record: conceptRecord(subjectId, subjectLabel, 'concept_handle', 'runtime', subject.newConcept.body) });
      } else {
        subjectId = subject.existingId;
        const own = graph.snapshots.filter(item => item.subjectId === subjectId);
        if (!own.length) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown subject', 404);
        const presents = own.filter(item => item.timeSlice === 'present');
        if (presents.length > 1 || (presents[0] && presents[0].status !== 'observed')) fail('ONTOLOGY_CHANGE_REFUSED', 'The subject needs at most one observed present snapshot', 409);
        previous = presents[0] ?? null;
        if (mode === 'plan' && own.some(item => item.timeSlice === 'future' && item.status === 'planned')) fail('ONTOLOGY_CHANGE_REFUSED', 'The subject already has an open plan', 409);
        oldRoot = graph.occurrences.find(item => item.snapshotId === (previous ?? own.at(-1)).snapshotId && item.parentRef == null);
        if (!oldRoot || !graph.nodes.some(node => node.id === oldRoot.conceptId)) fail('ONTOLOGY_CHANGE_REFUSED', 'The subject has no root concept', 409);
        rootConceptId = oldRoot.conceptId; subjectLabel = oldRoot.label ?? graph.nodes.find(node => node.id === rootConceptId).label;
      }
      const slice = mode === 'present' ? 'present' : mode === 'past' ? 'past' : 'future';
      const status = mode === 'present' ? 'observed' : mode === 'past' ? 'superseded' : 'planned';
      const sliceWord = SLICE_WORD[slice];
      const label = subjectLabel + ' · ' + sliceWord;
      const snapshotId = uniqueIn(takenSnapshots, subjectId + '@' + slice);
      const docId = uniqueIn(takenNodes, 'snapshot.' + subjectId.replace(/[^\p{L}\p{N}]+/gu, '_') + '.' + slice);
      const rootRef = uniqueIn(takenRefs, slice + '.' + subjectId);
      const follows = mode === 'past' ? null : previous; // a past snapshot continues from nothing; the present is the one that continues from it
      const continuesFrom = follows?.snapshotId ?? null;
      const occurrences = [];
      const order = () => (occurrences.length + 1) * 10;
      const occurrenceOf = (refId, conceptId, parentRef, relation, layer, text) => { const item = { refId, conceptId, parentRef, relation, layer, label: text, order: order() }; occurrences.push(item); return item; };
      occurrenceOf(rootRef, rootConceptId, null, 'contains', 'virtual', subjectLabel);
      const map = new Map(); // old ref → new ref (a present over an old present)
      const dropped = new Set();
      if (drop !== undefined) {
        const below = graph.occurrences.filter(item => previous && item.snapshotId === previous.snapshotId);
        if (!previous || !below.some(item => item.refId === drop.refId && item.parentRef != null)) fail('ONTOLOGY_CHANGE_REFUSED', 'The part to leave out is not in the subject\'s present', 409);
        dropped.add(drop.refId);
        for (let grew = true; grew;) { grew = false; for (const item of below) if (!dropped.has(item.refId) && dropped.has(item.parentRef)) { dropped.add(item.refId); grew = true; } }
      }
      if (mode === 'present' && previous) {
        // the present carries the old composition over; only what the person added is new
        for (const old of graph.occurrences.filter(item => item.snapshotId === previous.snapshotId && !dropped.has(item.refId))) {
          const suffix = old.parentRef == null ? '' : old.refId.startsWith(oldRoot.refId) ? old.refId.slice(oldRoot.refId.length) : '.' + conceptSlug(old.conceptId, new Set());
          if (old.parentRef == null) { map.set(old.refId, rootRef); continue; }
          const ref = uniqueIn(takenRefs, rootRef + suffix);
          map.set(old.refId, ref);
          occurrenceOf(ref, old.conceptId, map.get(old.parentRef), old.relation, old.layer, old.label);
        }
      }
      const byKey = new Map();
      for (const component of components) {
        let node;
        if (component.conceptId !== undefined) {
          node = graph.nodes.find(item => item.id === component.conceptId) ?? added.find(item => item.key === component.conceptId)?.record;
          if (!node || node.snapshotId != null || node.timeSlice != null) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown component concept', 409);
        } else {
          const hardware = component.kind === 'hardware';
          const id = conceptSlug(component.newConcept.label, takenNodes); takenNodes.add(id);
          node = conceptRecord(id, component.newConcept.label, hardware ? 'hardware_resource' : 'software_resource', hardware ? 'architecture' : 'runtime', component.newConcept.body);
          added.push({ collection: 'nodes', key: id, record: node });
        }
        const parentRef = component.parentKey == null ? rootRef : byKey.get(component.parentKey);
        const layer = node.type === 'hardware_resource' ? 'physical' : node.type === 'software_resource' ? 'virtual' : component.kind === 'hardware' ? 'physical' : 'virtual';
        const ref = uniqueIn(takenRefs, parentRef + '.' + conceptSlug(node.label || node.id, new Set()));
        byKey.set(component.key, ref);
        occurrenceOf(ref, node.id, parentRef, component.relation, layer, node.label || node.id);
      }
      // Round l (L114): reference edges of the new snapshot, declared by its document (same shape as the seed's)
      const referenceEdges = [];
      const edgeSeen = new Set();
      const addEdge = (sourceRef, relation, targetRef) => { const marker = JSON.stringify([sourceRef, relation, targetRef]); if (edgeSeen.has(marker)) return; edgeSeen.add(marker); referenceEdges.push({ sourceRef, relation, targetRef }); };
      if (mode === 'present' && previous) for (const edge of graph.referenceEdges) if (edge.declaredBy === previous.id && map.has(edge.sourceRef) && map.has(edge.targetRef)) addEdge(map.get(edge.sourceRef), edge.relation, map.get(edge.targetRef));
      for (const link of links) addEdge(link.fromKey === null ? rootRef : byKey.get(link.fromKey), link.relation, byKey.get(link.toKey));
      if (follows) addEdge(oldRoot.refId, 'continues_as', rootRef);
      const edgeRows = referenceEdges.map((edge, index) => ({ id: docId + ':reference:' + index + ':' + edge.sourceRef + ':' + edge.relation + ':' + edge.targetRef, ...edge, declaredBy: docId }));
      const docBody = retitle(body, '', label, true);
      // Main (real window 04:10): a subject that already had a snapshot of this slice (the old present now past keeps its file name) gets the snapshot id in the
      // file name, so the seed export never sees two documents on one path (EXPORT_DUPLICATE_PATH). A first snapshot of a slice keeps the plain name.
      const takenPaths = new Set(graph.nodes.map(node => node.ontologyPath).filter(Boolean));
      const plainPath = 'snapshots/' + subjectId + '.' + slice + '.md';
      const docPath = takenPaths.has(plainPath) ? 'snapshots/' + snapshotId.replace(/[^\p{L}\p{N}._-]+/gu, '-') + '.md' : plainPath;
      const docRecord = { ...conceptRecord(docId, label, 'composite_snapshot', 'runtime', docBody), path: 'ontology/' + docPath, ontologyPath: docPath,
        subjectId, snapshotId, timeSlice: slice, snapshotStatus: status, continuesFrom, rootRef, occurrences: occurrences.map(item => ({ ...item })), referenceEdges: referenceEdges.map(edge => ({ ...edge })) };
      docRecord.summary = clip(docBody);
      added.push({ collection: 'nodes', key: docId, record: docRecord });
      added.push({ collection: 'snapshots', key: snapshotId, record: { id: docId, subjectId, snapshotId, timeSlice: slice, status, continuesFrom, rootRef, sourcePath: docRecord.path, label,
        occurrences: occurrences.map(item => ({ ...item })), referenceEdges: referenceEdges.map(edge => ({ ...edge })), ...(plannedTime !== undefined ? { plannedTime: JSON.parse(jsonText(plannedTime)) } : {}), ...(pastTime !== undefined ? { pastTime: JSON.parse(jsonText(pastTime)) } : {}) } });
      for (const item of occurrences) added.push({ collection: 'occurrences', key: item.refId, record: { ...item, snapshotDocId: docId, snapshotId, subjectId, timeSlice: slice, status } });
      for (const edge of edgeRows) added.push({ collection: 'referenceEdges', key: edge.id, record: edge });
      if (previous && mode === 'present') {
        const doc = graph.nodes.find(node => node.id === previous.id);
        const pastLabel = relabel(previous.label, 'present', 'past');
        patches.push({ collection: 'snapshots', key: previous.snapshotId, fields: { timeSlice: 'past', status: 'superseded', ...(pastLabel !== previous.label ? { label: pastLabel } : {}) } });
        patches.push({ collection: 'nodes', key: previous.id, fields: { timeSlice: 'past', snapshotStatus: 'superseded', ...(pastLabel !== doc.label ? { label: pastLabel } : {}), ...(typeof doc.body === 'string' ? { body: retitle(doc.body, previous.label, pastLabel) } : {}) } });
        for (const occurrence of graph.occurrences) if (occurrence.snapshotId === previous.snapshotId) patches.push({ collection: 'occurrences', key: occurrence.refId, fields: { timeSlice: 'past', status: 'superseded' } });
        // Round l (L114): the subject's open plans continued from the old present, which is past now; they continue from the new present instead
        for (const plan of graph.snapshots) if (plan.subjectId === subjectId && plan.timeSlice === 'future' && plan.status === 'planned' && plan.continuesFrom === previous.snapshotId) {
          patches.push({ collection: 'snapshots', key: plan.snapshotId, fields: { continuesFrom: snapshotId } });
          patches.push({ collection: 'nodes', key: plan.id, fields: { continuesFrom: snapshotId } });
        }
      }
      let pastContinuation = null;
      if (mode === 'past') {
        if (!previous) pastContinuation = 'none_no_present';
        else if (previous.continuesFrom == null) {
          pastContinuation = 'linked';
          patches.push({ collection: 'snapshots', key: previous.snapshotId, fields: { continuesFrom: snapshotId } });
          patches.push({ collection: 'nodes', key: previous.id, fields: { continuesFrom: snapshotId } });
        } else pastContinuation = 'none_present_already_continues';
      }
      const changes = patches.map(patch => {
        const record = graph[patch.collection].find(item => item[Object.values(COLLECTIONS[patch.collection][1])[0]] === patch.key);
        const before = {}, after = {};
        for (const [field, value] of Object.entries(patch.fields)) {
          if (!(field in record)) invalid('Cannot change a field that does not exist: ' + patch.collection + '.' + field);
          if (record[field] === value) continue;
          before[field] = record[field]; after[field] = value;
        }
        return { collection: patch.collection, key: patch.key, before, after };
      }).filter(change => Object.keys(change.after).length);
      const entry = {
        changeId: 'chg-' + sha256(provenance.confirmationId + '\0' + snapshotId + '\0' + Date.now() + '\0' + Math.random()).slice(0, 16),
        at: new Date().toISOString(), kind: mode === 'present' ? 'create_present' : mode === 'past' ? 'create_past' : 'create_plan', subjectId, snapshotId,
        provenance: JSON.parse(jsonText(provenance)), changes, added, ...(pastContinuation ? { pastContinuation } : {}), ...(dropped.size ? { dropped: [...dropped] } : {}),
      };
      this.#writeChanges(graph, changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: entry.kind, subjectId, snapshotId, changed: changes.length + added.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round l (L122; development CLI scripts/egdesk-ontology-seed-import.mjs, no app caller): the live graph is made to match a graph read from the md seed folder,
  // in one transaction, as one change record of kind 'seed_import' (changes + added + removed; removed rows carry the index they had, so revertChange() puts them back in place).
  // seedGraph: the graph built from the md folder. expectedGraphHash is required (the hash the preview showed). Dangerous removals (rows a logged MemBrain/Agent change created or
  // touched, or DB rows left pointing at a removed node) are refused unless allowRemove is true. Returns { changed: 0 } and writes nothing when the graph already matches.
  applySeedImport({ seedGraph, provenance, expectedGraphHash, allowRemove = false } = {}) {
    this.#open();
    if (!plain(seedGraph) || !Array.isArray(seedGraph.nodes)) fail('INVALID_ONTOLOGY_CHANGE', 'A seed graph is required');
    if (typeof expectedGraphHash !== 'string' || !expectedGraphHash) fail('INVALID_ONTOLOGY_CHANGE', 'The graph hash of the preview is required');
    if (!plain(provenance) || typeof provenance.seedHash !== 'string' || !provenance.seedHash) fail('INVALID_ONTOLOGY_CHANGE', 'A seed folder hash is required as provenance');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.exec('PRAGMA defer_foreign_keys=ON');
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after the preview was made', 409);
      const plan = planSeedImport(graph, seedGraph);
      if (plan.unsupported.length) fail('ONTOLOGY_CHANGE_REFUSED', `The seed changes fields the stored rows do not have: ${plan.unsupported.slice(0, 5).join(', ')}`, 409);
      if (plan.dangers.length && !allowRemove) fail('ONTOLOGY_CHANGE_REFUSED', `Dangerous removal refused: ${plan.dangers.slice(0, 3).join('; ')}`, 409);
      if (!plan.changes.length && !plan.added.length && !plan.removed.length) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      const entry = {
        changeId: `chg-${sha256(`seed_import\0${provenance.seedHash}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: 'seed_import', subjectId: null, snapshotId: null,
        provenance: JSON.parse(jsonText({ source: 'seed_import', confirmedByPerson: true, ...provenance })),
        changes: plan.changes, ...(plan.added.length ? { added: plan.added } : {}), ...(plan.removed.length ? { removed: plan.removed } : {}),
      };
      this.#writeChanges(graph, plan.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: 'seed_import', changed: plan.changes.length + plan.added.length + plan.removed.length, counts: plan.counts };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Round y (O-14, P1-04): removes a remembered fact node (and its edges, plus an orphan concept created solely with that fact) in one transaction
  // and logs a P4-redacted 'forbid' entry (no original fact text/quote copied into the forbid entry). When the fact came from a single-fact
  // fact_note row, that creator row is also marked revertedAt so its original receipt updates.
  applyMemoryForbid({ factId, scope = null, provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(factId, 'factId');
    if (scope !== null) {
      if (!plain(scope)) fail('INVALID_ONTOLOGY_CHANGE', 'scope must be an object');
      textId(scope.agentProfileId, 'scope.agentProfileId');
    }
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const fact = graph.nodes.find(node => node.id === factId);
      if (!fact || fact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      if (scope ? fact.scope?.agentProfileId !== scope.agentProfileId : fact.scope != null) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const nowIso = new Date().toISOString();
      const salt = randomBytes(16).toString('hex');
      graph.prohibitions = [...(Array.isArray(graph.prohibitions) ? graph.prohibitions : []), { factId: fact.id, salt,
        hashes: [...new Set([fact.value, fact.displayFact].filter(v => typeof v === 'string').flatMap(v => factDigestsForValue(salt, fact.scope?.agentProfileId, fact.about, v)))] }];
      const removedNodes = new Set([fact.id]);
      const removedEdgeIds = new Set();
      const removed = [];
      const addRemovedEdge = edge => {
        if (!edge || removedEdgeIds.has(edge.id)) return;
        removedEdgeIds.add(edge.id);
        removed.push({ collection: 'edges', key: edge.id });
      };
      for (const edge of graph.edges) {
        if (edge.source === fact.id || edge.target === fact.id || edge.declaredBy === fact.id) addRemovedEdge(edge);
      }
      const restoredChanges = [];
      for (const node of graph.nodes) {
        if (node.id !== fact.id && node.supersededBy === fact.id) {
          restoredChanges.push({ collection: 'nodes', key: node.id, before: { supersededBy: node.supersededBy, supersededAt: node.supersededAt ?? null }, after: { supersededBy: null, supersededAt: null } });
        }
      }
      const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : [];
      const creatorRow = log.find(row => !row?.revertedAt && ['fact_note', 'person_record'].includes(row?.kind) && Array.isArray(row.added) && row.added.some(item => item?.collection === 'nodes' && item.key === fact.id)) ?? null;
      const aboutId = typeof fact.about === 'string' && fact.about ? fact.about : null;
      let removedConceptId = null;
      if (aboutId && creatorRow && creatorRow.added.some(item => item?.collection === 'nodes' && item.key === aboutId)) {
        const aboutUsedElsewhere = graph.nodes.some(node => node.id !== fact.id && node.id !== aboutId && (node.about === aboutId || node.subjectId === aboutId))
          || graph.snapshots.some(snap => snap.id === aboutId || snap.subjectId === aboutId)
          || graph.occurrences.some(occ => occ.conceptId === aboutId)
          || graph.edges.some(edge => !removedEdgeIds.has(edge.id) && !(edge.kind === 'observation' && edge.relation === 'discussed_at') && (edge.source === aboutId || edge.target === aboutId || edge.declaredBy === aboutId));
        if (!aboutUsedElsewhere) {
          removedConceptId = aboutId;
          removedNodes.add(aboutId);
          for (const edge of graph.edges) {
            if (edge.source === aboutId || edge.target === aboutId || edge.declaredBy === aboutId) addRemovedEdge(edge);
          }
        }
      }
      if (aboutId && !removedNodes.has(aboutId)) {
        const aboutNode = graph.nodes.find(node => node.id === aboutId);
        const secretNeedles = [fact.value, fact.displayFact, fact.summary].filter(v => typeof v === 'string' && v.trim().length >= 3).map(v => v.trim());
        if (aboutNode && secretNeedles.length) {
          const before = {};
          const after = {};
          if (typeof aboutNode.body === 'string' && secretNeedles.some(needle => aboutNode.body.includes(needle))) {
            before.body = aboutNode.body;
            after.body = `# ${aboutNode.label || aboutNode.id}`;
          }
          if (typeof aboutNode.summary === 'string' && secretNeedles.some(needle => aboutNode.summary.includes(needle))) {
            before.summary = aboutNode.summary;
            after.summary = aboutNode.label || aboutNode.id;
          }
          if (Object.keys(after).length) {
            restoredChanges.push({ collection: 'nodes', key: aboutNode.id, before, after });
          }
        }
      }
      for (const nodeId of removedNodes) removed.push({ collection: 'nodes', key: nodeId });
      if (creatorRow) {
        const factKeys = creatorRow.added.filter(item => item?.collection === 'nodes' && item.record?.type === 'fact').map(item => item.key);
        if (factKeys.length === 1 && factKeys[0] === fact.id) {
          creatorRow.revertedAt = nowIso;
          creatorRow.revertedBy = { source: 'membrain-forbid', revertedAt: nowIso };
        }
      }
      // History is an independent copy of the original text. Keep only identifiers on a linked row;
      // previous quotes, snippets, values and before/after payloads must not survive the transaction.
      const removedKeys = new Set(removed.map(item => item.key));
      const linked = obj => obj && [obj.key, obj.id, obj.factId, obj.nodeId, obj.targetId, obj.source, obj.target, obj.about, obj.supersededBy].some(id => removedKeys.has(id));
      for (const row of log) {
        const items = [...(row.added ?? []), ...(row.removed ?? []), ...(row.changes ?? [])];
        if (!linked(row) && !items.some(item => [item, item.record, item.before, item.after].some(linked))) continue;
        row.redacted = true;
        delete row.about;
        delete row.summary;
        delete row.body;
        delete row.text;
        delete row.note;
        const p = row.provenance ?? {};
        row.provenance = Object.fromEntries(['scope', 'agentProfileId', 'auto', 'confirmationId', 'turn'].filter(key => p[key] !== undefined).map(key => [key, p[key]]));
        for (const list of ['added', 'removed']) if (row[list]) row[list] = row[list].map(({ collection, key }) => ({ collection, key }));
        if (row.changes) row.changes = row.changes.map(({ collection, key }) => ({ collection, key, before: {}, after: {} }));
      }
      const entry = {
        changeId: `chg-${sha256(`forbid\0${fact.id}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'forbid',
        subjectId: null,
        snapshotId: null,
        aboutConceptId: aboutId,
        targetId: fact.id,
        prohibited: true,
        provenance: { source: 'membrain-forbid', prohibited: true, ...(plain(provenance.turn) ? { turn: Object.fromEntries(['conversationId', 'runId', 'answerId'].filter(k => typeof provenance.turn[k] === 'string').map(k => [k, provenance.turn[k]])) } : {}) },
        // Keep restored prior facts out of forbid entry.changes so W7 collectProhibitedRecords only collects the forbidden targetId.
        changes: [],
        removed,
      };
      this.#writeChanges(graph, restoredChanges, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, kind: 'forbid', targetId: fact.id, aboutConceptId: aboutId, ...(removedConceptId ? { removedConceptId } : {}), ...(creatorRow?.revertedAt === nowIso ? { revertedChangeId: creatorRow.changeId } : {}), changed: restoredChanges.length + removed.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  resolveFactConflict({ keepFactId, supersedeFactIds = null, provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(keepFactId, 'keepFactId');
    if (supersedeFactIds !== null && (!Array.isArray(supersedeFactIds) || supersedeFactIds.length > 20)) {
      fail('INVALID_ONTOLOGY_CHANGE', 'supersedeFactIds must be an array of at most 20 ids');
    }
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
      const keepFact = nodesById.get(keepFactId);
      if (!keepFact || keepFact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const peerSet = new Set();
      if (Array.isArray(supersedeFactIds)) {
        for (const pid of supersedeFactIds) {
          textId(pid, 'supersedeFactIds[]');
          if (pid === keepFactId) fail('INVALID_ONTOLOGY_CHANGE', 'Cannot supersede a fact with itself');
          const peer = nodesById.get(pid);
          if (!peer || peer.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown conflicting fact', 404);
          peerSet.add(pid);
        }
      } else {
        const bfsQueue = [keepFactId];
        const bfsSeen = new Set([keepFactId]);
        while (bfsQueue.length) {
          const curId = bfsQueue.shift();
          for (const edge of graph.edges) {
            if (edge?.relation !== 'contradicts') continue;
            let otherId = null;
            if (edge.source === curId) otherId = edge.target;
            else if (edge.target === curId) otherId = edge.source;
            if (!otherId || bfsSeen.has(otherId)) continue;
            const otherNode = nodesById.get(otherId);
            if (!otherNode || otherNode.type !== 'fact') continue;
            bfsSeen.add(otherId);
            peerSet.add(otherId);
            bfsQueue.push(otherId);
          }
        }
        if (typeof keepFact.supersededBy === 'string' && keepFact.supersededBy && nodesById.get(keepFact.supersededBy)?.type === 'fact') {
          // Follow multi-hop supersededBy chain (cycle-safe) to locate the active head so restoring an older fact never creates a cycle.
          const visited = new Set([keepFactId]);
          let curId = keepFact.supersededBy;
          let headId = curId;
          while (curId && !visited.has(curId)) {
            visited.add(curId);
            const curNode = nodesById.get(curId);
            if (!curNode || curNode.type !== 'fact') break;
            headId = curId;
            curId = typeof curNode.supersededBy === 'string' && curNode.supersededBy ? curNode.supersededBy : null;
          }
          if (headId && headId !== keepFactId) peerSet.add(headId);
        }
        for (const node of graph.nodes) {
          if (node?.type === 'fact' && node.id !== keepFactId && node.supersededBy === keepFactId) {
            const hasReverseContradict = graph.edges.some(e => e?.relation === 'contradicts' && ((e.source === keepFactId && e.target === node.id) || (e.source === node.id && e.target === keepFactId)));
            if (hasReverseContradict) peerSet.add(node.id);
          }
        }
      }
      if (!peerSet.size) {
        this.#db.exec('COMMIT');
        return { status: 'noop', alreadyResolved: true, keepFactId, supersededIds: [], changed: 0 };
      }
      const peerIds = [...peerSet];
      const nowIso = new Date().toISOString();
      const removed = [];
      const removedEdgeIds = new Set();
      const directSupersederId = typeof keepFact.supersededBy === 'string' && keepFact.supersededBy ? keepFact.supersededBy : null;
      const conflictGroupSet = new Set([keepFactId, ...peerSet]);
      graph.edges.forEach((edge, index) => {
        if (!edge) return;
        const isContradict = edge.relation === 'contradicts' && conflictGroupSet.has(edge.source) && conflictGroupSet.has(edge.target);
        const isReverseSupersede = edge.relation === 'supersedes' && (peerSet.has(edge.source) || edge.source === directSupersederId) && edge.target === keepFactId;
        if (isContradict || isReverseSupersede) {
          removedEdgeIds.add(edge.id);
          removed.push({ collection: 'edges', key: edge.id, record: structuredClone(edge), index });
        }
      });
      removed.reverse();
      const patchNode = (node, updates) => {
        const before = {};
        const after = {};
        const absentBefore = [];
        for (const [field, nextVal] of Object.entries(updates)) {
          const had = Object.prototype.hasOwnProperty.call(node, field);
          if (had && JSON.stringify(node[field]) === JSON.stringify(nextVal)) continue;
          if (had) before[field] = structuredClone(node[field]);
          else absentBefore.push(field);
          after[field] = nextVal;
        }
        if (!Object.keys(after).length) return null;
        return { collection: 'nodes', key: node.id, before, after, ...(absentBefore.length ? { absentBefore } : {}) };
      };
      const changes = [];
      const keepUpdates = { humanDecision: true, decisionOwner: 'person' };
      if (directSupersederId && (peerSet.has(directSupersederId) || nodesById.get(directSupersederId)?.type === 'fact')) {
        keepUpdates.supersededBy = null;
        keepUpdates.supersededAt = null;
      }
      const keepPatch = patchNode(keepFact, keepUpdates);
      if (keepPatch) changes.push(keepPatch);
      const existingEdgeIds = new Set(graph.edges.filter(e => e && !removedEdgeIds.has(e.id)).map(e => e.id));
      const added = [];
      for (const pid of peerIds) {
        const peer = nodesById.get(pid);
        const peerPatch = patchNode(peer, { supersededBy: keepFactId, supersededAt: nowIso });
        if (peerPatch) changes.push(peerPatch);
        const alreadySupersedes = graph.edges.some(e => e && !removedEdgeIds.has(e.id) && e.relation === 'supersedes' && e.source === keepFactId && e.target === pid);
        if (!alreadySupersedes) {
          let edgeId = `${keepFactId}:supersedes:${pid}`;
          let suffix = 2;
          while (existingEdgeIds.has(edgeId)) edgeId = `${keepFactId}:supersedes:${pid}:${suffix++}`;
          existingEdgeIds.add(edgeId);
          added.push({
            collection: 'edges',
            key: edgeId,
            record: { id: edgeId, source: keepFactId, target: pid, relation: 'supersedes', declaredBy: null, kind: 'supersedes', at: nowIso, resolvedBy: 'person' },
          });
        }
      }
      const entry = {
        changeId: `chg-${sha256(`conflict_resolve\0${keepFactId}\0${peerIds.join(',')}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'conflict_resolve',
        subjectId: keepFact.subjectId ?? null,
        snapshotId: keepFact.snapshotId ?? null,
        aboutConceptId: keepFact.about ?? null,
        provenance: JSON.parse(jsonText({ source: 'ontology-conflict-resolve', humanDecision: true, decisionOwner: 'person', ...provenance })),
        changes,
        added,
        removed,
      };
      this.#writeChanges(graph, entry.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { status: 'resolved', changeId: entry.changeId, kind: 'conflict_resolve', keepFactId, supersededIds: peerIds, removedEdges: removed.length, changed: changes.length + added.length + removed.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Phase 8: direct person-verified memory capture from Ontology UI (transactional, 100% lossless-reversible via revertChange).
  recordPersonFact({ subjectId = null, subjectTitle = '', factText = '', category = '', timeSlice = 'present', note = '', provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    const cleanSubjectId = typeof subjectId === 'string' && subjectId.trim() ? subjectId.trim() : null;
    const cleanSubjectTitle = typeof subjectTitle === 'string' ? subjectTitle.trim() : '';
    if (!cleanSubjectId && !cleanSubjectTitle) fail('INVALID_ONTOLOGY_CHANGE', 'subjectId or subjectTitle is required');
    if (cleanSubjectTitle && (cleanSubjectTitle.length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(cleanSubjectTitle))) {
      fail('INVALID_ONTOLOGY_CHANGE', `subjectTitle must be one line of 1..${MAX_CONCEPT_LABEL} characters`);
    }
    const cleanFactText = typeof factText === 'string' ? factText.trim() : '';
    if (!cleanFactText || cleanFactText.length > MAX_BODY_CHARS || cleanFactText.includes('\0')) {
      fail('INVALID_ONTOLOGY_CHANGE', `factText must be 1..${MAX_BODY_CHARS} characters`);
    }
    const cleanCategoryRaw = typeof category === 'string' ? category.trim() : '';
    if (cleanCategoryRaw && (cleanCategoryRaw.length > 120 || /[\r\n\0]/.test(cleanCategoryRaw))) {
      fail('INVALID_ONTOLOGY_CHANGE', 'category must be one line of at most 120 characters');
    }
    const cleanSlice = ['past', 'present', 'future'].includes(timeSlice) ? timeSlice : 'present';
    const cleanNote = typeof note === 'string' ? note.trim() : '';
    if (cleanNote && (cleanNote.length > 500 || cleanNote.includes('\0'))) {
      fail('INVALID_ONTOLOGY_CHANGE', 'note must be at most 500 characters');
    }
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const taken = new Set(graph.nodes.map(node => node.id));
      const normKey = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
      const isReusableSubject = node => node && node.type !== 'fact' && node.type !== 'agent_note' && node.snapshotId == null && node.scope == null;
      let target = null;
      if (cleanSubjectId) {
        target = graph.nodes.find(node => node.id === cleanSubjectId && isReusableSubject(node)) || null;
        if (!target) {
          const snap = (graph.snapshots || []).find(s => s?.subjectId === cleanSubjectId);
          if (snap) {
            const rootOcc = (graph.occurrences || []).find(o => o?.refId === snap.rootRef);
            if (rootOcc) target = graph.nodes.find(node => node.id === rootOcc.conceptId && isReusableSubject(node)) || null;
          }
        }
      }
      if (!target && cleanSubjectTitle) {
        const want = normKey(cleanSubjectTitle);
        target = graph.nodes.find(node => isReusableSubject(node) && (
          normKey(node.label) === want
          || (Array.isArray(node.aliases) && node.aliases.some(a => normKey(a) === want))
        )) || null;
        if (!target) {
          const wantCompact = normalizeSubjectKey(cleanSubjectTitle);
          if (wantCompact) {
            target = graph.nodes.find(node => isReusableSubject(node) && (
              normalizeSubjectKey(node.label) === wantCompact
              || (Array.isArray(node.aliases) && node.aliases.some(a => normalizeSubjectKey(a) === wantCompact))
            )) || null;
          }
        }
      }
      let createdSubject = null;
      if (!target) {
        const titleForNew = cleanSubjectTitle || cleanSubjectId;
        const newSubjectId = conceptSlug(titleForNew, taken);
        taken.add(newSubjectId);
        createdSubject = {
          id: newSubjectId,
          label: titleForNew,
          type: 'world_subject',
          layer: 'virtual',
          summary: titleForNew.length > 160 ? titleForNew.slice(0, 159) + '…' : titleForNew,
          aliases: [],
          abbreviations: {},
          path: 'ontology/concepts/' + newSubjectId + '.md',
          ontologyPath: 'concepts/' + newSubjectId + '.md',
          relations: {},
          relationEdges: [],
          viewCells: [],
          subjectId: null,
          snapshotId: null,
          timeSlice: null,
          snapshotStatus: null,
          continuesFrom: null,
          rootRef: null,
          occurrences: [],
          referenceEdges: [],
          wikiLinks: [],
          body: '# ' + titleForNew,
        };
        target = createdSubject;
      }
      const resolvedSubjectId = target.id;
      const normFactText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const wantedFactKey = normFactText(cleanFactText);
      const existingDup = !createdSubject
        ? graph.nodes.find(node => (
          node
          && node.type === 'fact'
          && !node.supersededBy
          && !node.prohibited
          && !node.forbidden
          && node.scope == null
          && (node.about === resolvedSubjectId || node.subjectId === resolvedSubjectId)
          && normFactText(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary) === wantedFactKey
        ))
        : null;
      if (existingDup) {
        this.#db.exec('COMMIT');
        return {
          ok: false,
          status: 'duplicate',
          reason: 'duplicate_fact',
          existingFactId: existingDup.id,
          subjectId: resolvedSubjectId,
        };
      }
      forbidFactWrite(graph, null, resolvedSubjectId, [cleanFactText, cleanNote || null], taken);
      const factLabel = cleanCategoryRaw || target.label || cleanSubjectTitle || resolvedSubjectId;
      const factId = conceptSlug('fact-' + factLabel, taken);
      taken.add(factId);
      const firstLine = cleanFactText.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? factLabel;
      const factRecord = {
        id: factId,
        label: factLabel,
        type: 'fact',
        layer: target.layer ?? 'virtual',
        summary: firstLine.length > 160 ? firstLine.slice(0, 159) + '…' : firstLine,
        aliases: [],
        abbreviations: {},
        path: 'ontology/facts/' + factId + '.md',
        ontologyPath: 'facts/' + factId + '.md',
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: resolvedSubjectId,
        snapshotId: null,
        timeSlice: cleanSlice,
        snapshotStatus: null,
        continuesFrom: null,
        rootRef: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '# ' + factLabel + '\n\n' + cleanFactText + (cleanNote ? '\n\n' + cleanNote : ''),
        about: resolvedSubjectId,
        value: cleanFactText,
        humanDecision: true,
        decisionOwner: 'person',
        ...(cleanNote ? { note: cleanNote } : {}),
      };
      const aboutEdge = {
        id: factId + ':about:' + resolvedSubjectId,
        source: factId,
        target: resolvedSubjectId,
        relation: 'about',
        declaredBy: null,
        kind: 'fact',
      };
      const nowIso = new Date().toISOString();
      const added = [
        ...(createdSubject ? [{ collection: 'nodes', key: createdSubject.id, record: createdSubject }] : []),
        { collection: 'nodes', key: factId, record: factRecord },
        { collection: 'edges', key: aboutEdge.id, record: aboutEdge },
      ];
      const entry = {
        changeId: `chg-${sha256(`person_record\0${resolvedSubjectId}\0${factId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'person_record',
        subjectId: resolvedSubjectId,
        snapshotId: null,
        aboutConceptId: resolvedSubjectId,
        about: `${target.label}: ${factRecord.summary}`,
        provenance: JSON.parse(jsonText({ source: 'ontology-person-record', humanDecision: true, decisionOwner: 'person', confirmedByPerson: true, ...provenance })),
        changes: [],
        added,
        removed: [],
      };
      this.#writeChanges(graph, [], 'after', entry);
      this.#db.exec('COMMIT');
      return {
        status: 'recorded',
        changeId: entry.changeId,
        kind: 'person_record',
        subjectId: resolvedSubjectId,
        subjectTitle: target.label,
        factId,
        nodeId: factId,
        createdSubject: Boolean(createdSubject),
        changed: added.length,
      };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Phase 10: direct person-verified fact edit from Ontology UI (transactional, preserves history in supersededBy chain, 100% lossless-reversible via revertChange).
  editPersonFact({ factId, newFactText = '', timeSlice = undefined, note = '', provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(factId, 'factId');
    const cleanFactText = typeof newFactText === 'string' ? newFactText.trim() : '';
    if (!cleanFactText || cleanFactText.length > MAX_BODY_CHARS || cleanFactText.includes('\0')) {
      fail('INVALID_ONTOLOGY_CHANGE', `newFactText must be 1..${MAX_BODY_CHARS} characters`);
    }
    if (timeSlice !== undefined && timeSlice !== null && !['past', 'present', 'future'].includes(timeSlice)) {
      fail('INVALID_ONTOLOGY_CHANGE', 'timeSlice must be past, present, or future');
    }
    const cleanNote = typeof note === 'string' ? note.trim() : '';
    if (cleanNote && (cleanNote.length > 500 || cleanNote.includes('\0'))) {
      fail('INVALID_ONTOLOGY_CHANGE', 'note must be at most 500 characters');
    }
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const oldFact = graph.nodes.find(node => node && node.id === factId);
      if (!oldFact || oldFact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      if (oldFact.prohibited || oldFact.forbidden || oldFact.scope != null) {
        fail('ONTOLOGY_CHANGE_REFUSED', 'Fact cannot be edited', 409);
      }
      if (typeof oldFact.supersededBy === 'string' && oldFact.supersededBy) {
        fail('ONTOLOGY_CHANGE_REFUSED', 'Superseded fact cannot be edited directly', 409);
      }
      const resolvedSubjectId = (typeof oldFact.about === 'string' && oldFact.about)
        || (typeof oldFact.subjectId === 'string' && oldFact.subjectId)
        || null;
      const targetSubject = resolvedSubjectId ? (graph.nodes.find(node => node?.id === resolvedSubjectId) || null) : null;
      const oldSlice = ['past', 'present', 'future'].includes(oldFact.timeSlice) ? oldFact.timeSlice : 'present';
      const nextSlice = ['past', 'present', 'future'].includes(timeSlice) ? timeSlice : oldSlice;
      const normFactText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const oldValText = typeof oldFact.value === 'string' && oldFact.value.trim() ? oldFact.value : oldFact.summary;
      const wantedFactKey = normFactText(cleanFactText);
      if (normFactText(oldValText) === wantedFactKey && nextSlice === oldSlice) {
        this.#db.exec('COMMIT');
        return {
          ok: false,
          status: 'duplicate',
          reason: 'duplicate_fact',
          existingFactId: oldFact.id,
          subjectId: resolvedSubjectId,
        };
      }
      const existingDup = resolvedSubjectId
        ? graph.nodes.find(node => (
          node
          && node.id !== oldFact.id
          && node.type === 'fact'
          && !node.supersededBy
          && !node.prohibited
          && !node.forbidden
          && node.scope == null
          && (node.about === resolvedSubjectId || node.subjectId === resolvedSubjectId)
          && normFactText(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary) === wantedFactKey
        ))
        : null;
      if (existingDup) {
        this.#db.exec('COMMIT');
        return {
          ok: false,
          status: 'duplicate',
          reason: 'duplicate_fact',
          existingFactId: existingDup.id,
          subjectId: resolvedSubjectId,
        };
      }
      const taken = new Set(graph.nodes.map(node => node.id));
      forbidFactWrite(graph, null, resolvedSubjectId || oldFact.id, [cleanFactText, cleanNote || null], taken);
      const factLabel = (typeof oldFact.label === 'string' && oldFact.label.trim())
        || targetSubject?.label
        || resolvedSubjectId
        || 'fact';
      const newFactId = conceptSlug('fact-' + factLabel, taken);
      taken.add(newFactId);
      const firstLine = cleanFactText.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? factLabel;
      const nowIso = new Date().toISOString();
      const newFactRecord = {
        id: newFactId,
        label: factLabel,
        type: 'fact',
        layer: oldFact.layer ?? targetSubject?.layer ?? 'virtual',
        summary: firstLine.length > 160 ? firstLine.slice(0, 159) + '…' : firstLine,
        aliases: [],
        abbreviations: {},
        path: 'ontology/facts/' + newFactId + '.md',
        ontologyPath: 'facts/' + newFactId + '.md',
        relations: {},
        relationEdges: [],
        viewCells: [],
        subjectId: resolvedSubjectId,
        snapshotId: oldFact.snapshotId ?? null,
        timeSlice: nextSlice,
        snapshotStatus: null,
        continuesFrom: null,
        rootRef: null,
        occurrences: [],
        referenceEdges: [],
        wikiLinks: [],
        body: '# ' + factLabel + '\n\n' + cleanFactText + (cleanNote ? '\n\n' + cleanNote : ''),
        about: resolvedSubjectId,
        value: cleanFactText,
        humanDecision: true,
        decisionOwner: 'person',
        ...(typeof oldFact.attribute === 'string' && oldFact.attribute ? { attribute: oldFact.attribute } : {}),
        ...(cleanNote ? { note: cleanNote } : {}),
      };
      const existingEdgeIds = new Set(graph.edges.filter(Boolean).map(e => e.id));
      const uniqueEdgeId = (base) => {
        let id = base;
        let suffix = 2;
        while (existingEdgeIds.has(id)) id = `${base}:${suffix++}`;
        existingEdgeIds.add(id);
        return id;
      };
      const added = [{ collection: 'nodes', key: newFactId, record: newFactRecord }];
      if (resolvedSubjectId && targetSubject) {
        const aboutEdgeId = uniqueEdgeId(`${newFactId}:about:${resolvedSubjectId}`);
        added.push({
          collection: 'edges',
          key: aboutEdgeId,
          record: {
            id: aboutEdgeId,
            source: newFactId,
            target: resolvedSubjectId,
            relation: 'about',
            declaredBy: null,
            kind: 'fact',
          },
        });
      }
      const supersedesEdgeId = uniqueEdgeId(`${newFactId}:supersedes:${oldFact.id}`);
      added.push({
        collection: 'edges',
        key: supersedesEdgeId,
        record: {
          id: supersedesEdgeId,
          source: newFactId,
          target: oldFact.id,
          relation: 'supersedes',
          declaredBy: null,
          kind: 'supersedes',
          at: nowIso,
          resolvedBy: 'person',
        },
      });
      const patchNode = (node, updates) => {
        const before = {};
        const after = {};
        const absentBefore = [];
        for (const [field, nextVal] of Object.entries(updates)) {
          const had = Object.prototype.hasOwnProperty.call(node, field);
          if (had && JSON.stringify(node[field]) === JSON.stringify(nextVal)) continue;
          if (had) before[field] = structuredClone(node[field]);
          else absentBefore.push(field);
          after[field] = nextVal;
        }
        if (!Object.keys(after).length) return null;
        return { collection: 'nodes', key: node.id, before, after, ...(absentBefore.length ? { absentBefore } : {}) };
      };
      const changes = [];
      const oldPatch = patchNode(oldFact, { supersededBy: newFactId, supersededAt: nowIso });
      if (oldPatch) changes.push(oldPatch);
      const entry = {
        changeId: `chg-${sha256(`person_edit\0${oldFact.id}\0${newFactId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'person_edit',
        subjectId: resolvedSubjectId,
        snapshotId: oldFact.snapshotId ?? null,
        aboutConceptId: resolvedSubjectId,
        about: `${targetSubject?.label || factLabel}: ${newFactRecord.summary}`,
        provenance: JSON.parse(jsonText({ source: 'ontology-person-edit', humanDecision: true, decisionOwner: 'person', confirmedByPerson: true, ...provenance })),
        changes,
        added,
        removed: [],
      };
      this.#writeChanges(graph, entry.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return {
        status: 'edited',
        changeId: entry.changeId,
        kind: 'person_edit',
        subjectId: resolvedSubjectId,
        subjectTitle: targetSubject?.label || factLabel,
        previousFactId: oldFact.id,
        factId: newFactId,
        nodeId: newFactId,
        timeSlice: nextSlice,
        changed: changes.length + added.length,
      };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  repairLintFindings({ kinds = ['duplicate_relation', 'self_relation'], provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    const allowed = new Set(['duplicate_relation', 'self_relation']);
    const activeKinds = new Set((Array.isArray(kinds) ? kinds : []).filter(k => allowed.has(k)));
    if (!activeKinds.size) fail('INVALID_ONTOLOGY_CHANGE', 'At least one repairable lint kind is required');
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const removed = [];
      const changes = [];
      const repairedKinds = new Set();
      const seenEdge = new Set();
      graph.edges.forEach((edge, index) => {
        if (!edge) return;
        const isSelf = activeKinds.has('self_relation') && typeof edge.source === 'string' && edge.source === edge.target;
        const sig = JSON.stringify([edge.source, edge.relation, edge.target]);
        const isDup = activeKinds.has('duplicate_relation') && seenEdge.has(sig);
        if (isSelf || isDup) {
          removed.push({ collection: 'edges', key: edge.id, record: structuredClone(edge), index });
          repairedKinds.add(isSelf ? 'self_relation' : 'duplicate_relation');
        } else {
          seenEdge.add(sig);
        }
      });
      if (activeKinds.has('self_relation')) {
        graph.referenceEdges.forEach((edge, index) => {
          if (edge && typeof edge.sourceRef === 'string' && edge.sourceRef === edge.targetRef) {
            removed.push({ collection: 'referenceEdges', key: edge.id, record: structuredClone(edge), index });
            repairedKinds.add('self_relation');
          }
        });
      }
      for (const node of graph.nodes) {
        if (!node || typeof node !== 'object') continue;
        let changedRel = false;
        const nextRelations = node.relations && typeof node.relations === 'object' ? {} : null;
        if (nextRelations) {
          for (const [rel, targets] of Object.entries(node.relations)) {
            if (!Array.isArray(targets)) { nextRelations[rel] = targets; continue; }
            const seen = new Set();
            const kept = [];
            for (const target of targets) {
              if (activeKinds.has('self_relation') && target === node.id) { changedRel = true; repairedKinds.add('self_relation'); continue; }
              if (activeKinds.has('duplicate_relation') && seen.has(target)) { changedRel = true; repairedKinds.add('duplicate_relation'); continue; }
              seen.add(target);
              kept.push(target);
            }
            nextRelations[rel] = kept;
          }
        }
        let changedMap = false;
        let nextRelationEdges = null;
        if (Array.isArray(node.relationEdges)) {
          const mapSeen = new Set();
          nextRelationEdges = [];
          for (const edge of node.relationEdges) {
            if (!edge || typeof edge !== 'object') { nextRelationEdges.push(edge); continue; }
            const isSelf = activeKinds.has('self_relation') && typeof edge.source === 'string' && edge.source === edge.target;
            const sig = JSON.stringify([edge.source, edge.relation, edge.target]);
            const isDup = activeKinds.has('duplicate_relation') && mapSeen.has(sig);
            if (isSelf || isDup) {
              changedMap = true;
              repairedKinds.add(isSelf ? 'self_relation' : 'duplicate_relation');
              continue;
            }
            mapSeen.add(sig);
            nextRelationEdges.push(edge);
          }
        }
        if (changedRel || changedMap) {
          const before = {};
          const after = {};
          if (changedRel) { before.relations = structuredClone(node.relations); after.relations = nextRelations; }
          if (changedMap) { before.relationEdges = structuredClone(node.relationEdges); after.relationEdges = nextRelationEdges; }
          changes.push({ collection: 'nodes', key: node.id, before, after });
        }
      }
      if (!removed.length && !changes.length) {
        this.#db.exec('COMMIT');
        return { status: 'clean', repairedCount: 0, repairedKinds: [] };
      }
      const nowIso = new Date().toISOString();
      const entry = {
        changeId: `chg-${sha256(`lint_repair\0${removed.length}\0${changes.length}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'lint_repair',
        subjectId: null,
        snapshotId: null,
        aboutConceptId: null,
        provenance: JSON.parse(jsonText({ source: 'ontology-lint-repair', repairedKinds: [...repairedKinds], ...provenance })),
        changes,
        added: [],
        removed,
      };
      this.#writeChanges(graph, entry.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { status: 'repaired', changeId: entry.changeId, repairedCount: removed.length + changes.length, repairedKinds: [...repairedKinds] };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  /** Pure read-only near-duplicate subject report over the store's current graph. */
  findNearDuplicateSubjects() {
    this.#open();
    const graph = this.readGraph();
    if (!graph) return { findings: [], counts: { near_duplicate_subject: 0 } };
    return findNearDuplicateSubjects(graph);
  }

  /**
   * Lossless, 100% reversible merge of sourceId into targetId.
   * Re-parents facts, snapshots, occurrences, relations, and edges from sourceId to targetId,
   * preserves sourceId's label & aliases on targetId, and records one reversible change_log entry
   * so revertChange(changeId) restores the exact split subjects, facts, and links byte-for-byte.
   */
  mergeSubjects(targetIdOrOpts, sourceIdArg, optsArg = {}) {
    this.#open();
    let targetId, sourceId, provenance = {}, expectedGraphHash;
    if (plain(targetIdOrOpts)) {
      ({ targetId, sourceId, provenance = {}, expectedGraphHash } = targetIdOrOpts);
    } else {
      targetId = targetIdOrOpts;
      sourceId = sourceIdArg;
      ({ provenance = {}, expectedGraphHash } = optsArg || {});
    }
    textId(targetId, 'targetId');
    textId(sourceId, 'sourceId');
    if (targetId === sourceId) fail('INVALID_ONTOLOGY_CHANGE', 'targetId and sourceId must be different');
    if (!plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) fail('ONTOLOGY_CHANGED_SINCE', 'The ontology changed after this proposal was made', 409);
      const prohibitedStates = new Set(['prohibited', 'forbidden', 'do_not_remember']);
      const normProhibitKey = v => (typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '');
      const isProhibitedNode = node => Boolean(node && typeof node === 'object' && (
        node.prohibited === true
        || node.forbidden === true
        || node.doNotRemember === true
        || prohibitedStates.has(normProhibitKey(node.status))
        || prohibitedStates.has(normProhibitKey(node.memoryPolicy))
        || prohibitedStates.has(normProhibitKey(node.type))
        || prohibitedStates.has(normProhibitKey(node.kind))
      ));
      const blockedSubjectIds = new Set();
      for (const rule of Array.isArray(graph.prohibitions) ? graph.prohibitions : []) {
        const rawId = typeof rule === 'string'
          ? rule
          : (rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.id);
        if (typeof rawId === 'string' && rawId) blockedSubjectIds.add(rawId);
      }
      const isMergeableSubject = node => Boolean(node
        && typeof node === 'object'
        && !blockedSubjectIds.has(node.id)
        && !isProhibitedNode(node)
        && node.type !== 'fact'
        && node.type !== 'agent_note'
        && node.type !== 'place'
        && node.snapshotId == null
        && node.timeSlice == null
        && node.scope == null);
      const target = graph.nodes.find(node => node.id === targetId);
      const sourceIndex = graph.nodes.findIndex(node => node.id === sourceId);
      const source = sourceIndex >= 0 ? graph.nodes[sourceIndex] : null;
      if (!target || !isMergeableSubject(target)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown or non-mergeable target subject', 404);
      if (!source || !isMergeableSubject(source)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown or non-mergeable source subject', 404);

      const patchMap = new Map();
      const recordPatch = (collection, record, keyField, updates) => {
        const key = record[keyField];
        const mapKey = `${collection}\0${key}`;
        let entry = patchMap.get(mapKey);
        if (!entry) {
          entry = { collection, key, before: {}, after: {}, absentBefore: [] };
        }
        for (const [field, nextVal] of Object.entries(updates)) {
          const had = Object.prototype.hasOwnProperty.call(record, field);
          const origVal = had ? record[field] : undefined;
          if (had && JSON.stringify(origVal) === JSON.stringify(nextVal)) {
            delete entry.before[field];
            delete entry.after[field];
            entry.absentBefore = entry.absentBefore.filter(f => f !== field);
            continue;
          }
          if (had) {
            if (!Object.prototype.hasOwnProperty.call(entry.before, field) && !entry.absentBefore.includes(field)) {
              entry.before[field] = structuredClone(origVal);
            }
          } else if (!entry.absentBefore.includes(field)) {
            entry.absentBefore.push(field);
          }
          entry.after[field] = nextVal;
        }
        if (Object.keys(entry.after).length) patchMap.set(mapKey, entry);
        else patchMap.delete(mapKey);
      };

      const normAlias = v => String(v ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const existingAliases = Array.isArray(target.aliases) ? [...target.aliases] : [];
      const aliasSeen = new Set([normAlias(target.label), ...existingAliases.map(normAlias)].filter(Boolean));
      const nextAliases = [...existingAliases];
      for (const candidate of [source.label, ...(Array.isArray(source.aliases) ? source.aliases : [])]) {
        if (typeof candidate !== 'string' || !candidate.trim()) continue;
        const clean = candidate.normalize('NFKC').replace(/\s+/g, ' ').trim();
        const k = normAlias(clean);
        if (!k || aliasSeen.has(k)) continue;
        aliasSeen.add(k);
        nextAliases.push(clean);
      }

      let nextAbbr = null;
      let abbrChanged = false;
      if (Array.isArray(source.abbreviations) && (!target.abbreviations || Array.isArray(target.abbreviations))) {
        const existingAbbr = Array.isArray(target.abbreviations) ? [...target.abbreviations] : [];
        const abbrSeen = new Set(existingAbbr.map(normAlias).filter(Boolean));
        nextAbbr = [...existingAbbr];
        for (const item of source.abbreviations) {
          if (typeof item !== 'string' || !item.trim()) continue;
          const clean = item.normalize('NFKC').replace(/\s+/g, ' ').trim();
          const k = normAlias(clean);
          if (!k || abbrSeen.has(k)) continue;
          abbrSeen.add(k);
          nextAbbr.push(clean);
          abbrChanged = true;
        }
      } else if (plain(source.abbreviations) && (!target.abbreviations || plain(target.abbreviations))) {
        nextAbbr = plain(target.abbreviations) ? { ...target.abbreviations } : {};
        for (const [k, v] of Object.entries(source.abbreviations)) {
          if (!Object.prototype.hasOwnProperty.call(nextAbbr, k)) {
            nextAbbr[k] = structuredClone(v);
            abbrChanged = true;
          }
        }
      }

      const rewriteRelationsMap = (baseRel, extraRel, ownerId) => {
        const next = {};
        const addEntries = (relObj) => {
          if (!plain(relObj)) return;
          for (const [rel, targets] of Object.entries(relObj)) {
            if (!Array.isArray(targets)) continue;
            const list = next[rel] || [];
            const seen = new Set(list);
            for (const rawT of targets) {
              const t = rawT === sourceId ? targetId : rawT;
              if (t === ownerId || seen.has(t)) continue;
              seen.add(t);
              list.push(t);
            }
            if (list.length) next[rel] = list;
          }
        };
        addEntries(baseRel);
        if (extraRel) addEntries(extraRel);
        return next;
      };

      const rewriteRelationEdgesList = (baseEdges, extraEdges) => {
        const out = [];
        const seen = new Set();
        const addList = (arr) => {
          if (!Array.isArray(arr)) return;
          for (const item of arr) {
            if (!plain(item)) continue;
            const s = item.source === sourceId ? targetId : item.source;
            const t = item.target === sourceId ? targetId : item.target;
            if (s === t) continue;
            const sig = JSON.stringify([s, item.relation, t]);
            if (seen.has(sig)) continue;
            seen.add(sig);
            out.push(s !== item.source || t !== item.target ? { ...structuredClone(item), source: s, target: t } : structuredClone(item));
          }
        };
        addList(baseEdges);
        if (extraEdges) addList(extraEdges);
        return out;
      };

      const targetUpdates = {};
      if (JSON.stringify(nextAliases) !== JSON.stringify(target.aliases ?? [])) targetUpdates.aliases = nextAliases;
      if (abbrChanged) targetUpdates.abbreviations = nextAbbr;
      const mergedTargetRels = rewriteRelationsMap(target.relations, source.relations, targetId);
      if (JSON.stringify(mergedTargetRels) !== JSON.stringify(target.relations ?? {})) targetUpdates.relations = mergedTargetRels;
      const mergedTargetRelEdges = rewriteRelationEdgesList(target.relationEdges, source.relationEdges);
      if (JSON.stringify(mergedTargetRelEdges) !== JSON.stringify(target.relationEdges ?? [])) targetUpdates.relationEdges = mergedTargetRelEdges;
      if (Object.keys(targetUpdates).length) recordPatch('nodes', target, 'id', targetUpdates);

      let movedFacts = 0;
      let movedSnapshots = 0;
      let rewiredEdges = 0;

      const snapshotDocIds = new Set(graph.snapshots.map(s => s?.id).filter(Boolean));
      for (const node of graph.nodes) {
        if (!node || node.id === sourceId || node.id === targetId) continue;
        const updates = {};
        let factReassigned = false;
        if (node.about === sourceId) { updates.about = targetId; factReassigned = true; }
        if (node.aboutConceptId === sourceId) { updates.aboutConceptId = targetId; factReassigned = true; }
        if (node.subjectId === sourceId && !snapshotDocIds.has(node.id)) { updates.subjectId = targetId; factReassigned = true; }
        if (factReassigned && node.type === 'fact') movedFacts += 1;
        if (plain(node.relations) && Object.values(node.relations).some(arr => Array.isArray(arr) && arr.includes(sourceId))) {
          const nextRels = rewriteRelationsMap(node.relations, null, node.id);
          if (JSON.stringify(nextRels) !== JSON.stringify(node.relations)) updates.relations = nextRels;
        }
        if (Array.isArray(node.relationEdges) && node.relationEdges.some(re => re && (re.source === sourceId || re.target === sourceId))) {
          const nextRe = rewriteRelationEdgesList(node.relationEdges, null);
          if (JSON.stringify(nextRe) !== JSON.stringify(node.relationEdges)) updates.relationEdges = nextRe;
        }
        if (Object.keys(updates).length) recordPatch('nodes', node, 'id', updates);
      }

      const nodesById = new Map(graph.nodes.map(n => [n.id, n]));
      for (const snap of graph.snapshots) {
        if (!snap) continue;
        const docNode = nodesById.get(snap.id);
        const snapSubjectMatches = snap.subjectId === sourceId;
        const snapOccs = Array.isArray(snap.occurrences) ? snap.occurrences : [];
        const hasOccTouch = snapSubjectMatches || snapOccs.some(o => o && (o.conceptId === sourceId || o.subjectId === sourceId));
        if (!hasOccTouch) continue;
        if (snapSubjectMatches) movedSnapshots += 1;
        const nextSnapOccs = snapOccs.map(occ => {
          if (!occ) return occ;
          const nextConcept = occ.conceptId === sourceId ? targetId : occ.conceptId;
          const nextSubj = snapSubjectMatches || occ.subjectId === sourceId ? targetId : occ.subjectId;
          if (nextConcept === occ.conceptId && nextSubj === occ.subjectId) return structuredClone(occ);
          return { ...structuredClone(occ), conceptId: nextConcept, subjectId: nextSubj };
        });
        const snapUpdates = {};
        if (snapSubjectMatches) snapUpdates.subjectId = targetId;
        if (JSON.stringify(nextSnapOccs) !== JSON.stringify(snapOccs)) snapUpdates.occurrences = nextSnapOccs;
        if (Object.keys(snapUpdates).length) recordPatch('snapshots', snap, 'snapshotId', snapUpdates);
        if (docNode) {
          const docUpdates = {};
          if (snapSubjectMatches && docNode.subjectId === sourceId) docUpdates.subjectId = targetId;
          if (JSON.stringify(nextSnapOccs) !== JSON.stringify(docNode.occurrences ?? [])) docUpdates.occurrences = structuredClone(nextSnapOccs);
          if (Object.keys(docUpdates).length) recordPatch('nodes', docNode, 'id', docUpdates);
        }
      }

      for (const occ of graph.occurrences) {
        if (!occ) continue;
        const occUpdates = {};
        if (occ.conceptId === sourceId) occUpdates.conceptId = targetId;
        if (occ.subjectId === sourceId) occUpdates.subjectId = targetId;
        if (Object.keys(occUpdates).length) recordPatch('occurrences', occ, 'refId', occUpdates);
      }

      const survivingEdgeBySig = new Map();
      for (const edge of graph.edges) {
        if (!edge) continue;
        if (edge.source === sourceId || edge.target === sourceId || edge.declaredBy === sourceId) continue;
        const sig = JSON.stringify([edge.source, edge.relation, edge.target]);
        if (!survivingEdgeBySig.has(sig)) survivingEdgeBySig.set(sig, edge);
      }
      const removedEdgesAsc = [];
      graph.edges.forEach((edge, index) => {
        if (!edge) return;
        if (edge.source !== sourceId && edge.target !== sourceId && edge.declaredBy !== sourceId) return;
        const nextSource = edge.source === sourceId ? targetId : edge.source;
        const nextTarget = edge.target === sourceId ? targetId : edge.target;
        const nextDeclaredBy = edge.declaredBy === sourceId ? targetId : edge.declaredBy;
        if (nextSource === nextTarget) {
          removedEdgesAsc.push({ collection: 'edges', key: edge.id, record: structuredClone(edge), index });
          return;
        }
        const sig = JSON.stringify([nextSource, edge.relation, nextTarget]);
        const existing = survivingEdgeBySig.get(sig);
        if (existing) {
          if (edge.kind === 'observation' && edge.relation === 'discussed_at' && existing.kind === 'observation' && existing.relation === 'discussed_at') {
            const existingPatch = patchMap.get(`edges\0${existing.id}`);
            const curCount = Number.isSafeInteger(existingPatch?.after?.count) ? existingPatch.after.count : (Number.isSafeInteger(existing.count) ? existing.count : 0);
            const curFirst = Number.isFinite(existingPatch?.after?.firstAt) ? existingPatch.after.firstAt : (Number.isFinite(existing.firstAt) ? existing.firstAt : Infinity);
            const curLast = Number.isFinite(existingPatch?.after?.lastAt) ? existingPatch.after.lastAt : (Number.isFinite(existing.lastAt) ? existing.lastAt : -Infinity);
            const curTurns = Array.isArray(existingPatch?.after?.turns) ? existingPatch.after.turns : (Array.isArray(existing.turns) ? existing.turns : []);
            const addCount = Number.isSafeInteger(edge.count) ? edge.count : 1;
            const nextFirst = Number.isFinite(edge.firstAt) ? Math.min(curFirst, edge.firstAt) : (Number.isFinite(curFirst) ? curFirst : undefined);
            const nextLast = Number.isFinite(edge.lastAt) ? Math.max(curLast, edge.lastAt) : (Number.isFinite(curLast) ? curLast : undefined);
            const nextTurns = mergeObservedTurns(curTurns, Array.isArray(edge.turns) ? edge.turns : [], null);
            const obsUpdates = { count: curCount + addCount };
            if (nextFirst !== undefined) obsUpdates.firstAt = nextFirst;
            if (nextLast !== undefined) obsUpdates.lastAt = nextLast;
            if (JSON.stringify(nextTurns) !== JSON.stringify(existing.turns ?? [])) obsUpdates.turns = nextTurns;
            recordPatch('edges', existing, 'id', obsUpdates);
          }
          removedEdgesAsc.push({ collection: 'edges', key: edge.id, record: structuredClone(edge), index });
          return;
        }
        const edgeUpdates = {};
        if (nextSource !== edge.source) edgeUpdates.source = nextSource;
        if (nextTarget !== edge.target) edgeUpdates.target = nextTarget;
        if (nextDeclaredBy !== edge.declaredBy) edgeUpdates.declaredBy = nextDeclaredBy;
        if (Object.keys(edgeUpdates).length) {
          recordPatch('edges', edge, 'id', edgeUpdates);
          rewiredEdges += 1;
        }
        survivingEdgeBySig.set(sig, edge);
      });

      const changes = [...patchMap.values()].map(item => (item.absentBefore.length ? item : { collection: item.collection, key: item.key, before: item.before, after: item.after }));
      const removed = [
        ...removedEdgesAsc.reverse(),
        { collection: 'nodes', key: sourceId, record: structuredClone(source), index: sourceIndex },
      ];
      const nowIso = new Date().toISOString();
      const entry = {
        changeId: `chg-${sha256(`merge_subjects\0${targetId}\0${sourceId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: nowIso,
        kind: 'merge_subjects',
        subjectId: targetId,
        snapshotId: null,
        aboutConceptId: targetId,
        mergedFromId: sourceId,
        about: `${source.label || sourceId} -> ${target.label || targetId}`,
        provenance: JSON.parse(jsonText({ source: 'ontology-subject-merge', humanDecision: true, decisionOwner: 'person', confirmedByPerson: true, ...provenance })),
        changes,
        added: [],
        removed,
      };
      this.#writeChanges(graph, entry.changes, 'after', entry);
      this.#db.exec('COMMIT');
      return {
        status: 'merged',
        changeId: entry.changeId,
        kind: 'merge_subjects',
        targetId,
        sourceId,
        targetLabel: target.label || targetId,
        sourceLabel: source.label || sourceId,
        movedFacts,
        movedSnapshots,
        rewiredEdges,
        removedEdges: removedEdgesAsc.length,
        changed: changes.length + removed.length,
      };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  revertChange(changeId, { provenance } = {}) {
    this.#open();
    textId(changeId, 'changeId');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      const entry = graph?.membrainLog?.find(item => item.changeId === changeId);
      if (!entry) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown change', 404);
      if (entry.revertedAt) fail('ONTOLOGY_CHANGE_REFUSED', 'This change was already reverted', 409);
      if (entry.redacted === true || entry.kind === 'forbid' || (entry.removed ?? []).some(item => !item || !plain(item.record))) fail('ONTOLOGY_CHANGE_REFUSED', 'This change cannot be reverted', 409);
      for (const change of entry.changes) {
        const record = graph[change.collection].find(item => item[Object.values(COLLECTIONS[change.collection][1])[0]] === change.key);
        for (const [field, value] of Object.entries(change.after)) {
          if (!record || JSON.stringify(record[field]) !== JSON.stringify(value)) fail('ONTOLOGY_CHANGED_SINCE', 'The rows changed after this change; it was not reverted', 409);
        }
      }
      for (const added of entry.added ?? []) {
        const record = graph[added.collection].find(item => item[Object.values(COLLECTIONS[added.collection][1])[0]] === added.key);
        if (!record || JSON.stringify(record) !== JSON.stringify(added.record)) fail('ONTOLOGY_CHANGED_SINCE', 'The rows changed after this change; it was not reverted', 409);
      }
      for (const removed of entry.removed ?? []) {
        if (graph[removed.collection].some(item => item[Object.values(COLLECTIONS[removed.collection][1])[0]] === removed.key)) fail('ONTOLOGY_CHANGED_SINCE', 'The rows changed after this change; it was not reverted', 409);
      }
      const removedNodeIds = new Set((entry.added ?? []).filter(item => item?.collection === 'nodes').map(item => item.key));
      const alreadyRemovedEdgeIds = new Set((entry.added ?? []).filter(item => item?.collection === 'edges').map(item => item.key));
      const extraRemove = removedNodeIds.size
        ? graph.edges
          .filter(edge => edge && edge.kind === 'observation' && edge.relation === 'discussed_at' && !alreadyRemovedEdgeIds.has(edge.id) && (removedNodeIds.has(edge.source) || removedNodeIds.has(edge.target)))
          .map(edge => ({ collection: 'edges', key: edge.id }))
        : [];
      entry.revertedAt = new Date().toISOString();
      if (provenance !== undefined) entry.revertedBy = JSON.parse(jsonText(provenance));
      this.#writeChanges(graph, entry.changes, 'before', entry, extraRemove);
      this.#db.exec('COMMIT');
      return { changeId, reverted: true, changed: entry.changes.length + (entry.added?.length ?? 0) + (entry.removed?.length ?? 0) + extraRemove.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Applies the 'after' (or 'before') side of every change to the rows named by key, then validates and records the log in the envelope.
  #writeChanges(graph, changes, side, entry, extraRemove = []) {
    const touched = new Map();
    const added = Array.isArray(entry.added) ? entry.added : [];
    // Round l (L103): an entry may also carry `removed` rows (a Board's place node and its edges, listed edges first). Applying it removes them; reverting puts them back
    // (nodes before edges, foreign keys are on). `added` rows list the node first: reverting removes the edges first.
    const removedList = Array.isArray(entry.removed) ? entry.removed : [];
    const toAdd = side === 'after' ? added : [...removedList].reverse();
    const toRemove = side === 'after' ? [...removedList, ...extraRemove] : [...[...added].reverse(), ...extraRemove];
    const addedRows = [], removedRows = [];
    // Round l (L101 + L103): adds go concepts → edges/snapshots → occurrences → reference edges, removals the other way round (foreign keys);
    // the sort is stable, so each list keeps its own order within one table.
    const rank = { nodes: 0, edges: 1, snapshots: 1, occurrences: 2, referenceEdges: 3 };
    const orderedAdd = [...toAdd].sort((a, b) => (rank[a.collection] ?? 0) - (rank[b.collection] ?? 0));
    const orderedRemove = [...toRemove].sort((a, b) => (rank[b.collection] ?? 0) - (rank[a.collection] ?? 0));
    const take = item => {
      const list = graph[item.collection];
      const index = list.findIndex(row => row[Object.values(COLLECTIONS[item.collection][1])[0]] === item.key);
      if (index < 0) fail('ONTOLOGY_CHANGED_SINCE', 'The rows changed after this change; it was not reverted', 409);
      removedRows.push({ collection: item.collection, key: item.key, index }); list.splice(index, 1); // review: never splice(-1)
      if (item.collection === 'nodes' && graph.nodeCount !== undefined) graph.nodeCount = list.length;
      if (item.collection === 'edges' && graph.edgeCount !== undefined) graph.edgeCount = list.length;
    };
    for (const item of orderedRemove) take(item);
    for (const item of orderedAdd) {
      const list = graph[item.collection];
      // Round l (L122): a removed row that carries its old index goes back there when reverted (the others are appended)
      const at = side === 'before' && Number.isInteger(item.index) && item.index >= 0 && item.index <= list.length ? item.index : list.length;
      list.splice(at, 0, item.record); addedRows.push({ collection: item.collection, record: item.record, position: at, appended: at === list.length - 1 });
      if (item.collection === 'nodes' && graph.nodeCount !== undefined) graph.nodeCount = list.length;
      if (item.collection === 'edges' && graph.edgeCount !== undefined) graph.edgeCount = list.length;
    }
    for (const change of changes) {
      const [table, columns] = COLLECTIONS[change.collection];
      const keyField = Object.values(columns)[0], keyColumn = Object.keys(columns)[0];
      const record = graph[change.collection].find(item => item[keyField] === change.key);
      Object.assign(record, change[side]);
      if (side === 'before' && Array.isArray(change.absentBefore)) for (const field of change.absentBefore) delete record[field]; // round l (L117): a field the row did not have before the change
      // the snapshot's nested copies inside its document node are kept in agreement by the validator, so the patches carry them explicitly
      touched.set(`${table}\0${change.key}`, { table, columns, keyColumn, record });
    }
    const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : [];
    if (side === 'after') log.push(entry);
    graph.membrainLog = log.slice(-MAX_LOG_ENTRIES);
    validateOntologyGraph(graph);
    // Round l (L122): a collection that both loses and gains rows in one write (a seed import), or gets a row back in the middle, is renumbered from the in-memory order afterwards;
    // its new rows are inserted at positions far above the existing ones so the unique position never collides meanwhile.
    const renumber = new Set();
    for (const row of addedRows) if (!row.appended || removedRows.some(item => item.collection === row.collection)) renumber.add(row.collection);
    let temporary = 0;
    for (const row of addedRows) {
      const [table, columns] = COLLECTIONS[row.collection];
      const names = [...Object.keys(columns), 'position', 'payload_json'];
      this.#db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
        .run(...Object.values(columns).map(key => row.record[key] ?? null), renumber.has(row.collection) ? 2e9 + temporary++ : row.position, JSON.stringify(row.record));
    }
    for (const { table, columns, keyColumn, record } of touched.values()) {
      const sets = [...Object.keys(columns).map(column => `${column}=?`), 'payload_json=?'];
      this.#db.prepare(`UPDATE ${table} SET ${sets.join(',')} WHERE ${keyColumn}=?`)
        .run(...Object.values(columns).map(field => record[field] ?? null), JSON.stringify(record), record[columns[keyColumn]]);
    }
    for (const row of removedRows) {
      const [table, columns] = COLLECTIONS[row.collection];
      this.#db.prepare(`DELETE FROM ${table} WHERE ${Object.keys(columns)[0]}=?`).run(row.key);
      if (renumber.has(row.collection)) continue;
      // close the gap one row at a time, in order, so the unique position never collides
      const later = this.#db.prepare(`SELECT position FROM ${table} WHERE position>? ORDER BY position`).all(row.index);
      for (const { position } of later) this.#db.prepare(`UPDATE ${table} SET position=? WHERE position=?`).run(position - 1, position);
    }
    for (const name of renumber) {
      const [table, columns] = COLLECTIONS[name];
      this.#db.prepare(`UPDATE ${table} SET position=position+3000000000`).run();
      const setPosition = this.#db.prepare(`UPDATE ${table} SET position=? WHERE ${Object.keys(columns)[0]}=?`);
      graph[name].forEach((record, position) => setPosition.run(position, record[Object.values(columns)[0]]));
    }
    const envelope = { ...graph };
    for (const name of Object.keys(COLLECTIONS)) envelope[name] = [];
    this.#db.prepare('UPDATE ontology_meta SET envelope_json=? WHERE id=1').run(JSON.stringify(envelope));
    const result = this.integrity();
    if (!result.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change validation failed: ${result.issues.join('; ')}`, 500);
  }
  // ---- Place observations (round l, L103; flag EGDESK_PLACE_TOPICS_GRAPH) ----
  // A Board is a runtime-layer 'place' node `board:<boardId>` (label = the Board title). A topic the decision model attached to a turn on that Board gets an edge
  // topic --discussed_at--> place, `kind: 'observation'`: "the conversation dealt with this topic here", never a fact about the topic. It carries count, firstAt, lastAt and the
  // last turn ids; the same Board and topic update that one edge. Every write is one transaction with the same checks as an import, and lands in membrainLog as an
  // entry of kind 'place_topics' / 'place_sync' (nothing is confirmed by a person, so provenance.source says so); revertChange() undoes it while the rows still hold what it wrote.
  // topics: [{ conceptId } | { snapshotId }, title?, count?, firstAt?, lastAt?, turns? }]. fromDesk: true seeds a new edge from the Desk record (count and times as given).
  applyPlaceObservations({ boardId, boardTitle, topics, turnId, at, fromDesk = false } = {}) {
    this.#open();
    textId(boardId, 'boardId');
    if (typeof boardTitle !== 'string' || !boardTitle.trim()) fail('INVALID_ONTOLOGY_CHANGE', 'A Board title is required');
    if (!Array.isArray(topics)) fail('INVALID_ONTOLOGY_CHANGE', 'topics must be a list');
    if (!fromDesk) textId(turnId, 'turnId');
    const when = Number.isFinite(at) ? at : Date.now();
    const label = boardTitle.trim().replace(/[\r\n\0]+/g, ' ').slice(0, 200);
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      const placeId = `board:${boardId}`;
      const changes = [], added = [];
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      const place = nodes.get(placeId);
      if (place && place.type !== 'place') fail('ONTOLOGY_CHANGE_REFUSED', 'That id is not a place', 409);
      const edgeNew = [];
      const seen = new Set();
      const revertedByEdge = fromDesk ? revertedPlaceEdgeHistory(graph.membrainLog) : null;
      for (const topic of topics) {
        if (!plain(topic)) continue;
        let nodeId = typeof topic.conceptId === 'string' ? topic.conceptId : null;
        if (!nodeId && typeof topic.snapshotId === 'string') nodeId = graph.snapshots.find(item => item.snapshotId === topic.snapshotId)?.id ?? null;
        const target = nodeId ? nodes.get(nodeId) : null;
        if (!target || target.type === 'place' || seen.has(nodeId)) continue; // a topic the ontology does not hold (or a place) is not linked
        seen.add(nodeId);
        const edgeId = `${nodeId}:discussed_at:${placeId}`;
        const existing = graph.edges.find(edge => edge.id === edgeId);
        if (fromDesk) {
          const plan = planFromDeskEdge(topic, existing, revertedByEdge.get(edgeId), when);
          if (!plan) continue;
          if (plan.mode === 'add') {
            edgeNew.push({ collection: 'edges', key: edgeId, record: { id: edgeId, source: nodeId, target: placeId, relation: 'discussed_at', declaredBy: null, kind: 'observation',
              count: plan.count, firstAt: plan.firstAt, lastAt: plan.lastAt, turns: plan.turns } });
          } else {
            changes.push({ collection: 'edges', key: edgeId, before: structuredClone(plan.before), after: structuredClone(plan.after) });
          }
          continue;
        }
        if (existing) {
          if (Array.isArray(existing.turns) && existing.turns.some(item => item?.turnId === turnId)) continue;
          const turns = [...(Array.isArray(existing.turns) ? existing.turns : []), { turnId, at: when }].slice(-5);
          changes.push({ collection: 'edges', key: edgeId, before: { count: existing.count, lastAt: existing.lastAt, turns: existing.turns }, after: { count: (Number.isSafeInteger(existing.count) ? existing.count : 0) + 1, lastAt: when, turns } });
        } else {
          const turns = [{ turnId, at: when }];
          edgeNew.push({ collection: 'edges', key: edgeId, record: { id: edgeId, source: nodeId, target: placeId, relation: 'discussed_at', declaredBy: null, kind: 'observation',
            count: 1, firstAt: when, lastAt: when, turns } });
        }
      }
      if (!place && edgeNew.length) {
        added.push({ collection: 'nodes', key: placeId, record: { id: placeId, label, type: 'place', layer: 'runtime', summary: 'A Board: the place a conversation happened in.', aliases: [], abbreviations: {},
          path: null, ontologyPath: null, relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null,
          rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: '', placeBoardId: boardId, observed: true } });
      } else if (place && place.label !== label && (changes.length || edgeNew.length)) changes.push({ collection: 'nodes', key: placeId, before: { label: place.label }, after: { label } });
      added.push(...edgeNew);
      if (!changes.length && !added.length) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      const entry = { changeId: `chg-${sha256(`place\0${boardId}\0${turnId ?? ''}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`, at: new Date().toISOString(), kind: 'place_topics',
        subjectId: placeId, snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false, boardId, ...(turnId ? { turnId } : {}) }, changes, ...(added.length ? { added } : {}) };
      this.#writeChanges(graph, changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, changed: changes.length + added.length, placeId };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // Keeps the place nodes in step with the Desk: boards = Map boardId -> title for the Boards that are alive (active, not in the trash). A place node of any other Board is removed
  // with its edges (a restore brings it back through applyPlaceObservations({ fromDesk })); a node whose Board was renamed gets the new label. One entry per call, none when nothing differs.
  syncPlaces({ boards } = {}) {
    this.#open();
    if (!(boards instanceof Map)) fail('INVALID_ONTOLOGY_CHANGE', 'boards must be a Map');
    if (arguments[0]?.perfBoardScale === true) return this.#syncPlacesFast(boards); // EGDESK_PERF_BOARD_SCALE
    // cheap exit (this runs after Board writes): no place node, nothing to keep in step
    if (!this.#read(() => this.#db.prepare("SELECT 1 FROM ontology_concepts WHERE type='place' LIMIT 1").get())) return { changed: 0 };
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      const changes = [], removed = [];
      for (const node of graph.nodes) {
        if (node.type !== 'place' || typeof node.placeBoardId !== 'string') continue;
        const title = boards.get(node.placeBoardId);
        if (typeof title !== 'string') {
          for (const edge of graph.edges) if (edge.target === node.id || edge.source === node.id) removed.push({ collection: 'edges', key: edge.id, record: edge });
          removed.push({ collection: 'nodes', key: node.id, record: node });
        } else {
          const label = title.trim().replace(/[\r\n\0]+/g, ' ').slice(0, 200) || node.label;
          if (label !== node.label) changes.push({ collection: 'nodes', key: node.id, before: { label: node.label }, after: { label } });
        }
      }
      if (!changes.length && !removed.length) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      removed.sort((a, b) => (a.collection === b.collection ? 0 : a.collection === 'edges' ? -1 : 1)); // edges first
      const entry = { changeId: `chg-${sha256(`place_sync\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`, at: new Date().toISOString(), kind: 'place_sync', subjectId: 'place', snapshotId: null,
        provenance: { source: 'place_sync', confirmedByPerson: false }, changes, ...(removed.length ? { removed } : {}) };
      this.#writeChanges(graph, changes, 'after', entry);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, changed: changes.length + removed.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  /** Place nodes the graph holds: [{ id, boardId, label }]. */
  placeNodes() {
    this.#open();
    const graph = this.readGraph();
    return (graph?.nodes ?? []).filter(node => node.type === 'place' && typeof node.placeBoardId === 'string').map(node => ({ id: node.id, boardId: node.placeBoardId, label: node.label }));
  }

  /** Filters Desk observation sync items down to boards that have missing or behind non-reverted topic edges. */
  pendingPlaceObservations(items = []) {
    this.#open();
    if (!Array.isArray(items) || !items.length) return [];
    return this.#read(() => {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) return [];
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      const snapshotsById = new Map(graph.snapshots.map(item => [item.snapshotId, item.id]));
      const edgesById = new Map(graph.edges.map(edge => [edge.id, edge]));
      const revertedByEdge = revertedPlaceEdgeHistory(graph.membrainLog);
      const pending = [];
      for (const item of items) {
        if (!plain(item) || typeof item.boardId !== 'string' || !item.boardId.trim() || typeof item.boardTitle !== 'string' || !item.boardTitle.trim() || !Array.isArray(item.topics)) continue;
        const placeId = `board:${item.boardId}`;
        const place = nodes.get(placeId);
        if (place && place.type !== 'place') continue;
        const when = Number.isFinite(item.at) ? item.at : Date.now();
        const seen = new Set();
        let needsWrite = false;
        for (const topic of item.topics) {
          if (!plain(topic)) continue;
          let nodeId = typeof topic.conceptId === 'string' ? topic.conceptId : null;
          if (!nodeId && typeof topic.snapshotId === 'string') nodeId = snapshotsById.get(topic.snapshotId) ?? null;
          const target = nodeId ? nodes.get(nodeId) : null;
          if (!target || target.type === 'place' || seen.has(nodeId)) continue;
          seen.add(nodeId);
          const edgeId = `${nodeId}:discussed_at:${placeId}`;
          if (planFromDeskEdge(topic, edgesById.get(edgeId), revertedByEdge.get(edgeId), when)) {
            needsWrite = true;
            break;
          }
        }
        if (needsWrite) pending.push(item);
      }
      return pending;
    });
  }
  // EGDESK_PERF_BOARD_SCALE-BEGIN
  placeBoardIds() {
    this.#open();
    return this.#read(() => {
      const ids = new Set();
      for (const row of this.#db.prepare("SELECT payload_json FROM ontology_concepts WHERE type='place'").all()) {
        try {
          const node = JSON.parse(row.payload_json);
          if (node?.type === 'place' && typeof node.placeBoardId === 'string') ids.add(node.placeBoardId);
        } catch { /* ignore malformed row */ }
      }
      return ids;
    });
  }

  #syncPlacesFast(boards) {
    if (!this.#read(() => this.#db.prepare("SELECT 1 FROM ontology_concepts WHERE type='place' LIMIT 1").get())) return { changed: 0 };
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      const edgesByNode = new Map();
      for (const edge of graph.edges) {
        let out = edgesByNode.get(edge.source);
        if (!out) { out = []; edgesByNode.set(edge.source, out); }
        out.push(edge);
        if (edge.target !== edge.source) {
          let inc = edgesByNode.get(edge.target);
          if (!inc) { inc = []; edgesByNode.set(edge.target, inc); }
          inc.push(edge);
        }
      }
      const changes = [], removed = [], changedNodes = [];
      const removedEdgeIds = new Set(), removedNodeIds = new Set();
      for (const node of graph.nodes) {
        if (node.type !== 'place' || typeof node.placeBoardId !== 'string') continue;
        const title = boards.get(node.placeBoardId);
        if (typeof title !== 'string') {
          const incident = edgesByNode.get(node.id);
          if (incident) {
            for (const edge of incident) {
              if (!removedEdgeIds.has(edge.id)) {
                removedEdgeIds.add(edge.id);
                removed.push({ collection: 'edges', key: edge.id, record: edge });
              }
            }
          }
          removedNodeIds.add(node.id);
          removed.push({ collection: 'nodes', key: node.id, record: node });
        } else {
          const label = title.trim().replace(/[\r\n\0]+/g, ' ').slice(0, 200) || node.label;
          if (label !== node.label) {
            changes.push({ collection: 'nodes', key: node.id, before: { label: node.label }, after: { label } });
            changedNodes.push({ node, label });
          }
        }
      }
      if (!changes.length && !removed.length) { this.#db.exec('ROLLBACK'); return { changed: 0 }; }
      removed.sort((a, b) => (a.collection === b.collection ? 0 : a.collection === 'edges' ? -1 : 1));
      if (removedEdgeIds.size) {
        graph.edges = graph.edges.filter(edge => !removedEdgeIds.has(edge.id));
        if (graph.edgeCount !== undefined) graph.edgeCount = graph.edges.length;
      }
      if (removedNodeIds.size) {
        graph.nodes = graph.nodes.filter(node => !removedNodeIds.has(node.id));
        if (graph.nodeCount !== undefined) graph.nodeCount = graph.nodes.length;
      }
      for (const item of changedNodes) item.node.label = item.label;
      const entry = {
        changeId: `chg-${sha256(`place_sync\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(),
        kind: 'place_sync',
        subjectId: 'place',
        snapshotId: null,
        provenance: { source: 'place_sync', confirmedByPerson: false },
        changes,
        ...(removed.length ? { removed } : {}),
      };
      const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : [];
      log.push(entry);
      graph.membrainLog = log.slice(-MAX_LOG_ENTRIES);
      if (removedEdgeIds.size) {
        const delEdge = this.#db.prepare('DELETE FROM ontology_edges WHERE id=?');
        for (const id of removedEdgeIds) delEdge.run(id);
        this.#db.prepare('UPDATE ontology_edges SET position=position+3000000000').run();
        const posEdge = this.#db.prepare('UPDATE ontology_edges SET position=? WHERE id=?');
        graph.edges.forEach((record, position) => posEdge.run(position, record.id));
      }
      if (removedNodeIds.size) {
        const delNode = this.#db.prepare('DELETE FROM ontology_concepts WHERE id=?');
        for (const id of removedNodeIds) delNode.run(id);
        this.#db.prepare('UPDATE ontology_concepts SET position=position+3000000000').run();
        const posNode = this.#db.prepare('UPDATE ontology_concepts SET position=? WHERE id=?');
        graph.nodes.forEach((record, position) => posNode.run(position, record.id));
      }
      if (changedNodes.length) {
        const updNode = this.#db.prepare('UPDATE ontology_concepts SET id=?,type=?,layer=?,source_path=?,body=?,payload_json=? WHERE id=?');
        for (const { node } of changedNodes) {
          updNode.run(node.id ?? null, node.type ?? null, node.layer ?? null, node.path ?? null, node.body ?? null, JSON.stringify(node), node.id);
        }
      }
      const envelope = { ...graph };
      for (const name of Object.keys(COLLECTIONS)) envelope[name] = [];
      this.#db.prepare('UPDATE ontology_meta SET envelope_json=? WHERE id=1').run(JSON.stringify(envelope));
      const fk = this.#db.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) fail('ONTOLOGY_STORE_CORRUPT', `Change validation failed: Foreign key violation in ${fk[0].table}`, 500);
      this.#db.exec('COMMIT');
      return { changeId: entry.changeId, changed: changes.length + removed.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  applyPlaceObservationsBatch(items = []) {
    this.#open();
    if (!Array.isArray(items)) fail('INVALID_ONTOLOGY_CHANGE', 'items must be a list');
    if (!items.length) return { changed: 0, count: 0 };
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      const snapshotsById = new Map(graph.snapshots.map(item => [item.snapshotId, item.id]));
      const edgesById = new Map(graph.edges.map(edge => [edge.id, edge]));
      const startNodePos = graph.nodes.length;
      const startEdgePos = graph.edges.length;
      const addedNodes = [], addedEdges = [];
      const updatedNodes = new Map(), updatedEdges = new Map();
      const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : [];
      const revertedByEdge = revertedPlaceEdgeHistory(log);
      let totalChanged = 0;
      for (const item of items) {
        const { boardId, boardTitle, topics, turnId, at, fromDesk = false } = item || {};
        textId(boardId, 'boardId');
        if (typeof boardTitle !== 'string' || !boardTitle.trim()) fail('INVALID_ONTOLOGY_CHANGE', 'A Board title is required');
        if (!Array.isArray(topics)) fail('INVALID_ONTOLOGY_CHANGE', 'topics must be a list');
        if (!fromDesk) textId(turnId, 'turnId');
        const when = Number.isFinite(at) ? at : Date.now();
        const label = boardTitle.trim().replace(/[\r\n\0]+/g, ' ').slice(0, 200);
        const placeId = `board:${boardId}`;
        const changes = [], added = [], edgeNew = [];
        const place = nodes.get(placeId);
        if (place && place.type !== 'place') fail('ONTOLOGY_CHANGE_REFUSED', 'That id is not a place', 409);
        const seen = new Set();
        for (const topic of topics) {
          if (!plain(topic)) continue;
          let nodeId = typeof topic.conceptId === 'string' ? topic.conceptId : null;
          if (!nodeId && typeof topic.snapshotId === 'string') nodeId = snapshotsById.get(topic.snapshotId) ?? null;
          const target = nodeId ? nodes.get(nodeId) : null;
          if (!target || target.type === 'place' || seen.has(nodeId)) continue;
          seen.add(nodeId);
          const edgeId = `${nodeId}:discussed_at:${placeId}`;
          const existing = edgesById.get(edgeId);
          if (fromDesk) {
            const plan = planFromDeskEdge(topic, existing, revertedByEdge.get(edgeId), when);
            if (!plan) continue;
            if (plan.mode === 'add') {
              const record = {
                id: edgeId, source: nodeId, target: placeId, relation: 'discussed_at', declaredBy: null, kind: 'observation',
                count: plan.count, firstAt: plan.firstAt, lastAt: plan.lastAt, turns: plan.turns,
              };
              edgeNew.push({ collection: 'edges', key: edgeId, record });
            } else {
              changes.push({ collection: 'edges', key: edgeId, before: structuredClone(plan.before), after: structuredClone(plan.after) });
              Object.assign(existing, structuredClone(plan.after));
              updatedEdges.set(edgeId, existing);
            }
            continue;
          }
          if (existing) {
            if (Array.isArray(existing.turns) && existing.turns.some(t => t?.turnId === turnId)) continue;
            const turns = [...(Array.isArray(existing.turns) ? existing.turns : []), { turnId, at: when }].slice(-5);
            const nextCount = (Number.isSafeInteger(existing.count) ? existing.count : 0) + 1;
            changes.push({ collection: 'edges', key: edgeId, before: { count: existing.count, lastAt: existing.lastAt, turns: existing.turns }, after: { count: nextCount, lastAt: when, turns } });
            existing.count = nextCount;
            existing.lastAt = when;
            existing.turns = turns;
            updatedEdges.set(edgeId, existing);
          } else {
            const turns = [{ turnId, at: when }];
            const record = {
              id: edgeId, source: nodeId, target: placeId, relation: 'discussed_at', declaredBy: null, kind: 'observation',
              count: 1,
              firstAt: when,
              lastAt: when,
              turns,
            };
            edgeNew.push({ collection: 'edges', key: edgeId, record });
          }
        }
        if (!place && edgeNew.length) {
          const placeRecord = {
            id: placeId, label, type: 'place', layer: 'runtime', summary: 'A Board: the place a conversation happened in.', aliases: [], abbreviations: {},
            path: null, ontologyPath: null, relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null,
            rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: '', placeBoardId: boardId, observed: true,
          };
          added.push({ collection: 'nodes', key: placeId, record: structuredClone(placeRecord) });
          nodes.set(placeId, placeRecord);
          graph.nodes.push(placeRecord);
          addedNodes.push(placeRecord);
        } else if (place && place.label !== label && (changes.length || edgeNew.length)) {
          changes.push({ collection: 'nodes', key: placeId, before: { label: place.label }, after: { label } });
          place.label = label;
          updatedNodes.set(placeId, place);
        }
        for (const edgeItem of edgeNew) {
          added.push({ collection: edgeItem.collection, key: edgeItem.key, record: structuredClone(edgeItem.record) });
          edgesById.set(edgeItem.key, edgeItem.record);
          graph.edges.push(edgeItem.record);
          addedEdges.push(edgeItem.record);
        }
        if (!changes.length && !added.length) continue;
        totalChanged += changes.length + added.length;
        log.push({
          changeId: `chg-${sha256(`place\0${boardId}\0${turnId ?? ''}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
          at: new Date().toISOString(),
          kind: 'place_topics',
          subjectId: placeId,
          snapshotId: null,
          provenance: { source: 'place_topics', confirmedByPerson: false, boardId, ...(turnId ? { turnId } : {}) },
          changes,
          ...(added.length ? { added } : {}),
        });
      }
      if (!totalChanged) { this.#db.exec('ROLLBACK'); return { changed: 0, count: 0 }; }
      if (graph.nodeCount !== undefined) graph.nodeCount = graph.nodes.length;
      if (graph.edgeCount !== undefined) graph.edgeCount = graph.edges.length;
      graph.membrainLog = log.slice(-MAX_LOG_ENTRIES);
      if (addedNodes.length) {
        const insNode = this.#db.prepare('INSERT INTO ontology_concepts (id,type,layer,source_path,body,position,payload_json) VALUES (?,?,?,?,?,?,?)');
        for (let i = 0; i < addedNodes.length; i++) {
          const rec = addedNodes[i];
          insNode.run(rec.id ?? null, rec.type ?? null, rec.layer ?? null, rec.path ?? null, rec.body ?? null, startNodePos + i, JSON.stringify(rec));
        }
      }
      if (addedEdges.length) {
        const insEdge = this.#db.prepare('INSERT INTO ontology_edges (id,source,target,relation,declared_by,position,payload_json) VALUES (?,?,?,?,?,?,?)');
        for (let i = 0; i < addedEdges.length; i++) {
          const rec = addedEdges[i];
          insEdge.run(rec.id ?? null, rec.source ?? null, rec.target ?? null, rec.relation ?? null, rec.declaredBy ?? null, startEdgePos + i, JSON.stringify(rec));
        }
      }
      if (updatedNodes.size) {
        const updNode = this.#db.prepare('UPDATE ontology_concepts SET id=?,type=?,layer=?,source_path=?,body=?,payload_json=? WHERE id=?');
        for (const rec of updatedNodes.values()) {
          updNode.run(rec.id ?? null, rec.type ?? null, rec.layer ?? null, rec.path ?? null, rec.body ?? null, JSON.stringify(rec), rec.id);
        }
      }
      if (updatedEdges.size) {
        const updEdge = this.#db.prepare('UPDATE ontology_edges SET id=?,source=?,target=?,relation=?,declared_by=?,payload_json=? WHERE id=?');
        for (const rec of updatedEdges.values()) {
          updEdge.run(rec.id ?? null, rec.source ?? null, rec.target ?? null, rec.relation ?? null, rec.declaredBy ?? null, JSON.stringify(rec), rec.id);
        }
      }
      const envelope = { ...graph };
      for (const name of Object.keys(COLLECTIONS)) envelope[name] = [];
      this.#db.prepare('UPDATE ontology_meta SET envelope_json=? WHERE id=1').run(JSON.stringify(envelope));
      const fk = this.#db.prepare('PRAGMA foreign_key_check').all();
      if (fk.length) fail('ONTOLOGY_STORE_CORRUPT', `Change validation failed: Foreign key violation in ${fk[0].table}`, 500);
      this.#db.exec('COMMIT');
      return { changed: totalChanged, count: items.length };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }
  // EGDESK_PERF_BOARD_SCALE-END
  close() { if (!this.#closed) { this.#db.close(); this.#closed = true; } }
}

export const openOntologyStore = options => new OntologyStore(options);
