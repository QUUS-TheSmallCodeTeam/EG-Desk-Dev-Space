// Flag EGDESK_ONTOLOGY_MAP_V2 (default off): pure view-model builder and copy table for the Ontology world debug view.
// No DOM, no timers, no network, no mutation of the input graph. Every person-facing string lives in ONTOLOGY_MAP_V2_TEXT.

export const ONTOLOGY_MAP_V2_TEXT = Object.freeze({
  title: '세계 디버그 보기',
  roomFilterLabel: '방 필터',
  allRooms: '전체 방',
  allSubjects: '전체 주체',
  refresh: '새로고침',
  refreshing: '불러오는 중…',
  counts: Object.freeze({
    concepts: (n) => `개념 ${n}`,
    subjects: (n) => `주체 ${n}`,
    snapshots: (n) => `스냅샷 ${n}`,
    facts: (n) => `사실 ${n}`,
    sourceStatements: (n) => `출처 진술 ${n}`,
    thoughts: (n) => `의도·가설 ${n}`,
    questionsHolds: (n) => `질문·보류 ${n}`,
    logs: (shown, total) => (shown === total ? `변경 로그 ${total}` : `변경 로그 ${shown} / ${total}`),
  }),
  sections: Object.freeze({
    subjects: '주체 목록',
    timeline: '시간축 스냅샷 · 사실',
    parts: '부품',
    facts: '사실',
    sourceStatements: '출처 진술',
    thoughts: '목표 · 작업 규칙 · 열린 질문 · 가설',
    claims: '문서 주장 · 용어 뜻',
    questionsHolds: '저장된 질문과 보류',
    logs: '변경 로그',
    evidence: '근거',
  }),
  timeSlices: Object.freeze({
    past: '과거',
    present: '현재',
    future: '미래',
    possible: '가능성',
    unknown: '미상',
  }),
  layers: Object.freeze({
    physical: '물리',
    virtual: '가상',
    mixed: '물리·가상',
  }),
  snapshotStatuses: Object.freeze({
    observed: '관측',
    planned: '계획',
    superseded: '이전',
    cancelled: '취소',
  }),
  kinds: Object.freeze({
    snapshot: '스냅샷',
    world: '세계 주체',
    concept: '개념',
    part: '부품',
    fact: '사실',
    world_correction: '정정',
    plan_progress: '계획 진행',
    schedule: '일정',
    event: '사건',
    agent_note: 'Agent 기록',
    source_statement: '출처 진술',
    goal: '목표',
    working_rule: '작업 규칙',
    open_question: '열린 질문',
    hypothesis: '가설',
    person_state: '화자 입장',
    present_intent: '현재 의도',
    future_option: '미래 선택지',
    document_claim: '문서 주장',
    ConceptSense: '용어 뜻',
    question: '저장된 질문',
    hold: '보류',
  }),
  facets: Object.freeze({
    preference: '선호',
    association: '연상',
    evaluation: '평가',
    shortlist: '후보',
  }),
  logKinds: Object.freeze({
    complete: '완료',
    cancel: '취소',
    change: '변경',
    create_present: '새로 만듦 · 현재',
    create_plan: '새로 만듦 · 계획',
    create_past: '새로 만듦 · 과거',
    agent_note: 'Agent 기록',
    fact_note: '사실',
    place_topics: '논의 관측',
    place_sync: '장소 정리',
    seed_import: '시드 가져오기',
    dream_fact: 'DREAM 사실',
    dream_value_change: 'DREAM 값 변경',
    dream_correction: 'DREAM 정정',
    dream_new_thing: 'DREAM 새 대상',
    dream_plan_progress: 'DREAM 계획 진행',
    dream_schedule: 'DREAM 일정',
    dream_event: 'DREAM 사건',
    dream_source_statement: 'DREAM 출처 진술',
    dream_world_observation: 'DREAM 세계 관측',
    dream_document_claim: 'DREAM 문서 주장',
    dream_term_sense: 'DREAM 용어 뜻',
    dream_goal: 'DREAM 목표',
    dream_working_rule: 'DREAM 작업 규칙',
    dream_open_question: 'DREAM 열린 질문',
    dream_hypothesis: 'DREAM 가설',
    dream_person_state: 'DREAM 화자 입장',
    dream_present_intent: 'DREAM 현재 의도',
    dream_future_option: 'DREAM 미래 선택지',
    dream_world_correction: 'DREAM 세계 정정',
    dream_question: 'DREAM 질문',
    dream_hold: 'DREAM 보류',
    dream_composition_match: 'DREAM 구성 일치',
    dream_gate: 'DREAM 판정',
    dream_empty: 'DREAM 변경 없음',
    dream_rejected: 'DREAM 거부',
    dream_failed: 'DREAM 실패',
    dream_timeout: 'DREAM 시간 초과',
  }),
  unknownLogKind: '변경 기록',
  moods: Object.freeze({
    statement: '진술',
    question: '질문',
    request: '요청',
    hypothesis: '가정',
  }),
  sourceFields: Object.freeze({
    who: '누가',
    statedAt: '말한 때',
    referencedAt: '가리키는 때',
    topic: '주제',
  }),
  evidenceFields: Object.freeze({
    selectPrompt: '항목을 누르면 근거가 여기에 표시됩니다.',
    conversationId: '대화 ID',
    room: '방',
    turns: '턴',
    answerId: '답변 ID',
    quotes: '인용 구절',
    snippet: '메시지 발췌',
    logEntries: '변경 로그 항목',
    seedSource: '시드 기준 데이터 (변경 로그 없음)',
    path: '경로',
    superseded: '대체됨',
    contradicts: '충돌',
    reverted: '되돌림',
    revert: '되돌리기',
    reverting: '되돌리는 중…',
    noQuotes: '인용 구절 없음',
    noLogs: '연결된 변경 로그 없음',
    openSource: '기록한 답으로 이동',
    emptySection: '항목 없음',
    emptyColumn: '기록 없음',
    scopeCommon: '공통',
    scopeAgent: (label) => `${label} 전용`,
    unknownAgent: '이름 없는 Agent',
    unnamed: '이름 없는 항목',
    timeTag: (val) => `시점: ${val}`,
    plannedTime: (val) => `계획 시점: ${val}`,
    pastTime: (val) => `과거 시점: ${val}`,
    aboutLabel: (val) => `대상: ${val}`,
    carrierLabel: (carrier, locator) => (locator ? `${carrier} (${locator})` : carrier),
    boundaryLabel: (boundary) => `범위: ${boundary}`,
    roomOption: (label, count) => `${label} (${count})`,
    partSummary: (phys, virt) => `물리 ${phys} · 가상 ${virt}`,
  }),
});

export const TIME_COLUMNS = Object.freeze(['past', 'present', 'future']);
const THOUGHT_TYPES = Object.freeze([
  'goal',
  'working_rule',
  'open_question',
  'hypothesis',
  'person_state',
  'present_intent',
  'future_option',
]);
const FACT_TYPES = Object.freeze([
  'fact',
  'world_correction',
  'plan_progress',
  'schedule',
  'event',
  'agent_note',
]);
const NON_SUBJECT_TYPES = new Set([
  ...THOUGHT_TYPES,
  ...FACT_TYPES,
  'composite_snapshot',
  'snapshot',
  'world_subject',
  'world_part',
  'source_statement',
  'statement_source',
  'document_claim',
  'DocumentCarrier',
  'ConceptSense',
  'Boundary',
  'place',
  'reference',
  'projection',
  'view',
  'view_model',
  'meta_model',
  'facet',
  'primary_axis',
  'representative',
  'relation_map',
  'schema',
  'index',
  'implementation_plan',
  'primitive',
  'operation',
  'output',
  'action',
  'actor',
  'architecture',
  'world',
  'reality',
]);

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const normTopic = (v) => str(v).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const sliceLabel = (v) => ONTOLOGY_MAP_V2_TEXT.timeSlices[v] || ONTOLOGY_MAP_V2_TEXT.timeSlices.unknown;
const layerOf = (layer, type) => {
  if (layer === 'physical' || type === 'hardware_resource' || type === 'DocumentCarrier') return 'physical';
  return 'virtual';
};
const stripSliceTail = (label) => str(label).replace(/\s*·\s*(?:과거|현재|미래)$/, '').trim();
const formatTimeRecord = (rec) => {
  if (!rec || typeof rec !== 'object') return '';
  const expr = str(rec.expression);
  const start = str(rec.start);
  const end = str(rec.end);
  if (start && end) {
    const span = start === end ? start : `${start} ~ ${end}`;
    return expr ? `${span} (${expr})` : span;
  }
  return expr;
};

