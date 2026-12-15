// Ontology graph comparer (development tool; no app behaviour). Pure functions + a small CLI in egdesk-ontology-compare-cli.mjs.
//
// RWS-0027 rule: passing structure/hash/link checks is NOT evidence of preserved meaning. So two verdicts are reported separately:
//   structure: node/edge/snapshot/occurrence/reference-edge identity sets and a per-document hash (formatting and order are normalized away).
//   semantics: per subject, the time assignment (present/planned/past/cancelled), snapshot status, the continues_from chain, and whether each
//              occurrence points at the same concept (same id, or id/alias/label link across the two graphs). Body gist is OUT of scope.
// A semantics verdict is 'unverified' (never 'pass') when nothing could be judged, or when the caller asked for structure only.
import { createHash } from 'node:crypto';

export const SEMANTIC_SCOPE = '대상별 시점 배정(현재·계획·과거·취소), 스냅숏 상태, continues_from 사슬, occurrence가 가리키는 개념의 동일성(id·별칭), 구성 reference edge(implemented_by·refers_to)가 잇는 개념 쌍';
// Round l (L114): the reference edges that describe a composition (what a thing is carried out by, which instance it points at). The seed's other cross-snapshot edges
// (continues_as, reconfigured_as, replaced_by, migrates_to) are history links, already judged by the continues_from chain.
export const COMPOSITION_EDGE_RELATIONS = Object.freeze(['implemented_by', 'refers_to']);
export const SEMANTIC_OUT_OF_SCOPE = '본문 요지(문서 글의 뜻)는 판정하지 않음. 본문이 달라진 문서는 bodyChanged로만 알림';
export const VERDICT_TEXT = Object.freeze({
  bothPass: '구조 통과, 의미 통과(범위: 시점 배정·상태·사슬·개념 동일성; 본문 요지 제외)',
  structureOnly: '구조 통과, 의미 미확인',
  structureFail: '구조 불통과',
  semanticFail: '의미 불통과',
});

const sha256 = text => createHash('sha256').update(text).digest('hex');
const norm = value => String(value ?? '').normalize('NFKC').trim().toLowerCase();
const list = value => (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]).filter(item => item != null && item !== '').map(String);
const sorted = values => [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const body = text => String(text ?? '').replace(/\r\n?/g, '\n').split('\n').map(line => line.replace(/\s+$/, '')).join('\n').trim();

// Key-order independent JSON.
function stableJsonInner(value, seen) {
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('Circular reference in stableJson');
    seen.add(value);
    try { return `[${value.map(item => stableJsonInner(item, seen)).join(',')}]`; }
    finally { seen.delete(value); }
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) throw new TypeError('Circular reference in stableJson');
    seen.add(value);
    try {
      return `{${Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => `${JSON.stringify(key)}:${stableJsonInner(value[key], seen)}`).join(',')}}`;
    } finally { seen.delete(value); }
  }
  return JSON.stringify(value) ?? 'null';
}

export function stableJson(value) {
  return stableJsonInner(value, new Set());
}

function setOwnProp(target, key, value) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

function assertGraphShape(graph, side) {
  if (!graph || typeof graph !== 'object'
      || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)
      || !Array.isArray(graph.snapshots) || !Array.isArray(graph.occurrences)
      || !Array.isArray(graph.referenceEdges)) {
    throw new TypeError(`Graph ${side} must have nodes, edges, snapshots, occurrences, and referenceEdges arrays`);
  }
}

const occurrenceCanon = item => ({
  refId: item.refId, conceptId: item.conceptId, parentRef: item.parentRef ?? null, relation: item.relation ?? 'contains', layer: item.layer, label: item.label ?? '', order: item.order ?? null,
});
const refEdgeCanon = item => ({ sourceRef: item.sourceRef, relation: item.relation, targetRef: item.targetRef, note: item.note ?? null });

