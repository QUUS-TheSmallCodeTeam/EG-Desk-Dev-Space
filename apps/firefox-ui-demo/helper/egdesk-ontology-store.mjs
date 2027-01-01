import { compileDream } from './egdesk-membrain-dream-schema.mjs';
import { createHash, randomBytes } from 'node:crypto';
import { constants, closeSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hasSymlinkAncestorSync, isOwnedAndPrivate, isPrivateSqliteFile } from './egdesk-private-files.mjs';
import { assertPatchedSqliteRuntime, enableSqliteWalMode } from './egdesk-sqlite-runtime.mjs';
import { planSeedImport } from './egdesk-ontology-seed-plan.mjs';
import { capabilitySnapshotKey, capabilityView, capabilityWorkspace, planCapabilityChange, planCapabilitySnapshot } from './egdesk-ontology-capabilities.mjs';
import { findNearDuplicateSubjects, normalizeSubjectKey } from './egdesk-ontology-lint.mjs';
import { CORRECTED_VALUE_CODE, correctedValue, untoldFacts } from './egdesk-corrected-value.mjs';
import { UPKEEP_SOURCE, dateTakenBackIds, isExpiredNode, isPutAwayNode, validExpiresAt } from './egdesk-memory-expiry.mjs';
import { isRuleFact, mayPutAway } from './egdesk-memory-tidy.mjs';
import { relativeRootPath } from './egdesk-event-bus.mjs';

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
const STORE_PROHIBITED_STATES = new Set(['prohibited', 'forbidden', 'do_not_remember', 'forbid', 'prohibit', 'tombstoned', 'tombstone', 'prohibition', 'never']);
const normProhibitStoreKey = v => (typeof v === 'string' ? v.normalize('NFKC').trim().toLowerCase() : '');
function isHardProhibitedStoreNode(node) {
  return Boolean(node && typeof node === 'object' && (
    node.prohibited === true || node.forbidden === true || node.forbid === true || node.doNotRemember === true
    || STORE_PROHIBITED_STATES.has(normProhibitStoreKey(node.status))
    || STORE_PROHIBITED_STATES.has(normProhibitStoreKey(node.type))
    || STORE_PROHIBITED_STATES.has(normProhibitStoreKey(node.kind))
  ));
}
function isProhibitedStoreNode(node) {
  return Boolean(isHardProhibitedStoreNode(node) || (node && typeof node === 'object' && STORE_PROHIBITED_STATES.has(normProhibitStoreKey(node.memoryPolicy))));
}
function collectStoreBlockedIds(graph, ruleIds = rule => [rule?.factId ?? rule?.nodeId ?? rule?.targetId ?? rule?.id]) {
  const blocked = new Set();
  for (const list of [graph?.prohibitions, graph?.tombstones, graph?.doNotRemember, graph?.forbidRules]) {
    if (!Array.isArray(list)) continue;
    for (const rule of list) {
      for (const id of typeof rule === 'string' ? [rule] : ruleIds(rule)) {
        if (typeof id === 'string' && id.trim()) blocked.add(id.trim());
      }
    }
  }
  return blocked;
}
// A code-map turn has no agent-memory grant. Only standalone product documents
// qualify, including when the document itself has nested provenance.
function publicCodeDocument(row, workspace, blocked) {
  const node = JSON.parse(row.payload_json);
  if (node?.id !== row.concept_id || node.type !== row.type || node.path !== row.source_path ||
      !/^[a-z][a-z0-9._-]{0,119}$/i.test(node.id) || blocked.has(node.id) ||
      !/^ontology\/concepts\/[\p{L}\p{N}._/-]+\.md$/u.test(node.path) || node.path.split('/').includes('..') ||
      !['product_concept', 'canonical_concept', 'primitive', 'world'].includes(node.type)) return false;
  for (let item = node; item != null; item = item.provenance) {
    if (typeof item !== 'object' || Array.isArray(item) || isProhibitedStoreNode(item) ||
        item.scope != null || item.agentProfileId || item.ownerAgentId || item.redacted || item.hidden ||
        item.private || item.secret || item.capability || item.deleted || item.tombstone ||
        [item.status, item.kind, item.visibility, item.memoryPolicy, item.snapshotStatus].some(value =>
          ['private', 'secret', 'deleted', 'hidden'].includes(normProhibitStoreKey(value)) || STORE_PROHIBITED_STATES.has(normProhibitStoreKey(value))) ||
        (item.wikiWorkspace != null && item.wikiWorkspace !== workspace) ||
        ['subjectId', 'about', 'aboutConceptId', 'partId', 'targetId', 'snapshotId', 'snapshotDocId'].some(k => item[k] != null)) return false;
  }
  return true;
}
const factTargetOf = node => (typeof node?.about === 'string' && node.about) || (typeof node?.subjectId === 'string' && node.subjectId) || null;
// Same Agent, same thing, exact same characters already standing: forgetting or undoing does not bring the older row back beside it.
function standingSameValue(graph, node, excluding, restored) {
  if (!node || node.type !== 'fact' || typeof node.value !== 'string') return null;
  const about = factTargetOf(node);
  if (!about) return null;
  const owner = node.scope?.agentProfileId ?? null;
  const key = JSON.stringify([owner, about, node.value]);
  if (restored?.has(key) && restored.get(key)?.id !== node.id) return restored.get(key);
  const blocked = collectStoreBlockedIds(graph);
  return graph.nodes.find(other => other && other.id !== node.id && !excluding.has(other.id)
    && other.type === 'fact' && !other.supersededBy && !isPutAwayNode(other)
    && !isProhibitedStoreNode(other) && !blocked.has(other.id)
    && factTargetOf(other) === about
    && (other.scope?.agentProfileId ?? null) === owner
    && other.value === node.value) ?? null;
}
function checkExpiresAt(value) {
  if (value !== undefined && value !== null && !validExpiresAt(value)) fail('INVALID_ONTOLOGY_CHANGE', 'expiresAt must be an ISO date and time with a zone');
}
// A file as the source of a fact: only what the host itself read and counted (egdesk-memory-file-evidence.mjs), in the form the Agent wiki already uses for its sources.
function fileEvidenceRecord(evidence) {
  if (evidence === undefined || evidence === null) return {};
  const { rootId, relativePath, startLine, endLine, quote, fileSha256, mtimeMs } = plain(evidence) ? evidence : {};
  if (typeof rootId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(rootId) || !relativeRootPath(relativePath) || !Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine
    || typeof quote !== 'string' || !quote.trim() || quote.length > 2000 || !/^[0-9a-f]{64}$/.test(fileSha256 ?? '') || !Number.isFinite(mtimeMs)) fail('INVALID_ONTOLOGY_CHANGE', 'fileEvidence must be evidence the host verified');
  return { sourceRef: `file://${rootId}/${relativePath}`, fileEvidence: { rootId, relativePath, startLine, endLine, quote, fileSha256, mtimeMs } };
}
const SHELVE_REASONS = new Set(['duplicate', 'source_missing', 'said_outdated']);
function clipSafe(text, max, ellipsis = true) {
  if (typeof text !== 'string' || text.length <= max) return text;
  let end = ellipsis ? Math.max(1, max - 1) : max;
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1);
    const next = text.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  }
  return ellipsis ? `${text.slice(0, end)}…` : text.slice(0, end);
}
function conceptSlug(label, taken) {
  const base = clipSafe(label.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, ''), 40, false).replace(/-+$/g, '') || 'concept';
  let id = base;
  for (let index = 2; taken.has(id); index++) id = `${base}-${index}`;
  return id;
}
// A delayed edit/forbid addresses only the fact id. Undo removes the row and the
// log is bounded, so a label (even with a free numeric suffix) is not an identity.
const allocateFactId = taken => conceptSlug('fact-' + randomBytes(16).toString('hex'), taken);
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
export const CODE_LINK_RELATIONS = Object.freeze([
  'implemented_in',
  'documented_in',
  'tested_by',
  'configured_in',
  'affects',
  'verified_by',
  'refers_to',
]);
export const CODE_LINK_STATUSES = Object.freeze(['active', 'stale']);
export const CODE_LINK_CONFIRMATIONS = Object.freeze(['proposed', 'confirmed']);
const CODE_LINK_RELATION_SET = new Set(CODE_LINK_RELATIONS);
const CODE_LINK_STATUS_SET = new Set(CODE_LINK_STATUSES);
const CODE_LINK_CONFIRMATION_SET = new Set(CODE_LINK_CONFIRMATIONS);
const CODE_LINK_RESERVED_IDS = new Set(['stale', 'export']);
const CODE_LINK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CODE_LINK_REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CODE_LINK_FINGERPRINT_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const CODE_LINK_SOURCE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const CODE_LINK_COMMIT_RE = /^[0-9a-f]{7,64}$/i;
const CODE_LINK_CTRL_RE = /[\u0000-\u001f\u007f]/;
const CODE_LINK_TEXT_CTRL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const CODE_LINK_ENCODED_TRAVERSAL_RE = /%(?:2e|2f|5c)/i;
const CODE_LINK_URI_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const CODE_LINK_DRIVE_RE = /^[A-Za-z]:/;
const CODE_LINK_LINE_RANGE_RE = /^L([1-9]\d*)(?:-L?([1-9]\d*))?$/;
const CODE_LINK_SYMBOL_SEG_RE = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;
const CODE_LINK_SMUGGLE_BEARER_RE = /\b(Bearer|Basic)[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uD800-\uDFFF]+/giu;
const CODE_LINK_SMUGGLE_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uD800-\uDFFF]/gu;
const CODE_LINK_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/,
  /(?<![A-Za-z0-9])(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,})(?![A-Za-z0-9_-])/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})(?![A-Za-z0-9_])/,
  /\b(?:glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})(?![A-Za-z0-9_-])/,
  /(?<![A-Za-z0-9])(?:AIza[0-9A-Za-z_-]{20,}|ya29\.[A-Za-z0-9._-]{16,})(?![A-Za-z0-9._-])/,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?![A-Za-z0-9_=-])/,
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]{8,}=*(?=\s|$|["'`,;)\]}])/i,
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/"'<>?#:@]{1,128}:[^\s/"'<>?#@]{1,256}@/i,
  /(?:^|[\s;"'({[,])(?:set-)?cookie[ \t]*:[ \t]*\S+/i,
  /\b(?:aws_secret_access_key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|private[_-]?key|client[_-]?secret|webhook[_-]?secret|jwt[_-]?secret|session[_-]?secret|password|passwd|passphrase)[ \t]*[:=][ \t]*\S{4,}/i,
  /(?<![0-9](?:[kKmM]|만|천|백|억)?)(?:비밀번호|패스워드|비번|암호|인증번호|토큰|인증키|인증 키|API키|API 키|api키|api 키|(?:공인|공동|금융)인증서\s*암호)[ \t]{0,4}[:=][ \t]{0,4}\S{4,}/,
]);

export function containsCodeLinkSecret(value) {
  if (typeof value !== 'string' || !value) return false;
  const cleaned = value
    .replace(CODE_LINK_SMUGGLE_BEARER_RE, '$1 ')
    .replace(CODE_LINK_SMUGGLE_RE, '')
    .normalize('NFC');
  return CODE_LINK_SECRET_PATTERNS.some(re => re.test(cleaned));
}

function assertNoCodeLinkSecret(value) {
  if (typeof value === 'string' && containsCodeLinkSecret(value)) {
    fail('SECRET_POLICY_VIOLATION', 'Technical secrets cannot be stored in ontology code links', 400);
  }
}

function validateCodeLinkIdValue(raw, { required = true } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fail('INVALID_CODE_LINK', 'Code link id is required', 400);
    return null;
  }
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', 'Code link id must be a string', 400);
  assertNoCodeLinkSecret(raw);
  if (!CODE_LINK_ID_RE.test(raw) || raw.includes('..') || CODE_LINK_RESERVED_IDS.has(raw)) {
    fail('INVALID_CODE_LINK', 'Invalid code link id', 400);
  }
  return raw;
}

function validateCodeLinkConceptId(raw, { required = true } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fail('INVALID_CODE_LINK', 'conceptId is required', 400);
    return null;
  }
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', 'conceptId must be a string', 400);
  assertNoCodeLinkSecret(raw);
  if (!raw || raw !== raw.trim() || raw.length > 256 || CODE_LINK_CTRL_RE.test(raw)) {
    fail('INVALID_CODE_LINK', 'Invalid conceptId', 400);
  }
  return raw;
}

function validateCodeLinkRepoIdValue(raw, { required = true } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fail('INVALID_CODE_LINK', 'repoId is required', 400);
    return null;
  }
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', 'repoId must be a string', 400);
  assertNoCodeLinkSecret(raw);
  if (!CODE_LINK_REPO_ID_RE.test(raw) || raw.includes('..')) {
    fail('INVALID_CODE_LINK', 'Invalid repoId', 400);
  }
  return raw;
}

function validateCodeLinkFilePathValue(raw, { required = true } = {}) {
  if (raw === undefined || raw === null) {
    if (required) fail('INVALID_CODE_LINK_PATH', 'filePath is required', 400);
    return null;
  }
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK_PATH', 'filePath must be a string', 400);
  assertNoCodeLinkSecret(raw);
  if (!raw || raw !== raw.trim() || raw.length > 1024 || CODE_LINK_CTRL_RE.test(raw)
      || raw.includes('\\') || raw.includes('#') || raw.includes('?')
      || raw.startsWith('/') || raw.startsWith('~')
      || CODE_LINK_DRIVE_RE.test(raw) || CODE_LINK_URI_SCHEME_RE.test(raw)
      || CODE_LINK_ENCODED_TRAVERSAL_RE.test(raw)) {
    fail('INVALID_CODE_LINK_PATH', 'filePath must be a canonical repository-relative POSIX path', 400);
  }
  const normalized = relativeRootPath(raw);
  if (!normalized) fail('INVALID_CODE_LINK_PATH', 'filePath must stay inside the repository root', 400);
  return normalized;
}

function validateCodeLinkSymbolNameValue(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', 'symbolName must be a string or null', 400);
  assertNoCodeLinkSecret(raw);
  if (raw !== raw.trim() || raw.length > 256 || CODE_LINK_CTRL_RE.test(raw)
      || /\s/.test(raw) || raw.includes('/') || raw.includes('\\') || raw.includes('#') || raw.includes('..')) {
    fail('INVALID_CODE_LINK', 'Invalid symbolName', 400);
  }
  const lineMatch = CODE_LINK_LINE_RANGE_RE.exec(raw);
  if (lineMatch) {
    const start = Number(lineMatch[1]);
    const end = lineMatch[2] ? Number(lineMatch[2]) : start;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
      fail('INVALID_CODE_LINK', 'Invalid symbol line range', 400);
    }
    return raw;
  }
  const segments = raw.split(/(?:\.|::)/);
  if (!segments.length || segments.some(seg => !CODE_LINK_SYMBOL_SEG_RE.test(seg))) {
    fail('INVALID_CODE_LINK', 'symbolName must be a valid identifier, Class.method, or line range', 400);
  }
  return raw;
}