function entryConversationId(entry) {
  const p = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
  if (!p) return null;
  return str(p.conversationId) || str(p.turn?.conversationId) || null;
}

function entryAnswerId(entry) {
  const p = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
  if (!p) return null;
  if (typeof p.answerId === 'number') return String(p.answerId);
  if (str(p.answerId)) return str(p.answerId);
  if (typeof p.turn?.answerId === 'number') return String(p.turn.answerId);
  return str(p.turn?.answerId) || null;
}

function extractEvidenceSpans(entry) {
  const raw = Array.isArray(entry?.provenance?.evidence) ? entry.provenance.evidence : [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const quote = str(item.quote);
    const turnId = str(item.turnId);
    if (!quote && !turnId) continue;
    out.push({
      turnId: turnId || null,
      quote: quote || '',
      start: Number.isInteger(item.start) ? item.start : null,
      end: Number.isInteger(item.end) ? item.end : null,
      mood: str(item.mood) || null,
    });
  }
  return out;
}

function extractTurnIds(entry, spans) {
  const ids = [];
  const push = (val) => { const s = str(val); if (s && !ids.includes(s)) ids.push(s); };
  if (Array.isArray(entry?.provenance?.turnIds)) for (const id of entry.provenance.turnIds) push(id);
  for (const span of spans) push(span.turnId);
  push(entry?.provenance?.turn?.runId);
  return ids;
}

function summarizeLogEntry(entry, index) {
  const spans = extractEvidenceSpans(entry);
  const turnIds = extractTurnIds(entry, spans);
  const conversationId = entryConversationId(entry);
  const answerId = entryAnswerId(entry);
  const p = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : {};
  const kind = str(entry?.kind) || 'unknown';
  return {
    index,
    changeId: str(entry?.changeId) || `log-${index}`,
    kind,
    kindLabel: ONTOLOGY_MAP_V2_TEXT.logKinds[kind] || ONTOLOGY_MAP_V2_TEXT.unknownLogKind,
    at: str(entry?.at) || null,
    revertedAt: str(entry?.revertedAt) || null,
    reverted: Boolean(entry?.revertedAt),
    subjectId: str(entry?.subjectId) || null,
    snapshotId: str(entry?.snapshotId) || null,
    aboutConceptId: str(entry?.aboutConceptId) || null,
    about: str(entry?.about) || null,
    reason: str(entry?.reason) || null,
    conversationId,
    roomName: str(p.roomName) || null,
    answerId,
    turnIds,
    evidence: spans,
    messageSnippet: str(p.messageSnippet) || null,
    scope: str(p.scope) || null,
    agentProfileId: str(p.agentProfileId) || null,
    addedCount: Array.isArray(entry?.added) ? entry.added.length : 0,
    changesCount: Array.isArray(entry?.changes) ? entry.changes.length : 0,
  };
}

function mergeEvidence(logEntries, extra = {}) {
  const entries = (Array.isArray(logEntries) ? logEntries : []).slice().sort((a, b) => b.index - a.index);
  const conversationIds = [];
  const turnIds = [];
  const answerIds = [];
  const quotes = [];
  const quoteKeys = new Set();
  const messageSnippets = [];
  let roomName = null;
  for (const entry of entries) {
    if (entry.conversationId && !conversationIds.includes(entry.conversationId)) conversationIds.push(entry.conversationId);
    if (!roomName && entry.roomName) roomName = entry.roomName;
    for (const tid of entry.turnIds) if (!turnIds.includes(tid)) turnIds.push(tid);
    if (entry.answerId && !answerIds.includes(entry.answerId)) answerIds.push(entry.answerId);
    if (entry.messageSnippet && !messageSnippets.includes(entry.messageSnippet)) messageSnippets.push(entry.messageSnippet);
    for (const span of entry.evidence) {
      const k = `${span.turnId || ''}\0${span.start ?? ''}\0${span.end ?? ''}\0${span.quote}`;
      if (quoteKeys.has(k)) continue;
      quoteKeys.add(k);
      quotes.push(span);
    }
  }
  return {
    conversationIds,
    conversationId: conversationIds[0] || null,
    roomName,
    turnIds,
    answerIds,
    answerId: answerIds[0] || null,
    quotes,
    messageSnippets,
    logEntries: entries,
    isSeed: entries.length === 0,
    ...extra,
  };
}

function scopeTag(scope) {
  if (!scope || typeof scope !== 'object') return ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeCommon;
  const label = str(scope.agentLabel) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unknownAgent;
  return ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeAgent(label);
}

function pushMapList(map, key, value) {
  if (!key) return;
  let arr = map.get(key);
  if (!arr) { arr = []; map.set(key, arr); }
  if (!arr.includes(value)) arr.push(value);
}

function buildSnapshotParts(snapshot, allOccurrences, nodesById, logsByRef, logsByNode, factsByOccurrence) {
  const own = allOccurrences.filter((o) => o && o.snapshotId === snapshot.snapshotId);
  const byRef = new Map(own.map((o) => [o.refId, o]));
  const childrenByParent = new Map();
  for (const occ of own) {
    if (!occ.parentRef) continue;
    let list = childrenByParent.get(occ.parentRef);
    if (!list) { list = []; childrenByParent.set(occ.parentRef, list); }
    list.push(occ);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.refId).localeCompare(String(b.refId)));
  }
  const ordered = [];
  const seen = new Set();
  const visit = (occ, depth) => {
    if (!occ || seen.has(occ.refId)) return;
    seen.add(occ.refId);
    const concept = nodesById.get(occ.conceptId) || null;
    const parent = occ.parentRef ? byRef.get(occ.parentRef) : null;
    const label = str(occ.label) || str(concept?.label) || str(occ.conceptId) || str(occ.refId) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unnamed;
    const parentLabel = parent ? (str(parent.label) || str(nodesById.get(parent.conceptId)?.label) || str(parent.conceptId)) : null;
    const layer = layerOf(occ.layer, concept?.type);
    const logs = [...(logsByRef.get(occ.refId) || []), ...(logsByNode.get(occ.conceptId) || [])];
    const partFacts = (factsByOccurrence.get(occ.refId) || []).slice();
    ordered.push({
      itemKey: `part:${occ.refId}`,
      id: occ.refId,
      refId: occ.refId,
      conceptId: occ.conceptId,
      snapshotId: snapshot.snapshotId,
      subjectId: snapshot.subjectId,
      timeSlice: snapshot.timeSlice,
      isRoot: occ.refId === snapshot.rootRef || !occ.parentRef,
      label,
      parentRef: occ.parentRef || null,
      parentLabel,
      relation: str(occ.relation) || 'contains',
      layer,
      depth,
      facts: partFacts,
      evidence: mergeEvidence(logs, { path: str(concept?.ontologyPath || concept?.path) || null }),
    });
    for (const child of childrenByParent.get(occ.refId) || []) visit(child, depth + 1);
  };
  const root = byRef.get(snapshot.rootRef) || own.find((o) => !o.parentRef) || null;
  if (root) visit(root, 0);
  for (const occ of own) visit(occ, 1);
  const nonRoot = ordered.filter((p) => !p.isRoot);
  return {
    root: ordered.find((p) => p.isRoot) || null,
    all: ordered,
    physical: nonRoot.filter((p) => p.layer === 'physical'),
    virtual: nonRoot.filter((p) => p.layer !== 'physical'),
  };
}