// A document's canonical form: everything the seed markdown carries, minus paths, minus formatting.
export function documentCanon(node) {
  const relations = {};
  for (const key of Object.keys(node.relations || {}).sort()) {
    const targets = list(node.relations[key]);
    if (targets.length) setOwnProp(relations, key, sorted(targets));
  }
  const abbreviations = {};
  for (const key of Object.keys(node.abbreviations || {}).sort()) {
    const values = list(node.abbreviations[key]);
    if (values.length) setOwnProp(abbreviations, key, sorted(values));
  }
  return {
    id: node.id, label: node.label ?? '', type: node.type ?? '', layer: node.layer ?? '', summary: node.summary ?? '',
    aliases: sorted(list(node.aliases)), abbreviations, relations,
    relationEdges: sorted((node.relationEdges || []).map(edge => stableJson({ source: edge.source, relation: edge.relation, target: edge.target, note: edge.note ?? null }))),
    viewCells: sorted((node.viewCells || []).map(stableJson)),
    subjectId: node.subjectId ?? null, snapshotId: node.snapshotId ?? null, timeSlice: node.timeSlice ?? null, snapshotStatus: node.snapshotStatus ?? null,
    continuesFrom: node.continuesFrom ?? null, rootRef: node.rootRef ?? null,
    occurrences: sorted((node.occurrences || []).map(item => stableJson(occurrenceCanon(item)))),
    referenceEdges: sorted((node.referenceEdges || []).map(item => stableJson(refEdgeCanon(item)))),
    synthetic: node.synthetic === true,
    body: body(node.body),
  };
}
export const documentHash = node => sha256(stableJson(documentCanon(node))).slice(0, 16);

const edgeKey = edge => stableJson({ id: edge.id, source: edge.source, target: edge.target, relation: edge.relation, kind: edge.kind ?? null, declaredBy: edge.declaredBy ?? null, note: edge.note ?? null });

function duplicatesOf(items) {
  const seen = new Set(), dups = new Set();
  for (const item of items) {
    if (seen.has(item)) dups.add(item);
    else seen.add(item);
  }
  return sorted([...dups]);
}

function setDiff(label, left, right, out, limit = 20) {
  const dupA = duplicatesOf(left), dupB = duplicatesOf(right);
  if (dupA.length) out.push({ kind: `${label}.duplicateA`, count: dupA.length, sample: dupA.slice(0, limit) });
  if (dupB.length) out.push({ kind: `${label}.duplicateB`, count: dupB.length, sample: dupB.slice(0, limit) });
  const l = new Set(left), r = new Set(right);
  const onlyA = sorted([...l].filter(item => !r.has(item))), onlyB = sorted([...r].filter(item => !l.has(item)));
  if (onlyA.length) out.push({ kind: `${label}.onlyA`, count: onlyA.length, sample: onlyA.slice(0, limit) });
  if (onlyB.length) out.push({ kind: `${label}.onlyB`, count: onlyB.length, sample: onlyB.slice(0, limit) });
}

export function compareStructure(a, b) {
  assertGraphShape(a, 'A');
  assertGraphShape(b, 'B');
  const diffs = [];
  setDiff('node', a.nodes.map(n => n.id), b.nodes.map(n => n.id), diffs);
  setDiff('edge', a.edges.map(edgeKey), b.edges.map(edgeKey), diffs);
  setDiff('snapshot', a.snapshots.map(s => s.snapshotId), b.snapshots.map(s => s.snapshotId), diffs);
  setDiff('occurrence', a.occurrences.map(o => `${o.snapshotId}/${o.refId}`), b.occurrences.map(o => `${o.snapshotId}/${o.refId}`), diffs);
  setDiff('referenceEdge', a.referenceEdges.map(e => stableJson(refEdgeCanon(e)) + (e.declaredBy ?? '')), b.referenceEdges.map(e => stableJson(refEdgeCanon(e)) + (e.declaredBy ?? '')), diffs);
  const bById = new Map(b.nodes.map(n => [n.id, n]));
  const changedDocs = [];
  for (const node of a.nodes) {
    const other = bById.get(node.id);
    if (other && documentHash(node) !== documentHash(other)) changedDocs.push(node.id);
  }
  if (changedDocs.length) diffs.push({ kind: 'documentHash', count: changedDocs.length, sample: sorted(changedDocs).slice(0, 20) });
  return {
    verdict: diffs.length ? 'fail' : 'pass',
    counts: { A: { nodes: a.nodes.length, edges: a.edges.length, snapshots: a.snapshots.length, occurrences: a.occurrences.length, referenceEdges: a.referenceEdges.length },
      B: { nodes: b.nodes.length, edges: b.edges.length, snapshots: b.snapshots.length, occurrences: b.occurrences.length, referenceEdges: b.referenceEdges.length } },
    diffs,
  };
}

