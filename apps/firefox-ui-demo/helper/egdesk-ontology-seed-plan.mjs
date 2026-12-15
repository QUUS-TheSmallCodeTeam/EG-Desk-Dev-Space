// Round l (L122): the pure planner behind store.applySeedImport() and scripts/egdesk-ontology-seed-import.mjs.
// planSeedImport(dbGraph, seedGraph) -> what would change in the live graph so that it matches the md seed, as the same change/added/removed lists
// the store's change log uses (so revertChange() can undo it). No I/O, no store access. Development tool; no app behaviour.
//
// Scope: what the seed markdown can carry. A DB-only record kind is never judged: place nodes, Agent notes, facts, anything with a scope (see storeOnlyIds).
// A DB row the seed does not have is a removal; a removal of something a logged MemBrain/Agent change created or touched is dangerous (refused unless allowed).

export const SEED_KEY_FIELD = { nodes: 'id', edges: 'id', snapshots: 'snapshotId', occurrences: 'refId', referenceEdges: 'id' };
export const SEED_COLLECTIONS = Object.keys(SEED_KEY_FIELD);
// ids the seed cannot represent: they are left alone on both sides
const STORE_ONLY_TYPES = new Set(['place', 'agent_note', 'fact']);
const COMPARED = {
  nodes: ['label', 'type', 'layer', 'summary', 'aliases', 'abbreviations', 'relations', 'relationEdges', 'viewCells', 'subjectId', 'snapshotId', 'timeSlice', 'snapshotStatus', 'continuesFrom', 'rootRef', 'occurrences', 'referenceEdges', 'body'],
  edges: ['source', 'target', 'relation', 'kind', 'declaredBy', 'note'],
  snapshots: ['id', 'subjectId', 'snapshotId', 'timeSlice', 'status', 'continuesFrom', 'rootRef', 'label', 'occurrences', 'referenceEdges'],
  occurrences: ['conceptId', 'snapshotId', 'snapshotDocId', 'subjectId', 'timeSlice', 'status', 'parentRef', 'relation', 'layer', 'label', 'order'],
  referenceEdges: ['sourceRef', 'targetRef', 'relation', 'declaredBy', 'note'],
};

export function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
const list = value => (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).filter(item => item != null && item !== '').map(String);
const sorted = values => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const bodyText = text => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/\s+$/, '')).join('\n').trim();
const keyedLists = object => { const out = Object.create(null); for (const key of Object.keys(object || {}).sort()) { const values = list(object[key]); if (values.length) Object.defineProperty(out, key, { value: sorted(values), enumerable: true, writable: true, configurable: true }); } return out; };
const occurrenceCanon = item => stableJson({ refId: item.refId, conceptId: item.conceptId, parentRef: item.parentRef ?? null, relation: item.relation ?? 'contains', layer: item.layer, label: item.label ?? '', order: item.order ?? null });
const refEdgeCanon = item => stableJson({ sourceRef: item.sourceRef, relation: item.relation, targetRef: item.targetRef, note: item.note ?? null });

// A value in the form two records are compared by (formatting and order normalized, empty = null).
export function canonField(field, value) {
  if (field === 'body') return bodyText(value);
  if (field === 'aliases') return sorted(list(value));
  if (field === 'abbreviations' || field === 'relations') return keyedLists(value);
  if (field === 'relationEdges') return sorted((value || []).map(edge => stableJson({ source: edge.source, relation: edge.relation, target: edge.target, note: edge.note ?? null })));
  if (field === 'viewCells') return sorted((value || []).map(stableJson));
  if (field === 'occurrences') return sorted((value || []).map(occurrenceCanon));
  if (field === 'referenceEdges') return sorted((value || []).map(refEdgeCanon));
  return value === '' || value === undefined ? null : value;
}
const differs = (field, a, b) => stableJson(canonField(field, a)) !== stableJson(canonField(field, b));

export function storeOnlyIds(graph) {
  const ids = new Set();
  for (const node of graph.nodes) {
    if (node.scope != null || STORE_ONLY_TYPES.has(node.type) || (node.synthetic !== true && node.ontologyPath == null && node.path == null)) ids.add(node.id);
  }
  return ids;
}