/**
 * buildOntologyWorldModel(graph, { roomId = 'all', subjectId = null })
 * Builds the complete power-user debugging view model from a stored ontology graph.
 */
export function buildOntologyWorldModel(graph, { roomId = 'all', subjectId = null } = {}) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes.filter((n) => n && typeof n === 'object') : [];
  const edges = Array.isArray(graph?.edges) ? graph.edges.filter((e) => e && typeof e === 'object') : [];
  const snapshots = Array.isArray(graph?.snapshots) ? graph.snapshots.filter((s) => s && typeof s === 'object') : [];
  const occurrences = Array.isArray(graph?.occurrences) ? graph.occurrences.filter((o) => o && typeof o === 'object') : [];
  const rawLog = Array.isArray(graph?.membrainLog) ? graph.membrainLog.filter((e) => e && typeof e === 'object') : [];

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const snapshotsById = new Map(snapshots.map((s) => [s.snapshotId, s]));
  const occurrencesByRef = new Map(occurrences.map((o) => [o.refId, o]));

  // 1. Index log entries & rooms
  const logSummaries = rawLog.map((entry, index) => summarizeLogEntry(entry, index));
  const newestNonReverted = [...logSummaries].reverse().find((item) => !item.reverted) || null;
  const logsByNode = new Map();
  const logsBySnapshot = new Map();
  const logsByRef = new Map();
  const createdNodeIds = new Set();
  const roomMap = new Map();

  for (let i = 0; i < rawLog.length; i += 1) {
    const raw = rawLog[i];
    const summary = logSummaries[i];
    if (summary.conversationId) {
      let room = roomMap.get(summary.conversationId);
      if (!room) {
        room = { id: summary.conversationId, label: summary.roomName || summary.conversationId, roomName: summary.roomName, logCount: 0, lastAt: summary.at };
        roomMap.set(summary.conversationId, room);
      }
      room.logCount += 1;
      if (summary.roomName && !room.roomName) { room.roomName = summary.roomName; room.label = summary.roomName; }
      if (summary.at && (!room.lastAt || summary.at > room.lastAt)) room.lastAt = summary.at;
    }
    if (summary.snapshotId) pushMapList(logsBySnapshot, summary.snapshotId, summary);
    if (summary.aboutConceptId) pushMapList(logsByNode, summary.aboutConceptId, summary);
    if (summary.subjectId && nodesById.has(summary.subjectId)) pushMapList(logsByNode, summary.subjectId, summary);
    for (const item of Array.isArray(raw.added) ? raw.added : []) {
      if (!item || typeof item !== 'object') continue;
      if (item.collection === 'nodes') {
        const key = str(item.key) || str(item.record?.id);
        if (key) { pushMapList(logsByNode, key, summary); createdNodeIds.add(key); }
      } else if (item.collection === 'snapshots') {
        pushMapList(logsBySnapshot, str(item.key) || str(item.record?.snapshotId), summary);
      } else if (item.collection === 'occurrences') {
        pushMapList(logsByRef, str(item.key) || str(item.record?.refId), summary);
      }
    }
    for (const item of Array.isArray(raw.changes) ? raw.changes : []) {
      if (!item || typeof item !== 'object') continue;
      if (item.collection === 'nodes') pushMapList(logsByNode, str(item.key), summary);
      else if (item.collection === 'snapshots') pushMapList(logsBySnapshot, str(item.key), summary);
      else if (item.collection === 'occurrences') pushMapList(logsByRef, str(item.key), summary);
    }
  }

  const rooms = [...roomMap.values()].sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')) || a.id.localeCompare(b.id));
  const activeRoom = roomId && roomId !== 'all' && roomMap.has(String(roomId)) ? String(roomId) : (roomId && roomId !== 'all' ? String(roomId) : 'all');
  const inRoom = (logs) => (activeRoom === 'all' ? true : (Array.isArray(logs) ? logs : []).some((l) => l.conversationId === activeRoom));
  const filteredLogs = (activeRoom === 'all' ? logSummaries : logSummaries.filter((l) => l.conversationId === activeRoom))
    .slice()
    .reverse()
    .map((entry) => ({
      ...entry,
      itemKey: `log:${entry.changeId}`,
      canRevert: graph?.windowLog === true && !entry.reverted && newestNonReverted?.changeId === entry.changeId,
      evidence: mergeEvidence([entry]),
    }));

  // 2. Index conflict edges & world_part ownership & statement_source edges
  const contradictsById = new Map();
  const partOwnerById = new Map();
  const partFactIdsByPart = new Map();
  const sourceByStatementId = new Map();

  for (const edge of edges) {
    const rel = edge.relation || edge.kind;
    if (rel === 'contradicts' && str(edge.source) && str(edge.target)) {
      pushMapList(contradictsById, edge.source, edge.target);
      pushMapList(contradictsById, edge.target, edge.source);
    } else if (rel === 'includes-part' && str(edge.source) && str(edge.target)) {
      const factNode = nodesById.get(edge.source);
      const partNode = nodesById.get(edge.target);
      if (factNode?.subjectId && partNode) {
        partOwnerById.set(partNode.id, factNode.subjectId);
        pushMapList(partFactIdsByPart, partNode.id, factNode.id);
      }
    } else if (rel === 'states' && str(edge.source) && str(edge.target)) {
      const carrier = nodesById.get(edge.source);
      if (carrier?.type === 'statement_source') sourceByStatementId.set(edge.target, str(carrier.label) || edge.source);
    }
  }

  // 3. Build subjects registry
  const subjectsById = new Map();
  const rootConceptToSubject = new Map();
  const occConceptToSubjects = new Map();

  const ensureSubject = (id, defaults) => {
    let subj = subjectsById.get(id);
    if (!subj) {
      subj = {
        itemKey: `subject:${id}`,
        id,
        label: defaults.label || id,
        kind: defaults.kind || 'world',
        layer: defaults.layer || 'virtual',
        node: defaults.node || null,
        snapshots: [],
        timeColumns: {
          past: { snapshots: [], facts: [], thoughts: [] },
          present: { snapshots: [], facts: [], thoughts: [] },
          future: { snapshots: [], facts: [], thoughts: [] },
          possible: { snapshots: [], facts: [], thoughts: [] },
        },
        parts: { physical: [], virtual: [] },
        facts: [],
        thoughts: [],
        sourceStatements: [],
        _logs: [],
      };
      subjectsById.set(id, subj);
    }
    return subj;
  };

  // 3a. Snapshot subjects
  for (const snap of snapshots) {
    const sid = str(snap.subjectId);
    if (!sid) continue;
    const rootOcc = occurrencesByRef.get(snap.rootRef) || occurrences.find((o) => o.snapshotId === snap.snapshotId && !o.parentRef) || null;
    const rootNode = rootOcc ? nodesById.get(rootOcc.conceptId) : nodesById.get(sid);
    const label = str(rootOcc?.label) || str(rootNode?.label) || stripSliceTail(snap.label) || sid;
    const subj = ensureSubject(sid, { label, kind: 'snapshot', layer: layerOf(rootOcc?.layer || rootNode?.layer, rootNode?.type), node: rootNode || null });
    if (rootOcc?.conceptId) rootConceptToSubject.set(rootOcc.conceptId, sid);
    for (const occ of occurrences) {
      if (occ.snapshotId !== snap.snapshotId) continue;
      if (occ.conceptId) pushMapList(occConceptToSubjects, occ.conceptId, sid);
    }
    const snapLogs = [...(logsBySnapshot.get(snap.snapshotId) || []), ...(logsByNode.get(snap.id) || [])];
    for (const l of snapLogs) if (!subj._logs.includes(l)) subj._logs.push(l);
  }

  // 3b. DREAM world_subject nodes
  for (const node of nodes) {
    if (node.type !== 'world_subject') continue;
    const subj = ensureSubject(node.id, {
      label: str(node.label) || node.id,
      kind: 'world',
      layer: layerOf(node.layer, node.type),
      node,
    });
    for (const l of logsByNode.get(node.id) || []) if (!subj._logs.includes(l)) subj._logs.push(l);
  }

  // 3c. Standalone new_thing / MemBrain concept_handle or thing nodes (not snapshot parts/roots)
  for (const node of nodes) {
    if (NON_SUBJECT_TYPES.has(node.type) || node.snapshotId != null) continue;
    const isDreamOrCreated = String(node.id).startsWith('dream-') || createdNodeIds.has(node.id) || node.scope != null;
    if (!isDreamOrCreated) continue;
    if (rootConceptToSubject.has(node.id) || occConceptToSubjects.has(node.id)) continue;
    const subj = ensureSubject(node.id, {
      label: str(node.label) || node.id,
      kind: 'concept',
      layer: layerOf(node.layer, node.type),
      node,
    });
    for (const l of logsByNode.get(node.id) || []) if (!subj._logs.includes(l)) subj._logs.push(l);
  }

  // 4. Resolve facts (and attach to occurrences & subjects)
  const factsByOccurrence = new Map();
  const factsByWorldPart = new Map();
  const allFacts = [];

  const resolveSubjectForNode = (node) => {
    const sid = str(node.subjectId);
    if (sid && partOwnerById.has(sid)) return { subjectId: partOwnerById.get(sid), partId: sid };
    if (sid && subjectsById.has(sid)) return { subjectId: sid, partId: null };
    const snap = str(node.snapshotId) ? snapshotsById.get(node.snapshotId) : null;
    if (snap && subjectsById.has(snap.subjectId)) return { subjectId: snap.subjectId, partId: null };
    const about = str(node.about);
    if (about && partOwnerById.has(about)) return { subjectId: partOwnerById.get(about), partId: about };
    if (about && subjectsById.has(about)) return { subjectId: about, partId: null };
    if (about && snapshotsById.has(about)) return { subjectId: snapshotsById.get(about).subjectId, partId: null };
    if (about && rootConceptToSubject.has(about)) return { subjectId: rootConceptToSubject.get(about), partId: null };
    if (about && occConceptToSubjects.has(about)) return { subjectId: occConceptToSubjects.get(about)[0], partId: null };
    const fallbackId = sid || about;
    if (fallbackId && nodesById.has(fallbackId)) {
      const target = nodesById.get(fallbackId);
      if (target.type === 'world_part' && partOwnerById.has(target.id)) {
        return { subjectId: partOwnerById.get(target.id), partId: target.id };
      }
      if (target.snapshotId && subjectsById.has(target.subjectId)) {
        return { subjectId: target.subjectId, partId: null };
      }
      ensureSubject(target.id, {
        label: str(target.label) || target.id,
        kind: target.type === 'world_subject' ? 'world' : 'concept',
        layer: layerOf(target.layer, target.type),
        node: target,
      });
      return { subjectId: target.id, partId: null };
    }
    return { subjectId: null, partId: null };
  };

  for (const node of nodes) {
    if (!FACT_TYPES.includes(node.type)) continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    const { subjectId: ownerId, partId } = resolveSubjectForNode(node);
    const occ = str(node.occurrenceId) ? occurrencesByRef.get(node.occurrenceId) : null;
    const snap = str(node.snapshotId) ? snapshotsById.get(node.snapshotId) : (occ ? snapshotsById.get(occ.snapshotId) : null);
    const slice = ['past', 'present', 'future'].includes(node.timeSlice)
      ? node.timeSlice
      : (snap && ['past', 'present', 'future'].includes(snap.timeSlice))
        ? snap.timeSlice
        : (node.type === 'schedule' || node.type === 'event') ? 'future' : 'present';
    const partNode = partId ? nodesById.get(partId) : null;
    const aboutNode = str(node.about) ? nodesById.get(node.about) : null;
    const occurrenceLabel = occ
      ? (str(occ.label) || str(nodesById.get(occ.conceptId)?.label) || occ.conceptId)
      : (partNode ? (str(partNode.label) || partNode.id) : (aboutNode && aboutNode.id !== ownerId && rootConceptToSubject.get(aboutNode.id) !== ownerId ? (str(aboutNode.label) || aboutNode.id) : null));
    const value = str(node.value) || str(node.summary) || str(node.body) || str(node.label) || node.id;
    const item = {
      itemKey: `fact:${node.id}`,
      id: node.id,
      kind: node.type,
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds[node.type] || ONTOLOGY_MAP_V2_TEXT.kinds.fact,
      subjectId: ownerId,
      snapshotId: snap?.snapshotId || str(node.snapshotId) || null,
      occurrenceId: occ?.refId || str(node.occurrenceId) || null,
      occurrenceLabel,
      partId: partId || null,
      attribute: str(node.attribute) || null,
      label: str(node.label) || str(node.attribute) || node.id,
      value,
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      time: str(node.time) || null,
      recurrence: str(node.recurrence) || null,
      progress: str(node.progress) || null,
      layer: layerOf(node.layer, node.type),
      supersededBy: str(node.supersededBy) || null,
      contradicts: (contradictsById.get(node.id) || []).slice(),
      scope: node.scope || null,
      scopeTag: scopeTag(node.scope),
      evidence: mergeEvidence(logs, { path: str(node.ontologyPath || node.path) || null }),
    };
    allFacts.push(item);
    if (occ) pushMapList(factsByOccurrence, occ.refId, item);
    if (partId) pushMapList(factsByWorldPart, partId, item);
    if (ownerId && subjectsById.has(ownerId)) {
      const subj = subjectsById.get(ownerId);
      subj.facts.push(item);
      subj.timeColumns[slice].facts.push(item);
    }
  }

  // 5. Build snapshots & snapshot parts inside each subject
  for (const snap of snapshots) {
    const subj = subjectsById.get(snap.subjectId);
    if (!subj) continue;
    const parts = buildSnapshotParts(snap, occurrences, nodesById, logsByRef, logsByNode, factsByOccurrence);
    const snapLogs = [...(logsBySnapshot.get(snap.snapshotId) || []), ...(logsByNode.get(snap.id) || [])];
    const snapNode = nodesById.get(snap.id) || null;
    const slice = TIME_COLUMNS.includes(snap.timeSlice) ? snap.timeSlice : 'present';
    const snapItem = {
      itemKey: `snapshot:${snap.snapshotId}`,
      id: snap.id,
      snapshotId: snap.snapshotId,
      subjectId: snap.subjectId,
      label: str(snap.label) || str(snapNode?.label) || snap.snapshotId,
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      status: str(snap.status) || 'observed',
      statusLabel: ONTOLOGY_MAP_V2_TEXT.snapshotStatuses[snap.status] || str(snap.status) || '',
      continuesFrom: str(snap.continuesFrom) || null,
      plannedTime: formatTimeRecord(snap.plannedTime) || null,
      pastTime: formatTimeRecord(snap.pastTime) || null,
      parts,
      evidence: mergeEvidence(snapLogs, { path: str(snap.sourcePath || snapNode?.ontologyPath || snapNode?.path) || null }),
    };
    subj.snapshots.push(snapItem);
    subj.timeColumns[slice].snapshots.push(snapItem);
    for (const p of parts.physical) subj.parts.physical.push(p);
    for (const p of parts.virtual) subj.parts.virtual.push(p);
  }

  // 5b. Attach DREAM world_part nodes to their owner world_subject
  for (const node of nodes) {
    if (node.type !== 'world_part') continue;
    const ownerId = partOwnerById.get(node.id);
    if (!ownerId || !subjectsById.has(ownerId)) continue;
    const ownLogs = [
      ...(logsByNode.get(node.id) || []),
      ...(partFactIdsByPart.get(node.id) || []).flatMap((fid) => logsByNode.get(fid) || []),
    ];
    const partFacts = (factsByWorldPart.get(node.id) || []).slice();
    if (activeRoom !== 'all' && !inRoom(ownLogs) && !partFacts.length) continue;
    const subj = subjectsById.get(ownerId);
    const layer = layerOf(node.layer, node.type);
    const partItem = {
      itemKey: `part:${node.id}`,
      id: node.id,
      refId: null,
      conceptId: node.id,
      snapshotId: null,
      subjectId: ownerId,
      timeSlice: 'present',
      isRoot: false,
      label: str(node.label) || node.id,
      parentRef: null,
      parentLabel: subj.label,
      relation: 'includes-part',
      layer,
      depth: 1,
      facts: partFacts,
      evidence: mergeEvidence(ownLogs, { path: str(node.ontologyPath || node.path) || null }),
    };
    if (layer === 'physical') subj.parts.physical.push(partItem);
    else subj.parts.virtual.push(partItem);
  }

  // 6. Thoughts / Intentions (goal, working_rule, open_question, hypothesis, person_state, present_intent, future_option)
  const thoughts = [];
  for (const node of nodes) {
    if (!THOUGHT_TYPES.includes(node.type)) continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    const { subjectId: ownerId } = resolveSubjectForNode(node);
    const slice = ['past', 'present', 'future', 'possible'].includes(node.timeSlice)
      ? node.timeSlice
      : (['open_question', 'hypothesis'].includes(node.type) ? 'possible' : ['goal', 'working_rule', 'future_option'].includes(node.type) ? 'future' : 'present');
    const facet = str(node.facet) || null;
    const item = {
      itemKey: `thought:${node.id}`,
      id: node.id,
      kind: node.type,
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds[node.type] || node.type,
      subjectId: ownerId,
      topic: str(node.topic) || str(node.label) || node.id,
      statement: str(node.value) || str(node.body) || str(node.summary) || str(node.label) || '',
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      layer: 'virtual',
      facet,
      facetLabel: facet ? (ONTOLOGY_MAP_V2_TEXT.facets[facet] || facet) : null,
      supersededBy: str(node.supersededBy) || null,
      scope: node.scope || null,
      scopeTag: scopeTag(node.scope),
      evidence: mergeEvidence(logs, { path: str(node.ontologyPath || node.path) || null }),
    };
    thoughts.push(item);
    if (ownerId && subjectsById.has(ownerId)) {
      const subj = subjectsById.get(ownerId);
      subj.thoughts.push(item);
      subj.timeColumns[slice].thoughts.push(item);
    }
  }

  // 7. Source statements (누가, 말한 때, 가리키는 때)
  const subjectByNormLabel = new Map();
  for (const subj of subjectsById.values()) {
    const key = normTopic(subj.label);
    if (key && !subjectByNormLabel.has(key)) subjectByNormLabel.set(key, subj);
  }
  const sourceStatements = [];
  for (const node of nodes) {
    if (node.type !== 'source_statement') continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    const stated = str(node.statedTimeSlice) || str(node.timeSlice) || 'unknown';
    const referenced = str(node.referencedTimeSlice) || 'unknown';
    const topic = str(node.topic) || str(node.label) || '';
    const matchedSubject = topic ? (subjectByNormLabel.get(normTopic(topic)) || null) : null;
    const item = {
      itemKey: `source:${node.id}`,
      id: node.id,
      kind: 'source_statement',
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds.source_statement,
      topic,
      subjectId: matchedSubject?.id || null,
      source: str(node.source) || sourceByStatementId.get(node.id) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unnamed,
      statement: str(node.statement) || str(node.body) || str(node.value) || '',
      statedTimeSlice: stated,
      statedTimeLabel: sliceLabel(stated),
      referencedTimeSlice: referenced,
      referencedTimeLabel: sliceLabel(referenced),
      layer: layerOf(node.layer, node.type),
      scope: node.scope || null,
      scopeTag: scopeTag(node.scope),
      evidence: mergeEvidence(logs, { path: str(node.ontologyPath || node.path) || null }),
    };
    sourceStatements.push(item);
    if (matchedSubject) matchedSubject.sourceStatements.push(item);
  }

  // 8. Document claims & Term senses
  const claims = [];
  for (const node of nodes) {
    if (node.type !== 'document_claim' && node.type !== 'ConceptSense') continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    const isClaim = node.type === 'document_claim';
    claims.push({
      itemKey: `claim:${node.id}`,
      id: node.id,
      kind: node.type,
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds[node.type],
      title: isClaim ? (str(node.concept) || str(node.label) || node.id) : (str(node.term) || str(node.label) || node.id),
      context: isClaim
        ? ONTOLOGY_MAP_V2_TEXT.evidenceFields.carrierLabel(str(node.carrier), str(node.locator))
        : ONTOLOGY_MAP_V2_TEXT.evidenceFields.boundaryLabel(str(node.boundary)),
      text: isClaim ? (str(node.claim) || str(node.body)) : (str(node.definition) || str(node.body)),
      layer: layerOf(node.layer, node.type),
      evidence: mergeEvidence(logs, { path: str(node.ontologyPath || node.path) || null }),
    });
  }

  // 9. Saved questions & holds (from filtered membrainLog)
  const questionsAndHolds = [];
  for (const logItem of filteredLogs) {
    if (logItem.kind !== 'dream_question' && logItem.kind !== 'dream_hold') continue;
    const qk = logItem.kind === 'dream_question' ? 'question' : 'hold';
    questionsAndHolds.push({
      itemKey: `qh:${logItem.changeId}`,
      id: logItem.changeId,
      changeId: logItem.changeId,
      kind: qk,
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds[qk],
      about: logItem.about || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unnamed,
      reason: logItem.reason || '',
      at: logItem.at,
      reverted: logItem.reverted,
      conversationId: logItem.conversationId,
      evidence: logItem.evidence,
    });
  }

  // 10. Finalize subjects list (filter by room when activeRoom !== 'all')
  const subjects = [];
  for (const subj of subjectsById.values()) {
    const hasRoomActivity = activeRoom === 'all'
      || inRoom(subj._logs)
      || subj.facts.length > 0
      || subj.thoughts.length > 0
      || subj.sourceStatements.length > 0
      || subj.parts.physical.some((p) => p.facts.length > 0 || inRoom(p.evidence.logEntries))
      || subj.parts.virtual.some((p) => p.facts.length > 0 || inRoom(p.evidence.logEntries));
    if (!hasRoomActivity) continue;
    const hasPhys = subj.parts.physical.length > 0 || subj.facts.some((f) => f.layer === 'physical') || subj.layer === 'physical';
    const hasVirt = subj.parts.virtual.length > 0 || subj.facts.some((f) => f.layer === 'virtual') || subj.thoughts.length > 0 || subj.layer === 'virtual';
    const layer = hasPhys && hasVirt ? 'mixed' : hasPhys ? 'physical' : 'virtual';
    const allSubjLogs = [
      ...subj._logs,
      ...subj.facts.flatMap((f) => f.evidence.logEntries),
      ...subj.thoughts.flatMap((t) => t.evidence.logEntries),
      ...subj.sourceStatements.flatMap((s) => s.evidence.logEntries),
    ];
    const uniqueLogs = [];
    const seenChangeIds = new Set();
    for (const l of allSubjLogs) {
      if (seenChangeIds.has(l.changeId)) continue;
      seenChangeIds.add(l.changeId);
      uniqueLogs.push(l);
    }
    const { _logs, node, ...rest } = subj;
    void _logs;
    subjects.push({
      ...rest,
      layer,
      layerLabel: ONTOLOGY_MAP_V2_TEXT.layers[layer],
      kindLabel: ONTOLOGY_MAP_V2_TEXT.kinds[subj.kind] || ONTOLOGY_MAP_V2_TEXT.kinds.world,
      evidence: mergeEvidence(uniqueLogs, { path: str(node?.ontologyPath || node?.path) || null }),
    });
  }

  // Order: snapshot subjects first, then world subjects, then concepts; stable alphabetical within kind.
  const kindRank = { snapshot: 0, world: 1, concept: 2 };
  subjects.sort((a, b) => (kindRank[a.kind] ?? 3) - (kindRank[b.kind] ?? 3) || a.label.localeCompare(b.label, 'ko'));

  const selectedSubjectId = subjectId && subjects.some((s) => s.id === subjectId) ? subjectId : null;

  // 11. Build flat lookup map for evidence inspector
  const itemsByKey = new Map();
  const register = (item, meta) => { if (item?.itemKey) itemsByKey.set(item.itemKey, { ...meta, item, evidence: item.evidence }); };
  for (const subj of subjects) {
    register(subj, { title: subj.label, subtitle: `${subj.kindLabel} · ${subj.layerLabel}`, kind: subj.kind });
    for (const snap of subj.snapshots) {
      register(snap, { title: snap.label, subtitle: `${snap.timeSliceLabel} · ${snap.statusLabel}`, kind: 'snapshot' });
      for (const part of snap.parts.all) {
        register(part, { title: part.label, subtitle: `${ONTOLOGY_MAP_V2_TEXT.layers[part.layer]} · ${part.relation} (${snap.timeSliceLabel})`, kind: 'part' });
      }
    }
    for (const part of [...subj.parts.physical, ...subj.parts.virtual]) {
      if (!itemsByKey.has(part.itemKey)) {
        register(part, { title: part.label, subtitle: `${ONTOLOGY_MAP_V2_TEXT.layers[part.layer]} · ${part.relation}`, kind: 'part' });
      }
    }
  }
  for (const f of allFacts) {
    const parts = [f.kindLabel, f.timeSliceLabel, ONTOLOGY_MAP_V2_TEXT.layers[f.layer]];
    if (f.occurrenceLabel) parts.push(f.occurrenceLabel);
    if (f.time) parts.push(f.time);
    register(f, { title: f.attribute ? `${f.attribute}: ${f.value}` : f.value, subtitle: parts.join(' · '), kind: f.kind });
  }
  for (const t of thoughts) {
    const parts = [t.kindLabel, t.timeSliceLabel];
    if (t.facetLabel) parts.push(t.facetLabel);
    if (t.topic) parts.push(t.topic);
    register(t, { title: t.statement || t.topic, subtitle: parts.join(' · '), kind: t.kind });
  }
  for (const s of sourceStatements) {
    register(s, {
      title: s.statement,
      subtitle: `${s.source} · ${ONTOLOGY_MAP_V2_TEXT.sourceFields.statedAt} ${s.statedTimeLabel} · ${ONTOLOGY_MAP_V2_TEXT.sourceFields.referencedAt} ${s.referencedTimeLabel}`,
      kind: 'source_statement',
    });
  }
  for (const c of claims) {
    register(c, { title: `${c.title}: ${c.text}`, subtitle: `${c.kindLabel} · ${c.context}`, kind: c.kind });
  }
  for (const q of questionsAndHolds) {
    register(q, { title: q.reason || q.about, subtitle: `${q.kindLabel} · ${ONTOLOGY_MAP_V2_TEXT.evidenceFields.aboutLabel(q.about)}`, kind: q.kind });
  }
  for (const l of filteredLogs) {
    register(l, { title: `${l.kindLabel}${l.reason ? ` · ${l.reason}` : l.about ? ` · ${l.about}` : ''}`, subtitle: [l.changeId, l.at].filter(Boolean).join(' · '), kind: 'log' });
  }

  return {
    activeRoom,
    selectedSubjectId,
    rooms,
    subjects,
    facts: allFacts,
    sourceStatements,
    thoughts,
    claims,
    questionsAndHolds,
    logs: filteredLogs,
    counts: {
      concepts: nodes.length,
      subjects: subjects.length,
      snapshots: subjects.reduce((acc, s) => acc + s.snapshots.length, 0),
      facts: allFacts.length,
      sourceStatements: sourceStatements.length,
      thoughts: thoughts.length,
      claims: claims.length,
      questionsHolds: questionsAndHolds.length,
      totalLogs: rawLog.length,
      filteredLogs: filteredLogs.length,
    },
    itemsByKey,
  };
}

// EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN
// W2 (EGDESK_ONTOLOGY_HUMAN_MAP, default off): pure human-readable memory card view-model builder and single copy table.
// Removes UUIDs, internal keys, KPI count pills, and 3-column debug jargon from the default surface while keeping the
// existing debug model intact behind the hidden debug layer.
export const ONTOLOGY_HUMAN_NARROW_MAX_WIDTH = 740;

export const ONTOLOGY_HUMAN_MAP_TEXT = Object.freeze({
  debugToggle: '디버그',
  humanToggle: '기억 보기',
  backToSource: '원래 대화로 가기',
  closeProvenance: '닫기',
  sourceUnavailable: '원래 대화를 찾지 못했습니다.',
  seedOrigin: '기본으로 적힌 기억',
  unknownRoom: '이전 대화',
  unnamedTopic: '이름 없는 주제',
  emptyWorld: '아직 기록된 기억이 없습니다.',
  emptySlice: '기록 없음',
  supersededMark: '옛 값',
  contradictsMark: '충돌',
  partsHeading: '구성',
  extrasHeading: '관련 기록',
  topicsAriaLabel: '기억 주제',
  provenanceAriaLabel: '기억 출처',
  slices: Object.freeze({
    past: '과거',
    present: '현재',
    future: '미래',
    possible: '열린 생각',
  }),
  relTime: Object.freeze({
    justNow: '방금',
    minutesAgo: (n) => `${n}분 전`,
    hoursAgo: (n) => `${n}시간 전`,
    daysAgo: (n) => `${n}일 전`,
    dateShort: (m, d) => `${m}월 ${d}일`,
    dateFull: (y, m, d) => `${y}.${m}.${d}`,
  }),
  sourceMeta: (when, room) => [when, room].filter(Boolean).join(' · '),
  quotedBy: (who) => `${who}의 말`,
});

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const INTERNAL_KEY_PATTERN = /^(?:chg|dream|turn|ans|log|prop|job|conf|occ|ref|snap)-[a-z0-9_-]{3,}$/i;
const INTERNAL_PATH_PATTERN = /^(?:dream|ontology|nodes|snapshots)\//i;