// (timeSlice, status) -> the person-facing time assignment.
export function timeAssignment(timeSlice, status) {
  if (timeSlice === 'present' && status === 'observed') return '현재';
  if (timeSlice === 'future' && status === 'planned') return '계획';
  if (timeSlice === 'past' && (status === 'superseded' || status === 'historical')) return '과거';
  if (timeSlice === 'past' && status === 'cancelled') return '취소';
  return `비정상:${timeSlice}/${status}`;
}

// Cross-graph concept identity: same id, or an id/alias of one side equals an id/alias of the other. Display labels never establish identity.
function conceptClasses(a, b) {
  const parent = new Map();
  const find = key => { let k = key; while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); } return k; };
  const union = (x, y) => { const rx = find(x), ry = find(y); if (rx !== ry) parent.set(rx > ry ? rx : ry, rx > ry ? ry : rx); };
  const key = (side, id) => `${side}:${id}`;
  for (const [side, graph] of [['A', a], ['B', b]]) for (const node of graph.nodes) parent.set(key(side, node.id), key(side, node.id));
  const names = node => new Set([norm(node.id), ...list(node.aliases).map(norm)].filter(Boolean));
  const bIndex = new Map();
  for (const node of b.nodes) for (const name of names(node)) { if (!bIndex.has(name)) bIndex.set(name, []); bIndex.get(name).push(node.id); }
  for (const node of a.nodes) for (const name of names(node)) for (const id of bIndex.get(name) || []) union(key('A', node.id), key('B', id));
  return { of: (side, id) => (parent.has(key(side, id)) ? find(key(side, id)) : `?${side}:${id}`), known: (side, id) => parent.has(key(side, id)) };
}