function validateCodeLinkNodeIdValue(raw) {
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK_PATH', 'nodeId must be a string', 400);
  assertNoCodeLinkSecret(raw);
  if (!raw || raw !== raw.trim() || raw.length > 1280 || CODE_LINK_CTRL_RE.test(raw)
      || /\s/.test(raw) || raw.includes('\\') || raw.includes('?')
      || raw.startsWith('/') || raw.startsWith('~')
      || CODE_LINK_DRIVE_RE.test(raw) || CODE_LINK_ENCODED_TRAVERSAL_RE.test(raw)) {
    fail('INVALID_CODE_LINK_PATH', 'Invalid nodeId', 400);
  }
  const hashIndex = raw.indexOf('#');
  if (hashIndex !== -1 && raw.indexOf('#', hashIndex + 1) !== -1) {
    fail('INVALID_CODE_LINK_PATH', 'nodeId may contain at most one # fragment', 400);
  }
  const base = hashIndex === -1 ? raw : raw.slice(0, hashIndex);
  const frag = hashIndex === -1 ? null : raw.slice(hashIndex + 1);
  if (!base || base.startsWith('/') || base.endsWith('/')) {
    fail('INVALID_CODE_LINK_PATH', 'Invalid nodeId base', 400);
  }
  if (/^(?:file|http|https|javascript|data|chrome|resource):/i.test(base)) {
    fail('INVALID_CODE_LINK_PATH', 'nodeId must not use a URI scheme', 400);
  }
  const parts = base.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..') || base.includes('..')) {
    fail('INVALID_CODE_LINK_PATH', 'nodeId must not escape the repository root', 400);
  }
  if (frag !== null) {
    if (!frag) fail('INVALID_CODE_LINK_PATH', 'nodeId symbol fragment must not be empty', 400);
    validateCodeLinkSymbolNameValue(frag);
  }
  return { nodeId: raw, base, frag };
}

function validateCodeLinkFingerprintValue(raw, { allowNull = true } = {}) {
  if (raw === undefined || raw === null) {
    if (!allowNull) fail('INVALID_CODE_LINK', 'fingerprint must be a string', 400);
    return null;
  }
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', 'fingerprint must be a string or null', 400);
  assertNoCodeLinkSecret(raw);
  if (!CODE_LINK_FINGERPRINT_RE.test(raw) || raw.includes('..')) {
    fail('INVALID_CODE_LINK', 'Invalid fingerprint', 400);
  }
  return raw;
}

function validateCodeLinkTextValue(raw, name, maxChars) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') fail('INVALID_CODE_LINK', `${name} must be a string or null`, 400);
  if (CODE_LINK_TEXT_CTRL_RE.test(raw)) fail('INVALID_CODE_LINK', `${name} contains forbidden control characters`, 400);
  assertNoCodeLinkSecret(raw);
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > maxChars) fail('INVALID_CODE_LINK', `${name} exceeds ${maxChars} characters`, 400);
  return trimmed;
}

function validateCodeLinkTimestamp(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'number' && Number.isFinite(raw)) return new Date(raw).toISOString();
  if (typeof raw === 'string' && !Number.isNaN(Date.parse(raw))) return new Date(raw).toISOString();
  fail('INVALID_CODE_LINK', 'Invalid timestamp', 400);
}

function assertNoSymlinkEscape(repoRoot, filePath) {
  if (repoRoot === undefined || repoRoot === null) return;
  if (typeof repoRoot !== 'string' || !repoRoot || !path.isAbsolute(repoRoot) || repoRoot.includes('\0')) {
    fail('INVALID_CODE_LINK_PATH', 'repoRoot must be an absolute directory path', 400);
  }
  let rootInfo;
  try { rootInfo = lstatSync(repoRoot); } catch { fail('INVALID_CODE_LINK_PATH', 'repoRoot does not exist', 400); }
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || hasSymlinkAncestorSync(repoRoot)) {
    fail('INVALID_CODE_LINK_PATH', 'repoRoot must not be or traverse a symbolic link', 400);
  }
  const canonicalRoot = realpathSync.native(repoRoot);
  let cursor = canonicalRoot;
  for (const segment of filePath.split('/')) {
    cursor = path.join(cursor, segment);
    let stat = null;
    try { stat = lstatSync(cursor); } catch (error) { if (error?.code !== 'ENOENT') fail('INVALID_CODE_LINK_PATH', 'filePath could not be verified under repoRoot', 400); }
    if (!stat) break;
    if (stat.isSymbolicLink()) fail('INVALID_CODE_LINK_PATH', 'filePath must not traverse or target a symbolic link', 400);
  }
  const resolved = path.resolve(canonicalRoot, filePath);
  if (resolved !== canonicalRoot && !resolved.startsWith(`${canonicalRoot}${path.sep}`)) {
    fail('INVALID_CODE_LINK_PATH', 'filePath escapes repoRoot', 400);
  }
}

function collectGraphAgentScopes(graph) {
  const scopes = new Set([null]);
  for (const node of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (typeof node?.scope?.agentProfileId === 'string' && node.scope.agentProfileId) scopes.add(node.scope.agentProfileId);
  }
  for (const row of Array.isArray(graph?.membrainLog) ? graph.membrainLog : []) {
    if (typeof row?.provenance?.agentProfileId === 'string' && row.provenance.agentProfileId) scopes.add(row.provenance.agentProfileId);
    for (const item of [...(row?.added ?? []), ...(row?.removed ?? [])]) {
      const id = item?.record?.scope?.agentProfileId;
      if (typeof id === 'string' && id) scopes.add(id);
    }
  }
  return scopes;
}

function checkCodeLinkProhibitions(graph, conceptId, values) {
  const expanded = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (!trimmed) continue;
    expanded.push(trimmed);
    if (trimmed.includes('\n')) {
      for (const line of trimmed.split('\n')) {
        const piece = line.trim();
        if (piece && piece !== trimmed) expanded.push(piece);
      }
    }
  }
  if (!expanded.length) return;
  const scopes = collectGraphAgentScopes(graph);
  const targets = [conceptId, null];
  for (const scope of scopes) {
    for (const target of targets) {
      forbidFactWrite(graph, scope, target, expanded, new Set());
    }
  }
}

function deterministicCodeLinkId(conceptId, repoId, nodeId) {
  return `cl-${sha256(JSON.stringify([conceptId, repoId, nodeId])).slice(0, 24)}`;
}