export function looksLikeInternalKey(value) {
  const s = str(value);
  if (!s) return false;
  if (UUID_PATTERN.test(s)) return true;
  if (INTERNAL_KEY_PATTERN.test(s)) return true;
  if (INTERNAL_PATH_PATTERN.test(s) || /\.md$/i.test(s)) return true;
  return false;
}

export function sanitizeHumanLabel(value, fallback = ONTOLOGY_HUMAN_MAP_TEXT.unnamedTopic) {
  const s = str(value);
  if (!s || looksLikeInternalKey(s)) return fallback;
  return s;
}

export function formatHumanTime(input, nowMs = Date.now()) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT.relTime;
  const ms = typeof input === 'number' ? input : (typeof input === 'string' && input.trim() ? Date.parse(input) : NaN);
  if (!Number.isFinite(ms)) return '';
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diff = Math.max(0, now - ms);
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return T.justNow;
  if (minutes < 60) return T.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return T.hoursAgo(hours);
  const days = Math.floor(hours / 24);
  if (days < 7) return T.daysAgo(days);
  const d = new Date(ms);
  const ref = new Date(now);
  if (d.getFullYear() === ref.getFullYear()) return T.dateShort(d.getMonth() + 1, d.getDate());
  return T.dateFull(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

function resolveHumanRoomLabel(roomName, conversationId, resolveRoomName) {
  const direct = str(roomName);
  if (direct && !looksLikeInternalKey(direct)) return direct;
  if (typeof resolveRoomName === 'function' && conversationId) {
    try {
      const resolved = str(resolveRoomName(conversationId));
      if (resolved && !looksLikeInternalKey(resolved)) return resolved;
    } catch { /* fallback below */ }
  }
  return ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom;
}

export function buildHumanProvenance(evidence, { resolveRoomName = null, nowMs = Date.now() } = {}) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT;
  const ev = evidence && typeof evidence === 'object' ? evidence : {};
  const entries = Array.isArray(ev.logEntries) ? ev.logEntries : [];
  const activeEntry = entries.find((e) => e && !e.reverted) || entries[0] || null;
  const latestAt = str(activeEntry?.at) || null;
  const whenLabel = formatHumanTime(latestAt, nowMs);

  const rawQuotes = [];
  const seenQuotes = new Set();
  const pushQuote = (text) => {
    const clean = str(text);
    if (!clean || looksLikeInternalKey(clean) || seenQuotes.has(clean)) return;
    seenQuotes.add(clean);
    rawQuotes.push(clean);
  };
  for (const span of Array.isArray(ev.quotes) ? ev.quotes : []) pushQuote(span?.quote);
  if (!rawQuotes.length) {
    for (const snip of Array.isArray(ev.messageSnippets) ? ev.messageSnippets : []) pushQuote(snip);
  }
  const quotes = rawQuotes.slice(0, 2);

  const conversationId = str(ev.conversationId) || null;
  const answerId = str(ev.answerId) || null;
  const isSeed = Boolean(ev.isSeed && !conversationId && !quotes.length);
  const roomLabel = isSeed ? '' : resolveHumanRoomLabel(ev.roomName, conversationId, resolveRoomName);
  const originLine = isSeed
    ? T.seedOrigin
    : (T.sourceMeta(whenLabel, roomLabel) || T.unknownRoom);

  return {
    isSeed,
    whenLabel,
    roomLabel,
    originLine,
    quotes,
    conversationId,
    answerId,
    canJump: Boolean(conversationId && answerId),
  };
}