function snapshotModel(graph, side, classes, subjectMap) {
  const anomalies = [], dangling = [];
  const bySnapshot = new Map();
  const occByRef = new Map();
  for (const snapshot of graph.snapshots) {
    if (bySnapshot.has(snapshot.snapshotId)) {
      anomalies.push(`${side}:${snapshot.snapshotId} duplicate snapshotId`);
    } else {
      bySnapshot.set(snapshot.snapshotId, snapshot);
    }
    const occList = Array.isArray(snapshot.occurrences) ? snapshot.occurrences : [];
    occByRef.set(snapshot.snapshotId, new Map(occList.map(o => [o.refId, o])));
  }
  const occByRefAll = new Map(graph.occurrences.map(o => [o.refId, o]));
  const subjects = new Map();
  for (const snapshot of graph.snapshots) {
    const subject = side === 'A' && subjectMap && typeof subjectMap === 'object' && Object.hasOwn(subjectMap, snapshot.subjectId)
      ? subjectMap[snapshot.subjectId]
      : snapshot.subjectId;
    const assignment = timeAssignment(snapshot.timeSlice, snapshot.status);
    if (assignment.startsWith('비정상')) anomalies.push(`${side}:${snapshot.snapshotId} ${assignment}`);
    const chain = [];
    const seen = new Set([snapshot.snapshotId]);
    let cursor = snapshot.continuesFrom;
    while (cursor) {
      const next = bySnapshot.get(cursor);
      if (!next) { dangling.push(`${side}:${snapshot.snapshotId} continues_from ${cursor}`); break; }
      if (seen.has(cursor)) { anomalies.push(`${side}:${snapshot.snapshotId} continues_from cycle`); break; }
      seen.add(cursor);
      chain.push(timeAssignment(next.timeSlice, next.status));
      cursor = next.continuesFrom;
    }
    const occSig = [];
    const occList = Array.isArray(snapshot.occurrences) ? snapshot.occurrences : [];
    for (const occurrence of occList) {
      if (!classes.known(side, occurrence.conceptId)) dangling.push(`${side}:${snapshot.snapshotId}/${occurrence.refId} concept ${occurrence.conceptId}`);
      const parent = occurrence.parentRef ? occByRef.get(snapshot.snapshotId).get(occurrence.parentRef) : null;
      if (occurrence.parentRef && !parent) {
        dangling.push(`${side}:${snapshot.snapshotId}/${occurrence.refId} parentRef ${occurrence.parentRef}`);
      }
      occSig.push(stableJson({ concept: classes.of(side, occurrence.conceptId), layer: occurrence.layer, relation: occurrence.relation ?? 'contains', parent: parent ? classes.of(side, parent.conceptId) : null }));
    }
    const refSig = [];
    for (const edge of graph.referenceEdges.filter(item => item.declaredBy === snapshot.id && COMPOSITION_EDGE_RELATIONS.includes(item.relation))) {
      const from = occByRefAll.get(edge.sourceRef), to = occByRefAll.get(edge.targetRef);
      if (!from || !to || !classes.known(side, from.conceptId) || !classes.known(side, to.conceptId)) { dangling.push(`${side}:${snapshot.snapshotId} reference edge ${edge.sourceRef} -> ${edge.targetRef}`); continue; }
      refSig.push(stableJson({ relation: edge.relation, from: classes.of(side, from.conceptId), to: classes.of(side, to.conceptId) }));
    }
    const unit = { snapshotId: snapshot.snapshotId, assignment, status: snapshot.status, chain, occurrences: sorted(occSig), references: sorted(refSig), body: body(graph.nodes.find(n => n.id === snapshot.id)?.body) };
    if (!subjects.has(subject)) subjects.set(subject, new Map());
    const slots = subjects.get(subject);
    if (!slots.has(assignment)) slots.set(assignment, []);
    slots.get(assignment).push(unit);
  }
  return { subjects, anomalies, dangling };
}