// Keys a logged change (other than an earlier seed import) created or touched: removing them would undo someone's confirmed work.
function loggedKeys(log) {
  const created = new Set(), touched = new Set();
  for (const entry of Array.isArray(log) ? log : []) {
    if (!entry || entry.revertedAt || entry.kind === 'seed_import') continue;
    for (const item of entry.added ?? []) created.add(`${item.collection}\0${item.key}`);
    for (const item of entry.changes ?? []) touched.add(`${item.collection}\0${item.key}`);
  }
  return { created, touched };
}

export function planSeedImport(dbGraph, seedGraph, { log = dbGraph?.membrainLog } = {}) {
  const protectedIds = storeOnlyIds(dbGraph);
  const skipped = [...protectedIds].filter(id => seedGraph.nodes.some(node => node.id === id));
  const touchesProtected = edge => protectedIds.has(edge.source) || protectedIds.has(edge.target);
  const changes = [], added = [], removed = [], unsupported = [], dangers = [], warnings = [];
  const { created, touched } = loggedKeys(log);
  const report = { nodes: { added: [], removed: [], changed: [] }, edges: { added: [], removed: [], changed: [] }, snapshots: { added: [], removed: [], changed: [] }, occurrences: { added: [], removed: [], changed: [] }, referenceEdges: { added: [], removed: [], changed: [] } };
  const simulated = Object.fromEntries(SEED_COLLECTIONS.map(name => [name, dbGraph[name].map(item => item[SEED_KEY_FIELD[name]])]));
  for (const name of SEED_COLLECTIONS) {
    const keyField = SEED_KEY_FIELD[name];
    const inScope = item => (name === 'nodes' ? !protectedIds.has(item.id) : name === 'edges' ? !touchesProtected(item) : true);
    const mine = new Map(dbGraph[name].filter(inScope).map(item => [item[keyField], item]));
    const theirs = new Map(seedGraph[name].filter(item => (name === 'nodes' ? !protectedIds.has(item.id) : name === 'edges' ? !touchesProtected(item) : true)).map(item => [item[keyField], item]));
    for (const [key, record] of theirs) {
      const own = mine.get(key);
      if (!own) { added.push({ collection: name, key, record: JSON.parse(JSON.stringify(record)) }); report[name].added.push(key); continue; }
      const before = {}, after = {};
      for (const field of COMPARED[name]) {
        if (!differs(field, own[field], record[field])) continue;
        if (!(field in own)) { unsupported.push(`${name}.${key}.${field}`); continue; }
        before[field] = own[field]; after[field] = record[field] === undefined ? null : record[field];
      }
      if (Object.keys(after).length) {
        changes.push({ collection: name, key, before, after });
        report[name].changed.push({ key, fields: Object.keys(after) });
        if (touched.has(`${name}\0${key}`)) warnings.push(`${name}.${key}: 기록된 변경이 건드린 행을 덮어씀(${Object.keys(after).join(', ')})`);
      }
    }
    // removals: one at a time, in this order, with the index each row has at that moment (revertChange puts it back exactly there)
    for (const [key, record] of mine) {
      if (theirs.has(key)) continue;
      const index = simulated[name].indexOf(key);
      simulated[name].splice(index, 1);
      removed.push({ collection: name, key, record, index });
      report[name].removed.push(key);
      if (created.has(`${name}\0${key}`) || touched.has(`${name}\0${key}`)) dangers.push(`${name}.${key}: 기록된 변경(MemBrain 등)이 만들거나 바꾼 행을 씨앗에서 지움`);
    }
  }
  // a retained DB row (including DB-only ones) that points at something being removed would dangle
  const goneNodes = new Set(removed.filter(item => item.collection === 'nodes').map(item => item.key));
  const goneEdges = new Set(removed.filter(item => item.collection === 'edges').map(item => item.key));
  for (const edge of dbGraph.edges) {
    if (!goneEdges.has(edge.id) && (goneNodes.has(edge.source) || goneNodes.has(edge.target) || (edge.declaredBy != null && goneNodes.has(edge.declaredBy)))) dangers.push(`edges.${edge.id}: 지워질 노드를 가리키는 관계가 남음`);
  }
  // removed edges first inside a collection group is not needed: the store orders by collection rank
  return { changes, added, removed, unsupported, dangers: [...new Set(dangers)], warnings, skipped, report, counts: { changed: changes.length, added: added.length, removed: removed.length } };
}