function orderFactsForHuman(facts) {
  const active = [];
  const supersededByTarget = new Map();
  const orphanSuperseded = [];
  const byId = new Set(facts.map((f) => f.id).filter(Boolean));
  for (const f of facts) {
    if (!f.supersededBy) {
      active.push(f);
    } else if (byId.has(f.supersededBy)) {
      let list = supersededByTarget.get(f.supersededBy);
      if (!list) { list = []; supersededByTarget.set(f.supersededBy, list); }
      list.push(f);
    } else {
      orphanSuperseded.push(f);
    }
  }
  const ordered = [];
  const visited = new Set();
  const expandFrom = (root) => {
    if (!root || visited.has(root)) return;
    const queue = [root];
    visited.add(root);
    for (let head = 0; head < queue.length; head += 1) {
      const cur = queue[head];
      ordered.push(cur);
      const children = cur.id ? supersededByTarget.get(cur.id) : null;
      if (!children) continue;
      for (const old of children) {
        if (visited.has(old)) continue;
        visited.add(old);
        queue.push(old);
      }
    }
  };
  for (const f of active) expandFrom(f);
  for (const old of orphanSuperseded) expandFrom(old);
  for (const f of facts) expandFrom(f);
  return ordered;
}

function formatHumanFactTitle(fact) {
  const occ = str(fact.occurrenceLabel);
  const attr = str(fact.attribute);
  const val = sanitizeHumanLabel(fact.value, '');
  const safeOcc = occ && !looksLikeInternalKey(occ) ? occ : '';
  const safeAttr = attr && !looksLikeInternalKey(attr) ? attr : '';
  const head = safeOcc && safeAttr && safeOcc !== safeAttr
    ? `${safeOcc} ${safeAttr}`
    : (safeOcc || safeAttr);
  if (head && val) return `${head} · ${val}`;
  return val || head || sanitizeHumanLabel(fact.label);
}