export function compareSemantics(a, b, { subjectMap = {} } = {}) {
  assertGraphShape(a, 'A');
  assertGraphShape(b, 'B');
  const classes = conceptClasses(a, b);
  const A = snapshotModel(a, 'A', classes, subjectMap), B = snapshotModel(b, 'B', classes, {});
  const diffs = [], bodyChanged = [];
  let units = 0;
  for (const text of [...A.anomalies, ...B.anomalies]) diffs.push({ kind: 'timeAssignment.invalid', detail: text });
  const subjectIds = sorted(new Set([...A.subjects.keys(), ...B.subjects.keys()]));
  for (const subject of subjectIds) {
    const sa = A.subjects.get(subject), sb = B.subjects.get(subject);
    if (!sa || !sb) { diffs.push({ kind: sa ? 'subject.onlyA' : 'subject.onlyB', subject }); continue; }
    for (const slot of sorted(new Set([...sa.keys(), ...sb.keys()]))) {
      const ua = sa.get(slot) ?? [], ub = sb.get(slot) ?? [];
      units += Math.max(ua.length, ub.length);
      if (ua.length !== ub.length) { diffs.push({ kind: 'timeAssignment.count', subject, slot, A: ua.map(u => u.snapshotId), B: ub.map(u => u.snapshotId) }); continue; }
      // Same slot, same count: pair up by identical signature first, then report leftovers.
      const sig = unit => stableJson({ status: unit.status, chain: unit.chain, occurrences: unit.occurrences, references: unit.references });
      const poolB = ub.map(unit => ({ unit, sig: sig(unit), used: false }));
      const left = [];
      for (const unit of ua) {
        const hit = poolB.find(item => !item.used && item.sig === sig(unit));
        if (hit) { hit.used = true; if (unit.body !== hit.unit.body) bodyChanged.push({ subject, slot, A: unit.snapshotId, B: hit.unit.snapshotId }); } else left.push(unit);
      }
      const rest = poolB.filter(item => !item.used).map(item => item.unit);
      left.forEach((unit, index) => {
        const other = rest[index];
        if (stableJson(unit.references) !== stableJson(other.references)) {
          const ra = new Set(unit.references), rb = new Set(other.references);
          diffs.push({ kind: 'referenceEdge.concept', subject, slot, onlyA: unit.references.filter(x => !rb.has(x)).slice(0, 10), onlyB: other.references.filter(x => !ra.has(x)).slice(0, 10) });
        }
        if (unit.status !== other.status) diffs.push({ kind: 'snapshotStatus', subject, slot, A: unit.status, B: other.status });
        if (stableJson(unit.chain) !== stableJson(other.chain)) diffs.push({ kind: 'continuesFrom.chain', subject, slot, A: unit.chain, B: other.chain });
        if (stableJson(unit.occurrences) !== stableJson(other.occurrences)) {
          const sa2 = new Set(unit.occurrences), sb2 = new Set(other.occurrences);
          diffs.push({ kind: 'occurrence.concept', subject, slot, onlyA: unit.occurrences.filter(x => !sb2.has(x)).slice(0, 10), onlyB: other.occurrences.filter(x => !sa2.has(x)).slice(0, 10) });
        }
      });
    }
  }
  const dangling = [...A.dangling, ...B.dangling];
  let verdict = diffs.length ? 'fail' : 'pass';
  let reason = null;
  if (verdict === 'pass' && (units === 0 || dangling.length)) {
    verdict = 'unverified';
    reason = units === 0 ? '판정할 대상(스냅숏)이 없음' : `끊어진 참조 ${dangling.length}개로 일부 판정 불가`;
  }
  return { verdict, reason, units, scope: SEMANTIC_SCOPE, outOfScope: SEMANTIC_OUT_OF_SCOPE, diffs, bodyChanged, dangling: dangling.slice(0, 20) };
}

// Both graphs are objects shaped like graph.json / store.readGraph().
export function compareGraphs(a, b, { semantics = true, subjectMap = {} } = {}) {
  const structure = compareStructure(a, b);
  const semantic = semantics ? compareSemantics(a, b, { subjectMap })
    : { verdict: 'unverified', reason: '의미 비교를 요청하지 않음(구조만)', units: 0, scope: SEMANTIC_SCOPE, outOfScope: SEMANTIC_OUT_OF_SCOPE, diffs: [], bodyChanged: [], dangling: [] };
  let summary;
  if (structure.verdict === 'pass' && semantic.verdict === 'pass') summary = VERDICT_TEXT.bothPass;
  else if (structure.verdict === 'pass' && semantic.verdict === 'unverified') summary = VERDICT_TEXT.structureOnly;
  else if (semantic.verdict === 'fail') summary = structure.verdict === 'fail' ? `${VERDICT_TEXT.structureFail}, ${VERDICT_TEXT.semanticFail}` : VERDICT_TEXT.semanticFail;
  else if (structure.verdict === 'fail') summary = semantic.verdict === 'pass' ? `${VERDICT_TEXT.structureFail}, 의미 통과(범위 안)` : `${VERDICT_TEXT.structureFail}, 의미 미확인`;
  else summary = '판정 불가';
  return { structure, semantics: semantic, summary, ok: structure.verdict === 'pass' && semantic.verdict === 'pass' };
}