function rowToCodeLink(row) {
  return {
    id: row.id,
    conceptId: row.concept_id,
    repoId: row.repo_id,
    nodeId: row.node_id,
    filePath: row.file_path,
    symbolName: row.symbol_name ?? null,
    fingerprint: row.fingerprint ?? null,
    relation: row.relation,
    note: row.note ?? null,
    source: row.source,
    status: row.status,
    confirmation: row.confirmation,
    basis: row.basis ?? null,
    commitSha: row.commit_sha ?? null,
    declaredBy: row.declared_by ?? null,
    staleReason: row.stale_reason ?? null,
    staleAt: row.stale_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function canonicalCodeLinkJsonLine(link) {
  const ordered = {};
  for (const key of Object.keys(link).sort()) {
    if (link[key] !== undefined) ordered[key] = link[key];
  }
  return JSON.stringify(ordered);
}

const CODE_LINKS_SCHEMA = `
CREATE TABLE IF NOT EXISTS ontology_code_links (
  id TEXT PRIMARY KEY NOT NULL,
  concept_id TEXT NOT NULL REFERENCES ontology_concepts(id) ON DELETE CASCADE,
  repo_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  symbol_name TEXT,
  fingerprint TEXT,
  relation TEXT NOT NULL CHECK (relation IN ('implemented_in','documented_in','tested_by','configured_in','affects','verified_by','refers_to')),
  note TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','stale')),
  confirmation TEXT NOT NULL DEFAULT 'proposed' CHECK (confirmation IN ('proposed','confirmed')),
  basis TEXT,
  commit_sha TEXT,
  declared_by TEXT,
  stale_reason TEXT,
  stale_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(concept_id, repo_id, node_id)
);
CREATE INDEX IF NOT EXISTS ontology_code_links_concept ON ontology_code_links(concept_id, status, repo_id, node_id);
CREATE INDEX IF NOT EXISTS ontology_code_links_repo_file ON ontology_code_links(repo_id, file_path, node_id);
CREATE INDEX IF NOT EXISTS ontology_code_links_repo_node ON ontology_code_links(repo_id, node_id);
CREATE INDEX IF NOT EXISTS ontology_code_links_status ON ontology_code_links(status, repo_id, concept_id);
`;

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
${CODE_LINKS_SCHEMA}
`;

function safePath(dbPath, readOnly) {
  if (readOnly && dbPath === ':memory:') fail('INVALID_STORE_SCOPE', 'An existing database is required');
  if (dbPath === ':memory:') return { filename: dbPath, created: true };
  if (typeof dbPath !== 'string' || !dbPath || !path.isAbsolute(dbPath) || dbPath.includes('\0') || /[\\/]$/.test(dbPath)) fail('INVALID_STORE_SCOPE', 'An absolute dbPath is required');
  const cleanDbPath = path.resolve(dbPath);
  const baseName = path.basename(cleanDbPath);
  const parent = path.dirname(cleanDbPath);
  if (!baseName || baseName === '.' || baseName === '..') fail('INVALID_STORE_SCOPE', 'An absolute dbPath is required');
  if (hasSymlinkAncestorSync(parent)) fail('INVALID_STORE_SCOPE', 'Ontology directory must be private and not a symlink');
  let existingParent = null;
  try { existingParent = lstatSync(parent); } catch (error) { if (error?.code !== 'ENOENT') fail('INVALID_STORE_SCOPE', 'Ontology directory must be private and not a symlink'); }
  if (existingParent && (!existingParent.isDirectory() || existingParent.isSymbolicLink())) fail('INVALID_STORE_SCOPE', 'Ontology directory must be private and not a symlink');
  if (!existingParent && readOnly) fail('INVALID_STORE_SCOPE', 'Ontology directory does not exist');
  if (!existingParent) mkdirSync(parent, { recursive: true, mode: 0o700 });
  const info = lstatSync(parent);
  const canonical = realpathSync.native(parent);
  if (!info.isDirectory() || info.isSymbolicLink() || !isOwnedAndPrivate(canonical, info, 0o077)) fail('INVALID_STORE_SCOPE', 'Ontology directory must be private and not a symlink');
  const filename = path.join(canonical, baseName);
  const check = target => {
    try {
      const stat = lstatSync(target);
      if (!stat.isFile() || stat.nlink !== 1 || !isOwnedAndPrivate(target, stat, 0o077)) fail('INVALID_STORE_SCOPE', 'Ontology files must be private, unlinked regular files');
      return stat;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (!isPrivateSqliteFile(`${filename}${suffix}`, { ephemeral: true })) fail('INVALID_STORE_SCOPE', 'Ontology files must be private, unlinked regular files');
  }
  const existing = check(filename);
  if (readOnly) {
    if (!existing?.size) fail('INVALID_STORE_SCOPE', 'An existing database is required');
    return { filename, created: false };
  }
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

function buildNodePatch(node, updates) {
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
  #correctedValues;
  // correctedValues (flag EGDESK_MEMBRAIN_CORRECTED_VALUES, default off; only with EGDESK_MEMBRAIN_CONFLICT): () => true while a value the person corrected is watched for when a fact is written, and told only as
  // what the current one was before (the readers see it on the graph: correctedValues.on). Off: what is written, forgotten and read is what it was without it.
  constructor({ dbPath, fastOpen = false, correctedValues = null, readOnly = false } = {}) { // EGDESK_PERF_FAST_BRIDGE_BOOT (default off)
    this.#correctedValues = typeof correctedValues === 'function' ? correctedValues : null;
    // Must precede opening or creating any persistent file; never bypassed in tests.
    this.#runtime = assertPatchedSqliteRuntime();
    if (typeof readOnly !== 'boolean') fail('INVALID_STORE_SCOPE', 'readOnly must be a boolean');
    const location = safePath(dbPath, readOnly);
    this.dbPath = location.filename;
    try {
      // A preview must neither upgrade an older profile nor ignore pending WAL pages.
      const immutable = readOnly && !lstatSync(this.dbPath + '-wal', { throwIfNoEntry: false })?.size;
      const file = immutable ? new URL(pathToFileURL(this.dbPath).href + '?immutable=1') : this.dbPath;
      this.#db = new DatabaseSync(file, { readOnly });
      this.#db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      this.#db.exec(readOnly ? 'PRAGMA query_only=ON; BEGIN' : 'PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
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
      if (readOnly) return;
      if (this.dbPath !== ':memory:' && enableSqliteWalMode(this.#db) !== 'wal') fail('STORE_OPEN_FAILED', 'WAL could not be enabled', 500);
      this.#db.exec('PRAGMA synchronous=FULL;');
      // Existing user_version=1 stores created before R1 receive ontology_code_links safely
      // after passing integrity checks, while keeping PRAGMA user_version pinned at 1.
      if (!this.#hasCodeLinksTable()) {
        this.#db.exec('BEGIN IMMEDIATE');
        this.#db.exec(CODE_LINKS_SCHEMA);
        this.#db.exec('COMMIT');
      }
    } catch (cause) {
      try { this.#db?.exec('ROLLBACK'); } catch { /* no transaction, preserve original error */ }
      try { this.#db?.close(); } catch { /* preserve original error */ }
      this.#closed = true;
      if (cause.code && !cause.code.startsWith('ERR_')) throw cause;
      fail('ONTOLOGY_STORE_CORRUPT', 'Ontology store could not be opened; existing data was not reset', 500, cause);
    }
  }
  #watching() { return this.#correctedValues?.() === true; }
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
  #codeLinksTableEntry() { return this.#db.prepare("SELECT type FROM sqlite_master WHERE name='ontology_code_links'").get(); }
  #hasCodeLinksTable() { return this.#codeLinksTableEntry()?.type === 'table'; }
  #ensureCodeLinksTable() {
    const entry = this.#codeLinksTableEntry();
    if (entry && entry.type !== 'table') fail('ONTOLOGY_STORE_CORRUPT', 'ontology_code_links is not a regular table', 500);
    if (!entry) this.#db.exec(CODE_LINKS_SCHEMA);
  }

  readGraph() {
    return this.#readGraph();
  }

  // Read the normalized columns in the same SQLite snapshot as the JSON.
  // A changed SQL-only source or declarer cannot grant a product-map link.
  readGraphForMap() {
    const checked = { nodes: new Set(), edges: new Set() };
    return { graph: this.#readGraph(checked), checked };
  }

  #readGraph(checked = null) {
    this.#open();
    return this.#read(() => { try {
      const row = this.#db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get();
      if (!row) return null;
      const graph = JSON.parse(row.envelope_json);
      for (const [name, [table, columns]] of Object.entries(COLLECTIONS)) {
        const fields = checked?.[name] ? Object.entries(columns) : [];
        const select = [...fields.map(([column]) => column), 'payload_json'].join(',');
        graph[name] = this.#db.prepare(`SELECT ${select} FROM ${table} ORDER BY position`).all().map(row => {
          const item = JSON.parse(row.payload_json);
          if (fields.length && fields.every(([column, key]) => row[column] === (item[key] ?? null))) checked[name].add(item.id);
          return item;
        });
      }
      // The mark the readers go by; written back with the next change, so a chain found broken stays so when the log row that says it is gone.
      if (this.#watching()) graph.correctedValues = { on: true, ...untoldFacts(graph) }; else if (graph.correctedValues) graph.correctedValues.on = false;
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
      const codeLinksEntry = this.#codeLinksTableEntry();
      if (codeLinksEntry && codeLinksEntry.type !== 'table') issues.push('ontology_code_links is not a regular table');
      const codeLinkCount = codeLinksEntry?.type === 'table' ? this.#db.prepare('SELECT COUNT(*) AS n FROM ontology_code_links').get().n : 0;
      if (!graph && (sourceRows.length || codeLinkCount || Object.values(this.#counts()).some(Boolean))) issues.push('Uninitialized store contains data; reseeding refused');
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
          const codeLinkCount = this.#hasCodeLinksTable() ? this.#db.prepare('SELECT COUNT(*) AS n FROM ontology_code_links').get().n : 0;
          if (sourceCount || codeLinkCount || Object.values(this.#counts()).some(Boolean)) issues.push('Uninitialized store contains data; reseeding refused');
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
        this.#refuseCorrected(graph, { about: record.about, owner: record.scope?.agentProfileId ?? null, values: [record.value, record.displayFact], said: (entry.provenance?.evidence ?? []).map(item => item?.quote ?? '').join('\n') });
        if (reserved.has(record.id)) fail('MEMORY_PROHIBITED', 'prohibited', 409);
      }
      this.#writeChanges(graph, entry.changes, 'after', entry); this.#db.exec('COMMIT'); return { changeId: entry.changeId };
    } catch (e) { this.#db.exec('ROLLBACK'); throw e; }
  }
  // A write that says again a value the person had corrected is refused only without any words from the person (an engine or Agent writing back on its own).
  // With the person's message it is written like any other fact, never dropped by text heuristics: whether it replaces the current one is the decision model's answer, and without that answer both stand.
  #refuseCorrected(graph, { about, owner = null, values, said }) {
    if (!this.#watching() || (typeof said === 'string' && said.trim())) return;
    const list = values.filter(value => typeof value === 'string' && value.trim());
    if (correctedValue(graph, { about, owner, values: list })) fail(CORRECTED_VALUE_CODE, 'This value was corrected; it cannot be written back without the person\'s words', 409);
  }
  #withVerifiedGraphTx(
    fn,
    {
      expectedGraphHash,
      provenance,
      deferForeignKeys = false,
      hashMismatchMessage = 'The ontology changed after this proposal was made',
    } = {},
  ) {
    if (provenance !== undefined && !plain(provenance)) fail('INVALID_ONTOLOGY_CHANGE', 'provenance must be an object');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (deferForeignKeys) this.#db.exec('PRAGMA defer_foreign_keys=ON');
      const check = this.integrity();
      if (!check.ok) fail('ONTOLOGY_STORE_CORRUPT', `Change refused: ${check.issues.join('; ')}`, 500);
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      if (expectedGraphHash !== undefined && sha256(JSON.stringify(graph)) !== expectedGraphHash) {
        fail('ONTOLOGY_CHANGED_SINCE', hashMismatchMessage, 409);
      }
      let rolledBack = false;
      const rollback = () => {
        if (!rolledBack) {
          rolledBack = true;
          this.#db.exec('ROLLBACK');
        }
      };
      const result = fn(graph, { rollback });
      if (!rolledBack) this.#db.exec('COMMIT');
      return result;
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  // ---- Memory upkeep (flag EGDESK_MEMORY_UPKEEP, default off; the only caller is egdesk-memory-upkeep.mjs) ----
  // Nothing is deleted: a fact gets a status and a date, its words stay, and revertChange() takes the marks off byte for byte (absentBefore).
  #upkeepEntry(kind, provenance, changes, extra = {}) {
    return { changeId: `chg-${sha256(`${kind}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`, at: new Date().toISOString(), kind, subjectId: null, snapshotId: null,
      provenance: JSON.parse(jsonText({ source: UPKEEP_SOURCE, auto: true, ...provenance })), changes, ...extra };
  }
  // Facts whose expiresAt has passed are marked status 'expired'. With none due the store is not written and no log row is made.
  // One the person took back (the change that put it away was reverted) is not put away again: its due time is dropped instead (reads leave it aside from the moment it was taken back).
  expireOverdueFacts({ nowMs = Date.now(), provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    if (!Number.isFinite(nowMs)) fail('INVALID_ONTOLOGY_CHANGE', 'nowMs must be a time');
    const noop = { status: 'noop', expiredCount: 0, expiredIds: [] };
    const overdue = graph => { const blocked = collectStoreBlockedIds(graph);
      return (graph?.nodes ?? []).filter(node => node?.type === 'fact' && !node.supersededBy && node.status !== 'expired' && !isPutAwayNode(node) && isExpiredNode(node, nowMs) && !isProhibitedStoreNode(node) && !blocked.has(node.id)); };
    if (!overdue(this.readGraph()).length) return noop;
    return this.#withVerifiedGraphTx(graph => {
      const list = overdue(graph);
      if (!list.length) return noop;
      const takenBack = dateTakenBackIds(graph);
      const kept = list.filter(node => takenBack.has(node.id)), due = list.filter(node => !takenBack.has(node.id));
      if (kept.length) {
        const changes = kept.map(node => buildNodePatch(node, { expiresAt: null }));
        this.#writeChanges(graph, changes, 'after', this.#upkeepEntry('memory_restore', provenance, changes, { reason: 'expiry_taken_back' }));
      }
      const result = { status: due.length ? 'expired' : 'kept', expiredCount: due.length, expiredIds: due.map(node => node.id), ...(kept.length ? { keptIds: kept.map(node => node.id) } : {}) };
      if (!due.length) return result;
      const expiredAt = new Date(nowMs).toISOString();
      const changes = due.map(node => buildNodePatch(node, { status: 'expired', expiredAt }));
      const entry = this.#upkeepEntry('expire_overdue', provenance, changes);
      this.#writeChanges(graph, changes, 'after', entry);
      return { ...result, changeId: entry.changeId };
    }, { expectedGraphHash, provenance });
  }

  // items: [{ id, reason: 'duplicate' | 'source_missing' | 'said_outdated', keptBy?, evidence? }]. Each is asked again inside the transaction: only an automatic record nobody confirmed is put away
  // (a rule only when the person's own words say so), and never one the person took back. One change record for the whole batch.
  shelveFacts({ items, provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    if (!Array.isArray(items) || items.length > 500) fail('INVALID_ONTOLOGY_CHANGE', 'items must be a list of at most 500');
    for (const item of items) { textId(item?.id, 'items.id'); if (!SHELVE_REASONS.has(item.reason)) fail('INVALID_ONTOLOGY_CHANGE', 'Unknown reason to put a fact away'); }
    if (!items.length) return { status: 'noop', shelvedIds: [], skipped: [] };
    return this.#withVerifiedGraphTx(graph => {
      const byId = new Map(graph.nodes.map(node => [node.id, node])), blocked = collectStoreBlockedIds(graph);
      const takenBack = new Set((graph.membrainLog ?? []).filter(row => row?.kind === 'memory_shelve' && row.revertedAt).flatMap(row => (row.changes ?? []).map(change => change.key)));
      const skipped = [], changes = [], shelvedAt = new Date().toISOString();
      for (const { id, reason, keptBy, evidence } of items) {
        const node = byId.get(id), skip = why => skipped.push({ id, reason: why });
        if (node?.type !== 'fact' || isProhibitedStoreNode(node) || blocked.has(id)) skip('unknown_fact');
        else if (node.supersededBy || isPutAwayNode(node) || changes.some(change => change.key === id)) skip('already_away');
        else if (node.keptByPerson === true || takenBack.has(id)) skip('taken_back');
        else if (isRuleFact(graph, node) && reason !== 'said_outdated') skip('rule_requires_user_speech');
        else if (!mayPutAway(graph, node, { rules: reason === 'said_outdated' })) skip('protected_by_person');
        else changes.push(buildNodePatch(node, { status: 'shelved', shelvedAt, shelvedReason: reason, ...(typeof keptBy === 'string' ? { shelvedKeptBy: keptBy } : {}), ...(plain(evidence) ? { shelvedEvidence: JSON.parse(jsonText(evidence)) } : {}) }));
      }
      if (!changes.length) return { status: 'noop', shelvedIds: [], skipped };
      const entry = this.#upkeepEntry('memory_shelve', provenance, changes);
      this.#writeChanges(graph, changes, 'after', entry);
      return { status: 'shelved', changeId: entry.changeId, shelvedIds: changes.map(change => change.key), skipped };
    }, { expectedGraphHash, provenance });
  }

  // Brings a fact that was put away back. keep (the person asked): it is not put away again, for its date either, and a due time that has passed by nowMs goes, whatever it was put away for.
  // Without keep (its reason to be away is gone) the date still counts, unless the date was the reason.
  restoreFact({ factId, keep = true, nowMs = Date.now(), provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(factId, 'factId');
    return this.#withVerifiedGraphTx(graph => {
      const node = graph.nodes.find(item => item.id === factId);
      if (node?.type !== 'fact' || isProhibitedStoreNode(node) || collectStoreBlockedIds(graph).has(factId)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      if (!isPutAwayNode(node)) return { status: 'noop', factId };
      const cleared = Object.fromEntries(['expiredAt', 'shelvedAt', 'shelvedReason', 'shelvedKeptBy', 'shelvedEvidence'].filter(field => Object.hasOwn(node, field)).map(field => [field, null]));
      const changes = [buildNodePatch(node, { status: null, ...cleared, ...(node.status === 'expired' || (keep === true && isExpiredNode(node, nowMs)) ? { expiresAt: null } : {}), ...(keep === true ? { keptByPerson: true } : {}) })];
      const entry = this.#upkeepEntry('memory_restore', provenance, changes);
      this.#writeChanges(graph, changes, 'after', entry);
      return { status: 'restored', factId, changeId: entry.changeId };
    }, { expectedGraphHash, provenance });
  }

  // Two facts of the same thing say different things and nothing written says so: only the disagreement is added, in the form applyFactNote() gives it. Neither fact changes.
  noteDisagreement({ factId, againstId, provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(factId, 'factId'); textId(againstId, 'againstId');
    return this.#withVerifiedGraphTx(graph => {
      const blocked = collectStoreBlockedIds(graph), find = id => graph.nodes.find(node => node.id === id && node.type === 'fact' && !node.supersededBy && !isProhibitedStoreNode(node) && !blocked.has(id));
      const fact = find(factId), against = find(againstId);
      if (!fact || !against || fact === against || factTargetOf(fact) !== factTargetOf(against) || (fact.scope?.agentProfileId ?? null) !== (against.scope?.agentProfileId ?? null)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      if (graph.edges.some(edge => edge.relation === 'contradicts' && ((edge.source === factId && edge.target === againstId) || (edge.source === againstId && edge.target === factId)))) return { status: 'noop' };
      const entry = this.#upkeepEntry('memory_disagreement', provenance, [], { aboutConceptId: factTargetOf(fact) });
      const link = { id: `${factId}:contradicts:${againstId}`, source: factId, target: againstId, relation: 'contradicts', declaredBy: null, kind: 'contradicts', at: entry.at, newSource: { changeId: entry.changeId }, oldSource: null };
      entry.added = [{ collection: 'edges', key: link.id, record: link }];
      this.#writeChanges(graph, [], 'after', entry);
      return { status: 'noted', changeId: entry.changeId };
    }, { expectedGraphHash, provenance });
  }

  readCapabilities({root} = {}) {
    const graph = this.readGraph();
    if (!graph) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
    return { graphHash: sha256(JSON.stringify(graph)), ...capabilityView(graph, {root}) };
  }

  // Host-side measurements use the store directly. The HTTP entry point has a
  // separate, closed set of probes and accepts no client-authored observation.
  recordCapability({ record, expectedGraphHash } = {}, {root} = {}) {
    this.#open();
    if (typeof expectedGraphHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedGraphHash)) fail('CAPABILITY_INVALID', 'A graph revision is required');
    return this.#withVerifiedGraphTx(graph => {
      const result = planCapabilityChange(graph, record, capabilityWorkspace(root));
      if (result.unchanged) return { ...result, graphHash: expectedGraphHash };
      const { id, subjectId, snapshotId, changes, added } = result;
      const changeId = 'chg-' + randomBytes(8).toString('hex');
      const entry = { changeId, kind: 'capability_evidence', at: new Date().toISOString(), subjectId, snapshotId,
        provenance: { source: record.source, sourceHash: record.sourceHash }, changes, added };
      this.#writeChanges(graph, changes, 'after', entry);
      const committed = this.readCapabilities({root});
      if (!committed.records.some(row => row.id === id)) fail('CAPABILITY_UNAVAILABLE', 'Evidence is not public', 409);
      return { changeId, id, subjectId, snapshotId, graphHash: committed.graphHash };
    }, { expectedGraphHash, deferForeignKeys: true });
  }

  // Explicitly compose verified occurrences on the host. The API that accepts
  // untrusted document text cannot promote it to a measured part of a system.
  recordCapabilitySnapshot(input, { root } = {}) {
    this.#open();
    const expectedGraphHash = input?.expectedGraphHash;
    if (typeof expectedGraphHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedGraphHash)) fail('CAPABILITY_INVALID', 'A graph revision is required');
    return this.#withVerifiedGraphTx(graph => {
      const result = planCapabilitySnapshot(graph, input, {root});
      if (result.unchanged) return {...result,graphHash:expectedGraphHash};
      const {id,subjectId,snapshotId,changes,added} = result;
      const changeId = 'chg-' + randomBytes(8).toString('hex');
      const entry = {changeId,kind:'capability_snapshot',at:new Date().toISOString(),subjectId,snapshotId,
        provenance:{source:'ontology'},changes,added};
      this.#writeChanges(graph, changes, 'after', entry);
      const committed=this.readGraph();
      return {changeId,id,subjectId,snapshotId,graphHash:sha256(JSON.stringify(committed))};
    }, { expectedGraphHash, deferForeignKeys: true });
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
        if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.normalize('NFC').length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
        if (typeof conceptBody !== 'string' || !conceptBody.trim() || conceptBody.length > MAX_BODY_CHARS || conceptBody.includes('\0')) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept needs a short text');
        if (summary !== undefined && (typeof summary !== 'string' || summary.length > 400)) fail('INVALID_ONTOLOGY_CHANGE', 'A new concept summary must be short text');
      }
    }
    return this.#withVerifiedGraphTx(graph => {
      const target = graph.snapshots.find(item => item.snapshotId === snapshotId);
      if (!target) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown snapshot', 404);
      if (target.timeSlice !== 'future' || target.status !== 'planned') fail('ONTOLOGY_CHANGE_REFUSED', 'Only a planned snapshot can change', 409);
      // Completing or editing free text cannot produce a typed measurement or
      // change its recorded source. Cancellation can safely retain that source.
      if (kind !== 'cancel' && graph.nodes.some(n => n.id === target.id && (n.capability || n.capabilitySubject))) {
        fail('ONTOLOGY_CHANGE_REFUSED', 'Record a new capability plan or observation with its source', 409);
      }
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
          to = { id, label, type: from.type, layer: from.layer, summary: summary ?? clipSafe(firstLine, 160),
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
        if (oldDoc?.capability || oldDoc?.capabilitySubject) fail('ONTOLOGY_CHANGE_REFUSED', 'A capability observation needs new measured evidence', 409);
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
      return { changeId: entry.changeId, kind, subjectId: entry.subjectId, snapshotId, changed: changes.length + added.length };
    }, { expectedGraphHash });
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
    return this.#withVerifiedGraphTx(graph => {
      const target = graph.snapshots.find(item => item.snapshotId === snapshotId);
      if (!target) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown snapshot', 404);
      const doc = graph.nodes.find(node => node.id === target.id);
      const id = conceptSlug(`agent-${label}`, new Set(graph.nodes.map(node => node.id)));
      const firstLine = body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? label;
      const record = { id, label, type: 'agent_note', layer: doc?.layer ?? 'virtual', summary: summary ?? clipSafe(firstLine, 160),
        aliases: [], abbreviations: {}, path: `ontology/agent-notes/${id}.md`, ontologyPath: `agent-notes/${id}.md`, relations: {}, relationEdges: [], viewCells: [],
        subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
        body, scope: { agentProfileId, agentLabel }, about: snapshotId };
      const entry = {
        changeId: `chg-${sha256(`${provenance.confirmationId}\0${snapshotId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: 'agent_note', transition: kind, subjectId: target.subjectId, snapshotId,
        provenance: JSON.parse(jsonText({ ...provenance, scope: 'agent', agentProfileId })), changes: [], added: [{ collection: 'nodes', key: id, record }],
      };
      this.#writeChanges(graph, [], 'after', entry);
      return { changeId: entry.changeId, kind: 'agent_note', subjectId: entry.subjectId, snapshotId, changed: 1, nodeId: id };
    }, { expectedGraphHash });
  }

  // Round l (L114, flag EGDESK_MEMBRAIN_FACTS): a concrete fact the person said about a concept the graph already has. One new concept node (type 'fact', about = the concept's id,
  // value = the person's words verbatim) and one edge fact --about--> concept are added in one transaction; nothing else changes. With scope { agentProfileId, agentLabel } the
  // node is that Agent's own record (L104), else common. The change record lists both rows in `added`, so revertChange() deletes exactly them again.
  // Round m (L169, flag EGDESK_MEMBRAIN_NEW_THING): instead of aboutConceptId, newConcept { label, body } creates the thing the fact is about (a concept_handle node, layer runtime, scope as the fact's) in the
  // same transaction; the change record's `added` then lists the concept, the fact and the edge, so revertChange() removes all three.
  // Round o (lane ONTOCONFLICT, flag EGDESK_MEMBRAIN_CONFLICT): conflict { mode: 'replace'|'conflict', priors: [{ id, source }] } (aboutConceptId only, at most 3 earlier facts of the same thing and scope) adds, in the SAME change record,
  // one edge new fact --supersedes--> earlier fact (mode replace: the earlier node also gets supersededBy / supersededAt; its value and text stay) or --contradicts--> (mode conflict: both stay, nothing else changes).
  // The edge carries the date and both sources. Existing formats only (edge payload and node payload are free JSON); revertChange() puts the earlier node back byte for byte (absentBefore) and removes the edges.
  // expiresAt (flag EGDESK_MEMORY_UPKEEP): when the fact stops being told; the key is absent when it is not given.
  // fileEvidence (same flag): the saved file the value was read from, as the host verified it.
  // said (only read while correctedValues is on): the person's words this fact was made from. A value the person had corrected is refused without them.
  applyFactNote({ aboutConceptId, newConcept, label, text, displayFact, scope = null, provenance, expectedGraphHash, conflict = null, said = null, expiresAt, fileEvidence } = {}) {
    this.#open();
    checkExpiresAt(expiresAt);
    const fromFile = fileEvidenceRecord(fileEvidence);
    if (newConcept !== undefined) {
      if (aboutConceptId !== undefined) fail('INVALID_ONTOLOGY_CHANGE', 'give aboutConceptId or newConcept, not both');
      if (!plain(newConcept) || typeof newConcept.label !== 'string' || !newConcept.label.trim() || newConcept.label !== newConcept.label.trim() || newConcept.label.normalize('NFC').length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(newConcept.label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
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
    return this.#withVerifiedGraphTx(graph => {
      const taken = new Set(graph.nodes.map(node => node.id));
      let target, createdThing = null;
      if (newConcept !== undefined) {
        const thingId = conceptSlug(newConcept.label, taken); taken.add(thingId);
        const thingLine = newConcept.body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? newConcept.label;
        createdThing = { id: thingId, label: newConcept.label, type: 'concept_handle', layer: 'runtime', summary: clipSafe(thingLine, 160), aliases: [], abbreviations: {},
          path: 'ontology/concepts/' + thingId + '.md', ontologyPath: 'concepts/' + thingId + '.md', relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null,
          continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: newConcept.body.trim(), ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
        target = createdThing; aboutConceptId = thingId;
      } else {
        target = graph.nodes.find(node => node.id === aboutConceptId);
        if (!target || target.snapshotId != null || target.timeSlice != null || target.type === 'fact' || target.type === 'agent_note') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
        if (isProhibitedStoreNode(target) || collectStoreBlockedIds(graph).has(target.id)) fail('ONTOLOGY_CHANGE_REFUSED', 'Prohibited concept cannot receive facts', 409);
        if (target.scope != null && !(scope && target.scope.agentProfileId === scope.agentProfileId)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
      }
      forbidFactWrite(graph, scope?.agentProfileId, aboutConceptId, [text, cleanDisplayFact], taken);
      if (!createdThing) this.#refuseCorrected(graph, { about: aboutConceptId, owner: scope?.agentProfileId ?? null, values: [text, cleanDisplayFact], said });
      const id = allocateFactId(taken);
      const firstLine = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? label;
      const record = { id, label, type: 'fact', layer: target.layer ?? 'virtual', summary: clipSafe(firstLine, 160),
        aliases: [], abbreviations: {}, path: 'ontology/facts/' + id + '.md', ontologyPath: 'facts/' + id + '.md', relations: {}, relationEdges: [], viewCells: [],
        subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
        body: '# ' + label + '\n\n' + text.trim(), about: aboutConceptId, value: text.trim(),
        ...(cleanDisplayFact ? { displayFact: cleanDisplayFact } : {}),
        ...(expiresAt == null ? {} : { expiresAt }), ...fromFile,
        ...(fromFile.fileEvidence && provenance.judged?.kind === 'guide' ? { rule: true } : {}), // the change log is bounded: a rule taken from a file says so itself, or the file could change it later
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
          const by = provenance.source === UPKEEP_SOURCE ? { supersededSource: UPKEEP_SOURCE } : {}; // isReplacedByUpkeep
          if (conflict.mode === 'replace') entry.changes.push({ collection: 'nodes', key: old.id, before: {}, after: { supersededBy: id, supersededAt: entry.at, ...by }, absentBefore: ['supersededBy', 'supersededAt', ...Object.keys(by)] });
        }
      }
      this.#writeChanges(graph, entry.changes, 'after', entry);
      return { changeId: entry.changeId, kind: 'fact_note', aboutConceptId, changed: createdThing ? 3 : 2, nodeId: id, ...(createdThing ? { thingId: createdThing.id } : {}) };
    }, { expectedGraphHash });
  }

  // Round m (L182, flag EGDESK_MEMBRAIN_MULTI_THING): one message states facts about several things. things: [{ aboutConceptId } | { newConcept: { label, body } }, each with label and text], at most 6, written in
  // ONE transaction and ONE change record whose `added` lists every new concept, fact node and about edge, so revertChange() removes them all at once. A thing may be attached by id (an existing concept) or
  // created; two entries naming the same concept are refused. Scope and checks are those of applyFactNote.
  // While correctedValues is on, only a line that brings back a value the person forgot is left out and the rest is written (skippedCount); a record of nothing else is refused.
  applyFactNotes({ things, scope = null, provenance, expectedGraphHash, said = null } = {}) {
    this.#open();
    if (!Array.isArray(things) || things.length < 1 || things.length > 6) fail('INVALID_ONTOLOGY_CHANGE', 'A multi-thing fact needs 1..6 things');
    for (const item of things) {
      if (!plain(item)) fail('INVALID_ONTOLOGY_CHANGE', 'Each thing must be an object');
      if (item.newConcept !== undefined) {
        const concept = item.newConcept;
        if (item.aboutConceptId !== undefined) fail('INVALID_ONTOLOGY_CHANGE', 'give aboutConceptId or newConcept, not both');
        if (!plain(concept) || typeof concept.label !== 'string' || !concept.label.trim() || concept.label !== concept.label.trim() || concept.label.normalize('NFC').length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(concept.label)) fail('INVALID_ONTOLOGY_CHANGE', 'A new thing needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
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
    return this.#withVerifiedGraphTx(graph => {
      const taken = new Set(graph.nodes.map(node => node.id));
      const added = [], aboutIds = [], seen = new Set();
      let createdCount = 0, skippedCount = 0, leftOut = null;
      for (const item of things) {
        let target, aboutConceptId;
        if (item.newConcept !== undefined) {
          const concept = item.newConcept;
          const thingId = conceptSlug(concept.label, taken); taken.add(thingId);
          const thingLine = concept.body.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? concept.label;
          target = { id: thingId, label: concept.label, type: 'concept_handle', layer: 'runtime', summary: clipSafe(thingLine, 160), aliases: [], abbreviations: {},
            path: 'ontology/concepts/' + thingId + '.md', ontologyPath: 'concepts/' + thingId + '.md', relations: {}, relationEdges: [], viewCells: [], subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null,
            continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [], body: concept.body.trim(), ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
          aboutConceptId = thingId;
        } else {
          aboutConceptId = item.aboutConceptId;
          target = graph.nodes.find(node => node.id === aboutConceptId);
          if (!target || target.snapshotId != null || target.timeSlice != null || target.type === 'fact' || target.type === 'agent_note') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
          if (isProhibitedStoreNode(target) || collectStoreBlockedIds(graph).has(target.id)) fail('ONTOLOGY_CHANGE_REFUSED', 'Prohibited concept cannot receive facts', 409);
          if (target.scope != null && !(scope && target.scope.agentProfileId === scope.agentProfileId)) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown concept', 404);
          if (seen.has(aboutConceptId)) fail('INVALID_ONTOLOGY_CHANGE', 'Two facts name the same thing; give one fact per thing');
        }
        seen.add(aboutConceptId);
        try {
          forbidFactWrite(graph, scope?.agentProfileId, aboutConceptId, [item.text, item.displayFact], taken);
          if (item.newConcept === undefined) this.#refuseCorrected(graph, { about: aboutConceptId, owner: scope?.agentProfileId ?? null, values: [item.text, item.displayFact], said });
        } catch (error) {
          if (!this.#watching() || error?.code !== 'MEMORY_PROHIBITED') throw error;
          leftOut = error; skippedCount += 1; continue;
        }
        if (item.newConcept !== undefined) { added.push({ collection: 'nodes', key: aboutConceptId, record: target }); createdCount += 1; }
        aboutIds.push(aboutConceptId);
        const id = allocateFactId(taken); taken.add(id);
        const text = item.text.trim();
        const firstLine = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? item.label;
        const record = { id, label: item.label, type: 'fact', layer: target.layer ?? 'virtual', summary: clipSafe(firstLine, 160),
          aliases: [], abbreviations: {}, path: 'ontology/facts/' + id + '.md', ontologyPath: 'facts/' + id + '.md', relations: {}, relationEdges: [], viewCells: [],
          subjectId: null, snapshotId: null, timeSlice: null, snapshotStatus: null, continuesFrom: null, rootRef: null, occurrences: [], referenceEdges: [], wikiLinks: [],
          body: '# ' + item.label + '\n\n' + text, about: aboutConceptId, value: text,
          ...(item.displayFact !== undefined ? { displayFact: item.displayFact.trim() } : {}),
          ...(scope ? { scope: { agentProfileId: scope.agentProfileId, agentLabel: scope.agentLabel ?? null } } : {}) };
        const edge = { id: id + ':about:' + aboutConceptId, source: id, target: aboutConceptId, relation: 'about', declaredBy: null, kind: 'fact' };
        added.push({ collection: 'nodes', key: id, record }, { collection: 'edges', key: edge.id, record: edge });
      }
      if (!aboutIds.length) throw leftOut;
      const entry = {
        changeId: 'chg-' + sha256(provenance.confirmationId + '\0' + aboutIds.join(',') + '\0' + Date.now() + '\0' + Math.random()).slice(0, 16),
        at: new Date().toISOString(), kind: 'fact_note', subjectId: null, snapshotId: null, aboutConceptId: aboutIds[0],
        provenance: JSON.parse(jsonText(scope ? { ...provenance, scope: 'agent', agentProfileId: scope.agentProfileId } : provenance)), changes: [], added,
      };
      this.#writeChanges(graph, [], 'after', entry);
      return { changeId: entry.changeId, kind: 'fact_note', aboutConceptId: aboutIds[0], aboutConceptIds: aboutIds, changed: added.length, nodeId: null, createdCount, ...(skippedCount ? { skippedCount } : {}) };
    }, { expectedGraphHash });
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
      if (typeof label !== 'string' || !label.trim() || label !== label.trim() || label.normalize('NFC').length > MAX_CONCEPT_LABEL || /[\r\n\0]/.test(label)) fail('INVALID_ONTOLOGY_CHANGE', what + ' needs a one-line label of 1..' + MAX_CONCEPT_LABEL + ' characters');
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
    return this.#withVerifiedGraphTx(graph => {
      const takenNodes = new Set(graph.nodes.map(node => node.id));
      const takenSubjects = new Set(graph.snapshots.map(item => item.subjectId));
      const takenSnapshots = new Set(graph.snapshots.map(item => item.snapshotId));
      const takenRefs = new Set(graph.occurrences.map(item => item.refId));
      const uniqueIn = (taken, base) => { let id = base; for (let index = 2; taken.has(id); index++) id = base + '-' + index; taken.add(id); return id; };
      const clip = text => { const first = text.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? text.trim(); return clipSafe(first, 160); };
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
        // Generic prose cannot supply a measured state or revise the evidence timeline.
        if (graph.nodes.some(node => node.subjectId === subjectId && (node.capability || node.capabilitySubject))) {
          fail('ONTOLOGY_CHANGE_REFUSED', 'Record a capability plan or observation with its source', 409);
        }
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
        // Two-pass mapping so child occurrences that sort before their parent still resolve parentRef cleanly.
        const keptOld = graph.occurrences.filter(item => item.snapshotId === previous.snapshotId && !dropped.has(item.refId));
        for (const old of keptOld) {
          if (old.parentRef == null) { map.set(old.refId, rootRef); continue; }
          const suffix = old.refId.startsWith(oldRoot.refId) ? old.refId.slice(oldRoot.refId.length) : '.' + conceptSlug(old.conceptId, new Set());
          const ref = uniqueIn(takenRefs, rootRef + suffix);
          map.set(old.refId, ref);
        }
        const conceptLabelById = new Map(graph.nodes.map(n => [n.id, n.label]));
        for (const old of keptOld) {
          if (old.parentRef == null) continue;
          const occLabel = typeof old.label === 'string' ? old.label : (typeof conceptLabelById.get(old.conceptId) === 'string' ? conceptLabelById.get(old.conceptId) : old.conceptId);
          occurrenceOf(map.get(old.refId), old.conceptId, map.get(old.parentRef) ?? null, old.relation, old.layer, occLabel);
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
      // What the new present carried over is the same part as before, so each says so; and what an open plan says about such a part goes on from here.
      // A part left out keeps only its line from the old record, and nothing is said about a part added now.
      const openPlans = mode === 'present' && previous ? graph.snapshots.filter(plan => plan.subjectId === subjectId && plan.timeSlice === 'future' && plan.status === 'planned' && plan.continuesFrom === previous.snapshotId) : [];
      if (mode === 'present' && previous) {
        for (const [from, to] of map) addEdge(from, 'continues_as', to);
        const planned = new Set(openPlans.flatMap(plan => plan.occurrences.map(item => item.refId)));
        for (const edge of graph.referenceEdges) if (planned.has(edge.targetRef) && map.has(edge.sourceRef)) addEdge(map.get(edge.sourceRef), edge.relation, edge.targetRef);
      }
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
        for (const plan of openPlans) {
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
      return { changeId: entry.changeId, kind: entry.kind, subjectId, snapshotId, changed: changes.length + added.length };
    }, { expectedGraphHash });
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
    return this.#withVerifiedGraphTx((graph, { rollback }) => {
      const plan = planSeedImport(graph, seedGraph);
      if (plan.unsupported.length) fail('ONTOLOGY_CHANGE_REFUSED', `The seed changes fields the stored rows do not have: ${plan.unsupported.slice(0, 5).join(', ')}`, 409);
      if (plan.dangers.length && !allowRemove) fail('ONTOLOGY_CHANGE_REFUSED', `Dangerous removal refused: ${plan.dangers.slice(0, 3).join('; ')}`, 409);
      if (!plan.changes.length && !plan.added.length && !plan.removed.length) { rollback(); return { changed: 0 }; }
      const entry = {
        changeId: `chg-${sha256(`seed_import\0${provenance.seedHash}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: 'seed_import', subjectId: null, snapshotId: null,
        provenance: JSON.parse(jsonText({ source: 'seed_import', confirmedByPerson: true, ...provenance })),
        changes: plan.changes, ...(plan.added.length ? { added: plan.added } : {}), ...(plan.removed.length ? { removed: plan.removed } : {}),
      };
      this.#writeChanges(graph, plan.changes, 'after', entry);
      return { changeId: entry.changeId, kind: 'seed_import', changed: plan.changes.length + plan.added.length + plan.removed.length, counts: plan.counts };
    }, { expectedGraphHash, deferForeignKeys: true, hashMismatchMessage: 'The ontology changed after the preview was made' });
  }

  // A present a machine measured (egdesk-ontology-dev-space.mjs, no app caller). plan(graph, before) runs inside the transaction, so of several processes that measured
  // the same moment one writes and the others see it written. It answers null (nothing to write) or { graph, subjectId, snapshotId, provenance, fold }. fold: the changeId of
  // the measurer's own last present, which this one takes the place of: it is taken back and its row leaves the log here, and plan is asked again with the graph from before.
  // The log keeps the last keepRows rows of the same provenance.by, so measuring never pushes out what a person can take back.
  applyMeasuredPresent({ by, plan, keepRows = 5 } = {}) {
    this.#open();
    textId(by, 'by');
    return this.#withVerifiedGraphTx((stored, { rollback }) => {
      let graph = stored, next = plan(graph, null), folded = null;
      if (next?.fold) {
        try { this.revertChange(next.fold, { provenance: { by } }); folded = next.fold; } catch (cause) { if (cause?.code !== 'ONTOLOGY_CHANGED_SINCE') throw cause; } // something was built on it since: it stays, and this one follows it
        graph = this.readGraph();
        next = plan(graph, stored);
      }
      if (!next && !folded) { rollback(); return { changed: 0 }; }
      const mine = graph.membrainLog?.filter(row => row?.provenance?.by === by && row.changeId !== folded) ?? [];
      const dropped = new Set([folded, ...mine.slice(0, Math.max(0, mine.length + (next ? 1 : 0) - keepRows)).map(row => row.changeId)]);
      if (graph.membrainLog) graph.membrainLog = graph.membrainLog.filter(row => !dropped.has(row?.changeId));
      if (!next) { this.#writeChanges(graph, [], 'before', {}); return { changed: 1, folded }; }
      const { changes, added, removed, unsupported, dangers } = planSeedImport(graph, next.graph);
      if (unsupported.length || dangers.length) fail('ONTOLOGY_CHANGE_REFUSED', `The measured present was not written: ${[...unsupported, ...dangers].slice(0, 3).join('; ')}`, 409);
      const entry = {
        changeId: `chg-${sha256(`${by}\0${next.snapshotId}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`,
        at: new Date().toISOString(), kind: 'create_present', subjectId: next.subjectId, snapshotId: next.snapshotId,
        provenance: { ...JSON.parse(jsonText(next.provenance)), auto: true, confirmedByPerson: false, by },
        changes, added, ...(removed.length ? { removed } : {}),
      };
      this.#writeChanges(graph, changes, 'after', entry);
      return { changeId: entry.changeId, changed: changes.length + added.length + removed.length, folded };
    }, { deferForeignKeys: true });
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
    const done = this.#withVerifiedGraphTx(graph => {
      const fact = graph.nodes.find(node => node.id === factId);
      if (!fact || fact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      if (scope ? fact.scope?.agentProfileId !== scope.agentProfileId : fact.scope != null) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const nowIso = new Date().toISOString();
      const aboutId = (typeof fact.about === 'string' && fact.about) || (typeof fact.subjectId === 'string' && fact.subjectId) || null;
      const salt = randomBytes(16).toString('hex');
      const factOwner = fact.scope?.agentProfileId ?? null;
      const existingProhibitions = Array.isArray(graph.prohibitions) ? graph.prohibitions : [];
      const valuesOfFact = node => {
        const vals = [node.value, node.displayFact].filter(v => typeof v === 'string' && v.trim());
        if (!vals.length && typeof node.summary === 'string' && node.summary.trim()) vals.push(node.summary);
        return vals;
      };
      const forbidHashes = [...new Set(valuesOfFact(fact).flatMap(v => factDigestsForValue(salt, factOwner, aboutId, v)))];
      const forbidHashSet = new Set(forbidHashes);
      const removedNodes = new Set([fact.id]);
      const removedEdgeIds = new Set();
      const removed = [];
      const addRemovedEdge = edge => {
        if (!edge || removedEdgeIds.has(edge.id)) return;
        removedEdgeIds.add(edge.id);
        removed.push({ collection: 'edges', key: edge.id });
      };
      const matchesExistingProhibition = (nodeOwner, nodeAbout, vals) => existingProhibitions.some(rule => (
        rule?.salt
        && Array.isArray(rule.hashes)
        && rule.hashes.length > 0
        && vals.some(v => [nodeOwner, ...(nodeOwner ? [null] : [])].some(sc => factDigestsForValue(rule.salt, sc, nodeAbout, v).some(h => rule.hashes.includes(h))))
      ));
      const matchesForbiddenContent = node => {
        if (!node || node.type !== 'fact') return false;
        const nodeAbout = (typeof node.about === 'string' && node.about) || (typeof node.subjectId === 'string' && node.subjectId) || null;
        const nodeOwner = node.scope?.agentProfileId ?? null;
        const vals = valuesOfFact(node);
        if (!vals.length) return false;
        if (nodeAbout === aboutId && nodeOwner === factOwner && vals.some(v => factDigestsForValue(salt, nodeOwner, nodeAbout, v).some(h => forbidHashSet.has(h)))) return true;
        if (nodeOwner === factOwner && matchesExistingProhibition(nodeOwner, nodeAbout, vals)) return true;
        return false;
      };
      const extraProhibitions = [];
      const restoredChanges = [];
      const restoredValues = new Map();
      const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
      const queue = [fact.id];
      const seenRemoved = new Set([fact.id]);
      while (queue.length) {
        const curId = queue.shift();
        for (const node of graph.nodes) {
          if (seenRemoved.has(node.id) || node.supersededBy !== curId) continue;
          if (matchesForbiddenContent(node)) {
            seenRemoved.add(node.id);
            removedNodes.add(node.id);
            extraProhibitions.push({ factId: node.id, salt, hashes: [] });
            queue.push(node.id);
          } else {
            let later = this.#watching() ? nodesById.get(curId)?.supersededBy : null; // a later value stands: the one before the forgotten one is still replaced, not a value of today again
            while (removedNodes.has(later)) later = nodesById.get(later).supersededBy;
            const same = !nodesById.has(later) && this.#watching() ? standingSameValue(graph, node, removedNodes, restoredValues) : null;
            const keptBy = nodesById.has(later) ? later : same?.id ?? null;
            if (!keptBy && this.#watching() && typeof node.value === 'string') {
              const about = factTargetOf(node);
              if (about) restoredValues.set(JSON.stringify([node.scope?.agentProfileId ?? null, about, node.value]), node);
            }
            restoredChanges.push({ collection: 'nodes', key: node.id, before: { supersededBy: node.supersededBy, supersededAt: node.supersededAt ?? null }, after: keptBy ? { supersededBy: keptBy } : { supersededBy: null, supersededAt: null } });
          }
        }
      }
      for (const edge of graph.edges) {
        if (removedNodes.has(edge.source) || removedNodes.has(edge.target) || removedNodes.has(edge.declaredBy)) addRemovedEdge(edge);
      }
      graph.prohibitions = [
        ...(Array.isArray(graph.prohibitions) ? graph.prohibitions : []),
        { factId: fact.id, salt, hashes: forbidHashes },
        ...extraProhibitions,
      ];
      const log = Array.isArray(graph.membrainLog) ? graph.membrainLog : [];
      const creatorRow = log.find(row => !row?.revertedAt && ['fact_note', 'person_record'].includes(row?.kind) && Array.isArray(row.added) && row.added.some(item => item?.collection === 'nodes' && item.key === fact.id)) ?? null;
      let removedConceptId = null;
      if (aboutId && creatorRow && creatorRow.added.some(item => item?.collection === 'nodes' && item.key === aboutId)) {
        const aboutUsedElsewhere = graph.nodes.some(node => !removedNodes.has(node.id) && node.id !== aboutId && (node.about === aboutId || node.subjectId === aboutId))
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
          const normNeedles = [...new Set(secretNeedles.map(normForbidValue).filter(n => n.length >= 3))];
          const containsSecret = value => typeof value === 'string' && (
            secretNeedles.some(needle => value.includes(needle))
            || normNeedles.some(needle => normForbidValue(value).includes(needle))
          );
          const before = {};
          const after = {};
          const bodyTainted = containsSecret(aboutNode.body);
          if (bodyTainted) {
            before.body = aboutNode.body;
            after.body = `# ${aboutNode.label || aboutNode.id}`;
          }
          if (containsSecret(aboutNode.summary) || (bodyTainted && typeof aboutNode.summary === 'string' && aboutNode.summary !== (aboutNode.label || aboutNode.id))) {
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
      return { changeId: entry.changeId, kind: 'forbid', targetId: fact.id, aboutConceptId: aboutId, ...(removedConceptId ? { removedConceptId } : {}), ...(creatorRow?.revertedAt === nowIso ? { revertedChangeId: creatorRow.changeId } : {}), changed: restoredChanges.length + removed.length };
    }, { expectedGraphHash, provenance });
    // The write-ahead log still holds the pages of before: empty it now. With a reader in the way it is left to the next checkpoint.
    try { this.#db.exec('PRAGMA busy_timeout=0'); this.#db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } catch { /* the forgetting itself is done */ } finally { this.#db.exec('PRAGMA busy_timeout=5000'); }
    return done;
  }

  resolveFactConflict({ keepFactId, supersedeFactIds = null, provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    textId(keepFactId, 'keepFactId');
    if (supersedeFactIds !== null && (!Array.isArray(supersedeFactIds) || supersedeFactIds.length > 20)) {
      fail('INVALID_ONTOLOGY_CHANGE', 'supersedeFactIds must be an array of at most 20 ids');
    }
    return this.#withVerifiedGraphTx(graph => {
      const nodesById = new Map(graph.nodes.map(node => [node.id, node]));
      const keepFact = nodesById.get(keepFactId);
      if (!keepFact || keepFact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const blockedIds = collectStoreBlockedIds(graph, rule => [
        rule?.factId, rule?.nodeId, rule?.targetId, rule?.id, rule?.subjectId, rule?.conceptId,
      ]);
      const scopeOwnerOf = node => {
        if (!node || node.scope === undefined || node.scope === null) return { ok: true, owner: null };
        if (!plain(node.scope) || typeof node.scope.agentProfileId !== 'string' || !node.scope.agentProfileId.trim()) return { ok: false, owner: null };
        return { ok: true, owner: node.scope.agentProfileId };
      };
      const keepScope = scopeOwnerOf(keepFact);
      if (!keepScope.ok) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const keepOwner = keepScope.owner;
      // An explicit request must fail atomically; automatic traversal skips incompatible neighbors.
      const peerCompatibility = (node, required = false) => {
        const scope = scopeOwnerOf(node);
        if (!node || node.type !== 'fact' || !scope.ok || scope.owner !== keepOwner) {
          if (required) fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown conflicting fact', 404);
          return 'incompatible';
        }
        const subjects = new Set([node.about, node.subjectId, node.aboutConceptId].filter(id => typeof id === 'string' && id));
        if ([node.id, ...subjects].some(id => blockedIds.has(id) || isProhibitedStoreNode(nodesById.get(id)))) {
          if (required) fail('ONTOLOGY_CHANGE_REFUSED', 'Prohibited fact cannot be resolved', 409);
          return 'incompatible';
        }
        const vals = [node.value, node.displayFact].filter(v => typeof v === 'string' && v.trim());
        if (!vals.length && typeof node.summary === 'string' && node.summary.trim()) vals.push(node.summary);
        if (!subjects.size) subjects.add(null);
        try {
          for (const id of subjects) forbidFactWrite(graph, keepOwner, id, vals, new Set());
        } catch (e) {
          if (!required && e.code === 'MEMORY_PROHIBITED') return 'prohibited_value';
          throw e;
        }
        return 'compatible';
      };
      const isCompatiblePeer = (node, required = false) => peerCompatibility(node, required) === 'compatible';
      const isSkippableProhibitedLink = node => this.#watching() && peerCompatibility(node, false) === 'prohibited_value';
      const findChainHead = startId => {
        const visited = new Set([keepFactId]);
        let curId = startId;
        let headId = null;
        while (curId && !visited.has(curId)) {
          visited.add(curId);
          const curNode = nodesById.get(curId);
          if (isCompatiblePeer(curNode)) {
            headId = curId;
            curId = typeof curNode.supersededBy === 'string' && curNode.supersededBy ? curNode.supersededBy : null;
            continue;
          }
          if (isSkippableProhibitedLink(curNode)) {
            curId = typeof curNode.supersededBy === 'string' && curNode.supersededBy ? curNode.supersededBy : null;
            continue;
          }
          break;
        }
        return headId;
      };
      isCompatiblePeer(keepFact, true);
      const peerSet = new Set();
      if (Array.isArray(supersedeFactIds)) {
        for (const pid of supersedeFactIds) {
          textId(pid, 'supersedeFactIds[]');
          if (pid === keepFactId) fail('INVALID_ONTOLOGY_CHANGE', 'Cannot supersede a fact with itself');
          isCompatiblePeer(nodesById.get(pid), true);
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
            if (!isCompatiblePeer(otherNode)) continue;
            bfsSeen.add(otherId);
            peerSet.add(otherId);
            bfsQueue.push(otherId);
          }
        }
        if (typeof keepFact.supersededBy === 'string' && keepFact.supersededBy) {
          // Follow multi-hop supersededBy chain (cycle-safe) to locate the active head so restoring an older fact never creates a cycle.
          const headId = findChainHead(keepFact.supersededBy);
          if (headId && headId !== keepFactId) peerSet.add(headId);
        }
        for (const node of graph.nodes) {
          if (node.id !== keepFactId && node.supersededBy === keepFactId && isCompatiblePeer(node)) {
            const hasReverseContradict = graph.edges.some(e => e?.relation === 'contradicts' && ((e.source === keepFactId && e.target === node.id) || (e.source === node.id && e.target === keepFactId)));
            if (hasReverseContradict) peerSet.add(node.id);
          }
        }
      }
      if (!peerSet.size) {
        return { status: 'noop', alreadyResolved: true, keepFactId, supersededIds: [], changed: 0 };
      }
      const peerIds = [...peerSet];
      const nowIso = new Date().toISOString();
      const removed = [];
      const removedEdgeIds = new Set();
      const directSupersederId = typeof keepFact.supersededBy === 'string' && keepFact.supersededBy ? keepFact.supersededBy : null;
      const directSuperseder = directSupersederId ? nodesById.get(directSupersederId) : null;
      if (directSupersederId && !isCompatiblePeer(directSuperseder) && !(isSkippableProhibitedLink(directSuperseder) && findChainHead(directSupersederId))) {
        fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown conflicting fact', 404);
      }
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
      const changes = [];
      const keepUpdates = { humanDecision: true, decisionOwner: 'person' };
      if (directSupersederId) {
        keepUpdates.supersededBy = null;
        keepUpdates.supersededAt = null;
      }
      const keepPatch = buildNodePatch(keepFact, keepUpdates);
      if (keepPatch) changes.push(keepPatch);
      const existingEdgeIds = new Set(graph.edges.filter(e => e && !removedEdgeIds.has(e.id)).map(e => e.id));
      const added = [];
      for (const pid of peerIds) {
        const peer = nodesById.get(pid);
        const peerPatch = buildNodePatch(peer, { supersededBy: keepFactId, supersededAt: nowIso });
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
      return { status: 'resolved', changeId: entry.changeId, kind: 'conflict_resolve', keepFactId, supersededIds: peerIds, removedEdges: removed.length, changed: changes.length + added.length + removed.length };
    }, { expectedGraphHash, provenance });
  }

  // Phase 8: direct person-verified memory capture from Ontology UI (transactional, 100% lossless-reversible via revertChange).
  recordPersonFact({ subjectId = null, subjectTitle = '', factText = '', category = '', timeSlice = 'present', note = '', provenance = {}, expectedGraphHash, expiresAt } = {}) {
    this.#open();
    checkExpiresAt(expiresAt);
    const cleanSubjectId = typeof subjectId === 'string' && subjectId.trim() ? subjectId.trim() : null;
    const cleanSubjectTitle = typeof subjectTitle === 'string' ? subjectTitle.normalize('NFC').trim() : '';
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
    return this.#withVerifiedGraphTx(graph => {
      const taken = new Set(graph.nodes.map(node => node.id));
      const normKey = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
      const blockedSubjectIds = collectStoreBlockedIds(graph);
      if (cleanSubjectId) {
        const directNode = graph.nodes.find(node => node && node.id === cleanSubjectId);
        if (blockedSubjectIds.has(cleanSubjectId) || isHardProhibitedStoreNode(directNode)) {
          fail('ONTOLOGY_CHANGE_REFUSED', 'Prohibited subject cannot receive facts', 409);
        }
      }
      const isReusableSubject = node => node && !blockedSubjectIds.has(node.id) && !isHardProhibitedStoreNode(node) && node.type !== 'fact' && node.type !== 'agent_note' && node.snapshotId == null && node.scope == null;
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
          summary: clipSafe(titleForNew, 160),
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
      forbidFactWrite(graph, null, resolvedSubjectId, [cleanFactText, cleanNote || null], taken);
      const normFactText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const wantedFactKey = normFactText(cleanFactText);
      const existingDup = !createdSubject
        ? graph.nodes.find(node => (
          node
          && node.type === 'fact'
          && !node.supersededBy
          && !isPutAwayNode(node)
          && !node.prohibited
          && !node.forbidden
          && node.scope == null
          && (node.about === resolvedSubjectId || node.subjectId === resolvedSubjectId)
          && normFactText(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary) === wantedFactKey
        ))
        : null;
      if (existingDup) {
        return {
          ok: false,
          status: 'duplicate',
          reason: 'duplicate_fact',
          existingFactId: existingDup.id,
          subjectId: resolvedSubjectId,
        };
      }
      const factLabel = cleanCategoryRaw || target.label || cleanSubjectTitle || resolvedSubjectId;
      const factId = allocateFactId(taken);
      taken.add(factId);
      const firstLine = cleanFactText.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? factLabel;
      const factRecord = {
        id: factId,
        label: factLabel,
        type: 'fact',
        layer: target.layer ?? 'virtual',
        summary: clipSafe(firstLine, 160),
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
        ...(expiresAt == null ? {} : { expiresAt }),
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
    }, { expectedGraphHash, provenance });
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
    return this.#withVerifiedGraphTx(graph => {
      const oldFact = graph.nodes.find(node => node && node.id === factId);
      if (!oldFact || oldFact.type !== 'fact') fail('ONTOLOGY_CHANGE_REFUSED', 'Unknown fact', 404);
      const blockedEditIds = collectStoreBlockedIds(graph);
      if (isProhibitedStoreNode(oldFact) || blockedEditIds.has(oldFact.id) || oldFact.scope != null) {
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
      const taken = new Set(graph.nodes.map(node => node.id));
      forbidFactWrite(graph, null, resolvedSubjectId || oldFact.id, [cleanFactText, cleanNote || null], taken);
      const normFactText = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const oldValText = typeof oldFact.value === 'string' && oldFact.value.trim() ? oldFact.value : oldFact.summary;
      const wantedFactKey = normFactText(cleanFactText);
      if (normFactText(oldValText) === wantedFactKey && nextSlice === oldSlice) {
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
          && !isPutAwayNode(node)
          && !node.prohibited
          && !node.forbidden
          && node.scope == null
          && (node.about === resolvedSubjectId || node.subjectId === resolvedSubjectId)
          && normFactText(typeof node.value === 'string' && node.value.trim() ? node.value : node.summary) === wantedFactKey
        ))
        : null;
      if (existingDup) {
        return {
          ok: false,
          status: 'duplicate',
          reason: 'duplicate_fact',
          existingFactId: existingDup.id,
          subjectId: resolvedSubjectId,
        };
      }
      const factLabel = (typeof oldFact.label === 'string' && oldFact.label.trim())
        || targetSubject?.label
        || resolvedSubjectId
        || 'fact';
      const newFactId = allocateFactId(taken);
      taken.add(newFactId);
      const firstLine = cleanFactText.split('\n').map(line => line.trim()).find(line => line && !line.startsWith('#')) ?? factLabel;
      const nowIso = new Date().toISOString();
      const newFactRecord = {
        id: newFactId,
        label: factLabel,
        type: 'fact',
        layer: oldFact.layer ?? targetSubject?.layer ?? 'virtual',
        summary: clipSafe(firstLine, 160),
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
      const changes = [];
      const oldPatch = buildNodePatch(oldFact, { supersededBy: newFactId, supersededAt: nowIso });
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
    }, { expectedGraphHash, provenance });
  }

  repairLintFindings({ kinds = ['duplicate_relation', 'self_relation'], provenance = {}, expectedGraphHash } = {}) {
    this.#open();
    const allowed = new Set(['duplicate_relation', 'self_relation']);
    const activeKinds = new Set((Array.isArray(kinds) ? kinds : []).filter(k => allowed.has(k)));
    if (!activeKinds.size) fail('INVALID_ONTOLOGY_CHANGE', 'At least one repairable lint kind is required');
    return this.#withVerifiedGraphTx(graph => {
      const removedEdgesAsc = [];
      const removedRefEdgesAsc = [];
      const affectedSnapshotDocIds = new Set();
      const changes = [];
      const repairedKinds = new Set();
      const seenEdge = new Set();
      graph.edges.forEach((edge, index) => {
        if (!edge) return;
        const isSelf = activeKinds.has('self_relation') && typeof edge.source === 'string' && edge.source === edge.target;
        const sig = JSON.stringify([edge.source, edge.relation, edge.target]);
        const isDup = activeKinds.has('duplicate_relation') && seenEdge.has(sig);
        if (isSelf || isDup) {
          removedEdgesAsc.push({ collection: 'edges', key: edge.id, record: structuredClone(edge), index });
          repairedKinds.add(isSelf ? 'self_relation' : 'duplicate_relation');
        } else {
          seenEdge.add(sig);
        }
      });
      if (activeKinds.has('self_relation')) {
        graph.referenceEdges.forEach((edge, index) => {
          if (edge && typeof edge.sourceRef === 'string' && edge.sourceRef === edge.targetRef) {
            removedRefEdgesAsc.push({ collection: 'referenceEdges', key: edge.id, record: structuredClone(edge), index });
            if (typeof edge.declaredBy === 'string' && edge.declaredBy) affectedSnapshotDocIds.add(edge.declaredBy);
            repairedKinds.add('self_relation');
          }
        });
      }
      // Store removed rows in descending index order per collection so revertChange() re-inserts them in ascending index order byte-for-byte.
      const removed = [...removedRefEdgesAsc.reverse(), ...removedEdgesAsc.reverse()];
      if (affectedSnapshotDocIds.size) {
        for (const snap of graph.snapshots) {
          if (!snap || !affectedSnapshotDocIds.has(snap.id) || !Array.isArray(snap.referenceEdges)) continue;
          const nextSnapRefEdges = snap.referenceEdges.filter(edge => !(edge && typeof edge.sourceRef === 'string' && edge.sourceRef === edge.targetRef));
          if (nextSnapRefEdges.length !== snap.referenceEdges.length) {
            changes.push({
              collection: 'snapshots',
              key: snap.snapshotId,
              before: { referenceEdges: structuredClone(snap.referenceEdges) },
              after: { referenceEdges: nextSnapRefEdges },
            });
          }
        }
      }
      for (const node of graph.nodes) {
        if (!node || typeof node !== 'object') continue;
        let changedRel = false;
        const nextRelations = node.relations && typeof node.relations === 'object' ? {} : null;
        if (nextRelations) {
          for (const [rel, targets] of Object.entries(node.relations)) {
            if (rel === '__proto__' || rel === 'constructor' || rel === 'prototype') continue;
            if (!Array.isArray(targets)) {
              Object.defineProperty(nextRelations, rel, { value: targets, enumerable: true, writable: true, configurable: true });
              continue;
            }
            const seen = new Set();
            const kept = [];
            for (const target of targets) {
              if (activeKinds.has('self_relation') && target === node.id) { changedRel = true; repairedKinds.add('self_relation'); continue; }
              if (activeKinds.has('duplicate_relation') && seen.has(target)) { changedRel = true; repairedKinds.add('duplicate_relation'); continue; }
              seen.add(target);
              kept.push(target);
            }
            Object.defineProperty(nextRelations, rel, { value: kept, enumerable: true, writable: true, configurable: true });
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
        let changedRefEdges = false;
        let nextNodeRefEdges = null;
        if (affectedSnapshotDocIds.has(node.id) && Array.isArray(node.referenceEdges)) {
          nextNodeRefEdges = node.referenceEdges.filter(edge => !(edge && typeof edge.sourceRef === 'string' && edge.sourceRef === edge.targetRef));
          if (nextNodeRefEdges.length !== node.referenceEdges.length) changedRefEdges = true;
        }
        if (changedRel || changedMap || changedRefEdges) {
          const before = {};
          const after = {};
          if (changedRel) { before.relations = structuredClone(node.relations); after.relations = nextRelations; }
          if (changedMap) { before.relationEdges = structuredClone(node.relationEdges); after.relationEdges = nextRelationEdges; }
          if (changedRefEdges) { before.referenceEdges = structuredClone(node.referenceEdges); after.referenceEdges = nextNodeRefEdges; }
          changes.push({ collection: 'nodes', key: node.id, before, after });
        }
      }
      if (!removed.length && !changes.length) {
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
      return { status: 'repaired', changeId: entry.changeId, repairedCount: removed.length + changes.length, repairedKinds: [...repairedKinds] };
    }, { expectedGraphHash, provenance });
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
    return this.#withVerifiedGraphTx(graph => {
      const blockedSubjectIds = collectStoreBlockedIds(graph);
      const isMergeableSubject = node => Boolean(node
        && typeof node === 'object'
        && !blockedSubjectIds.has(node.id)
        && !isProhibitedStoreNode(node)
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
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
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
            if (rel === '__proto__' || rel === 'constructor' || rel === 'prototype') continue;
            if (!Array.isArray(targets)) continue;
            const list = Object.hasOwn(next, rel) ? next[rel] : [];
            const seen = new Set(list);
            for (const rawT of targets) {
              const t = rawT === sourceId ? targetId : rawT;
              if (t === ownerId || seen.has(t)) continue;
              seen.add(t);
              list.push(t);
            }
            if (list.length) Object.defineProperty(next, rel, { value: list, enumerable: true, writable: true, configurable: true });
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
      const reservedForMerge = new Set();
      for (const node of graph.nodes) {
        if (!node || node.type !== 'fact' || node.id === sourceId || node.id === targetId) continue;
        const willMove = node.about === sourceId || node.aboutConceptId === sourceId || (node.subjectId === sourceId && !snapshotDocIds.has(node.id));
        if (!willMove) continue;
        const vals = [node.value, node.displayFact].filter(v => typeof v === 'string' && v.trim());
        if (!vals.length && typeof node.summary === 'string' && node.summary.trim()) vals.push(node.summary);
        const owner = node.scope === undefined || node.scope === null
          ? null
          : (plain(node.scope) && typeof node.scope.agentProfileId === 'string' && node.scope.agentProfileId.trim() ? node.scope.agentProfileId : null);
        if (node.scope != null && owner === null) fail('ONTOLOGY_CHANGE_REFUSED', 'Fact with malformed scope cannot be merged', 409);
        forbidFactWrite(graph, owner, targetId, vals, reservedForMerge);
      }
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
    }, { expectedGraphHash, provenance });
  }

  revertChange(changeId, { provenance } = {}) {
    this.#open();
    textId(changeId, 'changeId');
    const nested = this.#db.isTransaction; // applyMeasuredPresent takes its own change back and writes the next one as one
    this.#db.exec(nested ? 'SAVEPOINT revert_change' : 'BEGIN IMMEDIATE');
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
      const alreadyRemovedEdgeIds = new Set((entry.added ?? []).filter(item => item?.collection === 'edges').map(item => item.key));
      // The first report can have introduced a concept that independent reports
      // now share. Keep its identity and its other links when undoing that report.
      // Preserve the original log entry as the receipt for the actual write.
      let undoAdded = entry.added ?? [];
      if (entry.kind === 'capability_evidence' || entry.kind === 'capability_snapshot') {
        const removedRefs = new Set(undoAdded.filter(item => item.collection === 'occurrences').map(item => item.key));
        undoAdded = undoAdded.filter(item => {
          if (item.collection !== 'nodes' || item.record.type !== 'canonical_concept') return true;
          return !graph.edges.some(edge => !alreadyRemovedEdgeIds.has(edge.id) && (edge.source === item.key || edge.target === item.key))
            && !graph.occurrences.some(occ => !removedRefs.has(occ.refId) && occ.conceptId === item.key);
        });
      }
      const removedNodeIds = new Set(undoAdded.filter(item => item?.collection === 'nodes').map(item => item.key));
      const extraRemove = removedNodeIds.size
        ? graph.edges
          .filter(edge => edge && edge.kind === 'observation' && edge.relation === 'discussed_at' && !alreadyRemovedEdgeIds.has(edge.id) && (removedNodeIds.has(edge.source) || removedNodeIds.has(edge.target)))
          .map(edge => ({ collection: 'edges', key: edge.id }))
        : [];
      entry.revertedAt = new Date().toISOString();
      if (provenance !== undefined) entry.revertedBy = JSON.parse(jsonText(provenance));
      const watching = this.#watching();
      const repairDangling = watching || Boolean(graph.correctedValues);
      const nodesById = repairDangling ? new Map(graph.nodes.map(node => [node.id, node])) : null;
      const nextSurviving = startId => {
        let cur = startId;
        const seen = new Set();
        while (typeof cur === 'string' && cur && !seen.has(cur)) {
          seen.add(cur);
          if (!removedNodeIds.has(cur)) return nodesById.has(cur) ? cur : null;
          cur = nodesById.get(cur)?.supersededBy ?? null;
        }
        return null;
      };
      const reSupersededIds = new Set();
      const plannedSupersededBy = repairDangling ? new Map() : null;
      if (repairDangling) {
        for (const node of graph.nodes) {
          if (!node || removedNodeIds.has(node.id)) continue;
          plannedSupersededBy.set(node.id, typeof node.supersededBy === 'string' && node.supersededBy ? node.supersededBy : null);
        }
        for (const change of entry.changes) {
          if (change.collection !== 'nodes' || removedNodeIds.has(change.key)) continue;
          if (typeof change.before?.supersededBy === 'string' && change.before.supersededBy) {
            reSupersededIds.add(change.key);
            plannedSupersededBy.set(change.key, nextSurviving(change.before.supersededBy));
          } else if (Object.hasOwn(change.after ?? {}, 'supersededBy')
            || Object.hasOwn(change.before ?? {}, 'supersededBy')
            || (Array.isArray(change.absentBefore) && change.absentBefore.includes('supersededBy'))) {
            plannedSupersededBy.set(change.key, null);
          }
        }
      }
      const standingExcluded = repairDangling && reSupersededIds.size ? new Set([...removedNodeIds, ...reSupersededIds]) : removedNodeIds;
      const createsCycle = (fromId, toId) => {
        if (typeof toId !== 'string' || !toId) return false;
        let cur = toId;
        const seen = new Set();
        while (typeof cur === 'string' && cur && !seen.has(cur)) {
          if (cur === fromId) return true;
          seen.add(cur);
          cur = plannedSupersededBy.get(cur) ?? null;
        }
        return false;
      };
      const restoredValues = new Map();
      const handledSupersededIds = new Set();
      const mappedChanges = repairDangling ? entry.changes.map(change => {
        if (change.collection !== 'nodes') return change;
        const touchesSuperseded = Object.hasOwn(change.after ?? {}, 'supersededBy')
          || Object.hasOwn(change.before ?? {}, 'supersededBy')
          || (Array.isArray(change.absentBefore) && change.absentBefore.includes('supersededBy'));
        if (touchesSuperseded) handledSupersededIds.add(change.key);
        const node = nodesById.get(change.key);
        if (typeof change.before?.supersededBy === 'string' && change.before.supersededBy) {
          const rawSurviving = nextSurviving(change.before.supersededBy);
          const surviving = rawSurviving && !createsCycle(change.key, rawSurviving) ? rawSurviving : null;
          if (surviving === change.before.supersededBy) {
            plannedSupersededBy.set(change.key, surviving);
            return change;
          }
          const candidateSame = !surviving && watching ? standingSameValue(graph, node, standingExcluded, restoredValues) : null;
          const same = candidateSame && !createsCycle(change.key, candidateSame.id) ? candidateSame : null;
          const keptBy = surviving ?? same?.id ?? null;
          plannedSupersededBy.set(change.key, keptBy);
          if (!keptBy && watching && node?.type === 'fact' && typeof node.value === 'string') {
            const about = factTargetOf(node);
            if (about) restoredValues.set(JSON.stringify([node.scope?.agentProfileId ?? null, about, node.value]), node);
          }
          const before = keptBy
            ? { ...change.before, supersededBy: keptBy, supersededAt: entry.revertedAt }
            : { ...change.before, supersededBy: null, supersededAt: null };
          return { ...change, before };
        }
        if (!watching || typeof change.after?.supersededBy !== 'string' || change.before?.supersededBy) return change;
        const candidateSame = standingSameValue(graph, node, standingExcluded, restoredValues);
        const same = candidateSame && !createsCycle(change.key, candidateSame.id) ? candidateSame : null;
        if (!same) {
          plannedSupersededBy.set(change.key, null);
          if (node?.type === 'fact' && typeof node.value === 'string') {
            const about = factTargetOf(node);
            if (about) restoredValues.set(JSON.stringify([node.scope?.agentProfileId ?? null, about, node.value]), node);
          }
          return change;
        }
        plannedSupersededBy.set(change.key, same.id);
        const before = { ...change.before, supersededBy: same.id, supersededAt: entry.revertedAt };
        const absentBefore = Array.isArray(change.absentBefore) ? change.absentBefore.filter(field => field !== 'supersededBy' && field !== 'supersededAt') : [];
        return { ...change, before, ...(absentBefore.length ? { absentBefore } : { absentBefore: undefined }) };
      }) : entry.changes;
      const danglingChanges = [];
      if (repairDangling && removedNodeIds.size) {
        for (const node of graph.nodes) {
          if (!node || node.type !== 'fact' || removedNodeIds.has(node.id) || handledSupersededIds.has(node.id)) continue;
          if (typeof node.supersededBy !== 'string' || !removedNodeIds.has(node.supersededBy)) continue;
          const rawLater = nextSurviving(node.supersededBy);
          const later = rawLater && !createsCycle(node.id, rawLater) ? rawLater : null;
          const candidateSame = !later && watching ? standingSameValue(graph, node, standingExcluded, restoredValues) : null;
          const same = candidateSame && !createsCycle(node.id, candidateSame.id) ? candidateSame : null;
          const keptBy = later ?? same?.id ?? null;
          plannedSupersededBy.set(node.id, keptBy);
          if (!keptBy && watching && typeof node.value === 'string') {
            const about = factTargetOf(node);
            if (about) restoredValues.set(JSON.stringify([node.scope?.agentProfileId ?? null, about, node.value]), node);
          }
          danglingChanges.push({
            collection: 'nodes',
            key: node.id,
            before: keptBy
              ? { supersededBy: keptBy, supersededAt: entry.revertedAt }
              : { supersededBy: null, supersededAt: null },
            after: { supersededBy: node.supersededBy, supersededAt: node.supersededAt ?? null },
          });
        }
      }
      const revertChanges = danglingChanges.length ? [...mappedChanges, ...danglingChanges] : mappedChanges;
      this.#writeChanges(graph, revertChanges, 'before', { ...entry, added: undoAdded }, extraRemove);
      this.#db.exec(nested ? 'RELEASE revert_change' : 'COMMIT');
      return { changeId, reverted: true, changed: revertChanges.length + undoAdded.length + (entry.removed?.length ?? 0) + extraRemove.length };
    } catch (cause) {
      try { this.#db.exec(nested ? 'ROLLBACK TO revert_change; RELEASE revert_change' : 'ROLLBACK'); } catch { /* preserve original error */ }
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
    // A single undo can restore several subjects using the same proof. Check
    // each affected time slice after removing this change's own replacement.
    if (side === 'before') {
      const uniqueSlice = s => (s?.timeSlice === 'future' && s.status === 'planned')
        || (s?.timeSlice === 'present' && s.status === 'observed');
      const restored = new Set(changes.filter(c => c.collection === 'snapshots' && uniqueSlice(c.before)).map(c => c.key));
      if (restored.size) {
        const docs = new Map(graph.nodes.map(n => [n.id, n]));
        const affected = new Set();
        for (const snap of graph.snapshots) {
          if (!restored.has(snap.snapshotId)) continue;
          const doc = docs.get(snap.id);
          if (doc?.capability || doc?.capabilitySubject) affected.add(capabilitySnapshotKey(snap, doc));
        }
        const open = new Set();
        for (const snap of graph.snapshots) {
          if (!uniqueSlice(snap)) continue;
          const key = capabilitySnapshotKey(snap, docs.get(snap.id));
          if (!affected.has(key)) continue;
          if (open.has(key)) fail('ONTOLOGY_CHANGED_SINCE', 'A newer capability snapshot is still active', 409);
          open.add(key);
        }
      }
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
    const label = clipSafe(boardTitle.trim().replace(/[\r\n\0]+/g, ' '), 200, false);
    return this.#withVerifiedGraphTx((graph, { rollback }) => {
      const placeId = `board:${boardId}`;
      const changes = [], added = [];
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      const place = nodes.get(placeId);
      if (place && place.type !== 'place') fail('ONTOLOGY_CHANGE_REFUSED', 'That id is not a place', 409);
      const blocked = collectStoreBlockedIds(graph);
      const edgeNew = [];
      const seen = new Set();
      const revertedByEdge = fromDesk ? revertedPlaceEdgeHistory(graph.membrainLog) : null;
      for (const topic of topics) {
        if (!plain(topic)) continue;
        let nodeId = typeof topic.conceptId === 'string' ? topic.conceptId : null;
        if (!nodeId && typeof topic.snapshotId === 'string') nodeId = graph.snapshots.find(item => item.snapshotId === topic.snapshotId)?.id ?? null;
        const target = nodeId ? nodes.get(nodeId) : null;
        if (!target || target.type === 'place' || seen.has(nodeId) || isProhibitedStoreNode(target) || blocked.has(nodeId)) continue; // a topic the ontology does not hold (or a place or prohibited node) is not linked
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
      if (!changes.length && !added.length) { rollback(); return { changed: 0 }; }
      const entry = { changeId: `chg-${sha256(`place\0${boardId}\0${turnId ?? ''}\0${Date.now()}\0${Math.random()}`).slice(0, 16)}`, at: new Date().toISOString(), kind: 'place_topics',
        subjectId: placeId, snapshotId: null, provenance: { source: 'place_topics', confirmedByPerson: false, boardId, ...(turnId ? { turnId } : {}) }, changes, ...(added.length ? { added } : {}) };
      this.#writeChanges(graph, changes, 'after', entry);
      return { changeId: entry.changeId, changed: changes.length + added.length, placeId };
    });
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
      const changes = [], removed = [], removedEdgeIds = new Set();
      for (const node of graph.nodes) {
        if (node.type !== 'place' || typeof node.placeBoardId !== 'string') continue;
        const title = boards.get(node.placeBoardId);
        if (typeof title !== 'string') {
          for (const edge of graph.edges) {
            if ((edge.target === node.id || edge.source === node.id) && !removedEdgeIds.has(edge.id)) {
              removedEdgeIds.add(edge.id);
              removed.push({ collection: 'edges', key: edge.id, record: edge });
            }
          }
          removed.push({ collection: 'nodes', key: node.id, record: node });
        } else {
          const label = clipSafe(title.trim().replace(/[\r\n\0]+/g, ' '), 200, false) || node.label;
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
      const blocked = collectStoreBlockedIds(graph);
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
          if (!target || target.type === 'place' || seen.has(nodeId) || isProhibitedStoreNode(target) || blocked.has(nodeId)) continue;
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
          const label = clipSafe(title.trim().replace(/[\r\n\0]+/g, ' '), 200, false) || node.label;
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
      const blocked = collectStoreBlockedIds(graph);
      let totalChanged = 0;
      for (const item of items) {
        const { boardId, boardTitle, topics, turnId, at, fromDesk = false } = item || {};
        textId(boardId, 'boardId');
        if (typeof boardTitle !== 'string' || !boardTitle.trim()) fail('INVALID_ONTOLOGY_CHANGE', 'A Board title is required');
        if (!Array.isArray(topics)) fail('INVALID_ONTOLOGY_CHANGE', 'topics must be a list');
        if (!fromDesk) textId(turnId, 'turnId');
        const when = Number.isFinite(at) ? at : Date.now();
        const label = clipSafe(boardTitle.trim().replace(/[\r\n\0]+/g, ' '), 200, false);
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
          if (!target || target.type === 'place' || seen.has(nodeId) || isProhibitedStoreNode(target) || blocked.has(nodeId)) continue;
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
  // ---- R1: Ontology-to-code links (AGENT_LLM_WIKI_DESIGN §14.1-14.6; PRAGMA user_version stays 1) ----
  upsertCodeLink(input, options = {}) {
    this.#open();
    if (!plain(input)) fail('INVALID_CODE_LINK', 'Code link input must be an object', 400);
    if (!plain(options)) fail('INVALID_CODE_LINK', 'Code link options must be an object', 400);
    const explicitId = validateCodeLinkIdValue(input.id, { required: false });
    const conceptId = validateCodeLinkConceptId(input.conceptId, { required: true });
    const repoId = validateCodeLinkRepoIdValue(input.repoId, { required: true });
    const rawNodeId = input.nodeId !== undefined ? input.nodeId : input.anchor;
    let symbolName = validateCodeLinkSymbolNameValue(input.symbolName);
    let filePath = validateCodeLinkFilePathValue(input.filePath, { required: rawNodeId === undefined || rawNodeId === null });
    let nodeId;
    if (rawNodeId !== undefined && rawNodeId !== null) {
      const parsed = validateCodeLinkNodeIdValue(rawNodeId);
      nodeId = parsed.nodeId;
      if (filePath === null) filePath = validateCodeLinkFilePathValue(parsed.base, { required: true });
      else if (parsed.base.includes('/') && !parsed.base.includes(':') && parsed.base !== filePath) {
        fail('INVALID_CODE_LINK_PATH', 'nodeId path does not match filePath', 400);
      }
      if (symbolName === null && parsed.frag !== null) symbolName = parsed.frag;
      else if (symbolName !== null && parsed.frag !== null && parsed.frag !== symbolName) {
        fail('INVALID_CODE_LINK', 'nodeId symbol fragment does not match symbolName', 400);
      }
    } else {
      nodeId = symbolName ? `${filePath}#${symbolName}` : filePath;
      validateCodeLinkNodeIdValue(nodeId);
    }
    assertNoSymlinkEscape(options.repoRoot, filePath);
    const rawFingerprint = input.fingerprint !== undefined ? input.fingerprint : input.anchorFingerprint;
    const fingerprint = validateCodeLinkFingerprintValue(rawFingerprint, { allowNull: true });
    const relation = input.relation === undefined || input.relation === null ? 'implemented_in' : input.relation;
    if (typeof relation !== 'string' || !CODE_LINK_RELATION_SET.has(relation)) {
      fail('INVALID_CODE_LINK', 'Unsupported code link relation', 400);
    }
    const note = validateCodeLinkTextValue(input.note, 'note', 4000);
    const rawSource = input.source === undefined || input.source === null ? 'manual' : input.source;
    if (typeof rawSource !== 'string') fail('INVALID_CODE_LINK', 'source must be a string', 400);
    assertNoCodeLinkSecret(rawSource);
    if (!CODE_LINK_SOURCE_RE.test(rawSource)) fail('INVALID_CODE_LINK', 'Invalid source', 400);
    const source = rawSource;
    const status = input.status === undefined || input.status === null ? 'active' : input.status;
    if (typeof status !== 'string' || !CODE_LINK_STATUS_SET.has(status)) {
      fail('INVALID_CODE_LINK', 'status must be active or stale', 400);
    }
    const confirmation = input.confirmation === undefined || input.confirmation === null ? 'proposed' : input.confirmation;
    if (typeof confirmation !== 'string' || !CODE_LINK_CONFIRMATION_SET.has(confirmation)) {
      fail('INVALID_CODE_LINK', 'confirmation must be proposed or confirmed', 400);
    }
    const basis = validateCodeLinkTextValue(input.basis, 'basis', 1000);
    if (confirmation === 'confirmed' && !basis) {
      fail('CODE_LINK_BASIS_REQUIRED', 'Confirmed code links require a non-empty basis', 400);
    }
    const rawCommit = input.commitSha !== undefined ? input.commitSha : input.commit;
    let commitSha = null;
    if (rawCommit !== undefined && rawCommit !== null && rawCommit !== '') {
      if (typeof rawCommit !== 'string') fail('INVALID_CODE_LINK', 'commitSha must be a string or null', 400);
      assertNoCodeLinkSecret(rawCommit);
      if (!CODE_LINK_COMMIT_RE.test(rawCommit)) fail('INVALID_CODE_LINK', 'commitSha must be a git hex digest', 400);
      commitSha = rawCommit.toLowerCase();
    }
    const declaredBy = validateCodeLinkTextValue(input.declaredBy, 'declaredBy', 128);
    if (declaredBy !== null && CODE_LINK_CTRL_RE.test(declaredBy)) fail('INVALID_CODE_LINK', 'Invalid declaredBy', 400);
    const nowIso = validateCodeLinkTimestamp(options.now, new Date().toISOString());
    const staleReason = status === 'stale' ? (validateCodeLinkTextValue(input.staleReason, 'staleReason', 160) ?? 'marked_stale') : null;
    const staleAt = status === 'stale' ? nowIso : null;

    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const graph = this.readGraph();
      if (!graph || !this.#archiveRow()) fail('ONTOLOGY_NOT_INITIALIZED', 'Ontology has no canonical database yet', 409);
      this.#ensureCodeLinksTable();
      const conceptRow = this.#db.prepare('SELECT id, payload_json FROM ontology_concepts WHERE id=?').get(conceptId);
      if (!conceptRow) fail('ONTOLOGY_CONCEPT_NOT_FOUND', 'Ontology concept not found', 404);
      const conceptNode = JSON.parse(conceptRow.payload_json);
      const blockedIds = collectStoreBlockedIds(graph);
      if (isProhibitedStoreNode(conceptNode) || blockedIds.has(conceptId)) {
        fail('MEMORY_PROHIBITED', 'prohibited', 409);
      }
      checkCodeLinkProhibitions(graph, conceptId, [note, basis, symbolName, filePath, nodeId, declaredBy]);

      const existing = this.#db.prepare(
        'SELECT * FROM ontology_code_links WHERE concept_id=? AND repo_id=? AND node_id=?'
      ).get(conceptId, repoId, nodeId);

      if (existing) {
        if (explicitId !== null && explicitId !== existing.id) {
          fail('CODE_LINK_CONFLICT', 'Code link id does not match existing link for this concept, repo, and node', 409);
        }
        // Automated proposals only fill gaps. A concurrent confirmation or a
        // previously recorded fingerprint wins even if the preview was empty.
        if (options.createOnly === true) {
          this.#db.exec('COMMIT');
          return { link: rowToCodeLink(existing), created: false, updated: false };
        }
        const nextStaleAt = status === 'stale' ? (existing.stale_at ?? staleAt) : null;
        this.#db.prepare(`
          UPDATE ontology_code_links
          SET file_path=?, symbol_name=?, fingerprint=?, relation=?, note=?, source=?, status=?,
              confirmation=?, basis=?, commit_sha=?, declared_by=?, stale_reason=?, stale_at=?, updated_at=?
          WHERE id=?
        `).run(
          filePath, symbolName, fingerprint, relation, note, source, status,
          confirmation, basis, commitSha, declaredBy, staleReason, nextStaleAt, nowIso,
          existing.id,
        );
        const updatedRow = this.#db.prepare('SELECT * FROM ontology_code_links WHERE id=?').get(existing.id);
        this.#db.exec('COMMIT');
        return { link: rowToCodeLink(updatedRow), created: false, updated: true };
      }

      const id = explicitId ?? deterministicCodeLinkId(conceptId, repoId, nodeId);
      if (this.#db.prepare('SELECT 1 FROM ontology_code_links WHERE id=?').get(id)) {
        fail('CODE_LINK_CONFLICT', 'Code link id already exists', 409);
      }
      this.#db.prepare(`
        INSERT INTO ontology_code_links (
          id, concept_id, repo_id, node_id, file_path, symbol_name, fingerprint, relation,
          note, source, status, confirmation, basis, commit_sha, declared_by,
          stale_reason, stale_at, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        id, conceptId, repoId, nodeId, filePath, symbolName, fingerprint, relation,
        note, source, status, confirmation, basis, commitSha, declaredBy,
        staleReason, staleAt, nowIso, nowIso,
      );
      const insertedRow = this.#db.prepare('SELECT * FROM ontology_code_links WHERE id=?').get(id);
      this.#db.exec('COMMIT');
      return { link: rowToCodeLink(insertedRow), created: true, updated: false };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  addCodeLink(input, options = {}) {
    return this.upsertCodeLink(input, options);
  }

  getCodeLink(id) {
    this.#open();
    const validId = validateCodeLinkIdValue(id, { required: true });
    return this.#read(() => {
      if (!this.#hasCodeLinksTable()) return null;
      const row = this.#db.prepare('SELECT * FROM ontology_code_links WHERE id=?').get(validId);
      return row ? rowToCodeLink(row) : null;
    });
  }

  // Read one consistent snapshot, using the repository/file index. Do not
  // materialize the graph or transfer free-form link notes and evidence.
  turnCodeConcepts({ repoRoot, repoId, filePaths }) {
    this.#open();
    if (typeof repoRoot !== 'string' || !path.isAbsolute(repoRoot) ||
        typeof repoId !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(repoId) ||
        !Array.isArray(filePaths) || !filePaths.length || filePaths.length > 8) return [];
    const workspace = sha256(repoRoot);
    const files = filePaths.map(file => validateCodeLinkFilePathValue(file, { required: true }));
    return this.#read(() => {
      if (!this.#hasCodeLinksTable()) return [];
      const rows = this.#db.prepare(`SELECT l.concept_id,l.relation,l.file_path,l.node_id,l.fingerprint,l.confirmation,c.type,c.source_path,c.payload_json
        FROM ontology_code_links l JOIN ontology_concepts c ON c.id=l.concept_id
        WHERE l.repo_id=? AND l.status='active' AND l.file_path IN (${files.map(() => '?').join(',')})
        ORDER BY l.confirmation, l.file_path, l.concept_id, l.id LIMIT 24`).all(repoId, ...files);
      if (!rows.length) return [];
      const envelope = JSON.parse(this.#db.prepare('SELECT envelope_json FROM ontology_meta WHERE id=1').get().envelope_json);
      if (envelope.wikiWorkspaces != null && (!Array.isArray(envelope.wikiWorkspaces) || !envelope.wikiWorkspaces.includes(workspace))) return [];
      const ids = item => [item?.id, item?.factId, item?.nodeId, item?.conceptId, item?.subjectId, item?.targetId];
      const blocked = collectStoreBlockedIds(envelope, ids);
      for (const log of envelope.membrainLog ?? []) {
        if (!isProhibitedStoreNode(log)) continue;
        for (const id of ids(log)) blocked.add(id);
        for (const item of [...(log.added ?? []), ...(log.removed ?? []), ...(log.changes ?? [])]) {
          blocked.add(item.key);
          for (const obj of [item.record, item.before, item.after]) for (const id of ids(obj)) blocked.add(id);
        }
      }
      const seen = new Set(), result = [];
      for (const row of rows) {
        if (seen.has(row.concept_id) || !CODE_LINK_RELATION_SET.has(row.relation) ||
            !CODE_LINK_CONFIRMATION_SET.has(row.confirmation) || !publicCodeDocument(row, workspace, blocked)) continue;
        seen.add(row.concept_id);
        result.push({ conceptId: row.concept_id, filePath: row.file_path, relation: row.relation, confirmation: row.confirmation,
          nodeId: row.node_id, fingerprint: row.fingerprint });
        if (result.length === 3) break;
      }
      return result;
    });
  }

  listCodeLinks({ conceptId, repoId, filePath, includeStale = false } = {}) {
    this.#open();
    if (typeof includeStale !== 'boolean') fail('INVALID_CODE_LINK_QUERY', 'includeStale must be a boolean', 400);
    const validConceptId = validateCodeLinkConceptId(conceptId, { required: false });
    const validRepoId = validateCodeLinkRepoIdValue(repoId, { required: false });
    const validFilePath = validateCodeLinkFilePathValue(filePath, { required: false });
    return this.#read(() => {
      if (!this.#hasCodeLinksTable()) return [];
      const clauses = [];
      const params = [];
      if (validConceptId !== null) { clauses.push('concept_id=?'); params.push(validConceptId); }
      if (validRepoId !== null) { clauses.push('repo_id=?'); params.push(validRepoId); }
      if (validFilePath !== null) { clauses.push('file_path=?'); params.push(validFilePath); }
      if (!includeStale) clauses.push("status='active'");
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      const rows = this.#db.prepare(
        `SELECT * FROM ontology_code_links ${where} ORDER BY concept_id COLLATE BINARY ASC, repo_id COLLATE BINARY ASC, node_id COLLATE BINARY ASC, id COLLATE BINARY ASC`
      ).all(...params);
      return rows.map(rowToCodeLink);
    });
  }

  deleteCodeLink(id) {
    this.#open();
    const validId = validateCodeLinkIdValue(id, { required: true });
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.#hasCodeLinksTable()) {
        this.#db.exec('ROLLBACK');
        return { deleted: false, id: validId };
      }
      const existing = this.#db.prepare('SELECT * FROM ontology_code_links WHERE id=?').get(validId);
      if (!existing) {
        this.#db.exec('ROLLBACK');
        return { deleted: false, id: validId };
      }
      this.#db.prepare('DELETE FROM ontology_code_links WHERE id=?').run(validId);
      this.#db.exec('COMMIT');
      return { deleted: true, id: validId, link: rowToCodeLink(existing) };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  markCodeLinksStale({ repoId, filePath, nodeIds, fingerprints, reason } = {}, options = {}) {
    this.#open();
    if (!plain(options)) fail('INVALID_CODE_LINK', 'Code link options must be an object', 400);
    const validRepoId = validateCodeLinkRepoIdValue(repoId, { required: true });
    const validFilePath = validateCodeLinkFilePathValue(filePath, { required: false });
    const customReason = validateCodeLinkTextValue(reason, 'reason', 160);
    let validNodeIdSet = null;
    if (nodeIds !== undefined && nodeIds !== null) {
      if (!Array.isArray(nodeIds) || nodeIds.length > 1000) {
        fail('INVALID_CODE_LINK', 'nodeIds must be an array of at most 1000 node ids', 400);
      }
      validNodeIdSet = new Set();
      for (const item of nodeIds) validNodeIdSet.add(validateCodeLinkNodeIdValue(item).nodeId);
    }
    let fpMap = null;
    if (fingerprints !== undefined && fingerprints !== null) {
      if (!plain(fingerprints)) fail('INVALID_CODE_LINK', 'fingerprints must be a plain object', 400);
      const entries = Object.entries(fingerprints);
      if (entries.length > 1000) fail('INVALID_CODE_LINK', 'fingerprints may contain at most 1000 entries', 400);
      fpMap = new Map();
      for (const [rawKey, rawVal] of entries) {
        const key = validateCodeLinkNodeIdValue(rawKey).nodeId;
        const val = rawVal === null ? null : validateCodeLinkFingerprintValue(rawVal, { allowNull: false });
        fpMap.set(key, val);
      }
    }
    const hasSelector = validFilePath !== null || (validNodeIdSet !== null && validNodeIdSet.size > 0) || (fpMap !== null && fpMap.size > 0);
    if (!hasSelector) {
      fail('INVALID_CODE_LINK', 'At least one of filePath, nodeIds, or fingerprints is required', 400);
    }
    const nowIso = validateCodeLinkTimestamp(options.now, new Date().toISOString());

    this.#db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.#hasCodeLinksTable()) {
        this.#db.exec('ROLLBACK');
        return { repoId: validRepoId, evaluatedCount: 0, markedStaleCount: 0, recoveredCount: 0, staleIds: [], recoveredIds: [], links: [] };
      }
      const clauses = ['repo_id=?'];
      const params = [validRepoId];
      if (validFilePath !== null) { clauses.push('file_path=?'); params.push(validFilePath); }
      const candidates = this.#db.prepare(
        `SELECT * FROM ontology_code_links WHERE ${clauses.join(' AND ')} ORDER BY concept_id COLLATE BINARY ASC, repo_id COLLATE BINARY ASC, node_id COLLATE BINARY ASC, id COLLATE BINARY ASC`
      ).all(...params);

      const staleIds = [];
      const recoveredIds = [];
      const evaluatedIds = [];
      const markStaleStmt = this.#db.prepare("UPDATE ontology_code_links SET status='stale', stale_reason=?, stale_at=?, updated_at=? WHERE id=?");
      const recoverStmt = this.#db.prepare("UPDATE ontology_code_links SET status='active', stale_reason=NULL, stale_at=NULL, updated_at=? WHERE id=?");

      for (const row of candidates) {
        if (validNodeIdSet !== null && !validNodeIdSet.has(row.node_id)) continue;

        if (fpMap === null) {
          evaluatedIds.push(row.id);
          if (row.status !== 'stale') {
            markStaleStmt.run(customReason ?? 'file_changed', nowIso, nowIso, row.id);
            staleIds.push(row.id);
          }
          continue;
        }

        const hasDirect = fpMap.has(row.node_id);
        const hasFile = row.symbol_name === null && fpMap.has(row.file_path);
        const hasDeletedFile = row.symbol_name !== null && fpMap.has(row.file_path) && fpMap.get(row.file_path) === null;
        if (!hasDirect && !hasFile && !hasDeletedFile) {
          if (validNodeIdSet !== null) {
            evaluatedIds.push(row.id);
            if (row.status !== 'stale') {
              markStaleStmt.run(customReason ?? 'node_missing', nowIso, nowIso, row.id);
              staleIds.push(row.id);
            }
          }
          continue;
        }

        evaluatedIds.push(row.id);
        const currentFp = hasDirect ? fpMap.get(row.node_id) : (hasFile ? fpMap.get(row.file_path) : null);
        if (currentFp === null || row.fingerprint === null || row.fingerprint !== currentFp) {
          if (row.status !== 'stale') {
            const staleWhy = customReason ?? (currentFp === null ? 'node_missing' : 'fingerprint_changed');
            markStaleStmt.run(staleWhy, nowIso, nowIso, row.id);
            staleIds.push(row.id);
          }
        } else if (row.status === 'stale' && (customReason !== 'codemap_reconcile' ||
          ['codemap_reconcile', 'fingerprint_changed', 'node_missing', 'file_changed'].includes(row.stale_reason))) {
          recoverStmt.run(nowIso, row.id);
          recoveredIds.push(row.id);
        }
      }

      const selectById = this.#db.prepare('SELECT * FROM ontology_code_links WHERE id=?');
      const links = evaluatedIds.map(id => rowToCodeLink(selectById.get(id)));
      this.#db.exec('COMMIT');
      return {
        repoId: validRepoId,
        evaluatedCount: evaluatedIds.length,
        markedStaleCount: staleIds.length,
        recoveredCount: recoveredIds.length,
        staleIds,
        recoveredIds,
        links,
      };
    } catch (cause) {
      try { this.#db.exec('ROLLBACK'); } catch { /* preserve original error */ }
      throw cause;
    }
  }

  exportCodeLinksJsonl({ repoId, conceptId, includeStale = true } = {}) {
    this.#open();
    if (typeof includeStale !== 'boolean') fail('INVALID_CODE_LINK_QUERY', 'includeStale must be a boolean', 400);
    const links = this.listCodeLinks({ repoId, conceptId, includeStale });
    if (!links.length) return '';
    return `${links.map(canonicalCodeLinkJsonLine).join('\n')}\n`;
  }

  close() { if (!this.#closed) { this.#db.close(); this.#closed = true; } }
}

export const openOntologyStore = options => new OntologyStore(options);