function findSubjectAndItemForFocus(world, { pendingSnapshotId, pendingConceptId, pendingChangeId }) {
  if (pendingSnapshotId) {
    for (const subj of world.subjects) {
      const hit = subj.snapshots.find((s) => s.snapshotId === pendingSnapshotId);
      if (hit) return { subjectId: subj.id, itemKey: hit.itemKey };
    }
  }
  if (pendingChangeId) {
    for (const subj of world.subjects) {
      const matchingFacts = subj.facts.filter((f) => f.evidence?.logEntries?.some((l) => l.changeId === pendingChangeId));
      if (matchingFacts.length) {
        const active = matchingFacts.find((f) => !f.supersededBy) || matchingFacts[0];
        return { subjectId: subj.id, itemKey: active.itemKey };
      }
      const matchingThoughts = subj.thoughts.filter((t) => t.evidence?.logEntries?.some((l) => l.changeId === pendingChangeId));
      if (matchingThoughts.length) {
        const active = matchingThoughts.find((t) => !t.supersededBy) || matchingThoughts[0];
        return { subjectId: subj.id, itemKey: active.itemKey };
      }
      for (const s of subj.snapshots) {
        if (s.evidence?.logEntries?.some((l) => l.changeId === pendingChangeId)) {
          return { subjectId: subj.id, itemKey: s.itemKey };
        }
      }
      if (subj.evidence?.logEntries?.some((l) => l.changeId === pendingChangeId)) {
        return { subjectId: subj.id, itemKey: subj.itemKey };
      }
    }
  }
  if (pendingConceptId) {
    const direct = world.subjects.find((s) => s.id === pendingConceptId);
    if (direct) return { subjectId: direct.id, itemKey: null };
    for (const subj of world.subjects) {
      for (const snap of subj.snapshots) {
        const part = snap.parts.all.find((p) => p.conceptId === pendingConceptId || p.id === pendingConceptId);
        if (part) return { subjectId: subj.id, itemKey: part.itemKey };
      }
      for (const part of [...subj.parts.physical, ...subj.parts.virtual]) {
        if (part.conceptId === pendingConceptId || part.id === pendingConceptId) {
          return { subjectId: subj.id, itemKey: part.itemKey };
        }
      }
      const fact = subj.facts.find((f) => f.id === pendingConceptId || f.partId === pendingConceptId);
      if (fact) return { subjectId: subj.id, itemKey: fact.itemKey };
    }
  }
  return { subjectId: null, itemKey: null };
}

/**
 * buildOntologyHumanModel(graph, options)
 * Builds the focused, human-readable memory card view model for EGDESK_ONTOLOGY_HUMAN_MAP.
 */
export function buildOntologyHumanModel(graph, {
  subjectId = null,
  selectedKey = null,
  pendingConceptId = null,
  pendingSnapshotId = null,
  pendingChangeId = null,
  resolveRoomName = null,
  nowMs = Date.now(),
  layoutWidth = null,
} = {}) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT;
  const world = buildOntologyWorldModel(graph, { roomId: 'all', subjectId: null });
  const provOpts = { resolveRoomName, nowMs };

  const focusedHit = findSubjectAndItemForFocus(world, { pendingSnapshotId, pendingConceptId, pendingChangeId });
  const resolvedSubjectId = (focusedHit.subjectId && world.subjects.some((s) => s.id === focusedHit.subjectId))
    ? focusedHit.subjectId
    : (subjectId && world.subjects.some((s) => s.id === subjectId))
      ? subjectId
      : (world.subjects[0]?.id || null);

  const topics = world.subjects.map((subj) => ({
    id: subj.id,
    label: sanitizeHumanLabel(subj.label),
    active: subj.id === resolvedSubjectId,
  }));

  const itemsByKey = new Map();
  const register = (itemKey, meta) => {
    if (itemKey) itemsByKey.set(itemKey, { itemKey, ...meta });
  };

  const subj = resolvedSubjectId ? world.subjects.find((s) => s.id === resolvedSubjectId) || null : null;
  let focusedTopic = null;

  if (subj) {
    const subjLabel = sanitizeHumanLabel(subj.label);
    const subjProv = buildHumanProvenance(subj.evidence, provOpts);
    register(subj.itemKey, { title: subjLabel, sliceLabel: '', provenance: subjProv });

    const slices = TIME_COLUMNS.map((slice) => {
      const col = subj.timeColumns[slice];
      const sliceName = T.slices[slice];
      const entries = [];

      // 1. Facts (current first, superseded receded behind)
      for (const fact of orderFactsForHuman(col.facts)) {
        const title = formatHumanFactTitle(fact);
        const notes = [];
        if (fact.time && !looksLikeInternalKey(fact.time)) notes.push(fact.time);
        if (fact.supersededBy) notes.push(T.supersededMark);
        if (fact.contradicts?.length) notes.push(T.contradictsMark);
        const provenance = buildHumanProvenance(fact.evidence, provOpts);
        const entry = {
          itemKey: fact.itemKey,
          kind: 'fact',
          title,
          note: notes.join(' · '),
          superseded: Boolean(fact.supersededBy),
          contradicts: Boolean(fact.contradicts?.length),
          parts: [],
          provenance,
        };
        entries.push(entry);
        register(fact.itemKey, { title, sliceLabel: sliceName, provenance });
      }

      // 2. Snapshots & parts (clean composition without nested boxes)
      for (const snap of col.snapshots) {
        const cleanSnapTitle = stripSliceTail(snap.label);
        const heading = cleanSnapTitle && cleanSnapTitle !== subjLabel && !looksLikeInternalKey(cleanSnapTitle)
          ? cleanSnapTitle
          : T.partsHeading;
        const timeNote = snap.plannedTime || snap.pastTime || '';
        const superseded = snap.status === 'superseded' || snap.status === 'cancelled';
        const partsList = [...snap.parts.physical, ...snap.parts.virtual].map((part) => {
          const partLabel = sanitizeHumanLabel(part.label);
          const partProv = buildHumanProvenance(part.evidence, provOpts);
          register(part.itemKey, { title: partLabel, sliceLabel: sliceName, provenance: partProv });
          return {
            itemKey: part.itemKey,
            label: partLabel,
            layer: part.layer,
            provenance: partProv,
          };
        });
        const snapProv = buildHumanProvenance(snap.evidence, provOpts);
        const entry = {
          itemKey: snap.itemKey,
          kind: 'snapshot',
          title: heading,
          note: [timeNote, superseded ? T.supersededMark : ''].filter(Boolean).join(' · '),
          superseded,
          contradicts: false,
          parts: partsList,
          provenance: snapProv,
        };
        entries.push(entry);
        register(snap.itemKey, { title: heading === T.partsHeading ? `${subjLabel} · ${sliceName}` : heading, sliceLabel: sliceName, provenance: snapProv });
      }

      // 3. World parts for subjects without snapshots (attached to present)
      if (slice === 'present' && subj.snapshots.length === 0 && (subj.parts.physical.length || subj.parts.virtual.length)) {
        const partsList = [...subj.parts.physical, ...subj.parts.virtual].map((part) => {
          const partLabel = sanitizeHumanLabel(part.label);
          const partProv = buildHumanProvenance(part.evidence, provOpts);
          register(part.itemKey, { title: partLabel, sliceLabel: sliceName, provenance: partProv });
          return {
            itemKey: part.itemKey,
            label: partLabel,
            layer: part.layer,
            provenance: partProv,
          };
        });
        entries.push({
          itemKey: subj.itemKey,
          kind: 'parts',
          title: T.partsHeading,
          note: '',
          superseded: false,
          contradicts: false,
          parts: partsList,
          provenance: subjProv,
        });
      }

      // 4. Thoughts / plans in this slice
      for (const thought of col.thoughts) {
        const title = sanitizeHumanLabel(thought.statement || thought.topic);
        const notes = [];
        if (thought.kindLabel && !looksLikeInternalKey(thought.kindLabel)) notes.push(thought.kindLabel);
        if (thought.supersededBy) notes.push(T.supersededMark);
        const provenance = buildHumanProvenance(thought.evidence, provOpts);
        entries.push({
          itemKey: thought.itemKey,
          kind: 'thought',
          title,
          note: notes.join(' · '),
          superseded: Boolean(thought.supersededBy),
          contradicts: false,
          parts: [],
          provenance,
        });
        register(thought.itemKey, { title, sliceLabel: sliceName, provenance });
      }

      return {
        slice,
        label: sliceName,
        isCurrent: slice === 'present',
        isPast: slice === 'past',
        entries,
      };
    });

    const extras = [];
    for (const thought of subj.timeColumns.possible.thoughts) {
      const title = sanitizeHumanLabel(thought.statement || thought.topic);
      const provenance = buildHumanProvenance(thought.evidence, provOpts);
      extras.push({
        itemKey: thought.itemKey,
        kind: 'thought',
        title,
        note: thought.kindLabel || T.slices.possible,
        superseded: Boolean(thought.supersededBy),
        provenance,
      });
      register(thought.itemKey, { title, sliceLabel: T.slices.possible, provenance });
    }
    for (const st of subj.sourceStatements) {
      const title = sanitizeHumanLabel(st.statement);
      const who = sanitizeHumanLabel(st.source, '');
      const note = who ? T.quotedBy(who) : '';
      const provenance = buildHumanProvenance(st.evidence, provOpts);
      extras.push({
        itemKey: st.itemKey,
        kind: 'source_statement',
        title,
        note,
        superseded: false,
        provenance,
      });
      register(st.itemKey, { title, sliceLabel: note, provenance });
    }

    focusedTopic = {
      id: subj.id,
      itemKey: subj.itemKey,
      label: subjLabel,
      slices,
      extras,
      isEmpty: slices.every((s) => s.entries.length === 0) && extras.length === 0,
    };
  }

  const candidateKey = focusedHit.itemKey || selectedKey || null;
  const resolvedSelectedKey = candidateKey && itemsByKey.has(candidateKey) ? candidateKey : null;
  const layout = (Number.isFinite(layoutWidth) && layoutWidth > 0 && layoutWidth <= ONTOLOGY_HUMAN_NARROW_MAX_WIDTH)
    ? 'vertical'
    : 'horizontal';

  return {
    layout,
    topics,
    focusedTopic,
    selectedKey: resolvedSelectedKey,
    selectedProvenance: resolvedSelectedKey ? itemsByKey.get(resolvedSelectedKey) : null,
    itemsByKey,
    isEmpty: !focusedTopic,
  };
}
// EGDESK_ONTOLOGY_HUMAN_MAP-END
