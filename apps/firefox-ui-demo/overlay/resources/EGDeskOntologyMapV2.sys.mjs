// Flag EGDESK_ONTOLOGY_MAP_V2 (default off): pure view-model builder and copy table for the Ontology world debug view.
// No DOM, no timers, no network, no mutation of the input graph. Every person-facing string lives in ONTOLOGY_MAP_V2_TEXT.

import { COMMON_STATUS_COPY } from './EGDeskChatState.sys.mjs';
import { redactLocalPathsInSnippet, redactSensitiveText, sanitizeChatDropUrl } from './EGDeskTextSanitizer.sys.mjs';

// Shared copy used by EGDeskOntologyMapV2 (mapV2, human map, world loop) and EGDeskSurfaceOntology (window log).
export const ONTOLOGY_SHARED_COPY = Object.freeze({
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
    conflict_resolve: '충돌 해결',
    lint_repair: '구조 정리',
    person_record: '직접 기록',
    person_edit: '직접 수정',
    expire_overdue: '기한 지남 정리',
    memory_shelve: '자동 치움',
    memory_restore: '되살림',
    memory_disagreement: '서로 다른 내용 표시',
  }),
  reverted: '되돌림',
  revert: '되돌리기',
  reverting: '되돌리는 중…',
  scopeCommon: '공통',
  scopeAgent: (label) => `${label} 전용`,
  unknownAgent: '이름 없는 Agent',
  plannedTime: (val) => `계획 시점: ${val}`,
  relTime: Object.freeze({
    justNow: '방금',
    minutesAgo: (n) => `${n}분 전`,
    hoursAgo: (n) => `${n}시간 전`,
    daysAgo: (n) => `${n}일 전`,
  }),
  countLabel: (count) => `${count}건`,
});

export const ONTOLOGY_VPC_PROVENANCE_COPY = Object.freeze({
  ownerHostId: 'pc:owner',
  purgedNotice: '출처 가상 PC 기록이 정리됨',
  isolationNotice: '논리적 격리(앱 계층) · OS 커널 샌드박스 아님',
  candidateBadge: '검토 후보',
  sourceChip: (originHost, resourceHost) => `출처 ${originHost} · 리소스 ${resourceHost}`,
  sourceTitleWithLabel: (label, originHost) => `${label} (${originHost})`,
});

export const ONTOLOGY_MAP_V2_TEXT = Object.freeze({
  title: '기억 지도 진단 보기',
  roomFilterLabel: '방 필터',
  allRooms: '전체 방',
  allSubjects: '전체 주체',
  refresh: '새로고침',
  refreshing: COMMON_STATUS_COPY.loading,
  fitView: '화면 맞춤',
  resetView: '보기 초기화',
  conflictCount: (n) => `충돌 ${n}`,
  expand: '펼치기',
  collapse: '접기',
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
    lint: '구조 점검',
  }),
  lintKinds: Object.freeze({
    missing_ref: '없는 참조',
    orphan: '이어지지 않음',
    shared_name: '이름 겹침',
    self_relation: '자기 연결',
    duplicate_relation: '중복 연결',
    parent_cycle: '순환',
  }),
  lintRepair: '자동 정리',
  lintRepairing: '정리 중…',
  lintRepaired: (n) => `${n}건 정리했습니다.`,
  lintClean: '구조 이상 없음',
  lintRepairFailed: '구조를 정리하지 못했습니다. 다시 시도하세요.',
  searchPlaceholder: '주제 · 사실 · 인용 검색',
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
    ...ONTOLOGY_SHARED_COPY.logKinds,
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
    reverted: ONTOLOGY_SHARED_COPY.reverted,
    revert: ONTOLOGY_SHARED_COPY.revert,
    reverting: ONTOLOGY_SHARED_COPY.reverting,
    noQuotes: '인용 구절 없음',
    noLogs: '연결된 변경 로그 없음',
    openSource: '기록한 답으로 이동',
    emptySection: '항목 없음',
    emptyColumn: '기록 없음',
    clearSelection: '선택 해제',
    emptySearch: (q) => `'${q}'에 해당하는 주체가 없습니다.`,
    clearSearch: '검색 초기화',
    scopeCommon: ONTOLOGY_SHARED_COPY.scopeCommon,
    scopeAgent: ONTOLOGY_SHARED_COPY.scopeAgent,
    unknownAgent: ONTOLOGY_SHARED_COPY.unknownAgent,
    unnamed: '이름 없는 항목',
    timeTag: (val) => `시점: ${val}`,
    plannedTime: ONTOLOGY_SHARED_COPY.plannedTime,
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

const RETRACTED_STATUSES = new Set(['cancelled', 'canceled', 'retracted']);
const DEFERRED_STATUSES = new Set(['deferred', 'on_hold', 'paused', 'hold']);

const str = (v) => typeof v === 'string' ? v.trim() : '';
const ONTOLOGY_UNSAFE_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const ONTOLOGY_LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const ONTOLOGY_SECRET_QUICK_RE = /(?:PRIVATE KEY|Bearer|Basic|eyJ|sk-|sk_|pk_|rk_|gh[pousr]_|github_pat_|xox[abprs]-|AKIA|ASIA|AIza|ya29\.|1\/\/0|:\/\/[^\s@]*:[^\s@]*@|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]|비밀번호|패스워드|암호|시크릿|토큰|키|[\u1100-\u11ff])/i;
const ONTOLOGY_SECRET_PEM_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g;
const ONTOLOGY_SECRET_URL_CREDS_RE = /\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/"'<>?#]+:[^\s/"'<>?#]*@/gi;
const ONTOLOGY_SECRET_BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const ONTOLOGY_SECRET_JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const ONTOLOGY_SECRET_TOKEN_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|ya29\.[A-Za-z0-9._-]{20,}|1\/\/0[A-Za-z0-9._-]{20,})\b/gi;
const ONTOLOGY_SECRET_KV_RE = /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/gi;
const ONTOLOGY_SECRET_KO_KV_RE = /(?<![0-9.,kKmM만천백억\p{L}])(비밀번호|패스워드|암호|인증\s*토큰|액세스\s*토큰|리프레시\s*토큰|API\s*키|시크릿\s*키|비밀\s*키)\s*([:=])\s*(?:"[^"\n]+"|'[^'\n]+'|[^\s,;]+)/giu;

const isValidOntologyDateMs = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8.64e15;

function sliceOntologyUtf16Safe(s, max) {
  if (typeof s !== 'string' || !s || !(max > 0)) return '';
  if (s.length <= max) return s;
  let cut = max;
  const last = s.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return s.slice(0, cut);
}

function redactOntologySecrets(value, placeholder = '[REDACTED]') {
  if (typeof value !== 'string' || !value || !ONTOLOGY_SECRET_QUICK_RE.test(value)) {
    return typeof value === 'string' ? value : '';
  }
  let out = value
    .replace(ONTOLOGY_SECRET_PEM_RE, placeholder)
    .replace(ONTOLOGY_SECRET_URL_CREDS_RE, `$1${placeholder}@`)
    .replace(ONTOLOGY_SECRET_BEARER_RE, `$1 ${placeholder}`)
    .replace(ONTOLOGY_SECRET_JWT_RE, placeholder)
    .replace(ONTOLOGY_SECRET_TOKEN_RE, placeholder)
    .replace(ONTOLOGY_SECRET_KV_RE, `$1$2${placeholder}`);
  if (/[\u1100-\u11ff]/.test(out)) {
    const nfc = out.normalize('NFC');
    const replaced = nfc.replace(ONTOLOGY_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
    if (replaced !== nfc) out = replaced;
  } else {
    out = out.replace(ONTOLOGY_SECRET_KO_KV_RE, `$1$2 ${placeholder}`);
  }
  return out;
}

function safeOntologyProp(obj, key, fallback = undefined) {
  if (!obj || typeof obj !== 'object') return fallback;
  try {
    return obj[key];
  } catch {
    return fallback;
  }
}

function safeCloneOntologyGraph(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (depth > 10 || seen.has(value)) return Array.isArray(value) ? [] : {};
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const arr = [];
      for (let i = 0; i < value.length; i += 1) {
        let elem;
        try { elem = value[i]; } catch { continue; }
        arr.push(safeCloneOntologyGraph(elem, depth + 1, seen));
      }
      return arr;
    }
    const out = {};
    let keys;
    try { keys = Object.keys(value); } catch { return out; }
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      let prop;
      try { prop = value[k]; } catch { continue; }
      const cloned = safeCloneOntologyGraph(prop, depth + 1, seen);
      if (k === '__proto__') {
        Object.defineProperty(out, k, { value: cloned, enumerable: true, writable: true, configurable: true });
      } else {
        out[k] = cloned;
      }
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

const normTopic = (v) => str(v).normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const normSubjectCompact = (v) => str(v).normalize('NFKC').toLowerCase().replace(/[\s_·•/\p{Pd}]+/gu, '');
const normSearch = (v) => str(v).normalize('NFKC').toLowerCase();
const searchTokens = (query) => normSearch(query).split(/\s+/).filter(Boolean);
const searchKeys = (query) => searchTokens(query).map((token) => ({
  token, key: token.replace(/[\s_·•/\p{Pd}]+/gu, ''),
}));
const matchesTokens = (tokens, fields) => {
  if (!tokens.length) return true;
  const hay = fields.map(str).join('\n').normalize('NFKC').toLowerCase();
  let compact, key;
  for (const t of tokens) {
    if (hay.includes(t.token)) continue;
    // For a multi-character key, removing separators includes every
    // whitespace-only match. Short keys still require the literal marks.
    if (t.key.length >= 2) {
      // Removing separators cannot change the order of the remaining
      // characters. Reject misses before copying the whole normalized text.
      if (key === undefined && t.key.length >= 3) {
        let cursor = 0;
        for (let i = 0; i < t.key.length; i++) {
          const at = hay.indexOf(t.key[i], cursor);
          if (at < 0) return false;
          cursor = at + 1;
        }
      }
      key ??= hay.replace(/[\s_·•/\p{Pd}]+/gu, '');
      if (!key.includes(t.key)) return false;
    } else {
      if (t.token.length < 2) return false;
      compact ??= hay.replace(/\s+/g, '');
      if (!compact.includes(t.token)) return false;
    }
  }
  return true;
};
export function splitTextBySearchQuery(text, query) {
  let raw = '';
  if (text != null) {
    try {
      raw = String(text);
    } catch {
      return [];
    }
  }
  if (!raw) return [];
  const tokens = searchTokens(query);
  if (!tokens.length) return [{ text: raw, match: false }];

  const normChars = [];
  const compactChars = [];
  const keyChars = [];
  const isHangulL = (cp) => cp >= 0x1100 && cp <= 0x1112;
  const isHangulV = (cp) => cp >= 0x1161 && cp <= 0x1175;
  const isHangulT = (cp) => cp >= 0x11a8 && cp <= 0x11c2;
  const isHangulLV = (cp) => cp >= 0xac00 && cp <= 0xd7a3 && (cp - 0xac00) % 28 === 0;
  const COMBINING_MARK_RE = /\p{M}/u;
  for (let i = 0; i < raw.length;) {
    const start = i;
    const cp = raw.codePointAt(i);
    let end = i + (cp > 0xffff ? 2 : 1);
    if (isHangulL(cp) && end < raw.length) {
      const cpV = raw.codePointAt(end);
      if (isHangulV(cpV)) {
        end += cpV > 0xffff ? 2 : 1;
        if (end < raw.length) {
          const cpT = raw.codePointAt(end);
          if (isHangulT(cpT)) end += cpT > 0xffff ? 2 : 1;
        }
      }
    } else if (isHangulLV(cp) && end < raw.length) {
      const cpT = raw.codePointAt(end);
      if (isHangulT(cpT)) end += cpT > 0xffff ? 2 : 1;
    }
    while (end < raw.length) {
      const nextCp = raw.codePointAt(end);
      const nextLen = nextCp > 0xffff ? 2 : 1;
      if (!COMBINING_MARK_RE.test(raw.slice(end, end + nextLen))) break;
      end += nextLen;
    }
    const normCh = raw.slice(start, end).normalize('NFKC').toLowerCase();
    for (let j = 0; j < normCh.length; j += 1) {
      const c = normCh[j];
      const slot = { ch: c, start, end };
      normChars.push(slot);
      if (!/\s/.test(c)) compactChars.push(slot);
      if (!/[\s_·•/\p{Pd}]/u.test(c)) keyChars.push(slot);
    }
    i = end;
  }

  let normStr = '';
  for (let i = 0; i < normChars.length; i += 1) normStr += normChars[i].ch;
  let compactStr = '';
  for (let i = 0; i < compactChars.length; i += 1) compactStr += compactChars[i].ch;
  let keyStr = '';
  for (let i = 0; i < keyChars.length; i += 1) keyStr += keyChars[i].ch;

  const ranges = [];
  const addMatches = (haystack, mapArr, needle) => {
    if (!needle || !haystack) return false;
    let found = false;
    let pos = 0;
    while (pos <= haystack.length - needle.length) {
      const idx = haystack.indexOf(needle, pos);
      if (idx < 0) break;
      const start = mapArr[idx].start;
      const end = mapArr[idx + needle.length - 1].end;
      if (end > start) {
        ranges.push([start, end]);
        found = true;
      }
      pos = idx + needle.length;
    }
    return found;
  };

  for (const tok of tokens) {
    const directHit = addMatches(normStr, normChars, tok);
    if (!directHit && tok.length >= 2) {
      const compactHit = addMatches(compactStr, compactChars, tok);
      if (!compactHit) {
        const tokKey = tok.replace(/[\s_·•/\p{Pd}]+/gu, '');
        if (tokKey.length >= 2) addMatches(keyStr, keyChars, tokKey);
      }
    }
  }

  if (!ranges.length) return [{ text: raw, match: false }];

  ranges.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));
  const merged = [ranges[0]];
  for (let i = 1; i < ranges.length; i += 1) {
    const prev = merged[merged.length - 1];
    const cur = ranges[i];
    if (cur[0] <= prev[1]) {
      if (cur[1] > prev[1]) prev[1] = cur[1];
    } else {
      merged.push(cur);
    }
  }

  const segments = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: raw.slice(cursor, start), match: false });
    if (end > start) segments.push({ text: raw.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < raw.length) segments.push({ text: raw.slice(cursor), match: false });
  return segments;
}
const NON_MUTATING_AUDIT_KINDS = new Set([
  'dream_gate',
  'dream_empty',
  'dream_rejected',
  'dream_failed',
  'dream_timeout',
]);
// Flag EGDESK_MEMORY_UPKEEP: what was put right in the background has its own newest slot, the same three as in helper/egdesk-ontology-window-log.mjs, so it never stands before the person's own undo.
export const UPKEEP_LOG_KINDS = Object.freeze(new Set(['expire_overdue', 'memory_shelve', 'memory_restore', 'memory_disagreement']));
export function ontologyLogSlotOf(row) {
  if (row?.kind === 'place_topics' || row?.kind === 'place_sync') return 'place';
  return UPKEEP_LOG_KINDS.has(row?.kind) || (row?.provenance?.source === 'memory-upkeep' && row.provenance.auto === true) ? 'upkeep' : 'own';
}
// Put away by the upkeep, by its own mark: a status another writer used is never mistaken for it. No answer uses such a memory; it can be brought back.
const putAwayOf = (node) => (node?.status === 'expired' && typeof node.expiredAt === 'string' ? 'expired'
  : node?.status === 'shelved' && typeof node.shelvedAt === 'string' ? 'shelved' : null);
const isReversibleRawLog = (raw) => Boolean(
  raw
  && typeof raw === 'object'
  && !raw.revertedAt
  && raw.kind !== 'forbid'
  && !NON_MUTATING_AUDIT_KINDS.has(raw.kind)
  && raw.redacted !== true
  && !(Array.isArray(raw.removed) && raw.removed.some((row) => !row?.record)),
);
const GENERIC_ROOM_NAMES = new Set(['Codex', 'Claude']);
const own = (obj, key) => (obj && typeof key === 'string' && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
const sliceLabel = (v) => own(ONTOLOGY_MAP_V2_TEXT.timeSlices, v) || ONTOLOGY_MAP_V2_TEXT.timeSlices.unknown;
const layerOf = (layer, type) => {
  if (layer === 'physical' || layer === 'virtual') return layer;
  if (type === 'hardware_resource' || type === 'DocumentCarrier') return 'physical';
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

const PLAN_CHANGE_LOG_KINDS = new Set(['change', 'dream_plan_progress']);
const MAX_SNAPSHOT_PLAN_TEXT = 240;

function extractBodyLines(text) {
  if (typeof text !== 'string' || !text.trim()) return [];
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,6}\s+/.test(line));
}

function stripUnchangedPrefix(line, beforeLines) {
  for (const prev of beforeLines) {
    if (prev && line.startsWith(prev) && line.length > prev.length) {
      const tail = line.slice(prev.length).trim();
      if (tail) return tail;
    }
  }
  return line;
}

function buildPlanChangeIndex(rawLog) {
  const index = new Map();
  for (const entry of Array.isArray(rawLog) ? rawLog : []) {
    if (!entry || entry.revertedAt || !PLAN_CHANGE_LOG_KINDS.has(entry.kind)) continue;
    for (const c of Array.isArray(entry.changes) ? entry.changes : []) {
      if (c?.collection !== 'nodes' || !c.key || typeof c.after?.body !== 'string') continue;
      if (!index.has(c.key)) {
        index.set(c.key, { firstBeforeBody: typeof c.before?.body === 'string' ? c.before.body : null });
      }
    }
  }
  return index;
}

function extractActiveSnapshotPlanText(snap, snapNode, rawLogOrIndex) {
  if (!snap || snap.status !== 'planned' || typeof snapNode?.body !== 'string' || !snapNode.body.trim()) return null;
  let firstBeforeBody = null;
  let hasActiveChange = false;
  if (rawLogOrIndex && typeof rawLogOrIndex.get === 'function') {
    const hit = rawLogOrIndex.get(snap.id);
    if (hit) {
      hasActiveChange = true;
      firstBeforeBody = hit.firstBeforeBody;
    }
  } else {
    for (const entry of Array.isArray(rawLogOrIndex) ? rawLogOrIndex : []) {
      if (!entry || entry.revertedAt || !PLAN_CHANGE_LOG_KINDS.has(entry.kind)) continue;
      const bodyChange = (Array.isArray(entry.changes) ? entry.changes : []).find(
        (c) => c?.collection === 'nodes' && c.key === snap.id && typeof c.after?.body === 'string',
      );
      if (!bodyChange) continue;
      if (!hasActiveChange && typeof bodyChange.before?.body === 'string') firstBeforeBody = bodyChange.before.body;
      hasActiveChange = true;
    }
  }
  if (!hasActiveChange) return null;
  const currentLines = extractBodyLines(snapNode.body);
  if (!currentLines.length) return null;
  const beforeLines = extractBodyLines(firstBeforeBody);
  const beforeSet = new Set(beforeLines);
  const diffLines = currentLines
    .filter((line) => !beforeSet.has(line))
    .map((line) => stripUnchangedPrefix(line, beforeLines));
  const chosen = diffLines.length ? diffLines : currentLines;
  const joined = chosen.join(' ').replace(/\s+/g, ' ').trim();
  if (!joined) return null;
  return joined.length > MAX_SNAPSHOT_PLAN_TEXT ? `${joined.slice(0, MAX_SNAPSHOT_PLAN_TEXT - 1)}\u2026` : joined;
}

function entryConversationId(entry) {
  const p = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
  if (!p) return null;
  return str(p.conversationId) || str(p.turn?.conversationId) || null;
}

/** { talks } with the conversations these memories were recorded in, each once. Nothing when there is none. */
function toldIn(...lists) {
  const talks = [...new Set(lists.flatMap(list => list || []).filter(Boolean))];
  return talks.length ? { talks } : {};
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

const VPC_ORIGIN_HOST_RE = /^vpc:[a-z0-9][a-z0-9._-]{0,63}$/i;
const VPC_HOST_ID_RE = /^(?:pc|vpc):[a-z0-9][a-z0-9._-]{0,63}$/i;
const VPC_RAW_PATH_RE = /(?:file:\/\/\/|[A-Za-z]:\\|\\\\[^\s\\]+\\|(?:^|[\s"'(=])(?:~\/[^\s/]+|\/(?:[^\s/]+\/){1,}[^\s/]+))/;
const VPC_EM_DASH_RE = new RegExp(String.fromCharCode(0x2014), 'g');
const VPC_UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isVpcOriginHost(value) {
  const s = str(value);
  return Boolean(s && !s.includes('..') && VPC_ORIGIN_HOST_RE.test(s));
}

function sanitizeVpcHostId(value) {
  const s = str(value);
  if (!s || s.includes('..') || !VPC_HOST_ID_RE.test(s)) return null;
  return s;
}

function sanitizeVpcIdToken(value, maxLen = 128) {
  if (typeof value !== 'string' || !value) return null;
  const s = str(value).replace(ONTOLOGY_UNSAFE_CTRL_RE, '').replace(ONTOLOGY_LONE_SURROGATE_RE, '').trim();
  if (!s || s.length > maxLen) return null;
  if (VPC_RAW_PATH_RE.test(s) || /[\\/]/.test(s) || s.includes('..')) return null;
  return s;
}

function sanitizeVpcText(value, maxLen = 160) {
  const raw = str(value);
  if (!raw || VPC_RAW_PATH_RE.test(raw)) return null;
  const clean = redactOntologySecrets(raw)
    .replace(ONTOLOGY_UNSAFE_CTRL_RE, ' ')
    .replace(ONTOLOGY_LONE_SURROGATE_RE, '')
    .replace(VPC_EM_DASH_RE, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || VPC_RAW_PATH_RE.test(clean)) return null;
  return clean.length > maxLen ? `${sliceOntologyUtf16Safe(clean, Math.max(1, maxLen - 1))}…` : clean;
}

function sanitizeVpcTranscriptRef(raw) {
  if (typeof raw === 'string') {
    const threadId = sanitizeVpcIdToken(raw, 128);
    if (!threadId) return null;
    return { threadId, seq: null };
  }
  if (!raw || typeof raw !== 'object') return null;
  const threadId = sanitizeVpcIdToken(raw.threadId ?? raw.clientThreadId, 128);
  const seq = Number.isInteger(raw.seq) && raw.seq >= 0 ? raw.seq : null;
  if (!threadId && seq === null) return null;
  return { threadId: threadId || null, seq };
}

function extractVpcViewMeta(provenance) {
  const vp = provenance?.vpcProvenance;
  if (!vp || typeof vp !== 'object') return {};
  return {
    ...(typeof vp.candidateOnly === 'boolean' ? { candidateOnly: vp.candidateOnly } : {}),
    ...(vp.recordKind ? { recordKind: vp.recordKind } : {}),
  };
}

function lookupVpcSource(vpcSources, originHost) {
  if (!vpcSources || typeof vpcSources !== 'object' || !originHost || VPC_UNSAFE_KEYS.has(originHost)) return null;
  const direct = own(vpcSources, originHost);
  if (direct && typeof direct === 'object') return direct;
  const lower = originHost.toLowerCase();
  if (lower !== originHost && !VPC_UNSAFE_KEYS.has(lower)) {
    const folded = own(vpcSources, lower);
    if (folded && typeof folded === 'object') return folded;
  }
  return null;
}

function formatVpcSourceTitle(vpcProv) {
  if (!vpcProv || typeof vpcProv !== 'object') return '';
  if (vpcProv.status === 'purged') return ONTOLOGY_VPC_PROVENANCE_COPY.purgedNotice;
  if (vpcProv.label && vpcProv.label !== vpcProv.originHost) {
    return ONTOLOGY_VPC_PROVENANCE_COPY.sourceTitleWithLabel(vpcProv.label, vpcProv.originHost);
  }
  return vpcProv.originHost;
}

function extractRawVpcFields(source) {
  if (!source || typeof source !== 'object') return null;
  const p = source.provenance && typeof source.provenance === 'object' ? source.provenance : source;
  const originHost = sanitizeVpcHostId(p.originHost ?? source.originHost);
  if (!isVpcOriginHost(originHost)) return null;
  const resourceHost = sanitizeVpcHostId(p.resourceHost ?? source.resourceHost);
  const transcriptRef = sanitizeVpcTranscriptRef(p.transcriptRef ?? source.transcriptRef);
  const recordKind = sanitizeVpcIdToken(p.recordKind ?? source.recordKind, 64);
  const rawCandidate = p.candidateOnly !== undefined ? p.candidateOnly : source.candidateOnly;
  const candidateOnly = typeof rawCandidate === 'boolean' ? rawCandidate : null;
  const isolationNotice = sanitizeVpcText(p.isolationNotice ?? source.isolationNotice, 160);
  const leaseId = sanitizeVpcIdToken(p.leaseId ?? source.leaseId, 128);
  const rawRev = p.leaseRevision !== undefined ? p.leaseRevision : source.leaseRevision;
  const leaseRevision = Number.isInteger(rawRev) && rawRev >= 0 ? rawRev : null;
  const sourceStatus = str(p.sourceStatus ?? source.sourceStatus).toLowerCase() || null;
  return {
    originHost,
    resourceHost,
    transcriptRef,
    recordKind,
    candidateOnly,
    isolationNotice,
    leaseId,
    leaseRevision,
    sourceStatus,
  };
}

function resolveVpcProvenanceDescriptor(evidence, { vpcSources = null, rawLogs = [] } = {}) {
  const ev = evidence && typeof evidence === 'object' ? evidence : null;
  let matched = null;

  if (ev && Array.isArray(ev.logEntries) && ev.logEntries.length > 0) {
    for (const entry of ev.logEntries) {
      if (!entry || entry.reverted || entry.revertedAt) continue;
      const fields = extractRawVpcFields(entry);
      if (fields) { matched = fields; break; }
    }
    if (!matched) return null;
  } else {
    if (ev) matched = extractRawVpcFields(ev);
    if (!matched && Array.isArray(rawLogs) && rawLogs.length > 0) {
      for (let i = rawLogs.length - 1; i >= 0; i -= 1) {
        const entry = rawLogs[i];
        if (!entry || entry.reverted || entry.revertedAt) continue;
        const fields = extractRawVpcFields(entry);
        if (fields) { matched = fields; break; }
      }
    }
    if (!matched) return null;
  }

  const originHost = matched.originHost;
  const sourceMeta = lookupVpcSource(vpcSources, originHost);
  const resourceHost = matched.resourceHost
    || sanitizeVpcHostId(sourceMeta?.resourceHost)
    || ONTOLOGY_VPC_PROVENANCE_COPY.ownerHostId;
  const rawSourceStatus = str(sourceMeta?.status).toLowerCase();
  const rawEvStatus = matched.sourceStatus || str(ev?.sourceStatus).toLowerCase();
  let status;
  if (rawSourceStatus === 'purged' || sourceMeta?.purgedAt != null || rawEvStatus === 'purged') {
    status = 'purged';
  } else if (rawSourceStatus === 'archived' || sourceMeta?.archivedAt != null || rawEvStatus === 'archived') {
    status = 'archived';
  } else if (rawSourceStatus === 'active' || rawSourceStatus === 'unknown') {
    status = rawSourceStatus;
  } else {
    status = 'active';
  }

  const label = sanitizeVpcText(sourceMeta?.label, 64) || null;
  const notice = status === 'purged'
    ? ONTOLOGY_VPC_PROVENANCE_COPY.purgedNotice
    : ONTOLOGY_VPC_PROVENANCE_COPY.sourceChip(originHost, resourceHost);
  const canJumpToTranscript = status === 'active' || status === 'archived';
  const isolationNotice = matched.isolationNotice || ONTOLOGY_VPC_PROVENANCE_COPY.isolationNotice;

  return {
    originHost,
    resourceHost,
    status,
    label,
    notice,
    canJumpToTranscript,
    transcriptRef: matched.transcriptRef || null,
    isolationNotice,
    ...(matched.recordKind ? { recordKind: matched.recordKind } : {}),
    ...(matched.candidateOnly !== null ? { candidateOnly: matched.candidateOnly } : {}),
    ...(matched.leaseId ? { leaseId: matched.leaseId } : {}),
    ...(matched.leaseRevision !== null ? { leaseRevision: matched.leaseRevision } : {}),
    ...(typeof sourceMeta?.purgedAt === 'number' && Number.isFinite(sourceMeta.purgedAt) ? { purgedAt: sourceMeta.purgedAt } : {}),
    ...(typeof sourceMeta?.archivedAt === 'number' && Number.isFinite(sourceMeta.archivedAt) ? { archivedAt: sourceMeta.archivedAt } : {}),
  };
}

function summarizeLogEntry(entry, index) {
  const spans = extractEvidenceSpans(entry);
  const turnIds = extractTurnIds(entry, spans);
  const conversationId = entryConversationId(entry);
  const answerId = entryAnswerId(entry);
  const p = entry?.provenance && typeof entry.provenance === 'object' ? entry.provenance : {};
  const kind = str(entry?.kind) || 'unknown';
  const originHost = sanitizeVpcHostId(p.originHost);
  const resourceHost = sanitizeVpcHostId(p.resourceHost);
  const transcriptRef = sanitizeVpcTranscriptRef(p.transcriptRef);
  const recordKind = sanitizeVpcIdToken(p.recordKind, 64);
  const candidateOnly = typeof p.candidateOnly === 'boolean' ? p.candidateOnly : null;
  const isolationNotice = sanitizeVpcText(p.isolationNotice, 160);
  const leaseId = sanitizeVpcIdToken(p.leaseId, 128);
  const leaseRevision = Number.isInteger(p.leaseRevision) && p.leaseRevision >= 0 ? p.leaseRevision : null;
  return {
    index,
    changeId: str(entry?.changeId) || `log-${index}`,
    kind,
    kindLabel: own(ONTOLOGY_MAP_V2_TEXT.logKinds, kind) || ONTOLOGY_MAP_V2_TEXT.unknownLogKind,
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
    ...(originHost ? { originHost } : {}),
    ...(resourceHost ? { resourceHost } : {}),
    ...(transcriptRef ? { transcriptRef } : {}),
    ...(recordKind ? { recordKind } : {}),
    ...(candidateOnly !== null ? { candidateOnly } : {}),
    ...(isolationNotice ? { isolationNotice } : {}),
    ...(leaseId ? { leaseId } : {}),
    ...(leaseRevision !== null ? { leaseRevision } : {}),
    addedCount: Array.isArray(entry?.added) ? entry.added.length : 0,
    changesCount: Array.isArray(entry?.changes) ? entry.changes.length : 0,
  };
}

function mergeEvidence(logEntries, extra = {}) {
  if (!Array.isArray(logEntries) || !logEntries.length) {
    return {
      conversationIds: [], conversationId: null, roomName: null, turnIds: [],
      answerIds: [], answerId: null, quotes: [], messageSnippets: [], logEntries: [], isSeed: true,
      ...extra,
    };
  }
  const entries = logEntries.slice();
  if (entries.length > 1) entries.sort((a, b) => b.index - a.index);
  // Most observations contain no conversation or quotations. Allocate the
  // deduplication sets only for the fields we actually see in this receipt.
  let convSeen, turnSeen, ansSeen, quoteKeys, snipSeen;
  const conversationIds = [];
  const turnIds = [];
  const answerIds = [];
  const quotes = [];
  const messageSnippets = [];
  let roomName = null;
  let vpcOriginHost = null;
  let vpcResourceHost = null;
  let vpcTranscriptRef = null;
  let vpcRecordKind = null;
  let vpcCandidateOnly = null;
  let vpcIsolationNotice = null;
  let vpcLeaseId = null;
  let vpcLeaseRevision = null;
  for (const entry of entries) {
    if (entry.conversationId && !(convSeen ??= new Set()).has(entry.conversationId)) { convSeen.add(entry.conversationId); conversationIds.push(entry.conversationId); }
    if (!roomName && entry.roomName) roomName = entry.roomName;
    if (!entry.reverted && !entry.revertedAt) {
      if (!vpcOriginHost && entry.originHost) vpcOriginHost = entry.originHost;
      if (!vpcOriginHost || !entry.originHost || entry.originHost === vpcOriginHost) {
        if (!vpcResourceHost && entry.resourceHost) vpcResourceHost = entry.resourceHost;
        if (!vpcTranscriptRef && entry.transcriptRef) vpcTranscriptRef = entry.transcriptRef;
        if (!vpcRecordKind && entry.recordKind) vpcRecordKind = entry.recordKind;
        if (vpcCandidateOnly === null && typeof entry.candidateOnly === 'boolean') vpcCandidateOnly = entry.candidateOnly;
        if (!vpcIsolationNotice && entry.isolationNotice) vpcIsolationNotice = entry.isolationNotice;
        if (!vpcLeaseId && entry.leaseId) vpcLeaseId = entry.leaseId;
        if (vpcLeaseRevision === null && Number.isInteger(entry.leaseRevision)) vpcLeaseRevision = entry.leaseRevision;
      }
    }
    for (const tid of entry.turnIds) if (!(turnSeen ??= new Set()).has(tid)) { turnSeen.add(tid); turnIds.push(tid); }
    if (entry.answerId && !(ansSeen ??= new Set()).has(entry.answerId)) { ansSeen.add(entry.answerId); answerIds.push(entry.answerId); }
    if (entry.messageSnippet && !(snipSeen ??= new Set()).has(entry.messageSnippet)) { snipSeen.add(entry.messageSnippet); messageSnippets.push(entry.messageSnippet); }
    for (const span of entry.evidence) {
      quoteKeys ??= new Set();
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
    ...(vpcOriginHost ? { originHost: vpcOriginHost } : {}),
    ...(vpcResourceHost ? { resourceHost: vpcResourceHost } : {}),
    ...(vpcTranscriptRef ? { transcriptRef: vpcTranscriptRef } : {}),
    ...(vpcRecordKind ? { recordKind: vpcRecordKind } : {}),
    ...(vpcCandidateOnly !== null ? { candidateOnly: vpcCandidateOnly } : {}),
    ...(vpcIsolationNotice ? { isolationNotice: vpcIsolationNotice } : {}),
    ...(vpcLeaseId ? { leaseId: vpcLeaseId } : {}),
    ...(vpcLeaseRevision !== null ? { leaseRevision: vpcLeaseRevision } : {}),
    ...extra,
  };
}

function scopeTag(scope) {
  if (!scope || typeof scope !== 'object') return ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeCommon;
  const label = str(scope.agentLabel) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unknownAgent;
  return ONTOLOGY_MAP_V2_TEXT.evidenceFields.scopeAgent(label);
}

const MAP_LIST_SEEN = new WeakMap();
function pushMapList(map, key, value) {
  if (!key) return;
  let arr = map.get(key);
  if (!arr) {
    arr = [value];
    map.set(key, arr);
    return;
  }
  if (arr.length < 12) {
    if (!arr.includes(value)) arr.push(value);
    return;
  }
  let seen = MAP_LIST_SEEN.get(arr);
  if (!seen) {
    seen = new Set(arr);
    MAP_LIST_SEEN.set(arr, seen);
  }
  if (!seen.has(value)) {
    seen.add(value);
    arr.push(value);
  }
}

// 후보 표시와 출처만 남긴다. 문장, 대화, 시각은 그 자리의 근거가 아니라서 옮기지 않는다.
function candidateOriginEvidence({ originHost, resourceHost, transcriptRef, recordKind, candidateOnly, isolationNotice }) {
  return { originHost, resourceHost, transcriptRef, recordKind, candidateOnly, isolationNotice, isSeed: false };
}

// A subject has one present. A numbered one was therefore written over the present it continues from, and took its parts along: each kept its concept,
// its parent and the rest of its address. Records made before those lines were written say it only that way. Read the same part on from one present to
// the next, and with it what the plan says about that part. A part that was left out, or that cannot be told from another, gets no line.
const WRITTEN_OVER = /@present-\d+$/;
function carryPartsOver(snapshots, snapshotsById, occurrencesBySnapshot, incomingBySnapshot) {
  const steps = new Map(); // a present written over another -> its parts, by the address each had before
  for (const snap of snapshots) {
    const prior = snapshotsById.get(snap.continuesFrom);
    if (!prior || prior === snap || prior.subjectId !== snap.subjectId || !WRITTEN_OVER.test(str(snap.snapshotId)) || !snap.rootRef || !prior.rootRef) continue;
    const before = occurrencesBySnapshot.get(prior.snapshotId) || [];
    const now = new Map((occurrencesBySnapshot.get(snap.snapshotId) || []).map((o) => [o.refId, o]));
    const told = (incomingBySnapshot.get(snap.snapshotId) || []).filter((e) => e.relation === 'continues_as');
    const toldFrom = new Map(told.map((e) => [e.sourceRef, e.targetRef]));
    const toldTo = new Set(told.map((e) => e.targetRef));
    const kept = new Map([[prior.rootRef, snap.rootRef]]);
    const left = before.filter((o) => o.refId !== prior.rootRef && o.parentRef);
    for (let grew = true; grew;) {
      grew = false;
      for (const old of left) {
        if (kept.has(old.refId) || !kept.has(old.parentRef)) continue;
        const said = toldFrom.get(old.refId);
        const ref = said || snap.rootRef + (old.refId.startsWith(prior.rootRef) ? old.refId.slice(prior.rootRef.length) : '.' + old.conceptId);
        const part = now.get(ref);
        if (!part || part.conceptId !== old.conceptId) continue;
        if (!said) {
          if (toldTo.has(ref) || part.parentRef !== kept.get(old.parentRef) || part.relation !== old.relation || part.layer !== old.layer) continue;
          toldTo.add(ref);
          pushMapList(incomingBySnapshot, snap.snapshotId, { sourceRef: old.refId, targetRef: ref, relation: 'continues_as' });
        }
        kept.set(old.refId, ref);
        grew = true;
      }
    }
    steps.set(snap.snapshotId, { from: prior.snapshotId, kept });
  }
  for (const snap of steps.size ? snapshots : []) {
    if (!steps.has(snap.continuesFrom) || steps.has(snap.snapshotId)) continue;
    const incoming = incomingBySnapshot.get(snap.snapshotId) || [];
    const parts = new Set((occurrencesBySnapshot.get(snap.continuesFrom) || []).map((o) => o.refId));
    const said = incoming.filter((e) => parts.has(e.sourceRef));
    // Where each part of the earlier presents is now, one present at a time.
    let here = new Map([...parts].map((ref) => [ref, ref]));
    const seen = new Set();
    for (let id = snap.continuesFrom; steps.has(id) && !seen.has(id); id = steps.get(id).from) {
      seen.add(id);
      const back = new Map();
      for (const [old, next] of steps.get(id).kept) if (here.has(next)) back.set(old, here.get(next));
      for (const e of incoming.slice()) {
        const sourceRef = back.get(e.sourceRef);
        if (!sourceRef || said.some((s) => s.sourceRef === sourceRef || s.targetRef === e.targetRef)) continue;
        incoming.push({ ...e, sourceRef });
      }
      here = back;
    }
  }
  return new Map([...steps.values()].flatMap(({ kept }) => [...kept]));
}

function buildSnapshotParts(snapshot, ownOccurrences, nodesById, logsByRef, factsByOccurrence, readerProofs, candidateConcepts) {
  const own = Array.isArray(ownOccurrences) ? ownOccurrences : [];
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
  const visit = (startOcc, startDepth) => {
    if (!startOcc || seen.has(startOcc.refId)) return;
    const stack = [{ occ: startOcc, depth: startDepth }];
    while (stack.length) {
      const { occ, depth } = stack.pop();
      if (!occ || seen.has(occ.refId)) continue;
      seen.add(occ.refId);
      const concept = nodesById.get(occ.conceptId) || null;
      const parent = occ.parentRef ? byRef.get(occ.parentRef) : null;
      const label = str(occ.label) || str(concept?.label) || str(occ.conceptId) || str(occ.refId) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unnamed;
      const parentLabel = parent ? (str(parent.label) || str(nodesById.get(parent.conceptId)?.label) || str(parent.conceptId)) : null;
      const layer = layerOf(occ.layer, concept?.type);
      // A statement about a concept is not evidence for every occurrence of it.
      const logs = logsByRef.get(occ.refId) || [];
      // 검토 후보가 처음 올린 개념은 그 자리를 직접 적은 기록이 없으면 여기서도 후보로 보인다.
      const candidate = logs.length ? null : candidateConcepts.get(occ.conceptId);
      const partFacts = (factsByOccurrence.get(occ.refId) || []).slice();
      ordered.push({
        itemKey: `part:${occ.refId}`,
        id: occ.refId,
        refId: occ.refId,
        conceptId: occ.conceptId,
        conceptLabel: str(concept?.label),
        ...(Array.isArray(concept?.aliases) && concept.aliases.length ? { aliases: concept.aliases } : {}),
        readerProof: readerProofs.get(occ.refId) || null,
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
        evidence: mergeEvidence(logs, {
          path: str(occ.sourcePath || snapshot.sourcePath) || null,
          ...(candidate ? candidateOriginEvidence(candidate) : {}),
        }),
      });
      const children = childrenByParent.get(occ.refId);
      if (children && children.length) {
        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          if (child && !seen.has(child.refId)) stack.push({ occ: child, depth: depth + 1 });
        }
      }
    }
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

// Search only the projected, visible records. The reader keeps the full view
// for receipts and takes its matching subjects from this same snapshot.
function searchWorldSubjects(subjects, tokens, rooms, activeRoom) {
  const roomNames = new Map();
  for (const room of rooms) {
    if (activeRoom !== 'all' && room.id !== activeRoom) continue;
    if (room.logCount && room.roomName && !looksLikeInternalKey(room.roomName)) roomNames.set(room.id, room.roomName);
  }
  const evFields = (ev) => [
    ev?.roomName,
    ev?.conversationId && roomNames.has(ev.conversationId)
      && ev.logEntries?.some(e => !e.reverted && !e.revertedAt && e.conversationId === ev.conversationId)
      ? roomNames.get(ev.conversationId) : null,
    ...(Array.isArray(ev?.quotes) ? ev.quotes.map((q) => q?.quote) : []),
    ...(Array.isArray(ev?.messageSnippets) ? ev.messageSnippets : []),
  ];
  const factMatches = (f, subjLabel = '') => matchesTokens(tokens, [f.displayFact, f.value, f.attribute, f.label, f.occurrenceLabel, f.time, subjLabel, f.id, ...evFields(f.evidence)]);
  const partNames = p => [p.label, ...(p.aliases || []), ...(p.readerProof?.name ? [p.readerProof.name, p.readerProof.concept] : [])];
  const partMatches = (p, subjLabel = '') => matchesTokens(tokens, [...partNames(p), p.conceptId, p.parentLabel, subjLabel, ...(p.facts || []).map((f) => f.displayFact || f.value), ...evFields(p.evidence)]);
  const snapMatches = (s, subjLabel = '') => matchesTokens(tokens, [s.label, s.planText, s.plannedTime, s.pastTime, subjLabel, ...(s.parts?.all || []).flatMap(partNames), ...evFields(s.evidence)]);
  const thoughtMatches = (t, subjLabel = '') => matchesTokens(tokens, [t.statement, t.topic, t.kindLabel, t.facetLabel, subjLabel, ...evFields(t.evidence)]);
  const sourceMatches = (s, subjLabel = '') => matchesTokens(tokens, [s.statement, s.source, s.topic, subjLabel, ...evFields(s.evidence)]);

  const filteredSubjects = [];
  for (const subj of subjects) {
    const subjOwnMatch = matchesTokens(tokens, [subj.label, subj.readerLabel, subj.id, subj.kindLabel, ...(Array.isArray(subj.node?.aliases) ? subj.node.aliases : [])]);
    if (subjOwnMatch) {
      filteredSubjects.push(subj);
      continue;
    }
    const nextTimeColumns = {};
    const nextSnaps = [], nextFacts = [], nextThoughts = [];
    for (const slice of [...TIME_COLUMNS, 'possible']) {
      const col = subj.timeColumns[slice];
      const colSnaps = (col.snapshots || []).filter((s) => snapMatches(s, subj.label)).map((s) => {
        const snapSelf = matchesTokens(tokens, [s.label, s.planText, s.plannedTime, s.pastTime, subj.label, ...evFields(s.evidence)]);
        if (snapSelf) return s;
        return {
          ...s,
          parts: {
            ...s.parts,
            physical: (s.parts.physical || []).filter((p) => partMatches(p, subj.label)),
            virtual: (s.parts.virtual || []).filter((p) => partMatches(p, subj.label)),
          },
        };
      });
      const colFacts = (col.facts || []).filter((f) => factMatches(f, subj.label));
      const colThoughts = (col.thoughts || []).filter((t) => thoughtMatches(t, subj.label));
      nextTimeColumns[slice] = { snapshots: colSnaps, facts: colFacts, thoughts: colThoughts };
      if (slice !== 'possible') for (const snap of colSnaps) nextSnaps.push(snap);
      for (const fact of colFacts) nextFacts.push(fact);
      for (const thought of colThoughts) nextThoughts.push(thought);
    }
    const nextSources = (subj.sourceStatements || []).filter((s) => sourceMatches(s, subj.label));
    const nextParts = {
      physical: (subj.parts.physical || []).filter((p) => partMatches(p, subj.label)),
      virtual: (subj.parts.virtual || []).filter((p) => partMatches(p, subj.label)),
    };
    const hasAny = nextSnaps.length > 0 || nextFacts.length > 0 || nextThoughts.length > 0
      || nextSources.length > 0 || nextParts.physical.length > 0 || nextParts.virtual.length > 0;
    if (!hasAny) continue;
    filteredSubjects.push({
      ...subj,
      snapshots: nextSnaps,
      timeColumns: nextTimeColumns,
      parts: nextParts,
      facts: nextFacts,
      thoughts: nextThoughts,
      sourceStatements: nextSources,
    });
  }
  return { filteredSubjects, factMatches, sourceMatches, thoughtMatches };
}

/**
 * buildOntologyWorldModel(graph, { roomId = 'all', subjectId = null })
 * Builds the complete power-user debugging view model from a stored ontology graph.
 */
export function buildOntologyWorldModel(graph, options = {}) {
  const safeOpts = options && typeof options === 'object' ? options : {};
  try {
    return _buildOntologyWorldModelImpl(graph, safeOpts);
  } catch (err) {
    if (safeOpts._sanitized === true) throw err;
    return _buildOntologyWorldModelImpl(safeCloneOntologyGraph(graph), { ...safeOpts, _sanitized: true });
  }
}

function _buildOntologyWorldModelImpl(graph, { roomId = 'all', subjectId = null, factSplit, resolveRoomName = null, query = '', _alreadyFiltered = false, _subjectsOnly = false } = {}) {
  const factSplitOn = factSplit === undefined ? graph?.factSplit === true : factSplit === true;
  const tokens = searchKeys(query);
  let safeGraph = graph;
  if (_alreadyFiltered !== true) {
    const prohibited = collectProhibitedRecords(graph);
    if (prohibited.ids.size > 0 || prohibited.hasProhibited === true) {
      safeGraph = filterCollectedGraph(graph, prohibited);
    }
  }
  const nodes = Array.isArray(safeGraph?.nodes) ? safeGraph.nodes.filter((n) => n && typeof n === 'object') : [];
  const edges = Array.isArray(safeGraph?.edges) ? safeGraph.edges.filter((e) => e && typeof e === 'object') : [];
  const snapshots = Array.isArray(safeGraph?.snapshots) ? safeGraph.snapshots.filter((s) => s && typeof s === 'object') : [];
  const occurrences = Array.isArray(safeGraph?.occurrences) ? safeGraph.occurrences.filter((o) => o && typeof o === 'object') : [];
  const rawLog = Array.isArray(safeGraph?.membrainLog) ? safeGraph.membrainLog.filter((e) => e && typeof e === 'object') : [];

  const nodesById = new Map(nodes.map((n) => [n.id, n]));
  const snapshotsById = new Map(snapshots.map((s) => [s.snapshotId, s]));
  const occurrencesByRef = new Map(occurrences.map((o) => [o.refId, o]));
  const occurrencesBySnapshot = new Map();
  for (const occ of occurrences) {
    if (!occ.snapshotId) continue;
    let list = occurrencesBySnapshot.get(occ.snapshotId);
    if (!list) { list = []; occurrencesBySnapshot.set(occ.snapshotId, list); }
    list.push(occ);
  }

  // 1. Index log entries & rooms
  const logSummaries = rawLog.map((entry, index) => summarizeLogEntry(entry, index));
  const newestBySlot = new Map(); // 'place' | 'upkeep' | 'own' -> the changeId that can be taken back
  for (let i = graph?.windowLog === true ? rawLog.length - 1 : -1; i >= 0 && newestBySlot.size < 3; i -= 1) {
    if (!isReversibleRawLog(rawLog[i])) continue;
    const slot = ontologyLogSlotOf(rawLog[i]);
    if (!newestBySlot.has(slot)) newestBySlot.set(slot, logSummaries[i].changeId);
  }
  const logsByNode = new Map();
  const logsBySnapshot = new Map();
  const logsByRef = new Map();
  const createdNodeIds = new Set();
  const candidateConcepts = new Map(); // 검토 후보 기록이 처음 올렸고, 그 뒤 확인된 기록이 없는 개념
  const roomMap = new Map();

  for (let i = 0; i < rawLog.length; i += 1) {
    const raw = rawLog[i];
    const summary = logSummaries[i];
    if (summary.conversationId) {
      let resolvedName = '';
      if (typeof resolveRoomName === 'function') {
        try {
          const cand = str(resolveRoomName(summary.conversationId));
          if (cand && !looksLikeInternalKey(cand)) resolvedName = cand;
        } catch { /* fallback below */ }
      }
      const entryRoomLabel = resolvedName || summary.roomName || summary.conversationId;
      let room = roomMap.get(summary.conversationId);
      if (!room) {
        room = { id: summary.conversationId, label: entryRoomLabel, roomName: resolvedName || summary.roomName, logCount: 0, lastAt: summary.at };
        roomMap.set(summary.conversationId, room);
      }
      if (!summary.reverted) room.logCount += 1;
      if (resolvedName && (!room.roomName || GENERIC_ROOM_NAMES.has(room.roomName))) {
        room.roomName = resolvedName;
        room.label = resolvedName;
      } else if (summary.roomName && !room.roomName) {
        room.roomName = summary.roomName;
        room.label = summary.roomName;
      }
      if (!summary.reverted && summary.at && (!room.lastAt || summary.at > room.lastAt)) room.lastAt = summary.at;
    }
    if (summary.snapshotId) pushMapList(logsBySnapshot, summary.snapshotId, summary);
    if (summary.aboutConceptId) pushMapList(logsByNode, summary.aboutConceptId, summary);
    if (!summary.reverted && summary.candidateOnly === false) candidateConcepts.delete(summary.aboutConceptId);
    if (summary.subjectId && nodesById.has(summary.subjectId)) pushMapList(logsByNode, summary.subjectId, summary);
    for (const item of Array.isArray(raw.added) ? raw.added : []) {
      if (!item || typeof item !== 'object') continue;
      if (item.collection === 'nodes') {
        const key = str(item.key) || str(item.record?.id);
        if (key) {
          pushMapList(logsByNode, key, summary);
          createdNodeIds.add(key);
          if (!summary.reverted && summary.candidateOnly === true) candidateConcepts.set(key, summary);
        }
      } else if (item.collection === 'edges' && raw.kind === 'memory_disagreement') {
        pushMapList(logsByNode, str(item.record?.target), summary); // the memory another one disagrees with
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

  const requestedRoom = roomId && roomId !== 'all' ? String(roomId) : 'all';
  const rooms = [...roomMap.values()]
    .filter((r) => r.logCount > 0 || (requestedRoom !== 'all' && r.id === requestedRoom))
    .sort((a, b) => String(b.lastAt || '').localeCompare(String(a.lastAt || '')) || a.id.localeCompare(b.id));
  const roomLabelCounts = new Map();
  for (const r of rooms) roomLabelCounts.set(r.label, (roomLabelCounts.get(r.label) || 0) + 1);
  for (const r of rooms) {
    if ((roomLabelCounts.get(r.label) || 0) > 1) {
      const shortId = r.id.slice(0, 8);
      r.label = shortId && shortId !== r.label ? `${r.label} · ${shortId}` : `${r.label} · ${r.id}`;
    }
  }
  const activeRoom = requestedRoom;
  const inRoom = (logs) => (activeRoom === 'all' ? true : (Array.isArray(logs) ? logs : []).some((l) => !l.reverted && l.conversationId === activeRoom));
  const filteredLogs = (activeRoom === 'all' ? logSummaries : logSummaries.filter((l) => l.conversationId === activeRoom))
    .slice()
    .reverse()
    .map((entry) => {
      const canRevert = graph?.windowLog === true && !entry.reverted && newestBySlot.get(ontologyLogSlotOf(rawLog[entry.index])) === entry.changeId;
      // The reader takes its receipts from the records, and only reads
      // summaries from this log. The inspector also opens individual rows.
      if (_subjectsOnly) return { ...entry, canRevert };
      return { ...entry, itemKey: `log:${entry.changeId}`, canRevert, evidence: mergeEvidence([entry]) };
    });

  // 2. Index conflict edges & world_part ownership & statement_source edges
  const contradictsById = new Map();
  const partOwnerById = new Map();
  const partFactIdsByPart = new Map();
  const sourceByStatementId = new Map();

  for (const edge of edges) {
    const rel = edge.relation || edge.kind;
    if (rel === 'contradicts' && str(edge.source) && str(edge.target)) {
      if (putAwayOf(nodesById.get(edge.source)) || putAwayOf(nodesById.get(edge.target))) continue; // one of them is not told any more: nothing is left to choose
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
    const snapOccs = occurrencesBySnapshot.get(snap.snapshotId) || [];
    const rootOcc = occurrencesByRef.get(snap.rootRef) || snapOccs.find((o) => !o.parentRef) || null;
    const rootNode = rootOcc ? nodesById.get(rootOcc.conceptId) : nodesById.get(sid);
    const label = str(rootOcc?.label) || str(rootNode?.label) || stripSliceTail(snap.label) || sid;
    const subj = ensureSubject(sid, { label, kind: 'snapshot', layer: layerOf(rootOcc?.layer || rootNode?.layer, rootNode?.type), node: rootNode || null });
    if (rootOcc?.conceptId) rootConceptToSubject.set(rootOcc.conceptId, sid);
    for (const occ of snapOccs) {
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
    if ((!productViews.has(graph) && NON_SUBJECT_TYPES.has(node.type)) || node.snapshotId != null) continue;
    const isDreamOrCreated = String(node.id).startsWith('dream-') || createdNodeIds.has(node.id) || node.scope != null;
    if (!isDreamOrCreated && !productViews.has(graph)) continue;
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
  const occLayersByConcept = new Map();
  for (const occ of occurrences) {
    if (!occ.conceptId) continue;
    const cNode = nodesById.get(occ.conceptId);
    const l = layerOf(occ.layer || cNode?.layer, cNode?.type);
    let set = occLayersByConcept.get(occ.conceptId);
    if (!set) { set = new Set(); occLayersByConcept.set(occ.conceptId, set); }
    set.add(l);
  }
  const factsByOccurrence = new Map();
  const factsByWorldPart = new Map();
  const allFacts = [];
  const placesOfConcept = new Map();
  const writtenOver = new Set(snapshots.filter((s) => WRITTEN_OVER.test(str(s.snapshotId))).map((s) => s.continuesFrom));
  for (const occ of occurrences) if (occ.conceptId && occ.parentRef && !writtenOver.has(occ.snapshotId)) pushMapList(placesOfConcept, occ.conceptId, occ);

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
    const factStatus = str(node.status).toLowerCase();
    const isRetracted = RETRACTED_STATUSES.has(factStatus);
    const isDeferred = DEFERRED_STATUSES.has(factStatus);
    const putAway = putAwayOf(node);
    const rawSlice = ['past', 'present', 'future'].includes(node.timeSlice)
      ? node.timeSlice
      : (snap && ['past', 'present', 'future'].includes(snap.timeSlice))
        ? snap.timeSlice
        : (node.type === 'schedule' || node.type === 'event') ? 'future' : 'present';
    const slice = isRetracted
      ? 'past'
      : (isDeferred && rawSlice === 'present')
        ? 'future'
        : rawSlice;
    const partNode = partId ? nodesById.get(partId) : null;
    const aboutNode = str(node.about) ? nodesById.get(node.about) : null;
    // The one part of that moment's composition the record names. A record about the whole, or about one of two alike, names none.
    const places = occ ? [occ] : aboutNode && aboutNode.id !== ownerId
      ? (placesOfConcept.get(aboutNode.id) || []).filter((o) => o.subjectId === ownerId && snapshotsById.get(o.snapshotId)?.timeSlice === slice) : [];
    const aboutPart = partId || (places.length === 1 && places[0].parentRef ? places[0].refId : null);
    const occurrenceLabel = occ
      ? (str(occ.label) || str(nodesById.get(occ.conceptId)?.label) || occ.conceptId)
      : (partNode ? (str(partNode.label) || partNode.id) : (aboutNode && aboutNode.id !== ownerId && rootConceptToSubject.get(aboutNode.id) !== ownerId ? (str(aboutNode.label) || aboutNode.id) : null));
    const value = str(node.value) || str(node.summary) || str(node.body) || str(node.label) || node.id;
    const rawDisplayFact = factSplitOn ? str(node.displayFact) : '';
    const displayFact = rawDisplayFact && !looksLikeInternalKey(rawDisplayFact) ? rawDisplayFact : null;
    const explicitNodeLayer = node.layer === 'physical' || node.layer === 'virtual' ? node.layer : null;
    const occConcept = occ ? nodesById.get(occ.conceptId) : null;
    const aboutOccLayers = aboutNode ? occLayersByConcept.get(aboutNode.id) : null;
    const factLayer = explicitNodeLayer
      || (occ ? layerOf(occ.layer || occConcept?.layer, occConcept?.type) : null)
      || (partNode ? layerOf(partNode.layer, partNode.type) : null)
      || (aboutNode
        ? (aboutNode.layer === 'physical' || aboutNode.type === 'hardware_resource' || aboutNode.type === 'DocumentCarrier'
          ? 'physical'
          : aboutNode.layer === 'virtual'
            ? 'virtual'
            : (aboutOccLayers && aboutOccLayers.size === 1 && aboutOccLayers.has('physical') ? 'physical' : null))
        : null)
      || layerOf(node.layer, node.type);
    const item = {
      itemKey: `fact:${node.id}`,
      id: node.id,
      kind: node.type,
      kindLabel: own(ONTOLOGY_MAP_V2_TEXT.kinds, node.type) || ONTOLOGY_MAP_V2_TEXT.kinds.fact,
      subjectId: ownerId,
      snapshotId: snap?.snapshotId || str(node.snapshotId) || null,
      occurrenceId: occ?.refId || str(node.occurrenceId) || null,
      occurrenceLabel,
      partId: partId || null,
      ...(aboutPart ? { aboutPart: `part:${aboutPart}` } : {}),
      attribute: str(node.attribute) || null,
      label: str(node.label) || str(node.attribute) || node.id,
      value,
      ...(displayFact ? { displayFact } : {}),
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      time: str(node.time) || null,
      recurrence: str(node.recurrence) || null,
      progress: str(node.progress) || null,
      layer: factLayer,
      humanDecision: Boolean(
        node.humanDecision === true
        || node.protectedByHuman === true
        || WORLD_LOOP_HUMAN_OWNERS.has(str(node.decisionOwner).toLowerCase())
        || WORLD_LOOP_HUMAN_OWNERS.has(str(node.authority).toLowerCase()),
      ),
      supersededBy: str(node.supersededBy) || null,
      status: factStatus || null,
      retracted: isRetracted,
      deferred: isDeferred,
      ...(putAway ? { putAway } : {}),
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
  const planChangeIndex = snapshots.length > 0 ? buildPlanChangeIndex(rawLog) : null;
  // Keep links on the receiving snapshot. Both endpoints must still be in the
  // scoped graph. Never rebuild links from a snapshot's unfiltered document.
  const incomingBySnapshot = new Map();
  const readerProofs = new Map();
  const seenProofs = new Set();
  const readerOnly = safeGraph?.readerOnly === true;
  const publicReader = readerOnly && safeGraph.schemaVersion === 3 && safeGraph.mapV2 === true && publicReaderRow(safeGraph);
  // An observation can supply several workspace snapshots. Compare it only
  // within this public projection, without passing the source ID to the UI.
  const observationKeys = new Map();
  const readerEvidence = Array.isArray(safeGraph?.readerEvidence) ? safeGraph.readerEvidence : [];
  for (const row of readerEvidence) {
    const occ = occurrencesByRef.get(row?.refId);
    if (!occ || occ.snapshotId !== row.snapshotId) continue;
    if (seenProofs.has(occ.refId)) {
      readerProofs.delete(occ.refId);
      continue;
    }
    seenProofs.add(occ.refId);
    // The part keeps its place. A withheld or forged row says nothing about it.
    if (!publicReaderProof(row)) continue;
    const activePlan = publicReader && row.kind === 'plan' &&
      isActiveReaderPlan(row, occ, snapshotsById.get(occ.snapshotId), nodesById);
    const proof = describeReaderProof(row, occ, readerOnly, activePlan);
    // A plugin declaration has no placement on the device diagram. It can
    // still be the same observed declaration in two different snapshots.
    const declaration = proof?.declaration && !proof.role && proof.engine && row.source === 'inspection'
      && row.environment === 'workspace' && occ.layer === 'virtual';
    if (proof?.verified && safeGraph.readerOnly === true && occ.parentRef &&
        ((proof.role && occ.role === proof.role) || declaration) &&
        typeof occ.evidenceId === 'string' && occ.evidenceId && nodesById.get(occ.evidenceId)?.about === occ.conceptId) {
      if (!observationKeys.has(occ.evidenceId)) observationKeys.set(occ.evidenceId, 'observation-' + observationKeys.size);
      proof.observationKey = observationKeys.get(occ.evidenceId);
    }
    if (proof) readerProofs.set(occ.refId, proof);
  }
  attachReaderConflicts(readerEvidence, readerProofs, occurrencesByRef, snapshotsById, nodesById);
  for (const link of Array.isArray(safeGraph?.referenceEdges) ? safeGraph.referenceEdges : []) {
    const source = occurrencesByRef.get(link?.sourceRef);
    const target = occurrencesByRef.get(link?.targetRef);
    if (!source || !target || !target.snapshotId || source.subjectId !== target.subjectId) continue;
    const { sourceRef, targetRef, relation } = link;
    pushMapList(incomingBySnapshot, target.snapshotId, { sourceRef, targetRef, relation });
  }
  const goesOn = carryPartsOver(snapshots, snapshotsById, occurrencesBySnapshot, incomingBySnapshot);
  // What was recorded of a part goes along with it.
  if (goesOn.size) for (const fact of allFacts) {
    let ref = fact.aboutPart?.slice('part:'.length);
    for (const seen = new Set(); goesOn.has(ref) && !seen.has(ref); ref = goesOn.get(ref)) seen.add(ref);
    if (ref) fact.aboutPart = `part:${ref}`;
  }
  for (const snap of snapshots) {
    const subj = subjectsById.get(snap.subjectId);
    if (!subj) continue;
    const parts = buildSnapshotParts(snap, occurrencesBySnapshot.get(snap.snapshotId) || [], nodesById, logsByRef, factsByOccurrence, readerProofs, candidateConcepts);
    const snapLogs = [...(logsBySnapshot.get(snap.snapshotId) || []), ...(logsByNode.get(snap.id) || [])];
    const snapNode = nodesById.get(snap.id) || null;
    const snapStatus = str(snap.status).toLowerCase();
    const rawSnapSlice = TIME_COLUMNS.includes(snap.timeSlice) ? snap.timeSlice : 'present';
    const slice = (RETRACTED_STATUSES.has(snapStatus) || snapStatus === 'superseded')
      ? 'past'
      : (DEFERRED_STATUSES.has(snapStatus) && rawSnapSlice === 'present')
        ? 'future'
        : rawSnapSlice;
    const planText = extractActiveSnapshotPlanText(snap, snapNode, planChangeIndex);
    const snapItem = {
      itemKey: `snapshot:${snap.snapshotId}`,
      id: snap.id,
      snapshotId: snap.snapshotId,
      subjectId: snap.subjectId,
      label: str(snap.label) || str(snapNode?.label) || snap.snapshotId,
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      status: str(snap.status) || 'observed',
      statusLabel: own(ONTOLOGY_MAP_V2_TEXT.snapshotStatuses, snap.status) || str(snap.status) || '',
      continuesFrom: str(snap.continuesFrom) || null,
      links: incomingBySnapshot.get(snap.snapshotId) || [],
      evidenceAt: str(snap.evidenceAt) || parts.root?.readerProof?.at || '',
      readerOnly: safeGraph?.readerOnly === true,
      needsProof: Boolean(safeGraph?.readerOnly === true || snap.capabilitySubject || snapNode?.capability),
      example: snap.example === true || (safeGraph?.sourceRoot === 'ontology' && !snap.capabilitySubject && !snapLogs.length),
      composite: Boolean(snap.capabilitySubject || (safeGraph?.readerOnly === true && parts.all.length > 1)),
      plannedTime: formatTimeRecord(snap.plannedTime) || null,
      pastTime: formatTimeRecord(snap.pastTime) || null,
      ...(planText ? { planText } : {}),
      parts,
      evidence: mergeEvidence(snapLogs, { path: str(snap.sourcePath || snapNode?.ontologyPath || snapNode?.path) || null }),
    };
    if (snapItem.readerOnly && (!subj.readerLabel || slice === 'present')) {
      const title = readerRecordTitle(snapItem);
      if (title) subj.readerLabel = title;
    }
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
      kindLabel: own(ONTOLOGY_MAP_V2_TEXT.kinds, node.type) || node.type,
      subjectId: ownerId,
      topic: str(node.topic) || str(node.label) || node.id,
      statement: str(node.value) || str(node.body) || str(node.summary) || str(node.label) || '',
      timeSlice: slice,
      timeSliceLabel: sliceLabel(slice),
      layer: 'virtual',
      facet,
      facetLabel: facet ? (own(ONTOLOGY_MAP_V2_TEXT.facets, facet) || facet) : null,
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
  let subjectByNormLabel;
  const sourceStatements = [];
  for (const node of nodes) {
    if (node.type !== 'source_statement') continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    if (!subjectByNormLabel) {
      subjectByNormLabel = new Map();
      for (const subj of subjectsById.values()) {
        const key = normTopic(subj.label);
        if (key && !subjectByNormLabel.has(key)) subjectByNormLabel.set(key, subj);
      }
    }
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
  for (const node of _subjectsOnly ? [] : nodes) {
    if (node.type !== 'document_claim' && node.type !== 'ConceptSense') continue;
    const logs = logsByNode.get(node.id) || [];
    if (!inRoom(logs)) continue;
    const isClaim = node.type === 'document_claim';
    claims.push({
      itemKey: `claim:${node.id}`,
      id: node.id,
      kind: node.type,
      kindLabel: own(ONTOLOGY_MAP_V2_TEXT.kinds, node.type) || ONTOLOGY_MAP_V2_TEXT.kinds.fact,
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
  for (const logItem of _subjectsOnly ? [] : filteredLogs) {
    if (logItem.kind !== 'dream_question' && logItem.kind !== 'dream_hold') continue;
    const qk = logItem.kind === 'dream_question' ? 'question' : 'hold';
    questionsAndHolds.push({
      itemKey: `qh:${logItem.changeId}`,
      id: logItem.changeId,
      changeId: logItem.changeId,
      kind: qk,
      kindLabel: own(ONTOLOGY_MAP_V2_TEXT.kinds, qk) || '',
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
      layerLabel: own(ONTOLOGY_MAP_V2_TEXT.layers, layer) || '',
      kindLabel: own(ONTOLOGY_MAP_V2_TEXT.kinds, subj.kind) || ONTOLOGY_MAP_V2_TEXT.kinds.world,
      evidence: mergeEvidence(uniqueLogs, { path: str(node?.ontologyPath || node?.path) || null }),
    });
  }

  // Order: snapshot subjects first, then world subjects, then concepts; stable alphabetical within kind.
  const kindRank = { snapshot: 0, world: 1, concept: 2 };
  subjects.sort((a, b) => (own(kindRank, a.kind) ?? 3) - (own(kindRank, b.kind) ?? 3) || a.label.localeCompare(b.label, 'ko'));

  // 10b. Compute cross-subject relationships (direct edges, referenceEdges, shared concept occurrences)
  const subjectInfoById = new Map(subjects.map((s) => [s.id, s]));
  const nodeOwners = new Map();
  const addNodeOwner = (nid, sid) => {
    if (!nid || !sid || !subjectInfoById.has(sid)) return;
    let set = nodeOwners.get(nid);
    if (!set) { set = new Set(); nodeOwners.set(nid, set); }
    set.add(sid);
  };
  const refOwner = new Map();
  for (const s of subjects) {
    addNodeOwner(s.id, s.id);
    for (const f of s.facts || []) addNodeOwner(f.id, s.id);
    for (const th of s.thoughts || []) addNodeOwner(th.id, s.id);
    for (const p of [...(s.parts?.physical || []), ...(s.parts?.virtual || [])]) {
      addNodeOwner(p.id, s.id);
      if (p.conceptId) addNodeOwner(p.conceptId, s.id);
    }
    for (const sn of s.snapshots || []) {
      addNodeOwner(sn.id, s.id);
      for (const p of sn.parts?.all || []) {
        if (p.refId) refOwner.set(p.refId, s.id);
        if (p.conceptId) addNodeOwner(p.conceptId, s.id);
      }
    }
  }
  const relPairCounts = new Map(); // sidA -> Map<sidB, { count, sharedLabel }>
  const bumpPair = (sidA, sidB, sharedLabel = '') => {
    if (!sidA || !sidB || sidA === sidB) return;
    if (!subjectInfoById.has(sidA) || !subjectInfoById.has(sidB)) return;
    for (const [a, b] of [[sidA, sidB], [sidB, sidA]]) {
      let inner = relPairCounts.get(a);
      if (!inner) { inner = new Map(); relPairCounts.set(a, inner); }
      const prev = inner.get(b) || { count: 0, sharedLabel: '' };
      prev.count += 1;
      if (!prev.sharedLabel && sharedLabel) prev.sharedLabel = sharedLabel;
      inner.set(b, prev);
    }
  };
  const IGNORED_REL_LINK = new Set(['discussed_at', 'contradicts', 'supersedes']);
  for (const edge of edges) {
    if (!edge || IGNORED_REL_LINK.has(edge.relation)) continue;
    const srcOwners = nodeOwners.get(edge.source);
    const tgtOwners = nodeOwners.get(edge.target);
    if (!srcOwners || !tgtOwners) continue;
    for (const a of srcOwners) {
      for (const b of tgtOwners) {
        if (a !== b) bumpPair(a, b);
      }
    }
  }
  for (const edge of Array.isArray(safeGraph?.referenceEdges) ? safeGraph.referenceEdges : []) {
    if (!edge) continue;
    const a = refOwner.get(edge.sourceRef);
    const b = refOwner.get(edge.targetRef);
    if (a && b && a !== b) bumpPair(a, b);
  }
  for (const [nid, owners] of nodeOwners) {
    if (owners.size < 2) continue;
    const ownerList = [...owners];
    const sharedNode = nodesById.get(nid);
    const sharedLabel = sharedNode?.label ? sanitizeHumanLabel(sharedNode.label, '') : '';
    for (let i = 0; i < ownerList.length; i += 1) {
      for (let j = i + 1; j < ownerList.length; j += 1) {
        bumpPair(ownerList[i], ownerList[j], sharedLabel);
      }
    }
  }
  for (const s of subjects) {
    const inner = relPairCounts.get(s.id);
    s.relatedSubjects = inner
      ? [...inner.entries()]
        .map(([targetId, meta]) => {
          const targetSubj = subjectInfoById.get(targetId);
          return {
            id: targetId,
            label: sanitizeHumanLabel(targetSubj?.readerLabel || targetSubj?.label || targetId),
            relationCount: meta.count,
            ...(meta.sharedLabel ? { sharedLabel: meta.sharedLabel } : {}),
          };
        })
        .sort((a, b) => b.relationCount - a.relationCount || a.label.localeCompare(b.label, 'ko'))
        .slice(0, 28)
      : [];
  }

  // The list does its own selection and highlighting. It needs neither
  // the debug inspector index nor a second set of flat search results.
  if (_subjectsOnly) return { activeRoom, rooms, subjects, logs: filteredLogs };
  const activeLogCount = logSummaries.filter((l) => !l.reverted).length;
  const activeFilteredLogCount = filteredLogs.filter((l) => !l.reverted).length;

  // Optional live text search filtering (active only when query is non-empty)
  let outSubjects = subjects;
  let outFacts = allFacts;
  let outSourceStatements = sourceStatements;
  let outThoughts = thoughts;
  let outClaims = claims;
  let outQuestionsAndHolds = questionsAndHolds;
  if (tokens.length > 0) {
    const { filteredSubjects, factMatches, sourceMatches, thoughtMatches } = searchWorldSubjects(subjects, tokens, rooms, activeRoom);
    const claimMatches = (c) => matchesTokens(tokens, [c.title, c.text, c.context, c.kindLabel]);
    const qhMatches = (q) => matchesTokens(tokens, [q.reason, q.about, q.kindLabel]);
    const matchedSubjectIds = new Set(filteredSubjects.map((s) => s.id));
    outSubjects = filteredSubjects;
    outFacts = allFacts.filter((f) => {
      const subjObj = f.subjectId ? subjectsById.get(f.subjectId) : null;
      return (f.subjectId && matchedSubjectIds.has(f.subjectId) && matchesTokens(tokens, [subjObj?.label, subjObj?.readerLabel, subjObj?.id, subjObj?.kindLabel]))
        || factMatches(f, subjObj?.label || '');
    });
    outSourceStatements = sourceStatements.filter((s) => sourceMatches(s));
    outThoughts = thoughts.filter((t) => thoughtMatches(t, t.subjectId ? subjectsById.get(t.subjectId)?.label : ''));
    outClaims = claims.filter(claimMatches);
    outQuestionsAndHolds = questionsAndHolds.filter(qhMatches);
  }

  const selectedSubjectId = subjectId && outSubjects.some((s) => s.id === subjectId) ? subjectId : null;

  // 11. Build flat lookup map for evidence inspector
  const itemsByKey = new Map();
  const register = (item, meta) => { if (item?.itemKey) itemsByKey.set(item.itemKey, { ...meta, item, evidence: item.evidence }); };
  for (const subj of outSubjects) {
    register(subj, { title: subj.label, subtitle: `${subj.kindLabel} · ${subj.layerLabel}`, kind: subj.kind });
    for (const snap of subj.snapshots) {
      register(snap, { title: snap.label, subtitle: `${snap.timeSliceLabel} · ${snap.statusLabel}`, kind: 'snapshot' });
      for (const part of snap.parts.all) {
        register(part, { title: part.label, subtitle: `${own(ONTOLOGY_MAP_V2_TEXT.layers, part.layer) || ''} · ${part.relation} (${snap.timeSliceLabel})`, kind: 'part' });
      }
    }
    for (const part of [...subj.parts.physical, ...subj.parts.virtual]) {
      if (!itemsByKey.has(part.itemKey)) {
        register(part, { title: part.label, subtitle: `${own(ONTOLOGY_MAP_V2_TEXT.layers, part.layer) || ''} · ${part.relation}`, kind: 'part' });
      }
    }
  }
  for (const f of outFacts) {
    const parts = [f.kindLabel, f.timeSliceLabel, own(ONTOLOGY_MAP_V2_TEXT.layers, f.layer) || ''];
    if (f.occurrenceLabel) parts.push(f.occurrenceLabel);
    if (f.time) parts.push(f.time);
    register(f, { title: f.displayFact || (f.attribute ? `${f.attribute}: ${f.value}` : f.value), subtitle: parts.join(' · '), kind: f.kind });
  }
  for (const t of outThoughts) {
    const parts = [t.kindLabel, t.timeSliceLabel];
    if (t.facetLabel) parts.push(t.facetLabel);
    if (t.topic) parts.push(t.topic);
    register(t, { title: t.statement || t.topic, subtitle: parts.join(' · '), kind: t.kind });
  }
  for (const s of outSourceStatements) {
    register(s, {
      title: s.statement,
      subtitle: `${s.source} · ${ONTOLOGY_MAP_V2_TEXT.sourceFields.statedAt} ${s.statedTimeLabel} · ${ONTOLOGY_MAP_V2_TEXT.sourceFields.referencedAt} ${s.referencedTimeLabel}`,
      kind: 'source_statement',
    });
  }
  for (const c of outClaims) {
    register(c, { title: `${c.title}: ${c.text}`, subtitle: `${c.kindLabel} · ${c.context}`, kind: c.kind });
  }
  for (const q of outQuestionsAndHolds) {
    register(q, { title: q.reason || q.about, subtitle: `${q.kindLabel} · ${ONTOLOGY_MAP_V2_TEXT.evidenceFields.aboutLabel(q.about)}`, kind: q.kind });
  }
  for (const l of filteredLogs) {
    register(l, { title: `${l.kindLabel}${l.reason ? ` · ${l.reason}` : l.about ? ` · ${l.about}` : ''}`, subtitle: [l.changeId, l.at].filter(Boolean).join(' · '), kind: 'log' });
  }

  const rawLint = Array.isArray(safeGraph?.lint) ? safeGraph.lint : (Array.isArray(safeGraph?.lint?.findings) ? safeGraph.lint.findings : []);
  const lintFindings = rawLint
    .filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && own(ONTOLOGY_MAP_V2_TEXT.lintKinds, item.kind))
    .map((item) => {
      const subjectNode = nodesById.get(item.subject) || null;
      const subjectLabel = str(subjectNode?.label) || str(item.subject) || ONTOLOGY_MAP_V2_TEXT.evidenceFields.unnamed;
      const refLabels = (Array.isArray(item.refs) ? item.refs : [])
        .filter((ref) => ref && ref !== item.subject)
        .map((ref) => str(nodesById.get(ref)?.label) || str(ref));
      const targetSubjectId = subjectsById.has(item.subject)
        ? item.subject
        : (rootConceptToSubject.get(item.subject) || occConceptToSubjects.get(item.subject)?.[0] || null);
      return {
        id: item.id,
        kind: item.kind,
        kindLabel: own(ONTOLOGY_MAP_V2_TEXT.lintKinds, item.kind),
        subject: str(item.subject),
        subjectLabel,
        text: [subjectLabel, ...refLabels].filter(Boolean).join(' · '),
        targetSubjectId,
        repairable: item.kind === 'duplicate_relation' || item.kind === 'self_relation',
      };
    });
  const repairableLintCount = lintFindings.filter((item) => item.repairable).length;

  return {
    activeRoom,
    selectedSubjectId,
    rooms,
    subjects: outSubjects,
    facts: outFacts,
    sourceStatements: outSourceStatements,
    thoughts: outThoughts,
    claims: outClaims,
    questionsAndHolds: outQuestionsAndHolds,
    logs: filteredLogs,
    lintFindings,
    repairableLintCount,
    counts: {
      concepts: nodes.length,
      subjects: outSubjects.length,
      snapshots: outSubjects.reduce((acc, s) => acc + s.snapshots.length, 0),
      facts: outFacts.length,
      sourceStatements: outSourceStatements.length,
      thoughts: outThoughts.length,
      claims: outClaims.length,
      questionsHolds: outQuestionsAndHolds.length,
      totalLogs: activeLogCount,
      filteredLogs: activeFilteredLogCount,
      lintFindings: lintFindings.length,
    },
    itemsByKey,
  };
}

// EGDESK_ONTOLOGY_HUMAN_MAP-BEGIN
// W2 (EGDESK_ONTOLOGY_HUMAN_MAP, default off): pure human-readable memory card view-model builder and single copy table.
// Removes UUIDs, internal keys, KPI count pills, and 3-column debug jargon from the default surface while keeping the
// existing debug model intact behind the hidden debug layer.
export const ONTOLOGY_HUMAN_NARROW_MAX_WIDTH = 740;
export const ONTOLOGY_HUMAN_COMPACT_MAX_WIDTH = 480;

export const ONTOLOGY_HUMAN_MAP_TEXT = Object.freeze({
  reader: Object.freeze({
    name: '구성과 변화',
    explore: '둘러보기', textMode: '글로 보기', sceneMode: '장면으로 보기',
    openCase: '구성 펼치기', closeCase: '구성 접기', resetScene: '전체 보기',
    flipTag: '뒷면 보기', readFront: '앞면 보기', related: (n) => '다른 위치 ' + n + '곳',
    unfold: (when) => when + ' 겹쳐 보기', enter: (when) => when + ' 보기',
    onTop: (when, amount) => when + ' ' + amount + '%',
    dragTime: '끌어 보기', unfoldPlan: '계획 펼치기', unfoldPast: '과거 겹치기',
    lift: (when) => when + '만 보기', fold: '접기', resume: '다시 겹치기',
    recordedOnly: '설정에 적힘', now: '지금', missingIn: (name, when) => name + ' · ' + when + ' 기록 없음',
    declarationCount: (n) => '선언 ' + n + '개',
    outline: (when, label) => (when === 'present' ? '지금은 ' : '계획은 ') + label,
    openNotes: '연결과 근거', diagram: '구성 살펴보기',
    numberOfParts: (n) => '구성 ' + n + '개',
    inside: (name, layer) => name + ' 안의 ' + layer + ' 구성',
    sharedLabel: '양쪽 기록에 있지만 같은 부품인지는 미확인',
    shift: (type, name) => '계획 · ' + type + ' → ' + name,
    slices: Object.freeze({ past: '과거', present: '현재', future: '계획' }),
    layer: Object.freeze({ physical: '물리', virtual: '가상' }),
    link: Object.freeze({
      continues_as: '이어짐', reconfigured_as: '구성 변경', replaced_by: '교체', migrates_to: '전환',
      implemented_by: '구현 수단', refers_to: '참조', runs_on: '실행 환경',
      depends_on: '의존', connected_to: '연결', instance_of: '해당 개념',
    }),
    reading: '구성 시점 선택',
    scrub: '해를 끌어 기록을 넘겨 보세요',
    earlier: '끌면 이전 기록', later: '끌면 다음 기록', between: '이 사이는 기록이 없어요',
    board: '탁자에 놓기', unpin: '탁자에서 빼기', compareHint: '하나 더 놓으면 견줘요',
    sources: '기록 출처', personal: '내 기록', devWiki: '개발 위키',
    sourceLoading: '개발 위키를 읽고 있어요.', sourceFailed: '개발 위키를 열 수 없어요.',
    sourceFailedOffline: 'EG-Desk 연결 프로그램이 답하지 않아요. 켜져 있는지 확인하고 다시 시도해 주세요.',
    sourceFailedAuth: '이 Firefox 프로필의 연결 권한을 확인할 수 없어요. 프로필을 확인하고 다시 시도해 주세요.',
    sourceFailedBusy: '다른 작업이 개발 위키를 쓰고 있어요. 잠시 후 다시 시도해 주세요.',
    sourceFailedStorage: '개발 위키 저장소를 읽기 전용으로 열지 못했어요. 다시 시도해도 같으면 저장소를 확인해 주세요.',
    sourceRetry: '다시 시도', sourceEmpty: '이 작업 폴더에 공개된 기록이 없어요.', refreshSource: '새로고침',
    sourceRecheck: '원본이 바뀌었거나 읽히지 않아 지금 상태를 확인할 수 없어요.',
    sourcePartial: '원본이 바뀌었거나 읽히지 않은 기록은 현재 근거에서 뺐어요.',
    savedPartial: '저장할 때 원본을 다시 확인할 수 없었던 기록은 현재 근거에서 뺐어요.',
    pieces: '구성 조각', exploded: '단면 보기', scenic: '풍경 보기',
    contained: '포함', within: (place) => place + ' 안', moveHint: '조각을 당겨 보세요',
    joint: '두 구성 맞대기', timeShift: '시점을 옮기면 조각이 바뀝니다',
    pinnedTime: '이때의 기록 고정', dragForDetails: '옮기면 연결이 보여요', touched: '놓으면 맞대어 봅니다',
    registeredPair: '두 설정을 맞대어 보세요', missingHere: '이 시점에 확인한 기록이 없어요.',
    onlyHere: (engine, line) => engine + ' · ' + line, inThisList: '이 세션의 목록에서 확인',
    hookStageOnly: '목록과 승인은 실제 실행과 따로 기록합니다.',
    noInstall: '이 세션의 목록만 확인한 기록이에요.',
    sameRole: '같은 개념의 서로 다른 기록', sessionOnly: '그때의 세션',
    readCount: (n, total) => n === total ? n + '개' : total + '개 중 ' + n + '개',
    timeOnly: '시간 선택', previousRecord: '한 기록 전', nextRecord: '다음 기록',
    matching: (a,b) => a + ' ↔ ' + b, headline: (engine) => engine + ' 훅',
    owner: '작업 폴더', who: '이 설정', appearanceRole: '기록에 나타난 대상',
    hostDefault: 'Mac', runtime: '실행 환경', currentSession: '이 세션의 확인 기록',
    pull: '끌어 보세요', dragParts: '조각을 움직이면 연결된 부분이 따라와요.',
    pairTitle: (...names) => names.slice(0, -1).join(', ') + '와 ' + names.at(-1) + '의 훅 설정',
    noStages: '이 기록에 없음', clockLabel: '관측 시각', lastRecord: '마지막 기록',
    recordCount: n => '기록 ' + n + '개', partAt: (part, time) => part + ' · ' + time,
    sameLayer: '두 설정을 직접 눌러 각각의 근거를 확인하세요.',
    sameLayers: '세 설정을 직접 눌러 각각의 근거를 확인하세요.',
    compareTouch: '놓으면 맞대어 봅니다', putBack: '제자리로', separatePieces: '나란히 보기',
    holding: '고정한 기록', bothDeclared: '둘 다 설정에 적힘',
    bothInside: (name) => '둘 다 ' + name + ' 안',
    allDeclared: '셋 다 설정에 적힘', allInside: (name) => '셋 다 ' + name + ' 안',
    unseenHere: (name) => name + ' 쪽은 이 기록에 없음',
    bothSame: '앞 기록과 구성이 같음', versionOnly: '기기와 운영체제는 이 기록에 없음',
    noRelation: '둘을 잇는 기록 없음', inLayers: '물리와 가상',
    quoteGesture: '인용을 수신에 대어 보세요', tagConcept: '위키 훅',
    stageName: '훅 목록', match: '맞대기', finishMatch: '비교 닫기', codeAt: (n) => n + '개',
    rootView: '구성 전체', observedParts: '이때 확인한 항목', hookRegistered: '설정에 적힘',
    layerBoundary: '물리와 가상의 경계', pinAt: '시점 고정', stageHint: '단계별 근거',
    noRunHere: '이 기록에 실행 근거는 없음', chosen: '선택', clear: '선택 해제',
    subjectDescription: '자료를 선택하면 해당 기록의 구성이 열립니다.',
    choosePiece: (name) => name + ' 조각 선택', inventory: '그 시점의 구성',
    recordAt: (time) => time + ' 기록', recordedElse: '이때 이 세션 목록에서는 보이지 않았음',
    offline: '개발 위키 · 저장한 시점의 기록', atCapture: '저장 당시', readonly: '옮겨도 실제 설정은 바뀌지 않아요',
    subjectsLabel: '기록 주제', readerTitle: '온톨로지 리더',
    titleWork: '작업 환경', titleList: '훅 목록', titleTurn: '수신과 인용',
    historyHeading: '다른 시점의 기록', historyClock: '한국 시각', historyActivation: '활성 확인',
    historyReceipt: '수신', historyCitation: '인용',
    historyPrompt: '쪽지를 구슬에 대면 시차가, 구슬을 쪽지로 옮기면 그때 기록이 보여요.',
    historyTap: '수신이나 인용을 눌러 시각을 비교해 보세요.',
    historyOrder: '점 간격은 순서예요', historySnapshot: '위 블록을 그때로', historyRestore: '보던 기록으로',
    historyBefore: time => time + ' 이전의 마지막 기록이에요.',
    historySame: time => time + ' 같은 시각에 확인한 기록이에요.',
    historyDeviceUnknown: '두 시점의 기기가 같은지는 알 수 없어요.',
    historyUseUnknown: '이 구성이 답변에 쓰였는지는 알 수 없어요.',
    historyMissing: '이 시각 이전 기록이 없어요.', historyTie: '같은 시각에 여러 기록이 있어 구성을 하나로 정할 수 없어요.',
    historySee: time => time + ' 당시 구성', historyClockCount: n => '시점 ' + n + '개',
    historySingle: '수신을 누르거나 이곳으로 끌어 보세요.',
    historyOpen: name => '이 ' + name + ' 기록 열기', historyClear: '비교 접기', historyBack: '구성으로 돌아가기',
    historyLimit: '이 설정 때문에 받았는지는 기록에 없어요.',
    historyCiteLimit: '이 설정 때문에 인용했는지는 기록에 없어요.',
    historyDistance: (name, delta) => {
      if (!delta) return '이 ' + name + ' 기록과 활성 확인의 시각이 같아요.';
      const seconds = Math.trunc(Math.abs(delta) / 1000);
      const fraction = Math.abs(delta) % 1000;
      const parts = [Math.trunc(seconds / 86400), Math.trunc(seconds / 3600) % 24,
        Math.trunc(seconds / 60) % 60, fraction ? (seconds % 60) + '.' + String(fraction).padStart(3, '0') : seconds % 60];
      const span = parts.map((value, i) => value ? value + ['일', '시간', '분', '초'][i] : '').filter(Boolean).join(' ');
      return '이 ' + name + ' 기록은 활성을 확인한 시각보다 ' + span + (delta < 0 ? ' 앞서요.' : ' 뒤예요.');
    },
    chooseByTime: '시점에 고정해 비교', tryPin: '물건을 아래로 끌면 그때의 기록이 탁자에 남아요.',
    noProofHere: '이 위치에서 확인한 개별 근거가 없어요.',
    drop: '이 모습으로 남기기', dropAt: time => time + ' 모습으로 남기기',
    pinned: '탁자에 놓은 기록',
    pinnedLimit: '두 기록을 견주는 중이에요. 하나를 빼면 새로 놓을 수 있어요.',
    comparePlaces: '같은 개념 · 다른 자리', compareTimes: '같은 개념 · 다른 시각',
    compareReused: '같은 관측 · 두 구성', compareCoincident: '같은 관측 시각 · 두 구성',
    pinDeviceLink: '두 기록에서 같은 기기로 이어져요.',
    pinDeviceGap: '모델은 같지만, 같은 기기인지는 몰라요.',
    pinOtherDevice: '두 기록이 같은 기기를 가리키는지는 몰라요.',
    pinSystemLink: '같은 기기에서 같은 운영체제로 이어져요.',
    pinSystemGap: '같은 기기의 같은 운영체제인지는 몰라요.',
    pinSettingLink: '두 기록에서 같은 설정으로 이어져요.',
    pinSettingGap: '두 기록이 같은 설정을 가리키는지는 몰라요.',
    pinOtherSetting: '둘 다 훅 설정이지만, 서로 다른 설정이에요.',
    pinOtherDeclaration: '둘 다 훅을 선언했지만, 서로 다른 선언이에요.',
    pinObservedOnce: time => '관측 한 번 · ' + time,
    traceLift: 'Space로 들고, 화살표로 옮겨 Space로 놓아요.',
    traceBeside: '옆 설정과',
    traceEarlier: '다른 때와',
    traceKey: 'Space로 들기',
    traceTimeDrop: '시간선의 점 하나에 놓아 보세요.',
    traceSettingDrop: 'Antigravity에 놓아 보세요.',
    traceAt: time => time + ' · 놓으면 견줘요.',
    traceFrames: (a, b) => {
      if (![a, b].every(t => typeof t === 'string' && /^\d{4}\.\d\d\.\d\d \d\d:\d\d$/.test(t))) return '';
      const [first, last] = [a, b].sort();
      if (first === last) return '구성 시각 둘 다 ' + first.slice(5);
      const start = first.slice(0, 4) === last.slice(0, 4) ? 5 : 0;
      const end = first.slice(0, 10) === last.slice(0, 10) ? 11 : start;
      return '구성 시각 ' + first.slice(start) + ' · ' + last.slice(end);
    },
    traceSetting: '놓으면 두 설정을 견줘요.',
    tracePair: '두 구성을 포갰어요.',
    traceSameObservation: '한 번 본 같은 기록이에요',
    traceCoincident: '시각만 같아요. 같은 관측인지는 몰라요.',
    traceDistinct: '서로 다른 훅 설정이에요',
    traceContinued: '같은 기기를 다른 때 봤어요',
    traceUncertain: '같은 기기인지 확실하지 않아요',
    traceOpen: '자세히 보기',
    traceRelease: '누르면 자세히, 떼면 되돌아가요.',
    traceClock: '다른 시점의 기기와 견주기',
    traceTypes: '다른 설정과 견주기',
    reusedObservation: '한 번 확인한 기록이에요. 그 뒤 바뀌었는지는 몰라요.',
    coincidentObservation: '시각만 같아요. 같은 관측인지는 몰라요.',
    compareNext: '시간을 옮겨 같은 블록을 하나 더 놓아 보세요',
    compareStack: '포개 보기', compareDrag: '한쪽을 다른 쪽으로 끌어 보세요',
    compareCheck: '서로 다른 확인 단계', compareTogether: '같은 시각 · 다른 확인 단계',
    compareResult: '표시된 결과가 같아요', compareMissing: '비교할 관측 기록이 부족해요',
    compareEvent: '수신과 인용은 따로 확인해요',
    compareValue: (a, b) => a + ' ↔ ' + b,
    checkHint: '활성을 승인에 포개 보세요', checkOnly: '기록만 움직여요',
    checkEmpty: '수신·이행', checkAbsent: '이 기록엔 없음',
    checkCounts: (approval, activation) => '승인 ' + approval + '개 · 활성 ' + activation + '개',
    checkDifferent: '개수가 달라요', checkSame: '개수만 같아요 · 같은 명령인지는 몰라요',
    checkUnable: '두 단계의 개수를 함께 확인할 수 없어요',
    activityTitle: '이 작업 폴더 · 최근 14일', activityScope: '서로 다른 기록 4가지 · 직접 시험한 횟수도 포함',
    activityMissing: '횟수 기록이 연결되지 않았어요', activityNoZero: '0회라는 뜻이 아니에요',
    activityEmpty: '최근 14일 기록이 없어요', activityEmptyLimit: '안내가 없었는지는 몰라요',
    activityOpen: '쪽지 4장 꺼내기', activityClose: '쪽지 모두 넣기',
    activityHint: '쪽지를 누르거나 위로 끌어 맞대 보세요',
    activityLabels: { guidancePrepared: '안내 준비', directiveReplaced: '조건 교체',
      delegationChecked: '위임 전 대조', delegationConflict: '충돌 경고' },
    activityCount: n => n + '회', activityUnknown: '기록 없음',
    activityHelp: {
      guidancePrepared: '안내를 준비한 횟수예요. AI가 받았는지, 따랐는지는 몰라요.',
      directiveReplaced: '조건을 바꿔 넣은 횟수예요. AI가 새 조건을 따랐는지는 몰라요.',
      delegationChecked: '일을 맡기기 전에 조건을 견준 횟수예요. 맡은 쪽이 받았는지는 몰라요.',
      delegationConflict: '어긋난 조건을 알린 횟수예요. 해결됐는지는 몰라요.',
    },
    activityRelated: engine => (engine || '') + ' 위키 훅과는 작업 폴더만 같아요. 이 훅의 횟수인지는 몰라요.',
    activityAttribution: '어느 대화의 횟수인지는 적혀 있지 않아요',
    activityNotReceipt: 'AI가 받았는지, 따랐는지는 몰라요.',
    activityUTC: 'UTC 날짜',
    bundleName: '질문에 붙이려고 준비한 횟수',
    bundleScope: '공통 훅과 Antigravity를 함께 셌어요. 위 시간선과 별개예요.',
    bundleLabels: { hookEvidence: '훅 근거', composition: '구성', design: '설계' },
    bundlePrompt: '속지를 당기면 횟수가 보여요.',
    bundleHelp: '질문에 붙일 준비를 한 횟수예요. AI가 받았는지, 답에 반영했는지는 이 집계에 없어요.',
    bundlePair: '같은 질문에 쓰려던 것인지는 알 수 없어요. AI가 받았는지, 답에 썼는지도 이 숫자에 없어요.',
    bundleFull: '한 장을 넣으면 꺼낼 수 있어요.',
    bundleMoment: '합계라서 한 시점에 둘 수 없어요.',
    bundleEngine: engine => '공통과 Antigravity를 함께 센 횟수라 ' + engine + ' 몫을 따로 알 수 없어요.',
    bundleDecision: '판단 준비 집계', bundleEmpty: '아직 기록이 없어요',
    bundleCount: n => '준비 ' + n + '회',
    bundleRepeat: n => '이미 준비 ' + n + '회', bundleMissing: (n, separate) => (separate ? '별도로 ' : '') + '준비 못 함 ' + n + '회',
    bundleJoin: '속지 맞대기', bundleSeparate: '다시 떼기',
    bundleLimit: '같은 질문에 쓰려던 것인지, AI가 받았거나 답에 썼는지는 알 수 없어요.',
    bundleDifference: (first, second) => {
      if (first.prepared === second.prepared) return first.label + (first.key === 'composition' ? '과 ' : '와 ')
        + second.label + '의 준비 횟수가 같아요.';
      const [more, less] = first.prepared > second.prepared ? [first, second] : [second, first];
      return more.label + (more.key === 'composition' ? '이 ' : '가 ') + less.label + '보다 '
        + (more.prepared - less.prepared) + '회 많아요.';
    },
    bundleReturn: '속지 넣기', bundleTake: '속지 꺼내기',
    routeTitle: '자료를 어떻게 골랐나',
    routeNames: { prompt: '질문 자료 고르기', assignment: 'T3에 따로 맡기기', delegation: '안에서 나눠 맡기기' },
    routeShort: { prompt: '질문 자료', assignment: 'T3', delegation: '내부 위임' },
    routeTagNames: {
      local: '이 컴퓨터에서 고름', priority: '직접 지시 등 우선', model: '모델이 고름', fallback: '실패 후 이 컴퓨터에서 고름',
      attempted: '중계 시도', blocked: '보내기 전에 멈춤', answered: '유효한 답 확인', unconfirmed: '모델에 전달됐는지 모름',
      invalidReply: '답 형식이 맞지 않음',
    },
    routeHints: {
      local: '이 컴퓨터에서 위키 자료를 골랐어요. 별도로 질문에 대한 반응을 분류했을 수도 있어요.',
      priority: '직접 지시나 정정이 있어 설정이 켜져 있어도 이 컴퓨터에서 먼저 판단했어요.',
      model: '모델의 답으로 위키 자료를 골랐어요. 아무 자료도 고르지 않은 답도 포함해요.',
      fallback: '모델로 자료를 고르지 못해 이 컴퓨터에서 다시 골랐어요.',
      attempted: '앱의 중계에 요청을 시도했어요. 외부 모델에 도착했다는 뜻은 아니에요.',
      blocked: '한도나 연결 상태 등으로 보내기 전에 멈춘 단계가 있어요.',
      answered: '한 단계 이상에서 유효한 답을 받았어요. 다른 단계는 실패했을 수도 있어요.',
      unconfirmed: '답을 확인하지 못한 단계가 있어요. 외부 전송 여부도 이 기록으로 판단할 수 없어요.',
      invalidReply: '사용량은 보고됐지만 답으로 쓰지 못했어요.',
    },
    routeScope: '이 작업 폴더에서 본 기록이에요. 봉투에서 종이를 꺼내 보세요.',
    routeEmpty: '기록 없음', routeMissing: '기록이 없어 견줄 수 없어요.',
    routeSetting: '그때 본 설정', routeOn: '켜짐', routeOff: '꺼짐',
    routePast: '지금 설정과 다를 수 있어요.',
    routeMethod: '어떻게 골랐나', routeRelay: '중계 기록',
    routeOrder: '당기면 뜻이 보여요. 다른 봉투에 대면 같은 항목을 견줘요.',
    routeNoObservation: '이 기간에 확인한 기록이 없어요. 설정이 꺼져 있었는지는 알 수 없어요.',
    routeOverlap: '한 번의 판단에 여러 꼬리표가 붙을 수 있어요.',
    routeLimit: '고른 결과를 작업하는 AI가 받았는지, 그대로 따랐는지는 알 수 없어요.',
    routeSeparate: '비교한 꼬리표 떼기',
    routeValue: (name, n) => name + ' ' + n + '회',
    entryTitle: '실행 전에 도착한 요청',
    entryNames: {
      command: '직접 명령', functionsWrapper: '감싼 코드', read: '읽기', edit: '편집',
      delegate: '내부 위임', t3Delegate: 'T3 독립 배정', t3Followup: 'T3 후속',
    },
    entryPull: '끝을 당겨 보세요', entryFold: '접기', entryMissing: '기록 없음',
    entrySeparate: '위 봉투와 따로 센 기록이에요.',
    entryLimit: '실행됐는지, 끝났는지, 몇 명이 일했는지는 몰라요.',
    entryHint: '칸을 짚으면 횟수가 보여요. 손잡이를 누르면 접혀요.',
    entryKeys: '화살표로 한 칸씩, Esc로 접어요.',
    entryValue: n => '요청 ' + n + '회',
    entryPosition: (what, value, pos, total) => what + ', ' + value + ', ' + total + '칸 중 ' + pos + '번째',
    activityReadAt: '조회',
    checkUnstack: '승인과 활성 기록 나란히 보기', checkStack: '활성과 승인 기록 포개기',
    compareSource: '각 블록을 누르면 해당 기록으로 이동해요',
    compareSeparate: '실제 수신은 세션 기록에서 확인해요',
    sameConcept: '같은 개념', showHere: '이 시점으로 이동',
    put: (name) => name + ' 탁자에 놓기', removePin: (name) => name + ' 탁자에서 빼기',
    placeLabel: (name, time) => name + ' · ' + time,
    admission: '승인', active: '활성', listed: '목록', receiptLabel: '위키 수신', citationLabel: '제목 인용',
    checkedStages: (name, stages) => name + ' 훅 · ' + stages.join(' · ') + ' 확인',
    mixedEvidence: '파일에 적힌 설정과 세션에서 확인한 기록이 함께 있어요.',
    confirmedStage: (name, stage) => name + ' · ' + stage,
    verified: '확인됨',
    instant: (index, count) => (index + 1) + ' / ' + count,
    listMark: (engine) => engine + ' 훅 목록',
    holdLayer: '층 벌리기',
    separate: '물리·가상 층 벌리기', reunite: '층 모으기',
    physicalLayer: '손으로 만질 수 있는 기계',
    virtualLayer: '기계 안에서 움직이는 것',
    index: '시점별 기록과 근거',
    versions: '같은 시점의 기록',
    empty: '이 시점의 기록이 없습니다.',
    emptyTree: '이 기록에는 하위 구성이 없습니다.',
    unpaired: '견줄 기록이 없습니다.',
    unlinked: '항목 간 연결이 없어 변화를 확인할 수 없습니다.',
    noChanges: '연결된 항목에 변경 기록이 없습니다.',
    placementChange: '위치 이동',
    uncertain: '양쪽에 있음 · 같은 항목인지는 미확인',
    noLink: (label) => label + '에 대응하는 항목은 이 시점에 연결되지 않았습니다.',
    expected: '계획에서 바뀔 것',
    seePlan: '계획 보기',
    noRecord: '기록 없음',
    emptySlot: Object.freeze({ past: '남아 있는 과거 기록이 없어요', present: '현재 기록이 없어요', future: '적어 둔 계획이 없어요' }),
    noItem: '이 항목 기록 없음',
    noMatch: '이 항목의 연결 미확인',
    itemCount: (n) => n + '개',
    subjects: (n) => n + '개 주제',
    manifestTitle: '개발 위키 훅 등록 선언',
    manifestScope: '설정 파일에 적힌 것만 확인 · 설치와 실행은 이 기록에 없음',
    sessionTitle: 'Codex 세션의 훅 목록',
    session: (v) => 'Codex' + (v ? ' ' + v : '') + ' 세션',
    listTitle: '그 세션의 훅 목록',
    listResult: Object.freeze({ yes: '이 목록에 표시됨', no: '이 목록에서 보이지 않았음', unknown: '목록에 표시됐는지 미확인' }),
    listLimit: '이 기록만으로 설치, 지원, 실행 여부와 지금 상태는 알 수 없습니다.',
    listRest: '다른 항목은 이 기록에 없음',
    openPlaces: (n) => '다른 자리 ' + n + '곳 펼치기',
    onePlace: (name, when) => when + ' · ' + name + ' 보기',
    placeNote: '개념이 같아도 이어진 것은 아니에요.',
    goPlace: '이동', placePreview: '미리 보기', placeOrigin: '선택한 위치', ordinal: (n) => n + '번째',
    numberAt: (label, n) => label + ' · ' + n + '번째',
    returnOrdinal: (time, n) => (time ? time + ' · ' : '') + n + '번째로 돌아가기',
    returnTo: (label) => '돌아가기 · ' + label,
    close: '닫기',
    sessionScope: (v) => 'Codex' + (v ? ' ' + v : '') + ' 세션에서 확인 · 훅 실행 여부는 별도',
    providers: Object.freeze({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }),
    workspace: '관측한 작업 환경',
    workspaceHooks: '작업 환경의 위키 훅 설정',
    machine: (model) => 'Mac · 모델 ' + model,
    os: (version) => 'macOS ' + version,
    node: (version) => 'Node.js ' + version,
    machineConcept: '컴퓨터', osConcept: '운영체제', runtimeConcept: '실행 환경',
    machineType: '기기', softwareType: '소프트웨어', settingsType: '설정 기록',
    declared: '설정 파일에서 등록 선언만 확인',
    declarations: '설정 파일에 적힌 것',
    hookTitle: (name) => name + '의 개발 위키 훅',
    hookSetting: (name) => name + '의 작업 폴더 훅 설정',
    hookDelivery: (name) => name + '의 위키 훅 실행 기록',
    checkName: (subject, aspect) => subject + ' · ' + aspect + ' 여부',
    receipt: (name) => name + '에서 위키 근거 수신',
    citation: (name) => name + ' 답변의 위키 제목 인용',
    turnTitle: '위키가 답변에 닿기까지',
    receiptLimit: '해당 세션에서 받은 기록입니다. 다른 세션의 수신 여부는 별도로 확인합니다.',
    citationLimit: '답변에서 위키 글의 제목을 확인했습니다. 해석의 정확성은 별도로 확인합니다.',
    sessionSetting: (name, aspect) => name + ' 위키 훅 ' + aspect,
    settingLimit: '이 목록을 확인한 시점의 상태입니다. 실제 수신은 세션 기록에서 확인합니다.',
    modelObserved: '기기 모델 확인', versionObserved: '버전 확인',
    executionObserved: '실행 확인',
    hookConcept: '훅(hooks)',
    declarationOf: (name) => name + '의 등록 선언',
    recordHere: '이 기록',
    onlyIn: (when) => when + '에만 기록',
    unnamedTime: '시각 기록 없음',
    requiredBy: '상위 구성',
    also: (n) => '외 ' + n + '개',
    comparison: '바뀐 점', difference: '기록 차이',
    travel: '선택한 층의 변화', linkedRecords: '기록 연결',
    visitStep: (time, name) => time + ' · ' + name + ' 보기',
    revisit: (time) => time + ' 다시 보기',
    sameMinuteStep: (time, index) => time + ' · ' + index + '번째',
    changes: (count) => '지난 기록과 ' + count + '가지가 다릅니다.',
    continued: (count) => '이어진 항목 ' + count + '개',
    from: '이전', to: '선택한 기록', proposed: '계획한 변경',
    previous: '기준 기록', previousMissing: '기준 기록을 볼 수 없습니다.',
    evidence: '근거', selectEvidence: (label) => label + ' 근거 보기',
    proofSource: Object.freeze({
      readme: 'README', release_notes: '릴리스 노트', manual: '사용 설명서', definition: '개념 정의',
      roadmap: '계획 문서', manifest: '등록 파일', inspection: '설정 확인', device: '장치 확인', runtime: '실행 환경 확인',
    }),
    scope: Object.freeze({
      workspace: '작업 공간', session: '세션', platform: '플랫폼', simulation: '시뮬레이션', device: '장치',
    }),
    aspect: Object.freeze({
      support: '지원', declaration: '훅 등록 선언', implementation: '구현', installation: '설치', trust: '신뢰',
      activation: '활성화', execution: '실행', presence: '존재', receipt: '위키 근거 수신', citation: '답변의 위키 제목 인용',
    }),
    outcome: Object.freeze({ yes: '확인됨', no: '없음', unknown: '미확인' }),
    assertion: Object.freeze({ yes: '있음', no: '없음', unknown: '미확인' }),
    noProof: '공개된 확인 근거 없음',
    stale: '원본이 달라져 다시 확인해야 합니다.',
    simulated: '시뮬레이션 기록 · 실제 확인 전',
    declarationOnly: '설정 파일에서 등록 선언만 확인했습니다. 설치와 실행은 이 기록에 없습니다.',
    installedOnly: '설치를 확인한 기록입니다. 실행은 별도 확인이 필요합니다.',
    limited: '기록에 포함된 항목만 확인했습니다.',
    documents: '문서에 적힌 내용', stateConflict: '관측과 문서 내용이 다릅니다.',
    plannedProof: '계획을 기록한 시각',
    observationTime: '관측 시각',
    snapshotProof: '구성 항목별 확인 기록',
    recordedProof: '기록 시각',
    observed: '관측 기록', historical: '과거 기록', recorded: '기록',
    recordedAt: (time) => time + ' 기록', capturedAt: (time) => time + ' 관측',
    pieceCheckedAt: (clock, time) => (clock.slice(0, 4) === time.slice(0, 4) ? clock.slice(5) : clock) + ' 확인',
    plannedAt: (time) => '계획 근거를 기록한 시각 · ' + time,
    example: '설계 예시', unknownSource: '출처 기록 없음',
    plan: '계획', cancelled: '취소된 계획', deferred: '보류된 계획',
    document: '문서에 적힘 · 실제 확인 기록 없음',
    concept: '개념', occurrence: '이 구성에서의 위치', links: '연결 관계',
    other: (label, count) => label + ' · 같은 개념의 다른 자리 ' + count + '곳',
    trail: '구성 경로', home: '전체 구성', more: '더 보기', back: '한 단계 위로',
    childCount: (n) => '하위 항목 ' + n + '개',
    openPart: (label) => label + ' 자세히',
    recordCount: (n) => '기록 ' + n + '개',
    version: (i) => '기록 ' + i,
    updates: '새로 확인된 기록이 있습니다.', latest: '보기',
    pinAdded: '남겼어요', pinRemoved: '뺐어요', undoPin: '되돌리기',
  }),
  debugToggle: '진단',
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
    ...ONTOLOGY_SHARED_COPY.relTime,
    dateShort: (m, d) => `${m}월 ${d}일`,
    dateFull: (y, m, d) => `${y}.${m}.${d}`,
  }),
  sourceMeta: (when, room) => [when, room].filter(Boolean).join(' · '),
  quotedBy: (who) => `${who}의 말`,
  originalQuoteLabel: '원래 한 말',
  searchPlaceholder: '기억 검색',
  searchAriaLabel: '기억 검색',
  emptySearch: (q) => `'${q}'에 해당하는 기억이 없습니다.`,
  clearSearch: '검색 초기화',
  searchSummary: (topics, items) => `주제 ${topics}개 · 기억 ${items}건`,
  filterAll: '전체',
  filterConflicts: (n) => `충돌 ${n}`,
  hideSuperseded: '옛 값 숨기기',
  showSuperseded: (n) => `옛 값 보기 (${n})`,
  filterEmpty: '해당 조건의 기억이 없습니다.',
  clearFilter: '필터 해제',
  refresh: '새로고침',
  refreshing: '불러오는 중…',
  recentChanges: (n) => `최근 변경 ${n}`,
  recentChangesTitle: '최근 변경 기록',
  recentChangesEmpty: '아직 변경 기록이 없습니다.',
  revertChange: ONTOLOGY_SHARED_COPY.revert,
  revertingChange: ONTOLOGY_SHARED_COPY.reverting,
  revertedMark: ONTOLOGY_SHARED_COPY.reverted,
  revertFailed: '되돌리지 못했습니다. 다시 시도해 주세요.',
  conflictBadge: (n) => `충돌 ${n}`,
  backToList: '← 목록으로',
  wikiTabLabel: '기억',
  wikiTabHint: '에이전트 기억(Wiki)과 권한 격리·망각 상태를 확인합니다',
  wikiTitle: '에이전트 기억',
  wikiRecordsCount: (n) => `기록 ${n}건`,
  wikiQuarantinedCount: (n) => `권한 격리 ${n}건`,
  wikiExpiredCount: (n) => `만료 ${n}건`,
  wikiStaleCount: (n) => `오래된 참조 ${n}건`,
  wikiKinds: Object.freeze({
    file: '파일',
    command: '명령',
    page: '기록',
    decision: '결정',
    todo: '할 일',
    topic: '주제',
    event: '사건',
    memory: '기억',
  }),
  wikiLoading: '에이전트 기억을 불러오는 중입니다...',
  wikiOffline: '브리지 연결을 확인하면 에이전트 기억을 바로 불러옵니다.',
  wikiEmpty: '아직 기록된 에이전트 기억이 없습니다. 파일 변경, 웹 이동, 터미널 실행 같은 객관적 사실이 자동으로 쌓입니다.',
  wikiOrgShare: '조직 공유',
  wikiOrgShared: '공유됨',
  wikiOrgShareReason: '사용자 승인 공유',
  wikiOrgShareDone: () => '조직과 공유했습니다.',
  wikiOrgShareFail: '조직 공유를 완료하지 못했습니다.',
  wikiOrgShareErr: '조직 공유 요청 중 연결을 확인해 주세요.',
  wikiForget: '완전 망각',
  wikiForgetDone: () => '기억을 지웠습니다.',
  wikiForgetPending: '목록에서 지웠습니다. 저장된 기록을 정리하고 있습니다.',
  wikiForgetFail: '기억 삭제를 완료하지 못했습니다.',
  wikiForgetErr: '기억 삭제 요청 중 연결을 확인해 주세요.',
  wikiInspectOpen: '상세 보기',
  wikiInspectClose: '접기',
  wikiInspectLoading: '세부 근거를 불러오는 중입니다...',
  wikiInspectSourceLabel: '출처 근거',
  wikiInspectRevisionLabel: (n) => `수정 이력 ${n}건`,
  wikiInspectEmptyBody: '추가 본문 없이 요약만 기록된 항목입니다.',
  wikiEventDetail: formatWikiEventDetail,
  wikiEventRow: formatWikiEventRow,
  wikiInspectQuarantined: '권한이 회수되어 상세 내용을 표시할 수 없습니다.',
  wikiEditOpen: '수정',
  wikiEditSave: '저장',
  wikiEditCancel: '취소',
  wikiEditPlaceholder: '수정할 내용을 입력하세요...',
  wikiEditReason: '사용자 직접 수정',
  wikiEditDone: () => '기억을 수정해 새 이력으로 저장했습니다.',
  wikiEditFail: '기억 수정을 저장하지 못했습니다.',
  wikiEditSecretBlocked: '비밀번호나 인증 키 같은 보안 정보는 기억에 저장할 수 없습니다.',
  wikiSearchEmpty: (q) => `"${q}"에 맞는 에이전트 기억이 없습니다.`,
  // Whose memory it is, when the list holds the memory of more than one Agent (flag EGDESK_WIKI_AGENT_READ).
  wikiAgentFilterAria: 'Agent별로 보기',
  wikiAgentAll: '전체',
  wikiAgentShared: ONTOLOGY_SHARED_COPY.scopeCommon,
  wikiAgentUnknown: ONTOLOGY_SHARED_COPY.unknownAgent,
  // What was put right in the background (flag EGDESK_MEMORY_UPKEEP): why, and the way back.
  upkeepViewAria: '기억 보기 전환',
  upkeepActive: '활성 기억',
  upkeepTidied: (n) => (n > 0 ? `자동 정리 ${n}` : '자동 정리'),
  upkeepReasons: Object.freeze({
    expired: '기한 지남',
    duplicate: '중복 정리',
    source_missing: '원본 파일 없음',
    said_outdated: '대화로 바뀜',
    replace: '바뀐 내용 반영',
    conflict: '서로 다른 내용 표시',
    other: '자동 정리',
  }),
  upkeepBefore: (value) => `이전: ${value}`,
  upkeepAgainst: (value) => `다른 내용: ${value}`,
  upkeepUndo: ONTOLOGY_SHARED_COPY.revert,
  upkeepUndoOf: (label) => `${ONTOLOGY_SHARED_COPY.revert}: ${label}`,
  upkeepUndoing: ONTOLOGY_SHARED_COPY.reverting,
  upkeepUndone: '되돌림 완료',
  upkeepFactBack: '되살렸어요. 다음부터 자동으로 치우지 않아요.',
  upkeepPageBack: '되살렸어요.',
  upkeepValueBack: '이전 내용으로 되돌렸어요.',
  upkeepChangedSince: '그 뒤에 바뀐 내용이 있어 바로 되돌릴 수 없어요. 목록에서 직접 고쳐 주세요.',
  upkeepUndoFailed: '되돌리지 못했습니다. 다시 시도해 주세요.',
  upkeepLoading: '자동으로 정리한 기억을 불러오는 중입니다...',
  upkeepFailed: '자동으로 정리한 기억을 불러오지 못했어요. 새로고침을 눌러 주세요.',
  upkeepEmpty: '자동으로 정리한 기억이 없어요. 기한이 지났거나 겹치는 기억을 치우면 여기에 모여요.',
  upkeepSearchEmpty: (q) => `자동으로 정리한 기억 중에 "${q}"에 맞는 것이 없어요.`,
  upkeepNoticeSeen: '확인함',
  upkeepNoticeSeenFailed: '확인한 것으로 남기지 못했어요. 다시 눌러 주세요.',
  upkeepNoticeMore: (n) => `외 ${n}건 더 있어요`,
  wikiFormatSource: (srcRef) => {
    const raw = String(srcRef || '').trim();
    if (!raw) return '';
    if (raw.startsWith('terminal://')) return '터미널';
    if (raw.startsWith('task://')) return '진행 중인 일';
    if (raw.startsWith('file://')) {
      const tail = raw.slice(7).split('/').slice(1).filter(Boolean).pop();
      return tail ? `문서 · ${redactSensitiveText(tail)}` : '문서';
    }
    if (raw.startsWith('drive://')) {
      const tail = raw.split('/').filter(Boolean).pop() || raw;
      return `공유 드라이브 · ${tail}`;
    }
    if (/^https?:\/\//i.test(raw)) {
      try {
        return `웹 · ${new URL(raw).hostname}`;
      } catch {
        return '웹';
      }
    }
    return raw;
  },
});

// The event bus stores structured evidence, including internal handles. The
// person's page editor must never pass through these display-only helpers.
function formatWikiEventRow(item) {
  const src = String(item?.sourceRef || '');
  const title = String(item?.title || '').trim();
  const summary = String(item?.summary || '').trim();
  if (src.startsWith('task://')) return { title: '작업 계속 진행', summary: '' };
  if (src.startsWith('terminal://')) {
    return { title: title.startsWith('터미널 종료') ? '터미널 종료' : '명령 실행', summary: '' };
  }
  if (/^https?:\/\//i.test(src) && title.startsWith('웹 이동:')) {
    const url = sanitizeChatDropUrl(src);
    return { title: url ? '웹 이동: ' + url : '웹 이동', summary: '' };
  }
  return { title: title || '활동 기록', summary: summary === title ? '' : summary };
}

function formatWikiEventDetail(body) {
  const raw = String(body || '').trim();
  if (!/^[{[]/.test(raw)) return raw;
  let event;
  try { event = JSON.parse(raw); } catch { return ''; }
  const payload = event?.payload || {};
  const exitCode = Number.isInteger(payload.exitCode) ? ' 종료 코드 ' + payload.exitCode : '';
  let sentence;
  switch (event?.topic) {
    case 'browser.navigated': sentence = '웹 페이지를 열었어요.'; break;
    case 'browser.loaded': sentence = '웹 페이지를 불러왔어요.'; break;
    case 'file.changed': {
      const name = String(payload.relativePath || '').split(/[\\/]/).pop();
      sentence = name ? '파일 ‘' + redactSensitiveText(name) + '’에 변경이 있었어요.' : '파일이 변경됐어요.';
      break;
    }
    case 'user.action': sentence = '사용자가 작업을 계속 진행했어요.'; break;
    case 'terminal.exit': sentence = '터미널이 종료됐어요.' + exitCode; break;
    case 'command.completed': sentence = '명령 실행이 끝났어요.' + exitCode; break;
    default: return '';
  }
  const when = formatHumanTime(event.at);
  return when ? when + ' · ' + sentence : sentence;
}

/**
 * What the upkeep put away or changed, for the '기억' tab: one row per memory, the newest first. Left out are what the person did, what has no words (it may not be shown) and the earlier value of
 * a change, which stands in the row of the new one. undo is the request that takes it back, null when that would not work now; source is the item it was made of.
 */
export function buildUpkeepRows({ changes, pages } = {}) {
  const H = ONTOLOGY_HUMAN_MAP_TEXT, why = H.upkeepReasons, rows = [];
  const reasonOf = (reason) => (typeof reason === 'string' && Object.hasOwn(why, reason) ? why[reason] : why.other);
  for (const change of Array.isArray(changes) ? changes : []) {
    for (const item of Array.isArray(change?.items) ? change.items : []) {
      const back = item?.actionKind === 'restore_fact';
      if (!item?.label || !(back || item.actionKind === 'revert_change')) continue;
      rows.push({
        key: `${change.changeId}:${item.id}`, at: change.at, title: item.label, about: item.aboutLabel || '',
        reason: change.kind === 'expire_overdue' ? why.expired : reasonOf(back ? item.reason : item.mode),
        detail: item.oldValue ? H.upkeepBefore(item.oldValue) : item.otherValue ? H.upkeepAgainst(item.otherValue) : '',
        undone: Boolean(item.undone || change.revertedAt || item.currentStatus === 'reverted' || (back && item.currentStatus === 'active')),
        undo: item.canUndo !== true || item.undone ? null
          : back ? { kind: 'fact', path: 'upkeep/restore', body: { factId: item.id }, done: H.upkeepFactBack } : { kind: 'value', path: 'log/revert', body: { changeId: change.changeId }, done: H.upkeepValueBack },
        source: item,
      });
    }
  }
  for (const page of Array.isArray(pages) ? pages : []) {
    if (!page?.title) continue;
    rows.push({
      key: `page:${page.agentId}:${page.pageId}`, at: page.at, title: page.title, about: page.agentLabel || '', reason: reasonOf(page.reason), detail: '', undone: Boolean(page.undone || page.backAt),
      undo: page.canUndo !== true || page.undone ? null : { kind: 'page', path: 'upkeep/restore', body: { agentId: page.agentId, pageId: page.pageId }, done: H.upkeepPageBack }, source: page,
    });
  }
  const when = (row) => Date.parse(row.at) || 0;
  return rows.sort((a, b) => when(b) - when(a));
}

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
  if (!isValidOntologyDateMs(ms)) return '';
  const now = isValidOntologyDateMs(nowMs) ? nowMs : Date.now();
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
  if (!Number.isFinite(d.getTime()) || !Number.isFinite(ref.getTime())) return '';
  if (d.getFullYear() === ref.getFullYear()) return T.dateShort(d.getMonth() + 1, d.getDate());
  return T.dateFull(d.getFullYear(), d.getMonth() + 1, d.getDate());
}

function resolveHumanRoomLabel(roomName, conversationId, resolveRoomName) {
  const direct = str(roomName);
  if (direct && !looksLikeInternalKey(direct) && !GENERIC_ROOM_NAMES.has(direct)) return direct;
  if (typeof resolveRoomName === 'function' && conversationId) {
    try {
      const resolved = str(resolveRoomName(conversationId));
      if (resolved && !looksLikeInternalKey(resolved)) return resolved;
    } catch { /* fallback below */ }
  }
  if (direct && !looksLikeInternalKey(direct)) return direct;
  return ONTOLOGY_HUMAN_MAP_TEXT.unknownRoom;
}

export function buildHumanProvenance(evidence, { resolveRoomName = null, nowMs = Date.now(), vpcSources = null } = {}) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT;
  const ev = evidence && typeof evidence === 'object' ? evidence : {};
  const entries = Array.isArray(ev.logEntries) ? ev.logEntries : [];
  const hasEntries = entries.length > 0;
  const activeEntries = hasEntries ? entries.filter((e) => e && !e.reverted) : [];
  const activeEntry = hasEntries ? (activeEntries[0] || null) : null;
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
  if (hasEntries) {
    for (const entry of activeEntries) {
      for (const span of Array.isArray(entry.evidence) ? entry.evidence : []) pushQuote(span?.quote);
    }
    if (!rawQuotes.length) {
      for (const entry of activeEntries) pushQuote(entry.messageSnippet);
    }
  } else {
    for (const span of Array.isArray(ev.quotes) ? ev.quotes : []) pushQuote(span?.quote);
    if (!rawQuotes.length) {
      for (const snip of Array.isArray(ev.messageSnippets) ? ev.messageSnippets : []) pushQuote(snip);
    }
  }
  const quotes = rawQuotes.slice(0, 2);

  const conversationId = hasEntries
    ? (str(activeEntries.find((e) => str(e.conversationId))?.conversationId) || null)
    : (str(ev.conversationId) || null);
  const answerId = hasEntries
    ? (str(activeEntries.find((e) => str(e.answerId))?.answerId) || null)
    : (str(ev.answerId) || null);
  const rawRoomName = hasEntries
    ? (str(activeEntries.find((e) => str(e.roomName))?.roomName) || null)
    : ev.roomName;
  const vpcProvenance = resolveVpcProvenanceDescriptor(ev, { vpcSources });
  if (vpcProvenance) {
    const isPurged = vpcProvenance.status === 'purged';
    const roomLabel = formatVpcSourceTitle(vpcProvenance);
    const originLine = T.sourceMeta(whenLabel, roomLabel) || roomLabel;
    return {
      isSeed: false,
      whenLabel,
      roomLabel,
      originLine,
      quotes: isPurged ? [] : quotes,
      conversationId,
      answerId,
      canJump: isPurged ? false : Boolean(conversationId && answerId),
      ...(isPurged ? { sourceDeleted: true } : {}),
      ...(typeof vpcProvenance.candidateOnly === 'boolean' ? { candidateOnly: vpcProvenance.candidateOnly } : {}),
      ...(vpcProvenance.recordKind ? { recordKind: vpcProvenance.recordKind } : {}),
      vpcProvenance,
    };
  }
  const isDirectOrigin = (() => {
    for (let i = activeEntries.length - 1; i >= 0; i -= 1) {
      const k = str(activeEntries[i]?.kind);
      if (k === 'person_edit') return ONTOLOGY_AGENCY_TEXT.directEditOrigin;
      if (k === 'person_record') return ONTOLOGY_AGENCY_TEXT.directRecordOrigin;
      const src = str(activeEntries[i]?.source || activeEntries[i]?.provenance?.source).toLowerCase();
      if (src === 'ontology-person-edit' || src === 'ontology-ui-person-edit') return ONTOLOGY_AGENCY_TEXT.directEditOrigin;
      if (src === 'ontology-person-record' || src === 'ontology-ui-person-record' || src === 'manual' || src === 'user_direct') return ONTOLOGY_AGENCY_TEXT.directRecordOrigin;
    }
    return '';
  })();
  const isSeed = isDirectOrigin
    ? false
    : (hasEntries
      ? (activeEntries.length === 0 || Boolean(ev.isSeed && !conversationId && !quotes.length))
      : Boolean(ev.isSeed && !conversationId && !quotes.length));
  const roomLabel = (!conversationId && !rawRoomName && isDirectOrigin)
    ? isDirectOrigin
    : (isSeed ? '' : resolveHumanRoomLabel(rawRoomName, conversationId, resolveRoomName));
  const originLine = isSeed
    ? T.seedOrigin
    : (T.sourceMeta(whenLabel, roomLabel) || roomLabel || T.unknownRoom);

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

// The reader traverses only the human map's visible snapshots. The original
// occurrence id, never a label or a concept id, identifies a place in a frame.
function readerClock(value, seconds = false) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return '';
  const d = new Date(value);
  if (!isValidOntologyDateMs(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '.' + pad(d.getMonth() + 1) + '.' + pad(d.getDate())
    + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + (seconds ? ':' + pad(d.getSeconds()) : '');
}

const publicReaderRow = row => row && !isProhibitedMemoryNode(row) && !row.hidden && !row.private && !row.secret && !row.redacted &&
  row.scope == null && row.ownerAgentId == null && row.agentProfileId == null && row.provenance == null &&
  row.workspace == null && row.wikiWorkspace == null && row.workspaceId == null && row.sourceHash == null && row.sourcePath == null;
// Only the proof itself decides a role, and the bridge sends none. A row that
// names Claude anyway must be the inspection of this checkout's own settings.
const publicReaderProof = row => publicReaderRow(row) && (row.role !== 'claude' ||
  (row.provider === 'claude' && row.source === 'inspection' && row.aspect === 'declaration' && row.feature === 'hooks' &&
    row.target === 'workspace-settings' && row.environment === 'workspace'));
const readerUtc = at => typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(at) &&
  Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;
const observationSources = ['device', 'runtime', 'inspection', 'manifest'];

// Wait until visibility and duplicate reference checks have settled. A
// superseded composition can still point at a currently valid observation.
function attachReaderConflicts(rows, proofs, occurrences, snapshots, nodes) {
  if (!rows.some(row => Array.isArray(row?.conflicts))) return;
  const groups = new Map();
  for (const row of rows) {
    const occ = occurrences.get(row?.refId);
    if (!occ || !proofs.has(occ.refId) || occ.snapshotId !== row.snapshotId || occ.timeSlice !== 'present' ||
        occ.status !== 'observed' || !publicReaderRow(occ) || row.timeSlice !== 'present' || row.kind !== 'observation' ||
        row.stale !== false || row.environment === 'simulation' || !observationSources.includes(row.source) || !publicReaderRow(row)) continue;
    const snap = snapshots.get(occ.snapshotId), source = nodes.get(occ.evidenceId ?? occ.snapshotDocId);
    if (snap?.timeSlice !== 'present' || snap.status !== 'observed' || snap.id !== occ.snapshotDocId ||
        !source || source.about !== occ.conceptId) continue;
    // The full graph supplies the proof subject. The public reader supplies
    // display dimensions, even for proofs consumed by separate compositions.
    const dimensions = [row.feature, row.target, row.provider, row.version];
    const subject = dimensions.every(v => typeof v === 'string' && v) ? dimensions : source.subjectId;
    if (!subject) continue;
    // Masked display versions cannot identify a peer on their own. Without
    // the helper's local group, keep that occurrence separate.
    const masked = row.version === 'unversioned'
      ? (Number.isSafeInteger(row.conflictGroup) && row.conflictGroup >= 0 ? row.conflictGroup : occ.refId) : null;
    const key = JSON.stringify([subject, occ.conceptId, occ.layer, row.environment, row.aspect, masked]);
    const group = groups.get(key) ?? { visible: new Set(), pending: [] };
    group.visible.add(observationKey(row.source, row.state, row.at));
    if (Array.isArray(row.conflicts)) group.pending.push(row);
    groups.set(key, group);
  }
  for (const { visible, pending } of groups.values()) for (const row of pending) {
    const conflicts = readerConflicts(row, visible);
    if (conflicts) proofs.get(row.refId).conflicts = conflicts;
  }
}

const observationKey = (source, state, at) => JSON.stringify([source, state, at]);

// A conflict carries public evidence only. Rebuild its immutable display
// fields after transport and bind the claims to this occurrence's statements.
function readerConflicts(row, visible) {
  const matches = (side, proof) => side.source === proof.source && side.state === proof.state && side.observedAt === proof.at;
  const claim = side => ['readme', 'manual', 'release_notes'].includes(side.source) &&
    Array.isArray(row.statements) && row.statements.some(s => publicReaderRow(s) && s.kind === 'document_claim' &&
      s.timeSlice === 'present' && s.stale === false && s.aspect === row.aspect && s.environment === row.environment && matches(side, s));
  const copy = ({ source, state, observedAt }) => Object.freeze({ source, state, observedAt });
  const conflicts = new Map();
  for (const pair of row.conflicts) {
    if (!publicReaderRow(pair)) continue;
    const { kind, left, right } = pair;
    if (![left, right].every(side => publicReaderRow(side) && typeof side.source === 'string' &&
        ['yes', 'no'].includes(side.state) && readerUtc(side.observedAt)) ||
        left.state === right.state || left.source === right.source) continue;
    const valid = kind === 'claim_vs_claim' ? left.source < right.source && claim(left) && claim(right) :
      kind === 'claim_vs_observation' ? claim(left) && matches(right, row) :
        kind === 'observation_vs_observation' && left.source < right.source && (matches(left, row) || matches(right, row)) &&
          [left, right].every(side => visible.has(observationKey(side.source, side.state, side.observedAt)));
    if (!valid) continue;
    const key = [kind, left.source, right.source].join(':');
    if (!conflicts.has(key)) conflicts.set(key, Object.freeze({ kind, left: copy(left), right: copy(right) }));
  }
  if (conflicts.size) return Object.freeze([...conflicts.keys()].sort().map(key => conflicts.get(key)));
}

// A cancelled composition can still reference a plan proof dated in the
// future. Check the occurrence and the containing snapshot as well.
function isActiveReaderPlan(row, occ, snap, nodes) {
  const doc = nodes.get(occ.snapshotDocId), source = nodes.get(occ.evidenceId ?? occ.snapshotDocId);
  return row.timeSlice === 'future' && row.stale === false && occ.status === 'planned' && occ.timeSlice === 'future' &&
    snap?.status === 'planned' && snap.timeSlice === 'future' && occ.subjectId === snap.subjectId && occ.snapshotDocId === snap.id &&
    doc?.snapshotStatus === 'planned' && doc.timeSlice === 'future' && doc.snapshotId === occ.snapshotId &&
    typeof row.feature === 'string' && occ.conceptId === 'capability.' + row.feature && source?.about === occ.conceptId &&
    [row, occ, snap, doc, source, nodes.get(occ.conceptId)].every(publicReaderRow);
}

// Capability rows are a public, revision-bound projection from the bridge.
// Accept only known display tokens. A declaration never implies execution.
function describeReaderProof(row, occ, readerOnly, activePlan) {
  const { layer } = occ;
  const T = ONTOLOGY_HUMAN_MAP_TEXT.reader;
  const source = own(T.proofSource, row.source);
  const aspect = own(T.aspect, row.aspect);
  const scope = own(T.scope, row.environment);
  const outcome = own(T.outcome, row.state);
  const at = readerClock(row.at, row.aspect === 'receipt' || row.aspect === 'citation');
  const planned = row.kind === 'plan';
  if (!source || !aspect || !scope || !outcome || !at || (!planned && row.kind !== 'observation')) return null;
  const stale = row.stale === true;
  const simulation = row.environment === 'simulation';
  const label = planned ? T.plannedProof : T.observationTime;
  const sourceLine = [source, row.source === 'device' && row.environment === 'device' ? '' : scope, label + ' ' + at].filter(Boolean).join(' · ');
  let note = stale ? T.stale : simulation ? T.simulated : planned ? T.plan
    : row.state === 'yes' && row.aspect === 'declaration' ? T.declarationOnly
      : row.state === 'yes' && row.aspect === 'installation' ? T.installedOnly : '';
  const statements = [];
  for (const s of Array.isArray(row.statements) ? row.statements : []) {
    const doc = own(T.proofSource, s?.source);
    const claim = own(T.assertion, s?.state);
    const when = readerClock(s?.at);
    if (!doc || !claim || !when || s.kind !== 'document_claim' || s.aspect !== row.aspect || !publicReaderRow(s)) continue;
    const conflict = !stale && !simulation && !planned && !s.stale && row.timeSlice === 'present' && occ.timeSlice === 'present'
      && s.timeSlice === 'present' && s.state !== 'unknown' && row.state !== 'unknown' && s.state !== row.state;
    statements.push([doc, own(T.slices, s.timeSlice), when, aspect + ' ' + claim,
      s.stale ? T.stale : conflict ? T.stateConflict : ''].filter(Boolean).join(' · '));
  }
  const engine = own(T.providers, row.provider) || '';
  const version = typeof row.version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(row.version) ? row.version : '';
  const declaration = row.aspect === 'declaration' && row.feature === 'hooks' && row.target === 'egdesk-dev-wiki';
  const settings = row.aspect === 'declaration' && row.feature === 'hooks' && row.target === 'workspace-settings';
  const observed = row.kind === 'observation' && !simulation && !stale
    && (row.timeSlice === 'present' || row.timeSlice === 'past');
  const positive = observed && row.state === 'yes';
  // A role identifies what was checked. An absent list entry and a partial
  // approval still have roles. Never copy a placement key or a display label.
  let role = '';
  // Only observations supply model and version names. Plans can name the
  // concept without assigning a device role or confirming its existence.
  let name = '', concept = '', category = '', confirmed = '';
  if (engine && (declaration || settings) && layer === 'virtual' && row.environment === 'workspace') {
    if (settings && row.source === 'inspection'
        && (row.provider === 'codex' || row.provider === 'antigravity' || row.provider === 'claude')) {
      role = row.provider;
    }
    name = declaration ? T.hookTitle(engine) : T.hookSetting(engine);
    concept = T.hookConcept;
    category = T.settingsType;
    if (positive) confirmed = T.declared;
  } else if (activePlan && row.source === 'roadmap' && row.provider === 'apple' && row.environment === 'device' &&
      row.aspect === 'presence' && row.state === 'yes') {
    if (layer === 'physical' && row.feature === 'computer' && typeof row.target === 'string' && /^mac\d{1,3}-\d{1,3}$/.test(row.target)) {
      name = T.machineConcept;
    } else if (layer === 'virtual' && row.feature === 'operating-system' && row.target === 'macos' && version) {
      name = T.osConcept;
    }
  } else if (positive && row.source === 'device' && row.environment === 'device' && row.provider === 'apple' && row.aspect === 'presence') {
    const model = /^mac(\d{1,3})-(\d{1,3})$/.exec(str(row.target));
    if (model && layer === 'physical' && row.feature === 'computer') {
      role = 'host';
      name = T.machine('Mac' + model[1] + ',' + model[2]);
      concept = T.machineConcept;
      category = T.machineType;
      confirmed = T.modelObserved;
    } else if (version && layer === 'virtual' && row.target === 'macos' && row.feature === 'operating-system') {
      role = 'os';
      name = T.os(version);
      concept = T.osConcept;
      category = T.softwareType;
      confirmed = T.versionObserved;
    }
  } else if (engine && !planned && row.source === 'inspection' && row.environment === 'session' && layer === 'virtual'
      && row.feature === 'hooks' && row.target === 'codex-wiki-hooks' && row.provider === 'codex'
      && (row.aspect === 'trust' || row.aspect === 'activation')) {
    role = row.aspect === 'trust' ? 'approval' : 'activation';
    name = T.sessionSetting(engine, aspect);
    concept = T.hookConcept;
    category = T.settingsType;
    if (!stale) note = T.settingLimit;
  } else if (row.source === 'runtime' && row.environment === 'session' && layer === 'virtual') {
    if (positive && version && row.provider === 'nodejs' && row.target === 'node' && row.feature === 'runtime'
        && (row.aspect === 'presence' || row.aspect === 'execution')) {
      name = T.node(version);
      concept = T.runtimeConcept;
      category = T.softwareType;
      confirmed = row.aspect === 'execution' ? T.executionObserved : T.versionObserved;
    } else if (engine && row.feature === 'hooks' && row.aspect === 'execution' && row.target === 'wiki-hook-delivery') {
      name = positive ? T.hookDelivery(engine) : T.checkName(T.hookTitle(engine), aspect);
      concept = T.hookConcept;
      if (positive) {
        role = 'event';
        confirmed = T.executionObserved;
      }
    } else if (positive && engine && row.feature === 'hooks' && row.target === 'wiki-hook-delivery' && row.timeSlice === 'past'
        && (row.aspect === 'receipt' || row.aspect === 'citation')) {
      role = row.aspect;
      name = row.aspect === 'receipt' ? T.receipt(engine) : T.citation(engine);
      note = row.aspect === 'receipt' ? T.receiptLimit : T.citationLimit;
      concept = T.hookConcept;
      confirmed = aspect + ' ' + outcome;
    }
  }
  const hookList = row.provider === 'codex' && row.target === 'codex-hook-list' && row.feature === 'hooks'
    && row.aspect === 'presence' && row.environment === 'session' && !planned && layer === 'virtual';
  if (hookList) {
    if (row.source === 'inspection') role = 'list';
    name = T.listMark(engine);
    concept = T.hookConcept;
  }
  // Public occurrence labels contain provider, target and feature keys. Give
  // even an unfamiliar check a display name without assigning a role to it.
  if (readerOnly && !name) name = T.checkName(engine || scope, aspect);
  const { observedCount, expectedCount } = row;
  const counted = !stale && !planned && !simulation && row.source === 'inspection' && row.provider === 'codex'
    && row.environment === 'session' && layer === 'virtual' && row.feature === 'hooks'
    && (hookList || (row.target === 'codex-wiki-hooks' && ['trust', 'activation'].includes(row.aspect)))
    && Number.isSafeInteger(expectedCount) && expectedCount > 0
    && Number.isSafeInteger(observedCount) && !Object.is(observedCount, -0) && observedCount >= 0 && observedCount <= expectedCount
    && row.state === (observedCount === expectedCount ? 'yes' : observedCount === 0 ? 'no' : 'unknown');
  return {
    at: row.at, clock: at, stale, simulation, source: sourceLine, name, concept, category, confirmed, aspect,
    ...(counted ? { observedCount, expectedCount } : {}),
    ...(activePlan && row.planStatus === 'unobserved' ? { planStatus: 'unobserved' } : {}),
    role: observed ? role : '', state: row.state, verified: positive, wasPlan: planned,
    engine, declaration, settings, hookList, version,
    result: hookList ? T.listResult[row.state] : confirmed || (planned ? aspect : aspect + ' ' + outcome),
    note: hookList && !stale ? T.listLimit : note, statements,
  };
}

function readerRecordTitle(snap) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT.reader;
  if (!snap.readerOnly) return '';
  if (snap.parts.root?.readerProof?.hookList) return T.sessionTitle;
  if (snap.parts.root?.readerProof?.name) return snap.parts.root.readerProof.name;
  const children = snap.parts.all.filter((p) => !p.isRoot);
  if (snap.composite && children.length && children.every((p) => p.readerProof)) {
    if (snap.parts.root?.label === 'wiki-turn-evidence') return T.turnTitle;
    if (snap.parts.root?.label === 'local-workspace' && children.some(p => p.readerProof.category === T.machineType)) return T.workspace;
    if (snap.parts.root?.label === 'workspace-wiki-settings' && children.some(p => p.readerProof.settings)) return T.workspaceHooks;
  }
  if (snap.composite && children.length && snap.parts.root?.label === 'dev-wiki-manifests'
    && children.every((p) => p.readerProof?.declaration)) return T.manifestTitle;
  return snap.composite ? T.inventory : T.noProof;
}

function readerPartLabel(snap, part) {
  return part.readerProof?.name || (snap.readerOnly ? ONTOLOGY_HUMAN_MAP_TEXT.reader.noProof : sanitizeHumanLabel(part.label));
}

function readerProvenance(provenance, proof, fallback) {
  if (!proof && !fallback) return provenance;
  return {
    ...provenance, isSeed: false,
    originLine: proof ? [proof.source, proof.result, proof.note].filter(Boolean).join(' · ') : fallback,
  };
}

const READER_TIME_LINKS = new Set(['continues_as', 'reconfigured_as', 'migrates_to', 'replaced_by']);

// Only the checkout-bound helper can issue a comparison. Recheck its binding
// against the visible public pair without attaching raw roles or evidence IDs
// to the view. A plan's historical basis need not be this later observation.
function attachReaderPlanComparison(graph, subjectId, byKey) {
  if (graph?.readerOnly !== true || graph.schemaVersion !== 3 || graph.mapV2 !== true ||
      !/^system-[a-f0-9]{32}$/.test(subjectId) || !Array.isArray(graph.snapshots)) return;
  const live = graph.snapshots.filter(s => s?.subjectId === subjectId && s.timeSlice !== 'past');
  const plan = live.find(s => s.timeSlice === 'future' && s.status === 'planned');
  const observed = live.find(s => s.timeSlice === 'present' && s.status === 'observed');
  if (live.length !== 2 || !plan || !observed) return;
  const report = Object.getOwnPropertyDescriptor(plan, 'planComparison')?.value;
  const keys = ['observedAt', 'matched', 'total', 'relationsMatched', 'relationsTotal'];
  if (!report || typeof report !== 'object' || Array.isArray(report) || Reflect.ownKeys(report).length !== keys.length ||
      !keys.every(k => Object.getOwnPropertyDescriptor(report, k)?.value !== undefined)) return;
  const { observedAt, matched, total, relationsMatched, relationsTotal } = report;
  if (![matched, total, relationsMatched, relationsTotal].every(n => Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)) ||
      !total || total > 24 || matched > total || relationsTotal > 24 || relationsMatched > relationsTotal ||
      !readerUtc(observedAt) || !readerUtc(plan.evidenceAt) || observedAt !== observed.evidenceAt || observedAt <= plan.evidenceAt) return;

  const exposed = publicReaderRow;
  if (!exposed(graph) || !Array.isArray(graph.referenceEdges) || graph.wikiWorkspaces != null ||
      ['prohibitions', 'tombstones', 'doNotRemember', 'forbidRules'].some(field => graph[field]?.length)) return;
  const index = (rows, field) => {
    const map = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = row?.[field];
      if (id) map.set(id, map.has(id) ? null : row);
    }
    return map;
  };
  const nodes = index(graph.nodes, 'id'), occurrences = index(graph.occurrences, 'refId');
  const evidence = index(graph.readerEvidence, 'refId'), edgesById = index(graph.edges, 'id');
  const same = (a, b, fields) => fields.every(field => a[field] === b[field]);
  const explicit = e => e?.relation === 'runs_on' || e?.relation === 'implemented_by';
  const fields = ['refId', 'conceptId', 'layer', 'parentRef', 'role', 'evidenceId', 'relation', 'order', 'label'];
  const dimensions = ['feature', 'target', 'provider', 'version', 'environment', 'aspect'];
  const read = s => {
    const frame = byKey.get('snapshot:' + s.snapshotId), doc = nodes.get(s.id);
    const planned = s === plan;
    if (!frame?.readerOnly || !frame.composite || frame.partial || frame.unverified || frame.cancelled || frame.example ||
        frame.planned !== planned || frame.slice !== s.timeSlice || !exposed(s) || !exposed(doc) ||
        doc.snapshotStatus !== s.status || doc.type !== 'composite_snapshot' ||
        !same(s, doc, ['subjectId', 'snapshotId', 'rootRef', 'layer', 'timeSlice', 'evidenceAt']) ||
        !/^system\.[a-f0-9]{32}$/.test(s.rootRef) || s.id !== 'capability-' + s.rootRef ||
        s.snapshotId !== subjectId + '@' + s.rootRef.slice(7) ||
        !Array.isArray(s.occurrences) || s.occurrences.length > 25 || s.occurrences.length !== frame.parts.length + 1 ||
        !Array.isArray(doc.occurrences) || doc.occurrences.length !== s.occurrences.length ||
        !Array.isArray(s.referenceEdges) || !Array.isArray(doc.referenceEdges)) return;
    const roles = new Map(), refs = new Map();
    let latest = '';
    for (const [i, part] of s.occurrences.entries()) {
      const row = occurrences.get(part?.refId), copy = doc.occurrences[i];
      const concept = nodes.get(row?.conceptId);
      if (!exposed(row) || !exposed(part) || !exposed(copy) || !exposed(concept) || concept.type !== 'canonical_concept' ||
          !same(row, part, fields) || !same(row, copy, fields) || row.snapshotDocId !== s.id ||
          !same(row, s, ['subjectId', 'snapshotId', 'timeSlice', 'status']) || row.relation !== 'contains' ||
          !['physical', 'virtual'].includes(row.layer) || refs.has(row.refId)) return;
      if (!i) {
        if (row.refId !== s.rootRef || row.parentRef !== null || row.conceptId !== frame.root.conceptId ||
            row.layer !== s.layer || row.role != null || row.evidenceId != null) return;
        refs.set(row.refId, null);
        continue;
      }
      const proof = evidence.get(row.refId), source = nodes.get(row.evidenceId);
      const about = edgesById.get(row.evidenceId + '.about');
      if (typeof row.role !== 'string' || !row.role || roles.has(row.role) || !refs.has(row.parentRef) ||
          row.refId !== s.rootRef + '.' + row.role || !/^capability-evidence\.[a-f0-9]{32}$/.test(row.evidenceId) ||
          !exposed(proof) || !exposed(source) || source.type !== 'composite_snapshot' || source.about !== row.conceptId ||
          !exposed(about) || about.relation !== 'about' || about.source !== row.evidenceId ||
          about.declaredBy !== row.evidenceId || about.target !== row.conceptId ||
          !dimensions.every(k => typeof proof[k] === 'string' && proof[k]) || row.conceptId !== 'capability.' + proof.feature ||
          !same(proof, s, ['snapshotId', 'timeSlice']) || !readerUtc(proof.at) || proof.stale !== false ||
          proof.environment === 'simulation' ||
          (planned ? proof.kind !== 'plan' || proof.source !== 'roadmap' || proof.state !== 'yes' :
            proof.kind !== 'observation' || !observationSources.includes(proof.source) || !['yes', 'no', 'unknown'].includes(proof.state))) return;
      refs.set(row.refId, row.role);
      roles.set(row.role, { parent: refs.get(row.parentRef), layer: row.layer, proof });
      if (proof.at > latest) latest = proof.at;
    }
    if (latest !== s.evidenceAt) return;
    const relations = new Map();
    const edges = s.referenceEdges.filter(explicit), copies = doc.referenceEdges.filter(explicit);
    const local = graph.referenceEdges.filter(e => e?.declaredBy === s.id && explicit(e));
    if (edges.length > 24 || edges.length !== local.length || copies.length !== local.length) return;
    for (const [i, e] of edges.entries()) {
      const a = refs.get(e.sourceRef), b = refs.get(e.targetRef);
      if (roles.get(a)?.layer !== 'virtual' || roles.get(b)?.layer !== 'physical' || !exposed(e) ||
          ![copies[i], local[i]].every(link => exposed(link) && same(link, e, ['sourceRef', 'targetRef', 'relation']))) return;
      relations.set(JSON.stringify([a, e.relation, b]), [a, b, e.relation]);
    }
    if (relations.size !== edges.length) return;
    return { frame, roles, relations };
  };
  const wanted = read(plan), actual = read(observed);
  if (!wanted || !actual || wanted.roles.size !== total || wanted.relations.size !== relationsTotal ||
      !same(wanted.frame.root, actual.frame.root, ['conceptId', 'layer'])) return;
  // Public versions can mask different revisions with the same display
  // token. Only the helper sees those originals. Bound its counts by the
  // paths that are certain and the paths that are still possible.
  const possible = new Set([null]), certain = new Set([null]), absent = new Set();
  for (const [role, part] of wanted.roles) {
    const other = actual.roles.get(role);
    if (!other || !possible.has(part.parent) || part.parent !== other.parent || part.layer !== other.layer ||
        !same(part.proof, other.proof, dimensions) ||
        other.proof.at <= plan.evidenceAt || (other.proof.aspect === 'execution' && other.proof.source !== 'runtime')) continue;
    if (other.proof.state === 'no') absent.add(role);
    if (other.proof.state !== 'yes') continue;
    possible.add(role);
    if (certain.has(part.parent) && part.proof.version !== 'unversioned') certain.add(role);
  }
  if (matched < certain.size - 1 || matched > possible.size - 1) return;
  const shared = [...wanted.relations].filter(([key]) => actual.relations.has(key));
  const count = roles => shared.filter(([, [a, b]]) => roles.has(a) && roles.has(b)).length;
  const lower = count(matched === possible.size - 1 ? possible : certain);
  const upper = count(matched === certain.size - 1 ? certain : possible);
  // At most two kinds of link per virtual / physical pair.
  if (relationsMatched < lower || relationsMatched > upper || relationsMatched > matched * matched / 2) return;
  wanted.frame.planComparison = { observedAt, matched, total, relationsMatched, relationsTotal };

  // Older projections can supply a valid count without identifying any
  // occurrences. A marker must belong to the exact planned annotation,
  // including when two roles use the same evidence or display version.
  const marked = new Set([null]);
  for (const proof of graph.readerEvidence) {
    if (proof?.snapshotId !== plan.snapshotId && proof?.snapshotId !== observed.snapshotId) continue;
    if (!('planMatch' in proof)) continue;
    const marker = Object.getOwnPropertyDescriptor(proof, 'planMatch');
    const role = occurrences.get(proof.refId)?.role;
    if (marker?.value !== true || !marker.enumerable || wanted.roles.get(role)?.proof !== proof ||
        !possible.has(role) || marked.has(role)) return;
    marked.add(role);
  }
  if (marked.size - 1 !== matched || count(marked) !== relationsMatched) return;
  for (const [role, { parent, proof }] of wanted.roles) {
    if (marked.has(role)) {
      if (!marked.has(parent)) return;
    } else if (certain.has(role) || (marked.has(parent) && possible.has(role) && proof.version !== 'unversioned')) {
      // Even under a masked parent, a public child is certain once the
      // helper has confirmed the parent. Its mark cannot move to a sibling.
      return;
    }
  }
  // When only some masked paths match, moving a mark might preserve both
  // totals. If we cannot rule out omitting a marked branch, keep counts
  // alone. Removing a parent also removes every descendant.
  if (certain.size < marked.size && marked.size < possible.size) {
    for (const [role, { proof }] of wanted.roles) {
      if (!marked.has(role) || proof.version !== 'unversioned') continue;
      const remaining = new Set([null]);
      for (const [other, { parent }] of wanted.roles) {
        if (other !== role && possible.has(other) && remaining.has(parent)) remaining.add(other);
      }
      if (remaining.size < marked.size) continue;
      const links = count(remaining);
      if (remaining.size === marked.size ? links === relationsMatched : links >= relationsMatched) return;
    }
  }

  // The displayed tree can be ordered differently from the snapshot.
  // Resolve each occurrence in its own frame and check the rendered paths
  // and directed links before publishing any of the pairs.
  const publicName = value => /^[a-z][a-z0-9-]{0,39}$/.test(value) && !/[a-f0-9]{16}/.test(value);
  const publicVersion = /^(?:checkout|unversioned|\d{1,5}(?:\.\d{1,6}){0,3}(?:-[a-z0-9.-]{1,16})?)$/;
  const projected = ({ frame, roles, relations }) => {
    if (frame.byKey.get(frame.key) !== frame.root || frame.root.proof || frame.byKey.size !== roles.size + 1) return;
    const parts = new Map([[null, frame.root]]);
    let links = 0;
    for (const [role, { parent, layer, proof }] of roles) {
      if (![role, proof.provider, proof.target, proof.feature].every(publicName) || !publicVersion.test(proof.version)) return;
      const key = 'part:' + proof.refId, item = frame.byKey.get(key);
      if (!item || item.itemKey !== key || item.layer !== layer || item.conceptId !== 'capability.' + proof.feature ||
          item.parentKey !== parts.get(parent)?.itemKey || item.proof?.at !== proof.at ||
          item.proof.wasPlan !== frame.planned || item.proof.state !== proof.state ||
          item.proof.verified !== (frame.slice === 'present' && proof.state === 'yes') ||
          item.proof.observedCount !== proof.observedCount || item.proof.expectedCount !== proof.expectedCount) return;
      parts.set(role, item);
      links += item.links.filter(link => link.kind === 'runs_on' || link.kind === 'implemented_by').length;
    }
    if (links !== relations.size) return;
    for (const [a, b, relation] of relations.values()) {
      if (!parts.get(a).links.some(link => link.kind === relation && link.key === parts.get(b).itemKey)) return;
    }
    return parts;
  };
  const plannedParts = projected(wanted), observedParts = projected(actual);
  if (!plannedParts || !observedParts) return;
  const pairs = [];
  // Other views of the same snapshot read the same proof object. Give this
  // frame its own copy, so a filtered view cannot inherit the result.
  const settle = (part, planStatus) => { part.proof = { ...part.proof, planStatus }; };
  for (const [role, { parent, proof }] of wanted.roles) {
    const planned = plannedParts.get(role);
    if (marked.has(role)) {
      pairs.push({ planned: planned.itemKey, observed: observedParts.get(role).itemKey });
      if (proof.planStatus === 'matched') settle(planned, 'matched');
    } else if (proof.planStatus === 'verified_absent' && absent.has(role) && marked.has(parent)) {
      settle(planned, 'verified_absent');
    }
  }
  if (pairs.length) wanted.frame.planPairs = pairs;
}

function buildSubjectReader(subj, slices, subjects, { hideSuperseded, sliceFilter, query, graph }) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT.reader;
  const visible = new Map();
  for (const sl of slices) {
    for (const entry of sl.entries) if (entry.kind === 'snapshot') visible.set(entry.itemKey, entry);
  }
  if (!visible.size) return null;
  const frames = [];
  const locations = new Map();
  const addLocation = (part, place) => {
    if (!part.conceptId) return;
    pushMapList(locations, part.conceptId, place);
  };
  const conceptIds = new Set();
  const makePart = (snap, part, parent, label) => ({
    itemKey: part.itemKey, label, layer: part.layer, parentKey: parent?.itemKey || null,
    relation: part.relation === 'contains' ? T.contained : own(T.link, part.relation) || '',
    concept: part.readerProof?.concept || (snap.readerOnly ? '' : sanitizeHumanLabel(part.conceptLabel, '')), conceptId: part.conceptId,
    children: [], links: [], proof: part.readerProof || null,
  });
  const clean = (v) => sanitizeHumanLabel(v, '');
  for (const snap of subj.snapshots) {
    const entry = visible.get(snap.itemKey);
    if (!entry) continue;
    const pastPlan = entry.retracted;
    const planned = pastPlan || entry.deferred || snap.timeSlice === 'future' || snap.status === 'planned';
    const proofs = snap.composite ? snap.parts.all.filter((p) => !p.isRoot) : [snap.parts.root];
    const missing = snap.needsProof && (!proofs.length || proofs.some((p) => !p?.readerProof));
    const stale = proofs.some((p) => p?.readerProof?.stale);
    const simulated = proofs.some((p) => p?.readerProof?.simulation);
    const status = pastPlan ? T.cancelled : entry.deferred ? T.deferred : planned ? T.plan
      : snap.timeSlice === 'past' ? T.historical : snap.example ? '' : missing ? T.noProof
        : stale ? T.stale : simulated ? T.simulated : T.observed;
    const root = snap.parts.root;
    const time = readerClock(snap.evidenceAt);
    const title = readerRecordTitle(snap);
    const manifest = title === T.manifestTitle;
    const presentation = !snap.readerOnly || missing || simulated || planned ? '' :
      (title === T.workspaceHooks && snap.composite ? 'workspace' :
        title === T.turnTitle && snap.composite ? 'turn' :
          root?.readerProof?.hookList ? 'listing' :
            root?.readerProof?.confirmed === T.executionObserved ? 'event' : '');
    const observedList = proofs.find(p => p?.readerProof?.hookList)?.readerProof;
    const stages = observedList && !stale && !simulated && !missing && !planned ?
      proofs.flatMap(p => {
        const proof = p.readerProof;
        if (!proof || proof.engine !== observedList.engine) return [];
        if (proof.hookList && proof.result === T.listResult.yes) return [T.listed];
        if (proof.result !== proof.aspect + ' ' + T.outcome.yes || proof.category !== T.settingsType) return [];
        if (proof.aspect === T.aspect.trust) return [T.admission];
        if (proof.aspect === T.aspect.activation) return [T.active];
        return [];
      }) : [];
    const engines = proofs.map(p => p?.readerProof?.engine);
    const shortNames = manifest && engines.every(Boolean) && new Set(engines).size === engines.length;
    const frame = {
      key: entry.itemKey, slice: snap.timeSlice, status, planned: Boolean(planned), cancelled: Boolean(pastPlan),
      example: snap.example, time, at: time ? Date.parse(snap.evidenceAt) : 0, unverified: missing || stale || simulated,
      date: [clean(snap.plannedTime || snap.pastTime), time ? (planned ? T.plannedAt(time) : T.recordedAt(time)) : ''].filter(Boolean).join(' · '),
      entry, manifest, composite: snap.composite, readerOnly: snap.readerOnly, presentation,
      scope: title === T.sessionTitle && !stale ? T.sessionScope(root.readerProof.version)
        : snap.composite && observedList ? stages.length ? T.checkedStages(observedList.engine, stages) : T.mixedEvidence
          : manifest || proofs.some(p => p?.readerProof?.confirmed === T.declared) ? T.manifestScope : '',
      root: root ? makePart(snap, root, null, title || clean(root.label) || clean(subj.label)) : null,
      parts: [], byKey: new Map(), changes: [], continued: [], unlinked: [], basis: null, hasBasis: Boolean(snap.continuesFrom),
    };
    // A root represents this subject, and has snapshot provenance, not the
    // combined logs for every instance of its concept.
    if (frame.root) {
      frame.root.itemKey = frame.key;
      frame.byKey.set(frame.key, frame.root);
    }
    const shown = new Map(entry.parts.map((p) => [p.itemKey, p]));
    const byRef = new Map(root ? [[root.refId, frame.root]] : []);
    for (const part of snap.parts.all) {
      const row = shown.get(part.itemKey);
      if (!row || part.isRoot) continue;
      const parent = byRef.get(part.parentRef);
      if (!parent) continue;
      const item = makePart(snap, part, parent, shortNames ? part.readerProof.engine : row.label);
      if (manifest) item.concept = T.hookConcept;
      frame.parts.push(item);
      parent.children.push(item);
      frame.byKey.set(item.itemKey, item);
      byRef.set(part.refId, item);
      if (part.conceptId) conceptIds.add(part.conceptId);
    }
    frame.partial = frame.parts.length < snap.parts.all.length - 1 || !frame.root;
    const host = frame.parts.find((p) => p.layer === 'physical' && p.children.some((c) => c.layer === 'virtual'));
    const guest = host?.children.find((p) => p.layer === 'virtual');
    frame.preview = manifest ? frame.parts.map(p => p.label).join(' · ')
      : host ? [host.label, guest.label].join(' · ') : frame.parts[0]?.label || '';
    for (const e of snap.links) {
      const a = byRef.get(e.sourceRef), b = byRef.get(e.targetRef);
      if (a && b && a !== b && !READER_TIME_LINKS.has(e.relation) && own(T.link, e.relation)) {
        a.links.push({ kind: e.relation, key: b.itemKey, label: b.label });
      }
    }
    frames.push(frame);
  }
  if (!frames.length) return null;
  const byKey = new Map(frames.map((f) => [f.key, f]));
  if (!query && frames.some(f => f.slice === 'future')) attachReaderPlanComparison(graph, subj.id, byKey);
  for (const snap of subj.snapshots) {
    const current = byKey.get(snap.itemKey);
    if (!current || current.cancelled || !snap.continuesFrom) continue;
    const prior = byKey.get('snapshot:' + snap.continuesFrom);
    if (!prior || prior === current || prior.planned || (!current.planned && prior.slice !== 'past')) continue;
    current.basis = prior.key;
    if (current.partial || prior.partial || current.unverified || prior.unverified) continue;
    const from = new Set(), to = new Set();
    for (const e of snap.links) {
      if (!READER_TIME_LINKS.has(e.relation)) continue;
      const a = prior.byKey.get('part:' + e.sourceRef);
      const b = current.byKey.get('part:' + e.targetRef);
      if (!a || !b) continue;
      const pair = { kind: e.relation, before: a, after: b };
      if (e.relation === 'continues_as' && a.conceptId === b.conceptId && a.layer === b.layer
          && (a.label === b.label || (current.readerOnly && prior.readerOnly))) {
        current.continued.push(pair);
      } else {
        current.changes.push(pair);
      }
      from.add(a.itemKey);
      to.add(b.itemKey);
    }
    // A missing link does not document a removal, replacement or installation.
    // Compare the recorded inventories only when there is a matching edge
    // or a measured series with an explicit predecessor.
    current.comparable = Boolean(from.size || (snap.composite && (prior.parts.length || current.parts.length)));
    if (current.comparable) {
      const conceptSet = (parts) => new Set(parts.map((p) => p.conceptId).filter(Boolean));
      // In a verified wiki series the bridge accounts for every shared role.
      // Unmatched roles are one-sided even if all of them instantiate "hooks".
      const roleHistory = prior.readerOnly && current.readerOnly && prior.composite && current.composite;
      const oldConcepts = conceptSet(prior.parts), newConcepts = conceptSet(current.parts);
      const uncertain = new Map();
      const accountFor = (p, otherConcepts, side) => {
        if (!roleHistory && (!p.conceptId || otherConcepts.has(p.conceptId))) {
          // Group the unmatched occurrences only. Other copies of the same
          // concept may already have a confirmed link on either side.
          const conceptId = p.conceptId || p.itemKey;
          const row = uncertain.get(conceptId) || { conceptId, before: new Set(), after: new Set() };
          row.name = p.concept || p.label;
          const parent = (side === 'before' ? prior : current).byKey.get(p.parentKey);
          if (parent?.label) row[side].add(parent.label);
          uncertain.set(conceptId, row);
        } else {
          current.changes.push({ kind: side, [side]: p });
        }
      };
      for (const p of prior.parts) if (!from.has(p.itemKey)) accountFor(p, newConcepts, 'before');
      for (const p of current.parts) if (!to.has(p.itemKey)) accountFor(p, oldConcepts, 'after');
      const rank = { replaced_by: 1, migrates_to: 2, reconfigured_as: 3, after: 4, before: 5, continues_as: 6 };
      current.changes.sort((a, b) => rank[a.kind] - rank[b.kind]);
      current.unlinked = [...uncertain.values()].map(({ name, conceptId, before, after }) => ({
        name, conceptId, before: [...before].join(', '), after: [...after].join(', '),
      }));
    }
  }
  // Same-concept navigation is a lookup of independent occurrences. Limit it
  // to eligible topics, their exposed parts and the user's current filters.
  if (conceptIds.size && !query) {
    for (const topic of subjects) {
      for (const snap of topic.snapshots) {
        if (sliceFilter !== 'all' && snap.timeSlice !== sliceFilter) continue;
        if (hideSuperseded && (snap.status === 'superseded' || RETRACTED_STATUSES.has(snap.status))) continue;
        if (topic === subj && !byKey.has(snap.itemKey)) continue;
        const root = snap.parts.root;
        if (!root) continue;
        const shown = topic === subj ? byKey.get(snap.itemKey) : null;
        const parents = new Map([[root.refId, { label: shown?.root?.label && snap.readerOnly ? shown.root.label : clean(topic.readerLabel || topic.label), parent: null }]]);
        // Number the complete visible sibling group before filtering by
        // concept or removing the origin. Only presentation gets a number.
        const siblings = new Map();
        for (const part of snap.parts.all) {
          if (part.isRoot) continue;
          const parent = parents.get(part.parentRef);
          if (!parent) continue;
          const visible = shown?.byKey.get(part.itemKey);
          if (shown && !visible) continue;
          const label = visible?.label || readerPartLabel(snap, part);
          const address = { label, parent };
          parents.set(part.refId, address);
          const group = JSON.stringify([part.parentRef, part.layer, label]);
          const entry = { visible, address };
          pushMapList(siblings, group, entry);
          if (!conceptIds.has(part.conceptId)) continue;
          entry.place = {
            subjectId: topic.id, key: part.itemKey, frameKey: snap.itemKey,
            parent, label, slice: snap.timeSlice, time: readerClock(snap.evidenceAt),
            layer: part.layer, planned: snap.status === 'planned' || snap.timeSlice === 'future',
            declared: part.readerProof?.confirmed === T.declared,
            engine: part.readerProof?.engine || '',
            cancelled: RETRACTED_STATUSES.has(snap.status),
          };
          addLocation(part, entry.place);
        }
        for (const members of siblings.values()) {
          if (members.length < 2) continue;
          members.forEach(({ visible, address, place }, i) => {
            if (visible) visible.placeOrdinal = i + 1;
            address.label = T.numberAt(address.label, i + 1);
            if (place) place.label = address.label;
          });
        }
      }
    }
  }
  const columns = TIME_COLUMNS.map((slice) => {
    const group = frames.filter((f) => f.slice === slice);
    const head = frames.find((f) => f.slice === 'present')?.basis;
    group.sort((a, b) => Number(b.key === head) - Number(a.key === head) || b.at - a.at);
    return { slice, label: T.slices[slice], frames: group };
  });
  // A scrub stop is an exposed frame, never an interpolation or a missing
  // day. Group separately by actual time, current state and intended plans.
  const timeline = columns.flatMap(({ frames }) => [...frames].sort((a, b) => a.at - b.at));
  return { columns, byKey, locations, timeline };
}

function orderFactsForHuman(facts) {
  const active = [];
  const supersededByTarget = new Map();
  const orphanSuperseded = [];
  const byId = new Set(facts.map((f) => f.id).filter(Boolean));
  for (const f of facts) {
    if (!f.supersededBy && !f.putAway) {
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

function formatHumanFactTitle(fact, { factSplit = false } = {}) {
  if (factSplit === true) {
    const splitTitle = sanitizeHumanLabel(fact.displayFact, '');
    if (splitTitle) return splitTitle;
  }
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

export function findSubjectAndItemForFocus(world, { pendingSnapshotId, pendingConceptId, pendingChangeId }) {
  if (pendingSnapshotId) {
    for (const subj of world.subjects) {
      const hit = subj.snapshots.find((s) => s.snapshotId === pendingSnapshotId || s.id === pendingSnapshotId);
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
    const direct = world.subjects.find((s) => s.id === pendingConceptId || s.node?.id === pendingConceptId);
    if (direct) return { subjectId: direct.id, itemKey: null };
    for (const subj of world.subjects) {
      const snapHit = subj.snapshots.find((s) => s.id === pendingConceptId || s.snapshotId === pendingConceptId);
      if (snapHit) return { subjectId: subj.id, itemKey: snapHit.itemKey };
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
      const thought = subj.thoughts.find((th) => th.id === pendingConceptId);
      if (thought) return { subjectId: subj.id, itemKey: thought.itemKey };
    }
  }
  return { subjectId: null, itemKey: null };
}

/**
 * buildOntologyHumanModel(graph, options)
 * Builds the focused, human-readable memory card view model for EGDESK_ONTOLOGY_HUMAN_MAP.
 */
// A product concept is not a memory or a machine snapshot. A focused map
// uses only the IDs verified by the bound store, in their original direction.
const productViews = new WeakSet();
// Display names for published concepts in stores that predate Korean aliases. Names a person knows as they are (CPU, RAM, MacBook, macOS, Windows OS) stay.
const PRODUCT_KOREAN_NAMES = Object.freeze({
  'egdesk.card': '카드',
  'source.ref': '원본 참조',
  'egdesk.desk': '책상',
  'egdesk.agenda': '보드',
  'egdesk.run_bubble': '실행 기록',
  'egdesk.run_playback': '실행 다시 보기',
  'egdesk.world': '이지데스크 세계',
  'egdesk.ontology.index': '이지데스크 온톨로지',
  'egdesk.ontology.schema': '온톨로지 기록 형식',
  'egdesk.ontology.canvas_rendering_plan': '온톨로지 그리기 계획',
  'architecture.runtime': '실행 환경',
  'map.llm_chat_runtime_assembly': '채팅 실행 구성',
  'map.local_runtime_inventory': '실행 환경 목록',
  'actor.runtime': '실행 주체',
  'operation.layer': '실행 계층',
  'output.structured': '구조화된 결과',
  'reality.base': '현실 세계',
  'time.past': '과거 기록',
  'time.present': '현재 상태',
  'time.future': '미래 계획',
  'time.multiverse': '대안',
  'entity.chat_memory': '대화 기억',
  'entity.llm_chat_session': 'AI 대화',
  'entity.desktop_runtime': '데스크톱 실행 환경',
  desktop: '바탕화면',
  terminal: '터미널',
  compute: '하드웨어',
  disk: '디스크',
  'axis.space': '공간 축',
  'axis.time': '시간 축',
  'axis.virtual': '가상 축',
  'facet.action': '행동 관점',
  'facet.intent': '의도 관점',
  'facet.space': '공간 관점',
  'facet.storage': '저장 관점',
  'facet.time': '시간 관점',
  'facet.topology': '구성 관점',
  'ontology.facet': '관점',
  'ontology.projection': '관점별 표현',
  'ontology.canonical_concept': '대표 개념',
  'ontology.cross_facet_binding': '관점 간 연결',
  'ontology.binding_type': '연결 유형',
  'view.projection': '관점 조합 보기',
  'view.identity_rail': '개념별 표현 목록',
  'view.egdesk.world_graph': '이지데스크 관계도',
  'view.egdesk.faceted_concept_model': '관점별 개념 보기',
  'view.time_sliced_flat_deck': '시점별 두 층 보기',
  'view.time_sliced_spatial_pane': '시점별 공간 보기',
});

const hasKorean = name => typeof name === 'string' && /\p{Script=Hangul}/u.test(name);

// Callers verify public access first. An ID alone cannot supply a missing title.
export function productConceptLabel(id, storedLabel, aliases = []) {
  const label = sanitizeHumanLabel(storedLabel, '');
  if (!label || hasKorean(label)) return label;
  const koreanAlias = Array.isArray(aliases) && aliases.find(hasKorean);
  return koreanAlias || own(PRODUCT_KOREAN_NAMES, id) || label;
}

export function productConceptView(graph, subjectId, relatedId = null) {
  if (productViews.has(graph)) return graph;
  const access = graph?.productAccess;
  if (!subjectId || subjectId === relatedId || graph?.readerOnly || !Array.isArray(access?.nodes)
      || !access.nodes.includes(subjectId) || !Array.isArray(access.edges)) return null;
  const allowed = new Set(access.nodes);
  const edges = new Set(access.edges);
  const blocked = collectProhibitedRecords(graph).ids;
  const byId = new Map();
  for (const n of graph.nodes || []) {
    if (!publicReaderRow(n) || !allowed.has(n.id) || blocked.has(n.id) || n.snapshotId || n.capability
        || typeof n.path !== 'string' || !n.path.startsWith('ontology/')) continue;
    const storedLabel = sanitizeHumanLabel(n.label);
    const aliases = (Array.isArray(n.aliases) ? n.aliases : []).map(alias => sanitizeHumanLabel(alias, ''))
      .filter(name => name && redactSensitiveText(name) === name && redactLocalPathsInSnippet(name) === name);
    const label = productConceptLabel(n.id, storedLabel, aliases);
    const englishAlias = hasKorean(label) ? aliases.find(name => /\p{Script=Latin}/u.test(name) && !hasKorean(name)) : '';
    const originalLabel = label !== storedLabel ? storedLabel : englishAlias;
    byId.set(n.id, {
      id: n.id, label, layer: n.layer, type: n.type,
      ...(originalLabel ? { originalLabel } : {}),
      aliases: [...new Set([storedLabel, ...aliases])].filter(name => name !== label),
    });
  }
  if (!byId.has(subjectId)) return null;
  const links = [];
  const others = [];
  const ids = new Set([subjectId]);
  const safeEdgeNote = (raw) => {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed || looksLikeInternalKey(trimmed)) return '';
    if (redactSensitiveText(trimmed) !== trimmed || redactLocalPathsInSnippet(trimmed) !== trimmed) return '';
    return trimmed.length > 200 ? `${trimmed.slice(0, 199)}\u2026` : trimmed;
  };
  for (const e of graph.edges || []) {
    if (!publicReaderRow(e) || !edges.has(e.id) || blocked.has(e.id) || e.source === e.target
        || !byId.has(e.source) || !byId.has(e.target) || (e.declaredBy != null && !byId.has(e.declaredBy))
        || !/^[a-z][a-z0-9_-]{0,63}$/u.test(e.relation || '')) continue;
    const description = safeEdgeNote(e.description);
    const summary = safeEdgeNote(e.summary);
    const link = {
      id: e.id,
      source: e.source,
      target: e.target,
      relation: e.relation,
      ...(description ? { description } : {}),
      ...(summary ? { summary } : {}),
    };
    if (e.source !== subjectId && e.target !== subjectId) { others.push(link); continue; }
    ids.add(e.source);
    ids.add(e.target);
    links.push(link);
  }
  if (relatedId && !ids.has(relatedId)) return null;
  const ordered = new Set([subjectId, ...(relatedId ? [relatedId] : []), ...ids]);
  // The neighbours have recorded relations of their own. They are told apart from the
  // subject's, and are only drawn for the neighbour that is pointed at.
  const view = { nodes: [...ordered].map(id => byId.get(id)), edges: links, between: others.filter(e => ids.has(e.source) && ids.has(e.target)) };
  productViews.add(view);
  return view;
}

// Draw one spoke per neighbour. Opposite descriptions of the same fact
// share a label, but both original triples remain available to the reader.
const inverseProductRelations = new Map([
  ['used_by', 'uses'], ['visualized_by', 'visualizes'], ['represented_by', 'represents'],
  ['receives_constraints_from', 'constrains'], ['branches_from', 'branches_into'],
]);
export function productRelationFacts(relations, focusId) {
  const facts = [];
  for (const link of relations) {
    if (link.source !== focusId && link.target !== focusId) continue;
    const reversed = facts.find(({ primary: other }) => other.source === link.target && other.target === link.source &&
      (other.relation === link.relation || inverseProductRelations.get(link.relation) === other.relation ||
        inverseProductRelations.get(other.relation) === link.relation));
    if (!reversed) {
      facts.push({ primary: link, links: [link], direction: link.source === focusId ? '→' : '←' });
      continue;
    }
    reversed.links.push(link);
    if (reversed.primary.relation === link.relation) {
      reversed.direction = '↔';
    } else if (inverseProductRelations.get(reversed.primary.relation) === link.relation) {
      reversed.primary = link;
      reversed.direction = link.source === focusId ? '→' : '←';
    }
  }
  return facts.sort((a, b) => Number(a.primary.relation === 'wiki_link') - Number(b.primary.relation === 'wiki_link') ||
    Number(b.primary.source === focusId) - Number(a.primary.source === focusId));
}

export function buildOntologyHumanModel(graph, {
  subjectId = null,
  relatedId = null,
  productFocus = false,
  prohibitedIds = null,
  selectedKey = null,
  pendingConceptId = null,
  pendingSnapshotId = null,
  pendingChangeId = null,
  resolveRoomName = null,
  vpcSources = null,
  nowMs = Date.now(),
  layoutWidth = null,
  inSideDock = false,
  factSplit,
  query = '',
  filter = 'all',
  hideSuperseded = false,
  sliceFilter = 'all',
  _precomputedWorld = null,
  _alreadyFiltered = false,
  _skipNearDuplicates = false,
} = {}) {
  const T = ONTOLOGY_HUMAN_MAP_TEXT;
  if (prohibitedIds != null) {
    graph = filterProhibitedGraph(graph, prohibitedIds);
    _precomputedWorld = null;
    _alreadyFiltered = true;
  }
  const factSplitOn = factSplit === undefined ? graph?.factSplit === true : factSplit === true;
  const worldFor = source => buildOntologyWorldModel(source, {
    roomId: 'all',
    subjectId: null,
    ...(factSplit !== undefined ? { factSplit: factSplitOn } : {}),
    ...(resolveRoomName ? { resolveRoomName } : {}),
    _alreadyFiltered,
    _subjectsOnly: true,
  });
  let full = _precomputedWorld || worldFor(graph);
  const focusId = pendingConceptId || subjectId;
  // A memory can share its ID with a published concept. Keep a normal
  // memory selection in its own graph, including live resource overlays.
  const product = !pendingSnapshotId && !pendingChangeId && (productViews.has(graph) ||
    (focusId && (productFocus || !full.subjects.some(s => s.id === focusId)))) &&
    productConceptView(graph, focusId, relatedId);
  if (product && product !== graph) {
    graph = product;
    full = worldFor(graph);
  }
  const productNames = product ? new Map(graph.nodes.map(node => [node.id, node])) : null;
  const tokens = query ? searchKeys(query) : [];
  const world = tokens.length ? {
    logs: full.logs,
    subjects: productNames
      ? full.subjects.filter(subj => matchesTokens(tokens, [subj.id, subj.label, ...(productNames.get(subj.id)?.aliases || [])]))
      : searchWorldSubjects(full.subjects, tokens, full.rooms, full.activeRoom).filteredSubjects,
  } : full;
  const resolvedVpcSources = (vpcSources && typeof vpcSources === 'object')
    ? vpcSources
    : (graph?.vpcSources && typeof graph.vpcSources === 'object' ? graph.vpcSources : null);
  const provOpts = { resolveRoomName, nowMs, ...(resolvedVpcSources ? { vpcSources: resolvedVpcSources } : {}) };
  const canRevertIds = new Set(world.logs.filter((l) => l.canRevert).map((l) => l.changeId));
  const revertIdForEvidence = (ev) => {
    const entries = Array.isArray(ev?.logEntries) ? ev.logEntries : [];
    const hit = entries.find((e) => e && !e.reverted && canRevertIds.has(e.changeId));
    return hit ? hit.changeId : null;
  };
  const conflictCountOfSubject = (s) => (Array.isArray(s?.facts) ? s.facts.filter((f) => Array.isArray(f.contradicts) && f.contradicts.length > 0).length : 0);
  const lastUpdatedMsOfSubject = (s) => {
    let latest = 0;
    const scanLogs = (ev) => {
      for (const l of Array.isArray(ev?.logEntries) ? ev.logEntries : []) {
        if (!l || l.reverted) continue;
        const t = Date.parse(l.at);
        if (Number.isFinite(t) && t > latest) latest = t;
      }
    };
    scanLogs(s?.evidence);
    for (const f of Array.isArray(s?.facts) ? s.facts : []) scanLogs(f?.evidence);
    for (const th of Array.isArray(s?.thoughts) ? s.thoughts : []) scanLogs(th?.evidence);
    for (const sn of Array.isArray(s?.snapshots) ? s.snapshots : []) scanLogs(sn?.evidence);
    return latest;
  };
  const activeFactCountOfSubject = (s) => (Array.isArray(s?.facts) ? s.facts.filter((f) => !f.supersededBy && !f.retracted && !f.putAway).length : 0);
  const subjectStatsById = new Map();
  let totalConflictCount = 0;
  for (const s of world.subjects) {
    const conflicts = conflictCountOfSubject(s);
    const updatedMs = lastUpdatedMsOfSubject(s);
    const activeFacts = activeFactCountOfSubject(s);
    subjectStatsById.set(s.id, { conflicts, updatedMs, activeFacts });
    totalConflictCount += conflicts;
  }
  const activeFilter = filter === 'conflicts' ? 'conflicts' : 'all';
  const activeSliceFilter = ['past', 'present', 'future'].includes(sliceFilter) ? sliceFilter : 'all';
  const rawEligible = activeFilter === 'conflicts'
    ? world.subjects.filter((s) => (subjectStatsById.get(s.id)?.conflicts || 0) > 0)
    : world.subjects;
  const subjectKindRank = { snapshot: 0, world: 1, concept: 2 };
  const eligibleSubjects = rawEligible
    .map((s, idx) => {
      const stats = subjectStatsById.get(s.id) || { conflicts: 0, updatedMs: 0, activeFacts: 0 };
      return {
        s,
        idx,
        conflicts: stats.conflicts,
        kindRank: own(subjectKindRank, s?.kind) ?? 2,
        updatedMs: stats.updatedMs,
      };
    })
    .sort((a, b) => {
      const ca = a.conflicts > 0 ? 1 : 0;
      const cb = b.conflicts > 0 ? 1 : 0;
      if (cb !== ca) return cb - ca;
      if (b.conflicts !== a.conflicts) return b.conflicts - a.conflicts;
      if (a.kindRank !== b.kindRank) return a.kindRank - b.kindRank;
      if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
      return a.idx - b.idx;
    })
    .map((entry) => entry.s);

  const eligibleById = new Map(eligibleSubjects.map((s) => [s.id, s]));
  const focusedHit = findSubjectAndItemForFocus(world, { pendingSnapshotId, pendingConceptId, pendingChangeId });
  const resolvedSubjectId = (focusedHit.subjectId && eligibleById.has(focusedHit.subjectId))
    ? focusedHit.subjectId
    : (subjectId && eligibleById.has(subjectId))
      ? subjectId
      : (eligibleSubjects[0]?.id || null);

  const rawTopics = eligibleSubjects.map((subj) => {
    const stats = subjectStatsById.get(subj.id) || { conflicts: 0, updatedMs: 0, activeFacts: 0 };
    return {
      id: subj.id,
      label: sanitizeHumanLabel(subj.readerLabel || subj.label),
      ...(productNames?.get(subj.id)?.originalLabel ? { originalLabel: productNames.get(subj.id).originalLabel } : {}),
      active: subj.id === resolvedSubjectId,
      conflictCount: stats.conflicts,
      kindRank: own(subjectKindRank, subj?.kind) ?? 2,
      lastUpdatedMs: stats.updatedMs,
      activeFactCount: stats.activeFacts,
      ...toldIn(...(Array.isArray(subj.facts) ? subj.facts : []).filter(f => !f.supersededBy && !f.retracted && !f.putAway).map(f => f.evidence?.conversationIds)),
    };
  });
  // In product focus view, pin the focused subject and active related peer at the start of the topic strip so narrow cards never clip core names off the right edge.
  const pinnedPeerId = product && !tokens.length && relatedId && relatedId !== resolvedSubjectId && eligibleById.has(relatedId) ? relatedId : null;
  const topics = product && !tokens.length && resolvedSubjectId
    ? [
      ...rawTopics.filter((t) => t.id === resolvedSubjectId),
      ...(pinnedPeerId ? rawTopics.filter((t) => t.id === pinnedPeerId) : []),
      ...rawTopics.filter((t) => t.id !== resolvedSubjectId && t.id !== pinnedPeerId),
    ]
    : rawTopics;
  const overviewFactCount = topics.reduce((acc, t) => acc + (t.activeFactCount || 0), 0);
  const overviewSummary = {
    subjectCount: topics.length,
    factCount: overviewFactCount,
    conflictCount: totalConflictCount,
    label: graph?.readerOnly === true && !overviewFactCount
      ? ONTOLOGY_HUMAN_MAP_TEXT.reader.subjects(topics.length)
      : ONTOLOGY_AGENCY_TEXT.overviewSummary(topics.length, overviewFactCount),
  };
  const nearDupSummary = _skipNearDuplicates === true
    ? { duplicateCandidateCount: 0, duplicateCandidateSubjectIds: [], firstDuplicateSubjectId: null, topicById: new Map() }
    : computeNearDuplicateTopics(graph, topics, null);

  const itemsByKey = new Map();
  const register = (itemKey, meta) => {
    if (itemKey) itemsByKey.set(itemKey, { itemKey, ...meta });
  };

  const subj = resolvedSubjectId ? eligibleById.get(resolvedSubjectId) || null : null;
  let focusedTopic = null;
  let supersededCount = 0;
  let hiddenSupersededCount = 0;

  if (subj) {
    const subjLabel = sanitizeHumanLabel(subj.readerLabel || subj.label);
    const subjProv = buildHumanProvenance(subj.evidence, provOpts);
    register(subj.itemKey, { title: subjLabel, sliceLabel: '', provenance: subjProv });

    const slices = TIME_COLUMNS.map((slice) => {
      const col = subj.timeColumns[slice];
      const sliceName = own(T.slices, slice) || '';
      const entries = [];

      // 1. Facts (current first, superseded receded behind)
      for (const fact of orderFactsForHuman(col.facts)) {
        const title = formatHumanFactTitle(fact, { factSplit: factSplitOn });
        const notes = [];
        if (fact.time && !looksLikeInternalKey(fact.time)) notes.push(fact.time);
        const statusCue = fact.retracted
          ? ONTOLOGY_AGENCY_TEXT.statusCues.cancelled
          : fact.deferred
            ? ONTOLOGY_AGENCY_TEXT.statusCues.deferred
            : fact.supersededBy
              ? T.supersededMark
              : fact.putAway
                ? ONTOLOGY_AGENCY_TEXT.statusCues[fact.putAway]
                : '';
        if (statusCue) notes.push(statusCue);
        if (fact.contradicts?.length) notes.push(T.contradictsMark);
        let provenance = buildHumanProvenance(fact.evidence, provOpts);
        const splitFactActive = Boolean(factSplitOn && fact.displayFact);
        if (splitFactActive && provenance.quotes.length === 0) {
          const fallbackQuote = sanitizeHumanLabel(fact.value, '');
          if (fallbackQuote && fallbackQuote !== title) provenance = { ...provenance, quotes: [fallbackQuote] };
        }
        const hasSplitFact = Boolean(splitFactActive && provenance.quotes.some((q) => q !== title));
        const revertChangeId = revertIdForEvidence(fact.evidence);
        const editValue = sanitizeHumanLabel(fact.value, '') || title;
        const vpcMeta = extractVpcViewMeta(provenance);
        const entry = {
          itemKey: fact.itemKey,
          factId: fact.id,
          kind: 'fact',
          timeSlice: slice,
          title,
          editValue,
          note: notes.join(' · '),
          superseded: Boolean(fact.supersededBy || fact.retracted || fact.putAway),
          ...(fact.retracted ? { retracted: true } : {}),
          ...(fact.putAway ? { putAway: fact.putAway } : {}),
          ...(fact.deferred ? { deferred: true } : {}),
          ...(statusCue ? { statusCue } : {}),
          contradicts: Boolean(fact.contradicts?.length),
          humanConfirmed: Boolean(fact.humanDecision),
          ...(fact.aboutPart ? { aboutPart: fact.aboutPart } : {}),
          parts: [],
          provenance,
          ...vpcMeta,
          ...(revertChangeId ? { revertChangeId } : {}),
          ...(hasSplitFact ? { hasSplitFact: true } : {}),
        };
        entries.push(entry);
        register(fact.itemKey, { title, editValue, factId: fact.id, timeSlice: slice, sliceLabel: sliceName, humanConfirmed: Boolean(fact.humanDecision), provenance, ...vpcMeta, ...(fact.putAway ? { putAway: fact.putAway } : {}), ...(revertChangeId ? { revertChangeId } : {}), ...(hasSplitFact ? { hasSplitFact: true } : {}) });
      }

      // 2. Snapshots & parts (clean composition without nested boxes)
      for (const snap of col.snapshots) {
        const cleanSnapTitle = readerRecordTitle(snap) || stripSliceTail(snap.label);
        const heading = cleanSnapTitle && cleanSnapTitle !== subjLabel && !looksLikeInternalKey(cleanSnapTitle)
          ? cleanSnapTitle
          : T.partsHeading;
        const timeNote = snap.plannedTime || snap.pastTime || '';
        const snapStatus = str(snap.status).toLowerCase();
        const isCancelled = RETRACTED_STATUSES.has(snapStatus);
        const isDeferred = DEFERRED_STATUSES.has(snapStatus);
        const superseded = snapStatus === 'superseded' || isCancelled;
        const statusCue = isCancelled
          ? ONTOLOGY_AGENCY_TEXT.statusCues.cancelled
          : isDeferred
            ? ONTOLOGY_AGENCY_TEXT.statusCues.deferred
            : superseded
              ? T.supersededMark
              : '';
        const partsList = [...snap.parts.physical, ...snap.parts.virtual].map((part) => {
          const partLabel = readerPartLabel(snap, part);
          const partProv = readerProvenance(buildHumanProvenance(part.evidence, provOpts), part.readerProof,
            snap.needsProof ? T.reader.noProof : snap.example ? T.reader.example : '');
          const partVpcMeta = extractVpcViewMeta(partProv);
          register(part.itemKey, { title: partLabel, sliceLabel: sliceName, provenance: partProv, ...partVpcMeta });
          return {
            itemKey: part.itemKey,
            label: partLabel,
            layer: part.layer,
            ref: part.refId,
            parentRef: part.parentRef,
            relation: part.relation,
            provenance: partProv,
            ...partVpcMeta,
          };
        });
        const snapProv = readerProvenance(buildHumanProvenance(snap.evidence, provOpts), snap.parts.root?.readerProof,
          snap.composite ? T.reader.snapshotProof : snap.needsProof ? T.reader.noProof : snap.example ? T.reader.example : '');
        const snapVpcMeta = extractVpcViewMeta(snapProv);
        const bodyText = snap.planText ? sanitizeHumanLabel(snap.planText, '') : '';
        const entry = {
          itemKey: snap.itemKey,
          kind: 'snapshot',
          title: heading,
          ...(bodyText ? { bodyText } : {}),
          note: [timeNote, statusCue].filter(Boolean).join(' · '),
          superseded,
          ...(isCancelled ? { retracted: true } : {}),
          ...(isDeferred ? { deferred: true } : {}),
          ...(statusCue ? { statusCue } : {}),
          contradicts: false,
          parts: partsList,
          provenance: snapProv,
          ...snapVpcMeta,
        };
        entries.push(entry);
        register(snap.itemKey, { title: heading === T.partsHeading ? `${subjLabel} · ${sliceName}` : heading, sliceLabel: sliceName, provenance: snapProv, ...snapVpcMeta });
      }

      // 3. World parts for subjects without snapshots (attached to present)
      if (slice === 'present' && subj.snapshots.length === 0 && (subj.parts.physical.length || subj.parts.virtual.length)) {
        const partsList = [...subj.parts.physical, ...subj.parts.virtual].map((part) => {
          const partLabel = sanitizeHumanLabel(part.label);
          const partProv = buildHumanProvenance(part.evidence, provOpts);
          const partVpcMeta = extractVpcViewMeta(partProv);
          register(part.itemKey, { title: partLabel, sliceLabel: sliceName, provenance: partProv, ...partVpcMeta });
          return {
            itemKey: part.itemKey,
            label: partLabel,
            layer: part.layer,
            provenance: partProv,
            ...partVpcMeta,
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
        const thoughtVpcMeta = extractVpcViewMeta(provenance);
        entries.push({
          itemKey: thought.itemKey,
          kind: 'thought',
          title,
          note: notes.join(' · '),
          superseded: Boolean(thought.supersededBy),
          contradicts: false,
          parts: [],
          provenance,
          ...thoughtVpcMeta,
        });
        register(thought.itemKey, { title, sliceLabel: sliceName, provenance, ...thoughtVpcMeta });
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
      const extraVpcMeta = extractVpcViewMeta(provenance);
      extras.push({
        itemKey: thought.itemKey,
        kind: 'thought',
        title,
        note: thought.kindLabel || T.slices.possible,
        superseded: Boolean(thought.supersededBy),
        provenance,
        ...extraVpcMeta,
      });
      register(thought.itemKey, { title, sliceLabel: T.slices.possible, provenance, ...extraVpcMeta });
    }
    for (const st of subj.sourceStatements) {
      const title = sanitizeHumanLabel(st.statement);
      const who = sanitizeHumanLabel(st.source, '');
      const note = who ? T.quotedBy(who) : '';
      const provenance = buildHumanProvenance(st.evidence, provOpts);
      const stVpcMeta = extractVpcViewMeta(provenance);
      extras.push({
        itemKey: st.itemKey,
        kind: 'source_statement',
        title,
        note,
        superseded: false,
        provenance,
        ...stVpcMeta,
      });
      register(st.itemKey, { title, sliceLabel: note, provenance, ...stVpcMeta });
    }

    for (const sl of slices) {
      for (const e of sl.entries) if (e.superseded) supersededCount += 1;
      if (activeFilter === 'conflicts') {
        sl.entries = sl.entries.filter((e) => e.contradicts === true);
      }
      if (hideSuperseded === true) {
        const beforeLen = sl.entries.length;
        sl.entries = sl.entries.filter((e) => !e.superseded);
        hiddenSupersededCount += beforeLen - sl.entries.length;
      }
    }

    const availableSlices = slices.filter((sl) => sl.entries.length > 0).map((sl) => sl.slice);
    const visibleSlices = activeSliceFilter !== 'all'
      ? slices.filter((sl) => sl.slice === activeSliceFilter)
      : slices;

    const focusedDupMeta = nearDupSummary.topicById.get(subj.id) || null;
    focusedTopic = {
      id: subj.id,
      itemKey: subj.itemKey,
      label: subjLabel,
      ...(focusedDupMeta?.mergeNodeId ? { mergeNodeId: focusedDupMeta.mergeNodeId } : {}),
      ...(Array.isArray(focusedDupMeta?.nearDuplicatePeers) ? { nearDuplicatePeers: focusedDupMeta.nearDuplicatePeers } : {}),
      slices: visibleSlices,
      availableSlices,
      reader: buildSubjectReader(subj, visibleSlices, eligibleSubjects, {
        hideSuperseded, sliceFilter: activeSliceFilter, query: str(query), graph,
      }),
      extras: activeFilter === 'conflicts' ? [] : extras,
      relatedSubjects: Array.isArray(subj.relatedSubjects) ? subj.relatedSubjects.slice() : [],
      isEmpty: visibleSlices.every((s) => s.entries.length === 0) && (activeFilter === 'conflicts' || activeSliceFilter !== 'all' || extras.length === 0),
    };
  }

  const stripInternalIds = (text) => String(text ?? '')
    .replace(/\b(?:chg|dream|turn)-[A-Za-z0-9_-]{4,}\b/gi, '')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s·:|-]+|[\s·:|-]+$/g, '')
    .trim();
  const recentKindMap = ONTOLOGY_AGENCY_TEXT.recentKindLabels || {};
  const recentRawLogs = world.logs
    .filter((l) => l.kind !== 'place_topics' && l.kind !== 'place_sync' && !NON_MUTATING_AUDIT_KINDS.has(l.kind) && l.kind !== 'seed_import')
    .slice(0, 8);
  const recentChangeIds = new Set(recentRawLogs.map((l) => l.changeId).filter(Boolean));
  const recentHitByChangeId = new Map();
  const worldSubjectById = new Map();
  if (recentChangeIds.size > 0) {
    for (const s of world.subjects) {
      worldSubjectById.set(s.id, s);
      if (recentHitByChangeId.size >= recentChangeIds.size) continue;
      // Preserve exact findSubjectAndItemForFocus precedence: facts (active first) -> thoughts (active first) -> snapshots -> subject
      const factHitsByCid = new Map();
      for (const f of s.facts) {
        for (const le of f.evidence?.logEntries || []) {
          const cid = le?.changeId;
          if (!cid || !recentChangeIds.has(cid) || recentHitByChangeId.has(cid)) continue;
          const prev = factHitsByCid.get(cid);
          if (!prev || (prev.superseded && !f.supersededBy)) {
            factHitsByCid.set(cid, { subjectId: s.id, itemKey: f.itemKey, superseded: Boolean(f.supersededBy) });
          }
        }
      }
      for (const [cid, hit] of factHitsByCid) recentHitByChangeId.set(cid, { subjectId: hit.subjectId, itemKey: hit.itemKey });
      const thoughtHitsByCid = new Map();
      for (const th of s.thoughts) {
        for (const le of th.evidence?.logEntries || []) {
          const cid = le?.changeId;
          if (!cid || !recentChangeIds.has(cid) || recentHitByChangeId.has(cid)) continue;
          const prev = thoughtHitsByCid.get(cid);
          if (!prev || (prev.superseded && !th.supersededBy)) {
            thoughtHitsByCid.set(cid, { subjectId: s.id, itemKey: th.itemKey, superseded: Boolean(th.supersededBy) });
          }
        }
      }
      for (const [cid, hit] of thoughtHitsByCid) recentHitByChangeId.set(cid, { subjectId: hit.subjectId, itemKey: hit.itemKey });
      for (const sn of s.snapshots) {
        for (const le of sn.evidence?.logEntries || []) {
          const cid = le?.changeId;
          if (!cid || !recentChangeIds.has(cid) || recentHitByChangeId.has(cid)) continue;
          recentHitByChangeId.set(cid, { subjectId: s.id, itemKey: sn.itemKey });
        }
      }
      for (const le of s.evidence?.logEntries || []) {
        const cid = le?.changeId;
        if (!cid || !recentChangeIds.has(cid) || recentHitByChangeId.has(cid)) continue;
        recentHitByChangeId.set(cid, { subjectId: s.id, itemKey: s.itemKey });
      }
    }
  }
  const recentChanges = recentRawLogs
    .map((l) => {
      const hit = recentHitByChangeId.get(l.changeId) || { subjectId: null, itemKey: null };
      const subjMatch = hit.subjectId ? worldSubjectById.get(hit.subjectId) || null : null;
      const friendlyKind = own(recentKindMap, l.kind) || l.kindLabel;
      // A change of the upkeep names the memory itself; its reason is a code for the bridge.
      const upkeepFact = UPKEEP_LOG_KINDS.has(l.kind) ? (subjMatch?.facts || []).find((f) => f.itemKey === hit.itemKey) : null;
      const rawSnippet = l.kind === 'forbid' ? '' : UPKEEP_LOG_KINDS.has(l.kind) ? (upkeepFact ? formatHumanFactTitle(upkeepFact, { factSplit: factSplitOn }) : '')
        : stripInternalIds(sanitizeHumanLabel(l.reason || l.about || l.messageSnippet || '', ''));
      const subjName = l.kind === 'forbid' ? '' : stripInternalIds(subjMatch ? sanitizeHumanLabel(subjMatch.label, '') : '');
      const cleanSnippet = subjName && rawSnippet && rawSnippet.toLowerCase().startsWith(subjName.toLowerCase())
        ? rawSnippet.slice(subjName.length).replace(/^[\s·:|-]+/, '').trim()
        : rawSnippet;
      const joined = [subjName, cleanSnippet].filter(Boolean).join(' · ') || friendlyKind;
      const summary = joined.length > 88 ? `${joined.slice(0, 87)}…` : joined;
      return {
        changeId: l.changeId,
        kind: l.kind,
        kindLabel: friendlyKind,
        summary,
        whenLabel: formatHumanTime(l.at, nowMs),
        roomLabel: l.conversationId ? resolveHumanRoomLabel(l.roomName, l.conversationId, resolveRoomName) : '',
        reverted: l.reverted,
        canRevert: l.canRevert,
        subjectId: hit.subjectId || null,
        itemKey: hit.itemKey || null,
      };
    });

  const matchedItemCount = eligibleSubjects.reduce((acc, s) => acc + s.facts.length + s.snapshots.length + s.thoughts.length, 0);
  const candidateKey = focusedHit.itemKey || selectedKey || null;
  const resolvedSelectedKey = candidateKey && itemsByKey.has(candidateKey) ? candidateKey : null;
  const layout = (inSideDock === true || (Number.isFinite(layoutWidth) && layoutWidth > 0 && layoutWidth <= ONTOLOGY_HUMAN_NARROW_MAX_WIDTH))
    ? 'vertical'
    : 'horizontal';
  const compact = inSideDock === true || (Number.isFinite(layoutWidth) && layoutWidth > 0 && layoutWidth <= ONTOLOGY_HUMAN_COMPACT_MAX_WIDTH);

  return {
    layout,
    compact,
    topics,
    ...(product ? { productView: true } : {}),
    focusedTopic,
    selectedKey: resolvedSelectedKey,
    selectedProvenance: resolvedSelectedKey ? itemsByKey.get(resolvedSelectedKey) : null,
    itemsByKey,
    isEmpty: !focusedTopic,
    query: str(query),
    activeFilter,
    activeSliceFilter,
    hideSuperseded: hideSuperseded === true,
    totalConflictCount,
    overviewSummary,
    duplicateCandidateCount: nearDupSummary.duplicateCandidateCount,
    firstDuplicateSubjectId: nearDupSummary.firstDuplicateSubjectId,
    duplicateCandidateSubjectIds: nearDupSummary.duplicateCandidateSubjectIds,
    supersededCount,
    hiddenSupersededCount,
    matchedItemCount,
    recentChanges,
  };
}

/**
 * fitOntologyCardWidth(rect, safe, { zoom = 1, minWidth = 680 }) -> clamped world width or null.
 * Shrinks an oversized ontology card to fit inside the visible safe viewport width so right-side
 * controls (debug toggle, provenance close button, evidence pane) are not clipped at 1280x720.
 */
export function fitOntologyCardWidth(rect, safe, { zoom = 1, minWidth = 680 } = {}) {
  const width = Number(rect?.width);
  const safeWidth = Number.isFinite(safe?.width)
    ? Number(safe.width)
    : (Number.isFinite(safe?.right) && Number.isFinite(safe?.left) ? Number(safe.right) - Number(safe.left) : NaN);
  const scale = Number(zoom);
  const floor = Number.isFinite(minWidth) && minWidth > 0 ? Math.round(minWidth) : 680;
  if (!Number.isFinite(width) || !(width > 0) || !Number.isFinite(safeWidth) || !(safeWidth > 0) || !Number.isFinite(scale) || !(scale > 0)) return null;
  const maxWorldWidth = Math.max(floor, Math.floor(safeWidth / scale));
  return width > maxWorldWidth ? maxWorldWidth : null;
}
// EGDESK_ONTOLOGY_HUMAN_MAP-END

// EGDESK_ONTOLOGY_WORLD_LOOP-BEGIN
// W7 (EGDESK_ONTOLOGY_WORLD_LOOP, default off): pure view-model helpers and single copy table for the
// bidirectional chat <-> memory <-> source loop (used-memory receipt line, fact conflict & human-decision
// protection, 2+ hop correction chains, fact-level as-of/source & deleted-source notices, P4/P15 prohibition
// complete non-exposure, and talk-based correction/forbid composer prompts). No DOM, no timers, no network.
export const ONTOLOGY_WORLD_LOOP_COPY = Object.freeze({
  usedMemoryPrefix: '이 답에 쓰인 기억',
  usedMemoryLine: (summary) => (summary ? `이 답에 쓰인 기억 · ${summary}` : '이 답에 쓰인 기억'),
  usedMemoryMore: (first, rest) => `${first} 외 ${rest}건`,
  usedMemoryCount: ONTOLOGY_SHARED_COPY.countLabel,
  usedMemoryOpenHint: '기억 카드에서 해당 사실 보기',
  asOfSource: (when, source) => [when ? `${when} 기준` : '', source].filter(Boolean).join(' · '),
  sourceDeleted: '출처가 지워졌음',
  conflictNewValue: '새 관측',
  conflictOldValue: '옛 값',
  conflictUndecided: '충돌 · 확인 필요',
  conflictCompare: (label, peer) => (peer ? `${label} · ${peer}` : label),
  humanDecisionProtected: '사람 결정 보호',
  correctionChain: (steps) => `정정 ${steps}단계`,
  correctByTalk: '대화로 고치기',
  forbidByTalk: '이건 기억하지 마',
  composerUnavailable: '대화 입력창을 찾지 못했습니다.',
  correctPrompt: (topic, factText) => (topic && factText
    ? `"${topic}"의 기억("${factText}")을 고칠게: `
    : factText
      ? `이 기억("${factText}")을 고칠게: `
      : '이 기억을 고칠게: '),
  forbidPrompt: (topic, factText) => (topic && factText
    ? `"${topic}"의 기억("${factText}")은 앞으로 기억하지 마.`
    : factText
      ? `이 기억("${factText}")은 앞으로 기억하지 마.`
      : '이 내용은 앞으로 기억하지 마.'),
});

const WORLD_LOOP_ONTOLOGY_PREFIX = 'ontology:';
const WORLD_LOOP_SNAPSHOT_PREFIX = 'ontology-snapshot:';
const WORLD_LOOP_FACT_SOURCE_PREFIX = 'ontology/facts/';
const WORLD_LOOP_PROHIBITED_STATUSES = new Set(['prohibited', 'forbidden', 'do_not_remember']);
const WORLD_LOOP_PROHIBITED_POLICIES = new Set(['forbid', 'prohibit', 'never', 'do_not_remember']);
const WORLD_LOOP_PROHIBITED_TYPES = new Set(['prohibition', 'memory_forbid', 'do_not_remember']);
const WORLD_LOOP_PROHIBITED_LOG_KINDS = new Set(['forbid', 'dream_forbid', 'memory_forbid', 'prohibit']);
const WORLD_LOOP_HUMAN_OWNERS = new Set(['person', 'human', 'user']);

function clipWorldLoopText(value, max = 80) {
  const clean = redactOntologySecrets(str(value))
    .replace(ONTOLOGY_UNSAFE_CTRL_RE, ' ')
    .replace(ONTOLOGY_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > max ? `${sliceOntologyUtf16Safe(clean, Math.max(1, max - 1))}…` : clean;
}

const hasMemoryFlag = (flags, value) => typeof value === 'string' && flags.has(value.trim().toLowerCase());

export function isProhibitedMemoryNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.prohibited === true || node.forbidden === true || node.forbid === true || node.doNotRemember === true) return true;
  return hasMemoryFlag(WORLD_LOOP_PROHIBITED_STATUSES, node.status)
    || hasMemoryFlag(WORLD_LOOP_PROHIBITED_POLICIES, node.memoryPolicy)
    || hasMemoryFlag(WORLD_LOOP_PROHIBITED_TYPES, node.type)
    || hasMemoryFlag(WORLD_LOOP_PROHIBITED_TYPES, node.kind);
}

function isProhibitedLogEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (isProhibitedMemoryNode(entry)) return true;
  if (WORLD_LOOP_PROHIBITED_LOG_KINDS.has(str(entry.kind).toLowerCase())) return true;
  if (entry.provenance?.prohibited === true || entry.provenance?.forbidden === true) return true;
  return false;
}

function someLogValue(entry, predicate) {
  return [entry?.added, entry?.removed, entry?.changes].some(list => Array.isArray(list) && list.some(item =>
    [item, item?.record, item?.before, item?.after].some(value => value && typeof value === 'object' && predicate(value))));
}

/**
 * collectProhibitedRecords(graph) -> { ids: Set<string>, entries: [], hasProhibited: boolean }
 * P4/P15 protection: collects internal blocked IDs without creating any ghost UI entries or exposing values.
 */
export function collectProhibitedRecords(graph) {
  const ids = new Set();
  let hasProhibited = false;
  const markProhibited = (rawId, ...extraIds) => {
    hasProhibited = true;
    const primary = str(rawId);
    const all = [primary, ...extraIds.map(str)].filter(Boolean);
    for (const k of all) {
      ids.add(k);
      const nfc = k.normalize('NFC');
      if (nfc !== k) ids.add(nfc);
    }
  };
  const gNodes = safeOntologyProp(graph, 'nodes');
  for (const node of Array.isArray(gNodes) ? gNodes : []) {
    if (isProhibitedMemoryNode(node)) markProhibited(safeOntologyProp(node, 'id'));
  }
  const gSnaps = safeOntologyProp(graph, 'snapshots');
  for (const snap of Array.isArray(gSnaps) ? gSnaps : []) {
    if (isProhibitedMemoryNode(snap)) markProhibited(safeOntologyProp(snap, 'snapshotId') || safeOntologyProp(snap, 'id'), safeOntologyProp(snap, 'rootRef'));
  }
  const gOccs = safeOntologyProp(graph, 'occurrences');
  for (const occ of Array.isArray(gOccs) ? gOccs : []) {
    if (isProhibitedMemoryNode(occ)) markProhibited(safeOntologyProp(occ, 'refId') || safeOntologyProp(occ, 'id'));
  }
  // A forbidden proof takes its part with it, as a forbidden evidence node does.
  const gProofs = safeOntologyProp(graph, 'readerEvidence');
  for (const row of Array.isArray(gProofs) ? gProofs : []) {
    if (isProhibitedMemoryNode(row)) markProhibited(safeOntologyProp(row, 'refId') || safeOntologyProp(row, 'id'));
  }
  const gFacts = safeOntologyProp(graph, 'facts');
  for (const fact of Array.isArray(gFacts) ? gFacts : []) {
    if (isProhibitedMemoryNode(fact)) markProhibited(safeOntologyProp(fact, 'id'), safeOntologyProp(fact, 'factId'), safeOntologyProp(fact, 'nodeId'));
  }
  const gEdges = safeOntologyProp(graph, 'edges');
  for (const edge of Array.isArray(gEdges) ? gEdges : []) {
    if (isProhibitedMemoryNode(edge)) markProhibited(safeOntologyProp(edge, 'id'));
  }
  const gRefEdges = safeOntologyProp(graph, 'referenceEdges');
  for (const edge of Array.isArray(gRefEdges) ? gRefEdges : []) {
    if (isProhibitedMemoryNode(edge)) markProhibited(safeOntologyProp(edge, 'id'));
  }
  for (const list of [
    safeOntologyProp(graph, 'prohibitions'),
    safeOntologyProp(graph, 'tombstones'),
    safeOntologyProp(graph, 'doNotRemember'),
    safeOntologyProp(graph, 'forbidRules'),
  ]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string') markProhibited(item);
      else if (item && typeof item === 'object') {
        markProhibited(
          safeOntologyProp(item, 'factId'), safeOntologyProp(item, 'nodeId'), safeOntologyProp(item, 'targetId'),
          safeOntologyProp(item, 'snapshotId'), safeOntologyProp(item, 'refId'), safeOntologyProp(item, 'id'),
          safeOntologyProp(item, 'subjectId'), safeOntologyProp(item, 'conceptId'),
        );
      }
    }
  }
  const gLog = safeOntologyProp(graph, 'membrainLog');
  for (const entry of Array.isArray(gLog) ? gLog : []) {
    if (someLogValue(entry, isProhibitedMemoryNode)) hasProhibited = true;
    if (!isProhibitedLogEntry(entry)) continue;
    let addedAny = false;
    const addId = id => {
      if (str(id)) { markProhibited(id); addedAny = true; }
    };
    for (const list of [entry.added, entry.removed, entry.changes]) {
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        addId(item?.key);
        for (const value of [item?.record, item?.before, item?.after]) {
          addId(value?.id); addId(value?.snapshotId); addId(value?.refId);
        }
      }
    }
    addId(entry.targetId); addId(entry.factId); addId(entry.nodeId); addId(entry.snapshotId);
    if (!addedAny) markProhibited(entry.changeId);
  }
  return { ids, entries: [], hasProhibited };
}

// These are one-step aliases only. Do not propagate a match from one
// prefixed id through the bare id to a different kind of record.
function memoryIdAliases(key) {
  const aliases = [key, WORLD_LOOP_ONTOLOGY_PREFIX + key, WORLD_LOOP_SNAPSHOT_PREFIX + key];
  for (const prefix of [WORLD_LOOP_ONTOLOGY_PREFIX, WORLD_LOOP_SNAPSHOT_PREFIX]) {
    if (key.startsWith(prefix)) aliases.push(key.slice(prefix.length));
  }
  return aliases;
}

function isBlockedMemoryId(blocked, raw) {
  const s = str(raw);
  if (!s || blocked.size === 0) return false;
  const check = key => memoryIdAliases(key).some(alias => blocked.has(alias));
  if (check(s)) return true;
  const nfc = s.normalize('NFC');
  return nfc !== s && check(nfc);
}

function collectTransitiveProhibitedIds(graph, initialProhibitedIds = null, collected = null) {
  const blocked = new Set();
  // Build the reverse lookup at insertion time, once per blocked id.
  // Keep it local to this graph and separate from the actual blocked ids.
  const aliases = new Set();
  const include = (id) => {
    if (blocked.has(id)) return;
    blocked.add(id);
    for (const key of memoryIdAliases(id)) aliases.add(key);
  };
  const addBlocked = (...vals) => {
    for (const v of vals) {
      const s = str(v);
      if (!s) continue;
      include(s);
      const nfc = s.normalize('NFC');
      if (nfc !== s) include(nfc);
    }
  };
  const nonAscii = /[^\x00-\x7f]/;
  const hasBlocked = (...vals) => {
    if (!aliases.size) return false;
    for (const v of vals) {
      const s = str(v);
      // All ASCII identifiers are already NFC. Preserve the original lookup
      // and the canonical spelling for every other identifier.
      if (s && (aliases.has(s) || (nonAscii.test(s) && aliases.has(s.normalize('NFC'))))) return true;
    }
    return false;
  };
  if (initialProhibitedIds && typeof initialProhibitedIds[Symbol.iterator] === 'function') {
    for (const id of initialProhibitedIds) addBlocked(id);
  }
  if (!graph || typeof graph !== 'object') return { blocked, hasBlocked };
  for (const id of (collected ?? collectProhibitedRecords(graph)).ids) addBlocked(id);
  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const rawSnapshots = Array.isArray(graph.snapshots) ? graph.snapshots : [];
  const rawOccurrences = Array.isArray(graph.occurrences) ? graph.occurrences : [];

  let prevSize = -1;
  while (blocked.size !== prevSize) {
    prevSize = blocked.size;
    for (const n of rawNodes) {
      if (!n || typeof n !== 'object') continue;
      if (isProhibitedMemoryNode(n) || hasBlocked(n.id, n.subjectId, n.about, n.aboutConceptId, n.partId, n.targetId, n.snapshotId)) {
        addBlocked(n.id);
      }
    }
    for (const s of rawSnapshots) {
      if (!s || typeof s !== 'object') continue;
      if (isProhibitedMemoryNode(s) || hasBlocked(s.snapshotId, s.id, s.subjectId, s.rootRef, s.rootConceptId, s.conceptId)) {
        addBlocked(s.snapshotId, s.id, s.rootRef);
      }
    }
    for (const o of rawOccurrences) {
      if (!o || typeof o !== 'object') continue;
      if (isProhibitedMemoryNode(o) || hasBlocked(o.refId, o.id, o.conceptId, o.subjectId, o.snapshotId, o.parentRef, o.snapshotDocId, o.evidenceId)) {
        addBlocked(o.refId, o.id);
      }
    }
  }
  return { blocked, hasBlocked };
}

export function filterProhibitedGraph(graph, prohibitedIds = null) {
  if (!graph || typeof graph !== 'object') return graph;
  return filterCollectedGraph(graph, null, prohibitedIds);
}

// Reuse only the scan performed within this synchronous projection. Public
// callers may add exclusions, but cannot replace the graph's own exclusions.
function filterCollectedGraph(graph, collected, extraIds = null) {
  const { hasBlocked } = collectTransitiveProhibitedIds(graph, extraIds, collected);
  const rawNodes = Array.isArray(graph.nodes) ? graph.nodes : [];
  const nodes = [];
  for (const n of rawNodes) {
    if (!n || typeof n !== 'object') continue;
    if (isProhibitedMemoryNode(n) || hasBlocked(n.id, n.subjectId, n.about, n.aboutConceptId, n.partId, n.targetId, n.snapshotId)) {
      continue;
    }
    nodes.push(str(n.supersededBy) && hasBlocked(n.supersededBy) ? { ...n, supersededBy: null } : n);
  }
  const rawSnapshots = Array.isArray(graph.snapshots) ? graph.snapshots : [];
  const snapshots = [];
  for (const s of rawSnapshots) {
    if (!s || typeof s !== 'object') continue;
    if (isProhibitedMemoryNode(s) || hasBlocked(s.snapshotId, s.id, s.subjectId, s.rootRef, s.rootConceptId, s.conceptId)) {
      continue;
    }
    snapshots.push(s);
  }
  const rawOccurrences = Array.isArray(graph.occurrences) ? graph.occurrences : [];
  const occurrences = [];
  for (const o of rawOccurrences) {
    if (!o || typeof o !== 'object') continue;
    if (isProhibitedMemoryNode(o) || hasBlocked(o.refId, o.id, o.conceptId, o.subjectId, o.snapshotId, o.parentRef, o.snapshotDocId, o.evidenceId)) {
      continue;
    }
    occurrences.push(o);
  }
  const filteredFacts = Array.isArray(graph.facts)
    ? graph.facts.filter((f) => f && typeof f === 'object'
      && !isProhibitedMemoryNode(f)
      && !hasBlocked(f.id, f.factId, f.nodeId, f.subjectId, f.aboutConceptId, f.partId, f.targetId, f.snapshotId))
    : undefined;
  const edges = (Array.isArray(graph.edges) ? graph.edges : [])
    .filter((e) => e && typeof e === 'object'
      && !isProhibitedMemoryNode(e)
      && !hasBlocked(e.id, e.source, e.target, e.sourceRef, e.targetRef, e.declaredBy, e.subjectId));
  const filteredRefEdges = Array.isArray(graph.referenceEdges)
    ? graph.referenceEdges.filter((e) => e && typeof e === 'object'
      && !isProhibitedMemoryNode(e)
      && !hasBlocked(e.id, e.sourceRef, e.targetRef, e.declaredBy, e.source, e.target, e.fromRef, e.toRef, e.subjectId))
    : undefined;
  let readerEvidence;
  if (Array.isArray(graph.readerEvidence)) {
    const visible = new Map(occurrences.map(o => [o.refId, o.snapshotId]));
    readerEvidence = graph.readerEvidence.filter(row => row && typeof row === 'object' && !isProhibitedMemoryNode(row)
      && row.refId && visible.get(row.refId) === row.snapshotId && !hasBlocked(row.refId, row.snapshotId));
  }
  const logValueTouchesBlocked = value => isProhibitedMemoryNode(value) || hasBlocked(
    value.key, value.id, value.about, value.subjectId, value.snapshotId, value.refId, value.source, value.target,
    value.declaredBy, value.conceptId, value.aboutConceptId, value.factId, value.nodeId, value.targetId,
    value.sourceRef, value.targetRef, value.fromRef, value.toRef, value.supersededBy,
  );
  const membrainLog = (Array.isArray(graph.membrainLog) ? graph.membrainLog : [])
    .filter(entry => entry && typeof entry === 'object' && !isProhibitedLogEntry(entry)
      && !hasBlocked(entry.changeId) && !logValueTouchesBlocked(entry) && !someLogValue(entry, logValueTouchesBlocked));
  const lintFindingTouchesBlocked = (f) => {
    if (!f || typeof f !== 'object') return true;
    if (hasBlocked(f.subject, f.subjectId, f.nodeId, f.factId, f.targetId, f.snapshotId, f.conceptId)) return true;
    if (Array.isArray(f.refs) && f.refs.some((ref) => hasBlocked(ref))) return true;
    return false;
  };
  const filteredLint = Array.isArray(graph.lint)
    ? graph.lint.filter((f) => !lintFindingTouchesBlocked(f))
    : (graph.lint && typeof graph.lint === 'object' && Array.isArray(graph.lint.findings)
      ? {
        ...graph.lint,
        findings: graph.lint.findings.filter((f) => !lintFindingTouchesBlocked(f)),
      }
      : undefined);
  return {
    ...graph,
    nodes,
    edges,
    snapshots,
    occurrences,
    membrainLog,
    ...(filteredFacts ? { facts: filteredFacts } : {}),
    ...(filteredRefEdges ? { referenceEdges: filteredRefEdges } : {}),
    ...(readerEvidence ? { readerEvidence } : {}),
    ...(filteredLint ? { lint: filteredLint } : {}),
    ...(Array.isArray(graph.tombstones) ? { tombstones: [] } : {}),
    prohibitions: [],
    doNotRemember: [],
    forbidRules: [],
  };
}

export function isHumanProtectedFact(rawNode, rawLogs = []) {
  if (rawNode && typeof rawNode === 'object') {
    if (rawNode.humanDecision === true || rawNode.protectedByHuman === true) return true;
    if (WORLD_LOOP_HUMAN_OWNERS.has(str(rawNode.decisionOwner).toLowerCase())) return true;
    if (WORLD_LOOP_HUMAN_OWNERS.has(str(rawNode.authority).toLowerCase())) return true;
    if (WORLD_LOOP_HUMAN_OWNERS.has(str(rawNode.authorRole).toLowerCase())) return true;
  }
  for (const entry of Array.isArray(rawLogs) ? rawLogs : []) {
    if (!entry || entry.revertedAt || entry.reverted) continue;
    if (str(entry.kind) === 'conflict_resolve') {
      const nodeId = str(rawNode?.id);
      if (!nodeId) continue;
      const keptByEntry = (Array.isArray(entry.changes) ? entry.changes : []).some(
        (c) => c?.collection === 'nodes' && c.key === nodeId && (c.after?.humanDecision === true || WORLD_LOOP_HUMAN_OWNERS.has(str(c.after?.decisionOwner).toLowerCase())),
      );
      if (keptByEntry) return true;
      continue;
    }
    if (str(entry.kind) === 'person_edit') {
      const nodeId = str(rawNode?.id);
      if (!nodeId) continue;
      const createdByEntry = (Array.isArray(entry.added) ? entry.added : []).some(
        (a) => a?.collection === 'nodes' && a.key === nodeId && (a.record?.humanDecision === true || WORLD_LOOP_HUMAN_OWNERS.has(str(a.record?.decisionOwner).toLowerCase())),
      );
      if (createdByEntry) return true;
      continue;
    }
    if (str(entry.kind) === 'human_decision') return true;
    const p = entry.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
    if (p?.humanDecision === true || p?.protectedByHuman === true) return true;
    if (WORLD_LOOP_HUMAN_OWNERS.has(str(p?.decisionOwner).toLowerCase())) return true;
  }
  return false;
}

export function isAgentInferredFact(rawNode, rawLogs = []) {
  if (isHumanProtectedFact(rawNode, rawLogs)) return false;
  if (rawNode && typeof rawNode === 'object') {
    if (rawNode.inferredByAgent === true || rawNode.scope != null) return true;
    const role = str(rawNode.authorRole || rawNode.authority || rawNode.decisionOwner).toLowerCase();
    if (role === 'agent' || role === 'ai' || role === 'inference') return true;
  }
  for (const entry of Array.isArray(rawLogs) ? rawLogs : []) {
    if (!entry || entry.revertedAt || entry.reverted) continue;
    const p = entry.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
    if (p?.confirmedByPerson === false || p?.inferredByAgent === true || str(p?.source) === 'agent_inference') return true;
  }
  return false;
}

function collectDeletedSourceIds(graph) {
  const deleted = new Set();
  for (const list of [graph?.deletedSources, graph?.deletedConversations]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const s = typeof item === 'string' ? str(item) : str(item?.conversationId || item?.answerId || item?.id || item?.path);
      if (s) deleted.add(s);
    }
  }
  return deleted;
}

function isSourceDeletedFor({ rawNode = null, evidence = null, rawLogs = [], deletedSources = new Set(), sourceExists = null, vpcSources = null } = {}) {
  if (rawNode && typeof rawNode === 'object') {
    const rawStatus = str(rawNode.sourceStatus).toLowerCase();
    if (rawNode.sourceDeleted === true || rawStatus === 'deleted' || rawStatus === 'purged' || Boolean(str(rawNode.sourceDeletedAt))) return true;
  }
  if (evidence?.sourceDeleted === true) return true;
  const vpcProv = evidence?.vpcProvenance || resolveVpcProvenanceDescriptor(evidence, { vpcSources, rawLogs });
  if (vpcProv?.status === 'purged') return true;
  for (const entry of Array.isArray(rawLogs) ? rawLogs : []) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.sourceDeleted === true) return true;
    const p = entry.provenance && typeof entry.provenance === 'object' ? entry.provenance : null;
    const pStatus = str(p?.sourceStatus).toLowerCase();
    if (p?.sourceDeleted === true || pStatus === 'deleted' || pStatus === 'purged' || Boolean(str(p?.deletedAt))) return true;
  }
  const convId = str(evidence?.conversationId);
  const ansId = str(evidence?.answerId);
  const pathVal = str(evidence?.path);
  if ((convId && deletedSources.has(convId)) || (ansId && deletedSources.has(ansId)) || (pathVal && deletedSources.has(pathVal))) return true;
  if (typeof sourceExists === 'function' && convId) {
    try {
      if (sourceExists(convId, ansId || null) === false) return true;
    } catch { /* unknown source availability is not treated as deleted */ }
  }
  return false;
}

const WORLD_LOOP_INTERNAL_TYPE_LABELS = new Set([
  'card', 'board', 'desk', 'desktop', 'window', 'panel', 'tab', 'browser', 'file', 'memo',
  'terminal', 'chat', 'canvas', 'region', 'group', 'shape', 'widget', 'drawer', 'dialog',
  'popup', 'surface', 'chrome', 'run bubble', 'run playback',
  'fact', 'node', 'edge', 'entity', 'subject', 'object', 'memory', 'concept', 'snapshot',
  'occurrence', 'record', 'item', 'document', 'note', 'entry', 'claim', 'thought', 'goal',
  'plan', 'rule', 'event', 'schedule', 'question', 'hold', 'hypothesis', 'reference', 'source',
  'sourceref', 'source_ref', 'source ref', 'projection', 'facet', 'axis', 'view', 'schema',
  'index', 'world', 'reality', 'ontology', 'action', 'actor', 'architecture', 'operation',
  'output', 'primitive', 'representative', 'boundary', 'carrier', 'statement', 'log', 'trace',
  'run', 'thread', 'message', 'attachment', 'context', 'artifact', 'unknown', 'unlabeled',
  'untitled', 'product_concept', 'world_subject', 'world_part', 'concept_handle',
  'composite_snapshot', 'source_statement', 'statement_source', 'document_claim',
  'canonical_entity', 'runtime_surface', 'hardware_group', 'hardware_resource', 'software_resource',
  'meta_model', 'view_model', 'relation_map', 'primary_axis', 'implementation_plan',
  'eg-desk world', 'eg-desk ontology', 'ontology schema', 'binding type', 'canonical concept',
  'cross-facet binding', 'action execution', 'runtime actors', 'architecture runtime',
  'operation layer', 'structured output', 'hardware compute', 'chat memory', 'desktop runtime',
  'llm chat session', 'future representative', 'past representative', 'present representative',
  'multiverse representative', 'surface browser', 'surface cloud', 'surface files',
  'repo code', 'revisions file', 'simulated state', 'candidate future', 'alternate plan',
  'llm chat runtime assembly', 'local runtime inventory', 'eg-desk world graph',
  'canvas-native ontology rendering plan', 'time-sliced flat deck',
  'time-sliced spatial coordinate', 'faceted concept model (authoring / deferred explorer)',
  'identity rail (deferred)', 'view projection',
]);

const WORLD_LOOP_INTERNAL_ID_PREFIXES = [
  'egdesk.', 'ontology.', 'projection.', 'facet.', 'facets/', 'axis.', 'axes/',
  'view.', 'map.', 'binding.', 'action.', 'actor.', 'architecture.', 'entity.',
  'operation.', 'output.', 'reality.', 'source.', 'surface.', 'time.', 'history.', 'logs.',
  'repo.', 'revisions.', 'simulated.', 'candidate.', 'alternate.',
];

function isInternalOntologyMetaId(nodeId) {
  const raw = str(nodeId).toLowerCase();
  if (!raw) return false;
  return WORLD_LOOP_INTERNAL_ID_PREFIXES.some((prefix) => raw === prefix || raw.startsWith(prefix));
}

function isInternalMemoryTypeLabel(label, item = null) {
  const clean = str(label);
  if (!clean) return true;
  const lower = clean.toLowerCase().replace(/\s+/g, ' ');
  if (WORLD_LOOP_INTERNAL_TYPE_LABELS.has(lower)) return true;
  if (/^(?:projection|facet|axis|view|map|binding|history|logs|axes|facets)\s+/i.test(lower)) return true;
  if (/\s+(?:facet|axis|projection|representative|schema|md)$/i.test(lower)) return true;
  const kind = str(item?.kind).toLowerCase();
  const type = str(item?.type).toLowerCase();
  if ((kind && lower === kind) || (type && lower === type)) return true;
  return false;
}

function buildUsedMemoryGraphIndex(graph, prohibitedIds = null) {
  if (!graph || typeof graph !== 'object') return null;
  const safeGraph = filterProhibitedGraph(graph, prohibitedIds);
  const nodesById = new Map();
  for (const node of Array.isArray(safeGraph.nodes) ? safeGraph.nodes : []) {
    if (node && typeof node === 'object' && str(node.id)) nodesById.set(str(node.id), node);
  }
  const snapshotsById = new Map();
  for (const snap of Array.isArray(safeGraph.snapshots) ? safeGraph.snapshots : []) {
    if (snap && typeof snap === 'object' && str(snap.snapshotId)) snapshotsById.set(str(snap.snapshotId), snap);
  }
  return { nodesById, snapshotsById };
}

function resolveUsedMemoryLabel(item, { nodeId = '', snapshotId = '', isInternalMeta = false, graphIndex = null, blocked = null } = {}) {
  if (isInternalMeta) return '';
  const isBlocked = (v) => Boolean(blocked && isBlockedMemoryId(blocked, v));
  if (isBlocked(item?.subjectId) || isBlocked(nodeId) || isBlocked(snapshotId)) return '';
  const candidates = [
    item.displayTitle,
    item.memoryTitle,
    item.factTitle,
    item.title,
    item.label,
    item.name,
    item.subjectLabel,
    item.subjectName,
    item.topicLabel,
    item.topic,
  ];
  const attr = str(item.attribute);
  const val = str(item.value);
  if (attr && val) candidates.push(`${attr}: ${val}`);
  if (val) candidates.push(val);
  if (!isInternalMeta) {
    candidates.push(item.summary, item.statement, item.description);
  }
  if (graphIndex) {
    if (snapshotId && graphIndex.snapshotsById.has(snapshotId)) {
      const snap = graphIndex.snapshotsById.get(snapshotId);
      if (!isBlocked(snap.subjectId)) {
        candidates.push(snap.label);
        const subj = str(snap.subjectId) ? graphIndex.nodesById.get(str(snap.subjectId)) : null;
        if (subj && !isBlocked(subj.id) && !isBlocked(subj.subjectId) && !isBlocked(subj.snapshotId)) {
          candidates.push(subj.label);
        }
      }
    }
    if (nodeId && !isInternalMeta && graphIndex.nodesById.has(nodeId)) {
      const node = graphIndex.nodesById.get(nodeId);
      if (!isBlocked(node.subjectId) && !isBlocked(node.snapshotId)) {
        candidates.push(node.label);
        const nAttr = str(node.attribute);
        const nVal = str(node.value);
        if (nAttr && nVal) candidates.push(`${nAttr}: ${nVal}`);
        else if (nVal) candidates.push(nVal);
        const subj = str(node.subjectId) ? graphIndex.nodesById.get(str(node.subjectId)) : null;
        if (subj && !isBlocked(subj.id) && !isBlocked(subj.subjectId) && !isBlocked(subj.snapshotId)) {
          candidates.push(subj.label);
        }
      }
    }
  }
  for (const raw of candidates) {
    const cleaned = sanitizeHumanLabel(raw, '');
    if (!cleaned) continue;
    if (isInternalMemoryTypeLabel(cleaned, item)) continue;
    return clipWorldLoopText(cleaned, 60);
  }
  return '';
}

/**
 * extractUsedMemoriesFromRun(run, { prohibitedIds, graph }) -> [{ id, nodeId, snapshotId, kind, title, isInternalMeta }]
 * Reads attached ontology items from the turn's decisionContext activity (or explicit usedMemories).
 * Prioritizes human-readable memory names and never falls back to internal type names (e.g. "Card").
 */
export function extractUsedMemoriesFromRun(run, { prohibitedIds = null, graph = null } = {}) {
  if (!run || typeof run !== 'object') return [];
  const initialBlocked = prohibitedIds && typeof prohibitedIds[Symbol.iterator] === 'function'
    ? prohibitedIds
    : null;
  const { blocked } = collectTransitiveProhibitedIds(graph, initialBlocked);
  const graphIndex = buildUsedMemoryGraphIndex(graph, blocked);
  const rawItems = [];
  const activities = Array.isArray(run.activities) ? run.activities : [];
  const attachedRows = activities.filter((row) => row?.kind === 'decisionContext' && row.detail?.attached === true && Array.isArray(row.detail.items));
  const latestRow = attachedRows.length ? attachedRows[attachedRows.length - 1] : null;
  if (latestRow) rawItems.push(...latestRow.detail.items);
  if (Array.isArray(run.usedMemories)) rawItems.push(...run.usedMemories);

  const out = [];
  const seen = new Set();
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    if (isProhibitedMemoryNode(item)) continue;
    const rawId = str(item.id);
    let nodeId = str(item.nodeId || item.factId);
    let snapshotId = str(item.snapshotId);
    const subjectId = str(item.subjectId);
    let kind = str(item.kind);
    if (!nodeId && rawId.startsWith(WORLD_LOOP_ONTOLOGY_PREFIX)) {
      nodeId = rawId.slice(WORLD_LOOP_ONTOLOGY_PREFIX.length);
      if (!kind) kind = str(item.source).startsWith(WORLD_LOOP_FACT_SOURCE_PREFIX) ? 'fact' : 'concept';
    } else if (!snapshotId && rawId.startsWith(WORLD_LOOP_SNAPSHOT_PREFIX)) {
      snapshotId = rawId.slice(WORLD_LOOP_SNAPSHOT_PREFIX.length);
      if (!kind) kind = 'snapshot';
    }
    if (!nodeId && !snapshotId) continue;
    if (
      isBlockedMemoryId(blocked, nodeId)
      || isBlockedMemoryId(blocked, snapshotId)
      || isBlockedMemoryId(blocked, rawId)
      || isBlockedMemoryId(blocked, subjectId)
    ) continue;
    const graphNode = nodeId && graphIndex ? graphIndex.nodesById.get(nodeId) : null;
    if (graphNode && (isBlockedMemoryId(blocked, graphNode.subjectId) || isBlockedMemoryId(blocked, graphNode.snapshotId))) continue;
    const linkedSnap = graphNode?.snapshotId && graphIndex ? graphIndex.snapshotsById.get(str(graphNode.snapshotId)) : null;
    const isSnapDoc = Boolean(
      nodeId && !snapshotId && graphNode && graphNode.type !== 'fact' && graphNode.snapshotId
      && (linkedSnap?.id === nodeId || graphNode.type === 'snapshot_doc' || graphNode.type === 'snapshot' || String(nodeId).startsWith('snapshot.')),
    );
    if (isSnapDoc) {
      snapshotId = str(graphNode.snapshotId);
      if (!kind || kind === 'concept' || kind === 'fact') kind = 'snapshot';
    }
    const graphSnap = snapshotId && graphIndex ? graphIndex.snapshotsById.get(snapshotId) : null;
    if (graphSnap && isBlockedMemoryId(blocked, graphSnap.subjectId)) continue;
    const isInternalMeta = Boolean(nodeId && !snapshotId && isInternalOntologyMetaId(nodeId));
    const title = resolveUsedMemoryLabel(item, { nodeId, snapshotId, isInternalMeta, graphIndex, blocked });
    const dedupKey = snapshotId ? `s:${snapshotId}` : `n:${nodeId}`;
    const snapDocKey = graphSnap?.id ? `n:${str(graphSnap.id)}` : '';
    const titleKey = !isInternalMeta && title ? `t:${title.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()}` : '';
    if (seen.has(dedupKey) || (snapDocKey && seen.has(snapDocKey)) || (titleKey && seen.has(titleKey))) continue;
    seen.add(dedupKey);
    if (nodeId) seen.add(`n:${nodeId}`);
    if (snapDocKey) seen.add(snapDocKey);
    if (titleKey) seen.add(titleKey);
    out.push({
      id: rawId || (snapshotId ? `${WORLD_LOOP_SNAPSHOT_PREFIX}${snapshotId}` : `${WORLD_LOOP_ONTOLOGY_PREFIX}${nodeId}`),
      nodeId: snapshotId ? null : (nodeId || null),
      snapshotId: snapshotId || null,
      kind: kind || (snapshotId ? 'snapshot' : 'fact'),
      title,
      isInternalMeta,
    });
  }
  return out;
}

/**
 * buildUsedMemoryReceipt(run, options) -> quiet one-line receipt view model for chat answers, or null.
 */
export function buildUsedMemoryReceipt(run, { prohibitedIds = null, graph = null } = {}) {
  const C = ONTOLOGY_WORLD_LOOP_COPY;
  const items = extractUsedMemoriesFromRun(run, { prohibitedIds, graph });
  if (!items.length) return null;
  const rankItem = (item) => {
    if (item.title && !item.isInternalMeta && (item.kind === 'fact' || item.kind === 'snapshot')) return 0;
    if (item.title && !item.isInternalMeta) return 1;
    if (item.title) return 2;
    if (!item.isInternalMeta) return 3;
    return 4;
  };
  const ranked = items
    .map((item, idx) => ({ item, idx, rank: rankItem(item) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((entry) => entry.item);
  const titled = [...new Set(ranked.map((item) => item.title).filter(Boolean))];
  const summary = titled.length === 1 && items.length === 1
    ? titled[0]
    : titled.length >= 1 && items.length > 1
      ? C.usedMemoryMore(titled[0], items.length - 1)
      : C.usedMemoryCount(items.length);
  const factIds = items.map((item) => item.nodeId).filter(Boolean);
  const snapshotIds = items.map((item) => item.snapshotId).filter(Boolean);
  const primary = ranked[0];
  return {
    testid: 'chat-used-memory-receipt',
    text: C.usedMemoryLine(summary),
    detail: titled.length ? `${C.usedMemoryPrefix}: ${titled.join(', ')}` : C.usedMemoryLine(C.usedMemoryCount(items.length)),
    openHint: C.usedMemoryOpenHint,
    items,
    factIds,
    snapshotIds,
    primaryTarget: {
      conceptId: primary.nodeId || null,
      snapshotId: primary.snapshotId || null,
    },
  };
}

/**
 * mergeMemoryTalkDraft({ currentDraft, previousAutoPrompt, nextPrompt }) -> string
 * Replaces a previously auto-inserted W7 memory talk prompt with the new single prompt,
 * while preserving any text the person typed manually.
 */
export function mergeMemoryTalkDraft({ currentDraft = '', previousAutoPrompt = '', nextPrompt = '' } = {}) {
  const prompt = str(nextPrompt);
  const current = str(currentDraft);
  if (!prompt) return current;
  if (!current) return prompt;
  const prev = str(previousAutoPrompt);
  if (prev) {
    const idx = current.lastIndexOf(prev);
    if (idx >= 0) {
      const before = current.slice(0, idx).trim();
      const after = current.slice(idx + prev.length).trim();
      return [before, after, prompt].filter(Boolean).join('\n');
    }
  }
  return current.includes(prompt) ? current : `${current}\n${prompt}`;
}

/**
 * buildMemoryTalkPrompt({ action, topicLabel, title, prohibited }) -> { action, promptText }
 * Builds a quoted natural-language prompt for the chat composer (P2/P4, no edit form).
 */
export function buildMemoryTalkPrompt({ action = 'correct', topicLabel = '', title = '', prohibited = false } = {}) {
  const C = ONTOLOGY_WORLD_LOOP_COPY;
  const normalizedAction = action === 'forbid' ? 'forbid' : 'correct';
  const safeTopic = clipWorldLoopText(sanitizeHumanLabel(topicLabel, ''), 40);
  const safeFact = prohibited === true ? '' : clipWorldLoopText(sanitizeHumanLabel(title, ''), 80);
  const promptText = normalizedAction === 'forbid'
    ? C.forbidPrompt(safeTopic, safeFact)
    : C.correctPrompt(safeTopic, safeFact);
  return { action: normalizedAction, promptText };
}

function findSubjectAndItemsForUsedMemory(world, {
  pendingFactIds = null,
  pendingSnapshotIds = null,
  pendingUsedItems = null,
  prohibitedIds = null,
  rawNodesById = null,
  factSplitOn = false,
} = {}) {
  const factIdList = (Array.isArray(pendingFactIds) ? pendingFactIds : []).map(str).filter(Boolean);
  const snapIdList = (Array.isArray(pendingSnapshotIds) ? pendingSnapshotIds : []).map(str).filter(Boolean);
  const rawItems = Array.isArray(pendingUsedItems) ? pendingUsedItems : [];
  let subjectId = null;
  let primaryItemKey = null;
  const highlightedKeys = [];
  const usedMemories = [];
  const memoryIndexByKey = new Map();

  const subjLabelOf = (subj) => sanitizeHumanLabel(subj?.label, '');
  const pushKey = (sid, key) => {
    if (!subjectId && sid) subjectId = sid;
    if (key && !highlightedKeys.includes(key)) highlightedKeys.push(key);
    if (!primaryItemKey && key) primaryItemKey = key;
  };
  const pushMemory = ({ id, conceptKey = '', label, sid = null, sLabel = '', itemKey = null }) => {
    const cleanLabel = clipWorldLoopText(sanitizeHumanLabel(label, ''), 60);
    if (!cleanLabel) return;
    const normLabel = cleanLabel.replace(/\s+/g, ' ').trim().toLowerCase();
    const keys = [];
    if (itemKey) keys.push(`k:${itemKey}`);
    if (conceptKey) keys.push(`c:${conceptKey}`);
    if (id) keys.push(`id:${id}`);
    if (normLabel) keys.push(`l:${normLabel}`);
    let existingIdx = -1;
    for (const k of keys) {
      if (memoryIndexByKey.has(k)) {
        existingIdx = memoryIndexByKey.get(k);
        break;
      }
    }
    const nextEntry = {
      id: str(id) || itemKey || cleanLabel,
      label: cleanLabel,
      subjectId: sid || null,
      subjectLabel: sLabel || '',
      itemKey: itemKey || null,
      selectable: Boolean(sid && itemKey),
    };
    if (existingIdx >= 0) {
      if (!usedMemories[existingIdx].selectable && nextEntry.selectable) {
        usedMemories[existingIdx] = nextEntry;
      }
      for (const k of keys) memoryIndexByKey.set(k, existingIdx);
      return;
    }
    const idx = usedMemories.length;
    usedMemories.push(nextEntry);
    for (const k of keys) memoryIndexByKey.set(k, idx);
  };
  const resolveSnapshotId = (sid, fallbackTitle = '') => {
    if (!sid || (prohibitedIds && isBlockedMemoryId(prohibitedIds, sid))) return false;
    let matched = false;
    for (const subj of world.subjects) {
      const sLabel = subjLabelOf(subj);
      const hitSnap = subj.snapshots.find((s) => s.snapshotId === sid || s.id === sid);
      if (hitSnap) {
        pushKey(subj.id, hitSnap.itemKey);
        pushMemory({ id: hitSnap.snapshotId || sid, conceptKey: `snap:${hitSnap.snapshotId || sid}`, label: hitSnap.label || fallbackTitle || sLabel, sid: subj.id, sLabel, itemKey: hitSnap.itemKey });
        matched = true;
      }
    }
    if (!matched && fallbackTitle) pushMemory({ id: sid, conceptKey: `snap:${sid}`, label: fallbackTitle });
    return matched;
  };
  const resolveFactId = (fid, fallbackTitle = '') => {
    if (!fid || (prohibitedIds && isBlockedMemoryId(prohibitedIds, fid))) return false;
    const rawNode = rawNodesById?.get?.(fid) || null;
    for (const subj of world.subjects) {
      const snapHit = subj.snapshots.find((s) => s.id === fid || s.snapshotId === fid);
      if (snapHit) return resolveSnapshotId(snapHit.snapshotId || fid, fallbackTitle || snapHit.label || '');
    }
    if (rawNode && rawNode.type !== 'fact' && rawNode.snapshotId
      && (rawNode.type === 'snapshot_doc' || rawNode.type === 'snapshot' || String(fid).startsWith('snapshot.'))
      && resolveSnapshotId(str(rawNode.snapshotId), fallbackTitle || rawNode.label || '')) return true;
    let matched = false;
    for (const subj of world.subjects) {
      const sLabel = subjLabelOf(subj);
      const hitFact = subj.facts.find((f) => f.id === fid || f.partId === fid);
      if (hitFact) {
        pushKey(subj.id, hitFact.itemKey);
        pushMemory({ id: fid, conceptKey: `fact:${hitFact.id}`, label: formatHumanFactTitle(hitFact, { factSplit: factSplitOn }) || fallbackTitle, sid: subj.id, sLabel, itemKey: hitFact.itemKey });
        matched = true;
        continue;
      }
      const hitThought = subj.thoughts.find((t) => t.id === fid);
      if (hitThought) {
        pushKey(subj.id, hitThought.itemKey);
        pushMemory({ id: fid, conceptKey: `thought:${hitThought.id}`, label: hitThought.title || hitThought.label || fallbackTitle, sid: subj.id, sLabel, itemKey: hitThought.itemKey });
        matched = true;
        continue;
      }
      const hitSource = subj.sourceStatements.find((s) => s.id === fid);
      if (hitSource) {
        pushKey(subj.id, hitSource.itemKey);
        pushMemory({ id: fid, conceptKey: `source:${hitSource.id}`, label: hitSource.title || hitSource.label || fallbackTitle, sid: subj.id, sLabel, itemKey: hitSource.itemKey });
        matched = true;
        continue;
      }
      for (const snap of subj.snapshots) {
        const part = snap.parts.all.find((p) => p.conceptId === fid || p.id === fid);
        if (part) {
          pushKey(subj.id, part.itemKey);
          pushMemory({ id: fid, conceptKey: `concept:${fid}`, label: part.label || fallbackTitle, sid: subj.id, sLabel, itemKey: part.itemKey });
          matched = true;
        }
      }
      for (const part of [...subj.parts.physical, ...subj.parts.virtual]) {
        if (part.conceptId === fid || part.id === fid) {
          pushKey(subj.id, part.itemKey);
          pushMemory({ id: fid, conceptKey: `concept:${fid}`, label: part.label || fallbackTitle, sid: subj.id, sLabel, itemKey: part.itemKey });
          matched = true;
        }
      }
      if (subj.id === fid) {
        const firstKey = subj.snapshots[0]?.itemKey || subj.facts[0]?.itemKey || subj.itemKey;
        pushKey(subj.id, subj.itemKey);
        pushMemory({ id: fid, conceptKey: `concept:${fid}`, label: sLabel || fallbackTitle, sid: subj.id, sLabel, itemKey: firstKey });
        matched = true;
      }
    }
    if (!matched) {
      const candidate = fallbackTitle || rawNode?.displayFact || rawNode?.label || '';
      if (candidate && !isInternalOntologyMetaId(fid) && !isInternalMemoryTypeLabel(candidate, rawNode)) {
        pushMemory({ id: fid, conceptKey: `concept:${fid}`, label: candidate });
      }
    }
    return matched;
  };

  for (const item of rawItems) {
    if (!item || typeof item !== 'object' || isProhibitedMemoryNode(item)) continue;
    const itemSid = str(item.snapshotId);
    const itemFid = str(item.nodeId || item.factId);
    const itemTitle = str(item.title);
    if (itemSid) resolveSnapshotId(itemSid, itemTitle);
    else if (itemFid) resolveFactId(itemFid, itemTitle);
    else if (itemTitle && !item.isInternalMeta) pushMemory({ id: str(item.id), label: itemTitle });
  }
  for (const fid of factIdList) resolveFactId(fid);
  for (const sid of snapIdList) resolveSnapshotId(sid);
  return { subjectId, itemKey: primaryItemKey, highlightedKeys, usedMemories };
}

function buildFactChainMeta(facts) {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const replacedByMap = new Map(); // newerId -> [olderFact...]
  for (const f of facts) {
    if (!f.supersededBy || !byId.has(f.supersededBy)) continue;
    let list = replacedByMap.get(f.supersededBy);
    if (!list) { list = []; replacedByMap.set(f.supersededBy, list); }
    list.push(f);
  }
  const olderVersionsById = new Map();
  const supersededDepthById = new Map();
  for (const f of facts) {
    const older = [];
    const seen = new Set([f.id]);
    const queue = (replacedByMap.get(f.id) || []).map((node) => ({ node, depth: 1 }));
    for (let i = 0; i < queue.length; i += 1) {
      const { node, depth } = queue[i];
      if (!node || seen.has(node.id)) continue;
      seen.add(node.id);
      older.push({ id: node.id, depth });
      if (!supersededDepthById.has(node.id) || depth < supersededDepthById.get(node.id)) {
        supersededDepthById.set(node.id, depth);
      }
      for (const prev of replacedByMap.get(node.id) || []) {
        if (!seen.has(prev.id)) queue.push({ node: prev, depth: depth + 1 });
      }
    }
    olderVersionsById.set(f.id, older);
  }
  return { olderVersionsById, supersededDepthById };
}

/**
 * buildOntologyWorldLoopModel(graph, options)
 * W7 enriched human-readable memory view model:
 * - P4/P15 prohibition filtering & complete UI non-exposure (zero ghost rows)
 * - Fact-level as-of & source ("언제 기준 · 어디서") and deleted-source notice ("출처가 지워졌음")
 * - Conflict comparison (new observation vs old value, contradicts pairs, human decision protection)
 * - 2+ hop correction chain depth & ordering (cycle-safe)
 * - Jump/highlight target resolution from chat "이 답에 쓰인 기억" receipt
 * - Talk-based correction/forbid prompt descriptors (no edit forms)
 */
export function buildOntologyWorldLoopModel(graph, {
  subjectId = null,
  relatedId = null,
  productFocus = false,
  selectedKey = null,
  pendingConceptId = null,
  pendingSnapshotId = null,
  pendingChangeId = null,
  pendingFactIds = null,
  pendingSnapshotIds = null,
  pendingUsedItems = null,
  resolveRoomName = null,
  sourceExists = null,
  vpcSources = null,
  nowMs = Date.now(),
  layoutWidth = null,
  inSideDock = false,
  factSplit,
  query = '',
  filter = 'all',
  hideSuperseded = false,
  sliceFilter = 'all',
} = {}) {
  const C = ONTOLOGY_WORLD_LOOP_COPY;
  const H = ONTOLOGY_HUMAN_MAP_TEXT;
  const prohibited = collectProhibitedRecords(graph);
  const safeGraph = prohibited.ids.size > 0 || prohibited.hasProhibited === true
    ? filterCollectedGraph(graph, prohibited)
    : graph;
  const factSplitOn = factSplit === undefined ? safeGraph?.factSplit === true : factSplit === true;
  const deletedSources = collectDeletedSourceIds(safeGraph);
  const resolvedVpcSources = (vpcSources && typeof vpcSources === 'object')
    ? vpcSources
    : (safeGraph?.vpcSources && typeof safeGraph.vpcSources === 'object' ? safeGraph.vpcSources : null);

  const rawNodesById = new Map((Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).map((n) => [n.id, n]));
  const rawLogsByNode = new Map();
  for (const entry of Array.isArray(safeGraph?.membrainLog) ? safeGraph.membrainLog : []) {
    if (!entry || typeof entry !== 'object' || entry.revertedAt) continue;
    for (const item of Array.isArray(entry.added) ? entry.added : []) {
      const key = str(item?.key) || str(item?.record?.id);
      if (key) pushMapList(rawLogsByNode, key, entry);
    }
    for (const item of Array.isArray(entry.changes) ? entry.changes : []) {
      const key = str(item?.key);
      if (key) pushMapList(rawLogsByNode, key, entry);
    }
    if (str(entry.aboutConceptId)) pushMapList(rawLogsByNode, str(entry.aboutConceptId), entry);
    if (str(entry.subjectId)) pushMapList(rawLogsByNode, str(entry.subjectId), entry);
  }

  const world = buildOntologyWorldModel(safeGraph, {
    roomId: 'all',
    subjectId: null,
    ...(factSplit !== undefined ? { factSplit: factSplitOn } : {}),
    ...(resolveRoomName ? { resolveRoomName } : {}),
    _alreadyFiltered: true,
    _subjectsOnly: true,
  });
  const usedHit = findSubjectAndItemsForUsedMemory(world, {
    pendingFactIds,
    pendingSnapshotIds,
    pendingUsedItems,
    prohibitedIds: prohibited.ids,
    rawNodesById,
    factSplitOn,
  });
  const effectiveSubjectId = usedHit.subjectId || subjectId;
  const effectiveSelectedKey = usedHit.itemKey || selectedKey;

  const activeFilter = filter === 'conflicts' ? 'conflicts' : 'all';
  const activeSliceFilter = ['past', 'present', 'future'].includes(sliceFilter) ? sliceFilter : 'all';
  // Pass filter:'all' and sliceFilter:'all' to base so protected_conflict & cross-slice chains are decorated before filtering
  const base = buildOntologyHumanModel(safeGraph, {
    subjectId: effectiveSubjectId,
    relatedId,
    productFocus,
    selectedKey: effectiveSelectedKey,
    pendingConceptId,
    pendingSnapshotId,
    pendingChangeId,
    resolveRoomName,
    ...(resolvedVpcSources ? { vpcSources: resolvedVpcSources } : {}),
    nowMs,
    layoutWidth,
    inSideDock,
    ...(factSplit !== undefined ? { factSplit: factSplitOn } : {}),
    ...(query ? { query } : {}),
    filter: 'all',
    hideSuperseded: false,
    sliceFilter: 'all',
    _precomputedWorld: world,
    _alreadyFiltered: true,
    _skipNearDuplicates: true,
  });

  const highlightedSet = new Set(usedHit.highlightedKeys);
  const worldById = new Map(world.subjects.map((s) => [s.id, s]));
  const worldSubject = base.focusedTopic ? worldById.get(base.focusedTopic.id) || null : null;
  const topicLabel = base.focusedTopic?.label || '';

  const decorateProvenance = (prov, { rawNode = null, evidence = null, rawLogs = [], explicitTime = '' } = {}) => {
    const baseProv = prov && typeof prov === 'object' ? { ...prov } : {};
    const safeTime = explicitTime && !looksLikeInternalKey(explicitTime) ? explicitTime : (baseProv.whenLabel || '');
    const vpcProv = baseProv.vpcProvenance || resolveVpcProvenanceDescriptor(evidence, { vpcSources: resolvedVpcSources, rawLogs });
    const deleted = isSourceDeletedFor({ rawNode, evidence, rawLogs, deletedSources, sourceExists, vpcSources: resolvedVpcSources });
    if (vpcProv && (deleted || vpcProv.status === 'purged')) {
      const purgedNotice = ONTOLOGY_VPC_PROVENANCE_COPY.purgedNotice;
      const asOfLine = C.asOfSource(safeTime, purgedNotice) || purgedNotice;
      return {
        ...baseProv,
        isSeed: false,
        whenLabel: safeTime,
        roomLabel: purgedNotice,
        originLine: asOfLine,
        asOfLine,
        sourceDeleted: true,
        canJump: false,
        quotes: [],
        ...(typeof vpcProv.candidateOnly === 'boolean' ? { candidateOnly: vpcProv.candidateOnly } : {}),
        ...(vpcProv.recordKind ? { recordKind: vpcProv.recordKind } : {}),
        vpcProvenance: {
          ...vpcProv,
          status: 'purged',
          notice: purgedNotice,
          canJumpToTranscript: false,
        },
      };
    }
    if (deleted) {
      const asOfLine = C.asOfSource(safeTime, C.sourceDeleted) || C.sourceDeleted;
      const originLine = safeTime ? C.asOfSource(safeTime, '') : '';
      return {
        ...baseProv,
        whenLabel: safeTime,
        roomLabel: C.sourceDeleted,
        originLine,
        asOfLine,
        sourceDeleted: true,
        canJump: false,
        quotes: [],
      };
    }
    if (vpcProv) {
      const vpcTitle = formatVpcSourceTitle(vpcProv);
      const asOfLine = C.asOfSource(safeTime, vpcTitle) || vpcTitle;
      return {
        ...baseProv,
        isSeed: false,
        roomLabel: vpcTitle,
        whenLabel: safeTime,
        originLine: asOfLine,
        asOfLine,
        sourceDeleted: false,
        ...(typeof vpcProv.candidateOnly === 'boolean' ? { candidateOnly: vpcProv.candidateOnly } : {}),
        ...(vpcProv.recordKind ? { recordKind: vpcProv.recordKind } : {}),
        vpcProvenance: vpcProv,
      };
    }
    const directOrigin = (() => {
      if (baseProv.conversationId) return '';
      const activeRawLogs = (Array.isArray(rawLogs) ? rawLogs : []).filter((e) => e && !e.revertedAt && !e.reverted);
      for (let i = activeRawLogs.length - 1; i >= 0; i -= 1) {
        const entry = activeRawLogs[i];
        const k = str(entry?.kind);
        if (k === 'person_edit') return ONTOLOGY_AGENCY_TEXT.directEditOrigin;
        if (k === 'person_record') return ONTOLOGY_AGENCY_TEXT.directRecordOrigin;
        const src = str(entry?.provenance?.source).toLowerCase();
        if (src === 'ontology-person-edit' || src === 'ontology-ui-person-edit') return ONTOLOGY_AGENCY_TEXT.directEditOrigin;
        if (src === 'ontology-person-record' || src === 'ontology-ui-person-record' || src === 'manual' || src === 'user_direct') return ONTOLOGY_AGENCY_TEXT.directRecordOrigin;
      }
      const nodeSrc = str(rawNode?.source).toLowerCase();
      if (nodeSrc === 'ontology-person-edit' || nodeSrc === 'ontology-ui-person-edit') return ONTOLOGY_AGENCY_TEXT.directEditOrigin;
      if (nodeSrc === 'ontology-person-record' || nodeSrc === 'ontology-ui-person-record' || nodeSrc === 'manual' || nodeSrc === 'user_direct') return ONTOLOGY_AGENCY_TEXT.directRecordOrigin;
      return '';
    })();
    const effectiveSeed = directOrigin ? false : baseProv.isSeed;
    const hasSpecificRoom = Boolean(baseProv.roomLabel && baseProv.roomLabel !== H.unknownRoom);
    const effectiveRoom = hasSpecificRoom ? baseProv.roomLabel : (directOrigin || baseProv.roomLabel || '');
    const sourceLabel = effectiveSeed ? H.seedOrigin : (effectiveRoom || H.unknownRoom);
    const asOfLine = effectiveSeed
      ? (safeTime ? C.asOfSource(safeTime, sourceLabel) : sourceLabel)
      : (C.asOfSource(safeTime, sourceLabel) || baseProv.originLine || sourceLabel || H.unknownRoom);
    return {
      ...baseProv,
      isSeed: effectiveSeed,
      roomLabel: effectiveRoom,
      whenLabel: safeTime,
      originLine: asOfLine,
      asOfLine,
      sourceDeleted: false,
    };
  };

  if (base.focusedTopic && worldSubject) {
    const factsByKey = new Map(worldSubject.facts.map((f) => [f.itemKey, f]));
    const factsById = new Map(worldSubject.facts.map((f) => [f.id, f]));
    const thoughtsByKey = new Map(worldSubject.thoughts.map((t) => [t.itemKey, t]));
    const sourcesByKey = new Map(worldSubject.sourceStatements.map((s) => [s.itemKey, s]));
    const snapsByKey = new Map(worldSubject.snapshots.map((s) => [s.itemKey, s]));
    const partsByKey = new Map();
    for (const snap of worldSubject.snapshots) for (const p of snap.parts.all) partsByKey.set(p.itemKey, p);
    for (const p of [...worldSubject.parts.physical, ...worldSubject.parts.virtual]) if (!partsByKey.has(p.itemKey)) partsByKey.set(p.itemKey, p);

    // Precompute human-protected status & protected conflicts across all facts of this subject
    const protectedByFactId = new Map();
    const agentInferredByFactId = new Map();
    for (const f of worldSubject.facts) {
      const rawNode = rawNodesById.get(f.id) || null;
      const rawLogs = rawLogsByNode.get(f.id) || [];
      protectedByFactId.set(f.id, isHumanProtectedFact(rawNode, rawLogs));
      agentInferredByFactId.set(f.id, isAgentInferredFact(rawNode, rawLogs));
    }

    // Detect agent inference attempting to supersede a human-protected decision
    const protectedOverridePeers = new Map(); // factId -> Set<peerId>
    for (const f of worldSubject.facts) {
      if (f.supersededBy && protectedByFactId.get(f.id) === true && agentInferredByFactId.get(f.supersededBy) === true) {
        if (!protectedOverridePeers.has(f.id)) protectedOverridePeers.set(f.id, new Set());
        if (!protectedOverridePeers.has(f.supersededBy)) protectedOverridePeers.set(f.supersededBy, new Set());
        protectedOverridePeers.get(f.id).add(f.supersededBy);
        protectedOverridePeers.get(f.supersededBy).add(f.id);
      }
    }

    const effectiveFactsForChain = worldSubject.facts.map((f) => (
      f.supersededBy && protectedOverridePeers.get(f.id)?.has(f.supersededBy)
        ? { ...f, supersededBy: null }
        : f
    ));
    const { olderVersionsById, supersededDepthById } = buildFactChainMeta(effectiveFactsForChain);
    const decoratedProvByFactId = new Map();
    const getDecoratedFactProv = (fid) => {
      if (decoratedProvByFactId.has(fid)) return decoratedProvByFactId.get(fid);
      const targetFact = factsById.get(fid);
      if (!targetFact) return null;
      const prov = decorateProvenance(buildHumanProvenance(targetFact.evidence, { resolveRoomName, nowMs, ...(resolvedVpcSources ? { vpcSources: resolvedVpcSources } : {}) }), {
        rawNode: rawNodesById.get(fid) || null,
        evidence: targetFact.evidence,
        rawLogs: rawLogsByNode.get(fid) || [],
        explicitTime: targetFact.time || '',
      });
      decoratedProvByFactId.set(fid, prov);
      return prov;
    };

    for (const sliceObj of base.focusedTopic.slices) {
      for (const entry of sliceObj.entries) {
        if (entry.kind === 'fact') {
          const fact = factsByKey.get(entry.itemKey) || null;
          const rawNode = fact ? (rawNodesById.get(fact.id) || null) : null;
          const rawLogs = fact ? (rawLogsByNode.get(fact.id) || []) : [];
          const provenance = decorateProvenance(entry.provenance, {
            rawNode,
            evidence: fact?.evidence,
            rawLogs,
            explicitTime: fact?.time || '',
          });
          const humanProtected = fact ? protectedByFactId.get(fact.id) === true : false;
          const protectedConflict = fact ? Boolean(protectedOverridePeers.get(fact.id)?.size) : false;
          const effectiveSuperseded = Boolean(fact?.putAway) || Boolean(fact?.supersededBy) && !(humanProtected && protectedOverridePeers.get(fact.id)?.has(fact.supersededBy));
          const peerIdSet = new Set();
          if (fact?.id) {
            const queue = [fact.id];
            const visited = new Set([fact.id]);
            while (queue.length) {
              const curId = queue.shift();
              const curFact = factsById.get(curId);
              const directPeers = [...(curFact?.contradicts || []), ...(protectedOverridePeers.get(curId) || [])];
              for (const pid of directPeers) {
                if (!pid || visited.has(pid) || prohibited.ids.has(pid) || !factsById.has(pid)) continue;
                visited.add(pid);
                peerIdSet.add(pid);
                queue.push(pid);
              }
            }
          }
          const conflictPeers = [...peerIdSet]
            .filter((pid) => pid && !prohibited.ids.has(pid) && factsById.has(pid))
            .map((pid) => {
              const peer = factsById.get(pid);
              const peerProv = getDecoratedFactProv(pid);
              return {
                id: peer.id,
                itemKey: peer.itemKey,
                title: formatHumanFactTitle(peer, { factSplit: factSplitOn }),
                asOfLine: peerProv.asOfLine,
                sourceLabel: peerProv.roomLabel || peerProv.originLine || '',
                humanProtected: protectedByFactId.get(peer.id) === true,
              };
            });
          const conflictGroupIds = fact?.id && conflictPeers.length > 0
            ? [...new Set([fact.id, ...conflictPeers.map((p) => p.id)])].sort((a, b) => {
              const pa = protectedByFactId.get(a) === true ? 0 : 1;
              const pb = protectedByFactId.get(b) === true ? 0 : 1;
              if (pa !== pb) return pa - pb;
              return String(a).localeCompare(String(b));
            })
            : [];
          const conflictCandidateTotal = conflictGroupIds.length >= 2 ? conflictGroupIds.length : 0;
          const conflictCandidateIndex = conflictCandidateTotal ? (conflictGroupIds.indexOf(fact.id) + 1) : 0;
          const conflictCandidateBadge = conflictCandidateTotal
            ? ONTOLOGY_AGENCY_TEXT.conflictCandidateBadge(conflictCandidateIndex, conflictCandidateTotal)
            : '';
          if (conflictCandidateTotal) {
            for (const peer of conflictPeers) {
              const pIdx = conflictGroupIds.indexOf(peer.id) + 1;
              peer.candidateIndex = pIdx;
              peer.candidateTotal = conflictCandidateTotal;
              peer.candidateBadge = ONTOLOGY_AGENCY_TEXT.conflictCandidateBadge(pIdx, conflictCandidateTotal);
            }
          }
          const olderLinks = fact ? (olderVersionsById.get(fact.id) || []) : [];
          const olderVersions = olderLinks
            .map(({ id: oldId, depth }) => {
              const oldFact = factsById.get(oldId);
              if (!oldFact) return null;
              const oldProv = getDecoratedFactProv(oldId);
              return {
                id: oldFact.id,
                itemKey: oldFact.itemKey,
                title: formatHumanFactTitle(oldFact, { factSplit: factSplitOn }),
                asOfLine: oldProv.asOfLine,
                depth,
              };
            })
            .filter(Boolean);
          const chainDepth = olderVersions.length;
          const supersededDepth = fact && effectiveSuperseded ? (supersededDepthById.get(fact.id) || 1) : 0;
          const hasContradiction = conflictPeers.length > 0;
          const conflictKind = protectedConflict
            ? 'protected_conflict'
            : hasContradiction
              ? 'contradicts'
              : (!effectiveSuperseded && chainDepth > 0)
                ? 'replaced'
                : effectiveSuperseded
                  ? 'superseded'
                  : null;
          let conflictLabel = '';
          if (conflictKind === 'protected_conflict' || conflictKind === 'contradicts') {
            conflictLabel = conflictPeers[0]
              ? C.conflictCompare(C.conflictUndecided, conflictPeers[0].title)
              : C.conflictUndecided;
          } else if (conflictKind === 'replaced') {
            conflictLabel = chainDepth >= 2
              ? `${C.conflictNewValue} · ${C.correctionChain(chainDepth)}`
              : C.conflictNewValue;
          } else if (conflictKind === 'superseded') {
            conflictLabel = C.conflictOldValue;
          }
          const talkActions = {
            correct: buildMemoryTalkPrompt({ action: 'correct', topicLabel, title: entry.title }),
            forbid: buildMemoryTalkPrompt({ action: 'forbid', topicLabel, title: entry.title }),
          };
          entry.factId = fact?.id || null;
          entry.superseded = effectiveSuperseded;
          entry.contradicts = hasContradiction;
          entry.humanProtected = humanProtected;
          entry.humanConfirmed = humanProtected;
          entry.protectedLabel = humanProtected ? C.humanDecisionProtected : '';
          entry.ownerLabel = humanProtected ? ONTOLOGY_AGENCY_TEXT.confirmedByMe : '';
          entry.conflictKind = conflictKind;
          entry.conflictLabel = conflictLabel;
          entry.conflictCandidateIndex = conflictCandidateIndex;
          entry.conflictCandidateTotal = conflictCandidateTotal;
          entry.conflictCandidateBadge = conflictCandidateBadge;
          entry.conflictPeers = conflictPeers;
          entry.olderVersions = olderVersions;
          entry.chainDepth = chainDepth;
          entry.supersededDepth = supersededDepth;
          entry.asOfLine = provenance.asOfLine;
          entry.sourceDeleted = provenance.sourceDeleted;
          entry.highlighted = highlightedSet.has(entry.itemKey);
          entry.provenance = provenance;
          if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') entry.candidateOnly = provenance.vpcProvenance.candidateOnly;
          if (provenance.vpcProvenance?.recordKind) entry.recordKind = provenance.vpcProvenance.recordKind;
          entry.talkActions = talkActions;
          const reg = base.itemsByKey.get(entry.itemKey);
          if (reg) {
            reg.factId = entry.factId;
            reg.superseded = effectiveSuperseded;
            reg.provenance = provenance;
            if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') reg.candidateOnly = provenance.vpcProvenance.candidateOnly;
            if (provenance.vpcProvenance?.recordKind) reg.recordKind = provenance.vpcProvenance.recordKind;
            reg.humanProtected = humanProtected;
            reg.humanConfirmed = humanProtected;
            reg.protectedLabel = entry.protectedLabel;
            reg.ownerLabel = entry.ownerLabel;
            reg.conflictKind = conflictKind;
            reg.conflictLabel = conflictLabel;
            reg.conflictCandidateIndex = conflictCandidateIndex;
            reg.conflictCandidateTotal = conflictCandidateTotal;
            reg.conflictCandidateBadge = conflictCandidateBadge;
            reg.conflictPeers = conflictPeers;
            reg.olderVersions = olderVersions;
            reg.chainDepth = chainDepth;
            reg.asOfLine = provenance.asOfLine;
            reg.sourceDeleted = provenance.sourceDeleted;
            reg.talkActions = talkActions;
          }
        } else {
          const itemObj = snapsByKey.get(entry.itemKey) || thoughtsByKey.get(entry.itemKey) || null;
          const rawNode = itemObj ? (rawNodesById.get(itemObj.id) || null) : null;
          const rawLogs = itemObj ? (rawLogsByNode.get(itemObj.id) || []) : [];
          const provenance = decorateProvenance(entry.provenance, { rawNode, evidence: itemObj?.evidence, rawLogs });
          const talkActions = {
            correct: buildMemoryTalkPrompt({ action: 'correct', topicLabel, title: entry.title }),
            forbid: buildMemoryTalkPrompt({ action: 'forbid', topicLabel, title: entry.title }),
          };
          entry.asOfLine = provenance.asOfLine;
          entry.sourceDeleted = provenance.sourceDeleted;
          entry.highlighted = highlightedSet.has(entry.itemKey);
          entry.provenance = provenance;
          if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') entry.candidateOnly = provenance.vpcProvenance.candidateOnly;
          if (provenance.vpcProvenance?.recordKind) entry.recordKind = provenance.vpcProvenance.recordKind;
          entry.talkActions = talkActions;
          const reg = base.itemsByKey.get(entry.itemKey);
          if (reg) {
            reg.provenance = provenance;
            if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') reg.candidateOnly = provenance.vpcProvenance.candidateOnly;
            if (provenance.vpcProvenance?.recordKind) reg.recordKind = provenance.vpcProvenance.recordKind;
            reg.asOfLine = provenance.asOfLine;
            reg.sourceDeleted = provenance.sourceDeleted;
            reg.talkActions = talkActions;
          }
          if (Array.isArray(entry.parts)) {
            for (const part of entry.parts) {
              const partObj = partsByKey.get(part.itemKey) || null;
              const partRaw = partObj ? (rawNodesById.get(partObj.conceptId || partObj.id) || null) : null;
              const partLogs = partObj ? (rawLogsByNode.get(partObj.conceptId || partObj.id) || []) : [];
              const partProv = decorateProvenance(part.provenance, { rawNode: partRaw, evidence: partObj?.evidence, rawLogs: partLogs });
              const partTalk = {
                correct: buildMemoryTalkPrompt({ action: 'correct', topicLabel, title: part.label }),
                forbid: buildMemoryTalkPrompt({ action: 'forbid', topicLabel, title: part.label }),
              };
              part.asOfLine = partProv.asOfLine;
              part.sourceDeleted = partProv.sourceDeleted;
              part.highlighted = highlightedSet.has(part.itemKey);
              part.provenance = partProv;
              if (typeof partProv.vpcProvenance?.candidateOnly === 'boolean') part.candidateOnly = partProv.vpcProvenance.candidateOnly;
              if (partProv.vpcProvenance?.recordKind) part.recordKind = partProv.vpcProvenance.recordKind;
              part.talkActions = partTalk;
              const pReg = base.itemsByKey.get(part.itemKey);
              if (pReg) {
                pReg.provenance = partProv;
                if (typeof partProv.vpcProvenance?.candidateOnly === 'boolean') pReg.candidateOnly = partProv.vpcProvenance.candidateOnly;
                if (partProv.vpcProvenance?.recordKind) pReg.recordKind = partProv.vpcProvenance.recordKind;
                pReg.asOfLine = partProv.asOfLine;
                pReg.sourceDeleted = partProv.sourceDeleted;
                pReg.talkActions = partTalk;
              }
            }
          }
        }
      }
      // Ensure human-protected facts in a protected_conflict appear before competing agent observations
      sliceObj.entries.sort((a, b) => {
        if (a.kind === 'fact' && b.kind === 'fact') {
          if (a.humanProtected && !b.humanProtected && a.conflictPeers?.some((p) => p.id === b.factId)) return -1;
          if (b.humanProtected && !a.humanProtected && b.conflictPeers?.some((p) => p.id === a.factId)) return 1;
        }
        return 0;
      });
    }

    for (const item of base.focusedTopic.extras) {
      const obj = thoughtsByKey.get(item.itemKey) || sourcesByKey.get(item.itemKey) || null;
      const rawNode = obj ? (rawNodesById.get(obj.id) || null) : null;
      const rawLogs = obj ? (rawLogsByNode.get(obj.id) || []) : [];
      const provenance = decorateProvenance(item.provenance, { rawNode, evidence: obj?.evidence, rawLogs });
      const talkActions = {
        correct: buildMemoryTalkPrompt({ action: 'correct', topicLabel, title: item.title }),
        forbid: buildMemoryTalkPrompt({ action: 'forbid', topicLabel, title: item.title }),
      };
      item.asOfLine = provenance.asOfLine;
      item.sourceDeleted = provenance.sourceDeleted;
      item.highlighted = highlightedSet.has(item.itemKey);
      item.provenance = provenance;
      if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') item.candidateOnly = provenance.vpcProvenance.candidateOnly;
      if (provenance.vpcProvenance?.recordKind) item.recordKind = provenance.vpcProvenance.recordKind;
      item.talkActions = talkActions;
      const reg = base.itemsByKey.get(item.itemKey);
      if (reg) {
        reg.provenance = provenance;
        if (typeof provenance.vpcProvenance?.candidateOnly === 'boolean') reg.candidateOnly = provenance.vpcProvenance.candidateOnly;
        if (provenance.vpcProvenance?.recordKind) reg.recordKind = provenance.vpcProvenance.recordKind;
        reg.asOfLine = provenance.asOfLine;
        reg.sourceDeleted = provenance.sourceDeleted;
        reg.talkActions = talkActions;
      }
    }
  }

  // Recompute conflict counts including protected_conflict across all visible topics, and apply activeFilter / hideSuperseded
  const countProtectedAndContradicts = (subj) => {
    if (!subj || !Array.isArray(subj.facts)) return 0;
    const protMap = new Map();
    const agentMap = new Map();
    for (const f of subj.facts) {
      const rn = rawNodesById.get(f.id) || null;
      const rl = rawLogsByNode.get(f.id) || [];
      protMap.set(f.id, isHumanProtectedFact(rn, rl));
      agentMap.set(f.id, isAgentInferredFact(rn, rl));
    }
    const conflicted = new Set();
    for (const f of subj.facts) {
      if (Array.isArray(f.contradicts) && f.contradicts.length) conflicted.add(f.id);
      if (f.supersededBy && protMap.get(f.id) === true && agentMap.get(f.supersededBy) === true) {
        conflicted.add(f.id);
        conflicted.add(f.supersededBy);
      }
    }
    return conflicted.size;
  };
  let totalConflictCount = 0;
  for (const topic of base.topics) {
    topic.conflictCount = countProtectedAndContradicts(worldById.get(topic.id));
    totalConflictCount += topic.conflictCount;
  }
  const reorderedTopics = base.topics
    .map((t, idx) => ({ t, idx }))
    .sort((a, b) => {
      const ca = a.t.conflictCount > 0 ? 1 : 0;
      const cb = b.t.conflictCount > 0 ? 1 : 0;
      if (cb !== ca) return cb - ca;
      if (b.t.conflictCount !== a.t.conflictCount) return b.t.conflictCount - a.t.conflictCount;
      const ka = Number.isFinite(a.t.kindRank) ? a.t.kindRank : 2;
      const kb = Number.isFinite(b.t.kindRank) ? b.t.kindRank : 2;
      if (ka !== kb) return ka - kb;
      if ((b.t.lastUpdatedMs || 0) !== (a.t.lastUpdatedMs || 0)) return (b.t.lastUpdatedMs || 0) - (a.t.lastUpdatedMs || 0);
      return a.idx - b.idx;
    })
    .map((item) => item.t);
  const {
    topicById,
    duplicateCandidateCount,
    duplicateCandidateSubjectIds,
    firstDuplicateSubjectId,
  } = computeNearDuplicateTopics(safeGraph, reorderedTopics, rawNodesById);
  let outTopics = reorderedTopics;
  let outFocusedTopic = base.focusedTopic;
  let outSupersededCount = 0;
  let outHiddenSupersededCount = 0;
  if (outFocusedTopic) {
    for (const sl of outFocusedTopic.slices) {
      for (const entry of sl.entries) if (entry.superseded) outSupersededCount += 1;
      if (activeFilter === 'conflicts') {
        sl.entries = sl.entries.filter((entry) => entry.conflictKind === 'contradicts' || entry.conflictKind === 'protected_conflict');
      }
      if (hideSuperseded === true) {
        const beforeLen = sl.entries.length;
        sl.entries = sl.entries.filter((entry) => !entry.superseded);
        outHiddenSupersededCount += beforeLen - sl.entries.length;
      }
    }
    const wlAvailableSlices = outFocusedTopic.slices.filter((s) => s.entries.length > 0).map((s) => s.slice);
    const wlVisibleSlices = activeSliceFilter !== 'all'
      ? outFocusedTopic.slices.filter((s) => s.slice === activeSliceFilter)
      : outFocusedTopic.slices;
    const focusedTopicMeta = topicById.get(outFocusedTopic.id) || null;
    outFocusedTopic = {
      ...outFocusedTopic,
      // The base map deliberately includes history before applying filters.
      // Build navigation only from the rows still visible to this view.
      reader: !worldSubject || activeFilter === 'conflicts' || query ? null
        : !hideSuperseded && activeSliceFilter === 'all' ? outFocusedTopic.reader
          : buildSubjectReader(worldSubject, wlVisibleSlices, world.subjects.filter(s => topicById.has(s.id)), {
            hideSuperseded, sliceFilter: activeSliceFilter, query: '', graph: safeGraph,
          }),
      ...(focusedTopicMeta?.mergeNodeId ? { mergeNodeId: focusedTopicMeta.mergeNodeId } : {}),
      nearDuplicatePeers: Array.isArray(focusedTopicMeta?.nearDuplicatePeers) ? focusedTopicMeta.nearDuplicatePeers : [],
      slices: wlVisibleSlices,
      availableSlices: wlAvailableSlices,
      extras: activeFilter === 'conflicts' ? [] : outFocusedTopic.extras,
      isEmpty: wlVisibleSlices.every((s) => s.entries.length === 0) && (activeFilter === 'conflicts' || activeSliceFilter !== 'all' || outFocusedTopic.extras.length === 0),
    };
  }
  if (activeFilter === 'conflicts') {
    outTopics = reorderedTopics.filter((t) => t.conflictCount > 0);
    if (!outTopics.length) outFocusedTopic = null;
  }
  const outOverviewFacts = outTopics.reduce((acc, t) => acc + (t.activeFactCount || 0), 0);
  const outOverviewSummary = {
    subjectCount: outTopics.length,
    factCount: outOverviewFacts,
    conflictCount: totalConflictCount,
    label: safeGraph?.readerOnly === true && !outOverviewFacts
      ? ONTOLOGY_HUMAN_MAP_TEXT.reader.subjects(outTopics.length)
      : ONTOLOGY_AGENCY_TEXT.overviewSummary(outTopics.length, outOverviewFacts),
  };

  return {
    ...base,
    topics: outTopics,
    focusedTopic: outFocusedTopic,
    isEmpty: !outFocusedTopic,
    activeFilter,
    activeSliceFilter,
    hideSuperseded: hideSuperseded === true,
    totalConflictCount,
    overviewSummary: outOverviewSummary,
    duplicateCandidateCount,
    firstDuplicateSubjectId,
    duplicateCandidateSubjectIds,
    supersededCount: outSupersededCount,
    hiddenSupersededCount: outHiddenSupersededCount,
    worldLoop: true,
    highlightedKeys: [...highlightedSet],
    usedMemories: usedHit.usedMemories,
    prohibitedCount: 0,
    prohibitedItems: [],
    selectedProvenance: base.selectedKey ? (base.itemsByKey.get(base.selectedKey) || null) : null,
  };
}
// EGDESK_ONTOLOGY_WORLD_LOOP-END

function computeNearDuplicateTopics(safeGraph, topics, existingRawNodesById = null) {
  const list = Array.isArray(topics) ? topics : [];
  const rawNodesById = existingRawNodesById || new Map(
    (Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : [])
      .filter((n) => n && typeof n === 'object' && n.id)
      .map((n) => [n.id, n]),
  );
  const isMergeableTopicNode = (node) => Boolean(
    node
    && node.type !== 'fact'
    && node.type !== 'agent_note'
    && node.type !== 'place'
    && node.type !== 'resource'
    && node.ephemeralResourceProjection !== true
    && node.snapshotId == null
    && node.timeSlice == null
    && node.scope == null
    && !isProhibitedMemoryNode(node),
  );
  const rawOccsByRef = new Map();
  for (const occ of Array.isArray(safeGraph?.occurrences) ? safeGraph.occurrences : []) {
    if (occ?.refId) rawOccsByRef.set(occ.refId, occ);
  }
  const snapshotRootNodeBySubjectId = new Map();
  for (const snap of Array.isArray(safeGraph?.snapshots) ? safeGraph.snapshots : []) {
    const sid = str(snap?.subjectId);
    if (!sid || snapshotRootNodeBySubjectId.has(sid)) continue;
    const snapOccs = Array.isArray(snap.occurrences) ? snap.occurrences : [];
    const rootOcc = (snap.rootRef ? (rawOccsByRef.get(snap.rootRef) || snapOccs.find((o) => o?.refId === snap.rootRef)) : null)
      || snapOccs.find((o) => o && !o.parentRef)
      || null;
    const rootConceptId = str(rootOcc?.conceptId);
    const candidate = (rootConceptId ? rawNodesById.get(rootConceptId) : null) || rawNodesById.get(sid) || null;
    if (isMergeableTopicNode(candidate)) snapshotRootNodeBySubjectId.set(sid, candidate);
  }
  const rawNodeBySubjectId = new Map();
  const mergeableNodesByNormLabel = new Map();
  for (const node of rawNodesById.values()) {
    if (!isMergeableTopicNode(node)) continue;
    const sid = str(node.subjectId);
    if (sid && !rawNodeBySubjectId.has(sid)) rawNodeBySubjectId.set(sid, node);
    const nl = normSubjectCompact(node.label);
    if (nl.length >= 2) {
      let bucket = mergeableNodesByNormLabel.get(nl);
      if (!bucket) { bucket = []; mergeableNodesByNormLabel.set(nl, bucket); }
      bucket.push(node);
    }
  }
  const topicById = new Map();
  const resolvedNodeByTopicId = new Map();
  const claimedNodeIds = new Set();
  for (const topic of list) {
    topicById.set(topic.id, topic);
    const directNode = rawNodesById.get(topic.id);
    if (directNode && directNode.snapshotId == null) {
      if (isMergeableTopicNode(directNode)) {
        resolvedNodeByTopicId.set(topic.id, directNode);
        claimedNodeIds.add(directNode.id);
      }
      continue;
    }
    const hintNode = (topic.subjectNodeId ? rawNodesById.get(topic.subjectNodeId) : null)
      || (topic.nodeId ? rawNodesById.get(topic.nodeId) : null)
      || snapshotRootNodeBySubjectId.get(topic.id)
      || rawNodeBySubjectId.get(topic.id)
      || null;
    if (isMergeableTopicNode(hintNode)) {
      resolvedNodeByTopicId.set(topic.id, hintNode);
      claimedNodeIds.add(hintNode.id);
    }
  }
  for (const topic of list) {
    if (resolvedNodeByTopicId.has(topic.id)) continue;
    const directNode = rawNodesById.get(topic.id);
    if (directNode && directNode.snapshotId == null) continue;
    const nl = normSubjectCompact(topic.label);
    if (nl.length < 2) continue;
    const candidates = mergeableNodesByNormLabel.get(nl) || [];
    const fallbackNode = candidates.find((n) => !claimedNodeIds.has(n.id)) || null;
    if (isMergeableTopicNode(fallbackNode)) {
      resolvedNodeByTopicId.set(topic.id, fallbackNode);
      claimedNodeIds.add(fallbackNode.id);
    }
  }
  const nearDupBuckets = new Map();
  for (const topic of list) {
    const rawNode = resolvedNodeByTopicId.get(topic.id);
    if (!isMergeableTopicNode(rawNode)) continue;
    topic.mergeNodeId = rawNode.id;
    const keys = new Set(
      [rawNode.label, topic.label, ...(Array.isArray(rawNode.aliases) ? rawNode.aliases : [])]
        .map(normSubjectCompact)
        .filter((k) => k.length >= 2),
    );
    for (const key of keys) {
      let bucket = nearDupBuckets.get(key);
      if (!bucket) { bucket = new Set(); nearDupBuckets.set(key, bucket); }
      bucket.add(topic.id);
    }
  }
  const nearDupPeersByTopicId = new Map();
  for (const [key, ids] of nearDupBuckets) {
    if (ids.size < 2) continue;
    for (const id of ids) {
      const selfNode = resolvedNodeByTopicId.get(id);
      if (!selfNode) continue;
      let peerMap = nearDupPeersByTopicId.get(id);
      if (!peerMap) { peerMap = new Map(); nearDupPeersByTopicId.set(id, peerMap); }
      for (const otherId of ids) {
        if (otherId === id) continue;
        const peerTopic = topicById.get(otherId);
        const peerNode = resolvedNodeByTopicId.get(otherId);
        if (!peerTopic || !peerNode || peerNode.id === selfNode.id) continue;
        const peerMergeId = peerNode.id;
        if (peerMap.has(peerMergeId)) continue;
        peerMap.set(peerMergeId, {
          id: peerMergeId,
          topicId: peerTopic.id,
          label: peerTopic.label,
          key,
          activeFactCount: peerTopic.activeFactCount || 0,
        });
      }
    }
  }
  const seenPairs = new Set();
  const duplicateCandidateSubjectIds = [];
  for (const topic of list) {
    const peerMap = nearDupPeersByTopicId.get(topic.id);
    const peers = peerMap
      ? [...peerMap.values()].sort((a, b) => (b.activeFactCount - a.activeFactCount) || (a.id < b.id ? -1 : 1))
      : [];
    topic.nearDuplicatePeers = peers;
    if (peers.length > 0) {
      duplicateCandidateSubjectIds.push(topic.id);
      const selfMergeId = topic.mergeNodeId || topic.id;
      for (const peer of peers) {
        const a = selfMergeId < peer.id ? selfMergeId : peer.id;
        const b = selfMergeId < peer.id ? peer.id : selfMergeId;
        seenPairs.add(`${a}\0${b}`);
      }
    }
  }
  return {
    topicById,
    duplicateCandidateCount: seenPairs.size,
    duplicateCandidateSubjectIds,
    firstDuplicateSubjectId: duplicateCandidateSubjectIds[0] || null,
  };
}

const PRODUCT_RELATIONS = Object.freeze({
  acts_on: '작업 대상', operates_inside: '동작 공간', receives_constraints_from: '제약을 받음',
  drives: '구동', receives_from: '전달받음', wiki_link: '문서 참조', constrains: '제약을 둠',
  intertwines_with: '상호 연계', represented_by: '표현 수단', contains: '포함', updates: '갱신',
  uses: '사용', binds: '원본 참조 연결', used_by: '사용 주체', defines: '정의',
  provides_evidence_for: '근거 제공', records: '기록', derived_from: '파생 원본', visualizes: '시각화',
  projects_into: '표시 위치', stored_in: '저장 위치', organizes: '구성', visualized_by: '시각화 수단',
  observes: '관측', branches_from: '분기 원본', branches_into: '분기 대상', informs: '정보 제공',
  represents: '표현', implemented_by: '구현 수단',
});

// Korean readings of the Relation Vocabulary in ontology/schema.md.
// The card-to-source reading also follows ontology/concepts/{egdesk-card,source-ref}.md.
const PRODUCT_RELATION_MEANINGS = Object.freeze({
  contains: '상위 요소 안에 하위 요소가 들어 있습니다.',
  part_of: '하위 요소가 상위 구성에 속합니다.',
  implemented_by: '뒤의 요소가 앞의 요소를 실제로 구현합니다.',
  runs_on: '앞의 프로그램이나 실행 환경이 뒤의 물리 장치에서 실행됩니다.',
  stored_in: '앞의 정보나 근거를 뒤의 저장 공간에 보관합니다.',
  represents: '앞의 요소가 뒤의 사물이나 정보를 대신 나타냅니다.',
  projects_into: '앞의 요소를 뒤의 화면이나 실행 환경에 나타냅니다.',
  receives_from: '앞의 요소가 뒤의 요소에서 갱신 내용을 받습니다.',
  drives: '앞의 요소가 뒤의 요소나 동작을 구동합니다.',
  acts_on: '앞의 요소가 뒤의 대상을 조작합니다.',
  observes: '앞의 요소가 뒤의 대상의 상태를 관찰합니다.',
  records: '앞의 요소가 뒤의 대상에 대한 기록이나 근거를 남깁니다.',
  branches_into: '앞의 상태에서 뒤의 대안으로 갈라질 수 있습니다.',
  branches_from: '앞의 대안이 뒤의 상태, 목표 또는 계획에서 갈라져 나왔습니다.',
  binds: '앞의 개념을 실제로 쓰이는 자료나 자원에 연결합니다.',
  derived_from: '앞의 요소가 뒤의 요소나 근거에서 나왔습니다.',
  represented_by: '뒤의 구체적인 요소나 근거가 앞의 개념을 나타냅니다.',
  provides_evidence_for: '앞의 요소가 뒤의 요소를 뒷받침하는 근거입니다.',
  updates: '앞의 요소가 뒤의 요소를 갱신합니다.',
  uses: '앞의 요소가 동작하려면 뒤의 요소가 필요합니다.',
  informs: '앞의 요소가 뒤의 요소에 정보를 주어 영향을 미칩니다.',
  operates_inside: '앞의 요소가 뒤의 공간 안에서 동작합니다.',
  receives_constraints_from: '앞의 요소가 뒤의 요소가 정한 제약을 따릅니다.',
  constrains: '앞의 요소가 뒤의 요소에 제약을 둡니다.',
  visualizes: '앞의 화면이 뒤의 개념이나 관계를 그림으로 보여 줍니다.',
  visualized_by: '뒤의 화면이 앞의 개념을 그림으로 보여 줍니다.',
  implements: '앞의 계획이나 결과물이 뒤의 개념이나 결정을 구현합니다.',
  same_identity_as: '두 요소가 같은 대상을 나타냅니다.',
  projects_as: '앞의 개념을 뒤의 요소로 나타냅니다.',
  wiki_link: '앞의 문서나 개념이 뒤의 개념을 참고합니다.',
  used_by: '뒤의 요소가 앞의 요소를 사용합니다.',
  defines: '앞의 문서나 개념이 뒤의 개념을 정의합니다.',
  intertwines_with: '앞뒤 요소가 서로 맞물려 함께 동작합니다.',
  organizes: '앞의 요소가 뒤의 요소를 정리하고 구성합니다.',
});

function koreanParticle(word, withBatchim, withoutBatchim) {
  const clean = String(word || '').trim();
  if (!clean) return withoutBatchim;
  const lastCode = clean.codePointAt(clean.length - 1) || 0;
  if (lastCode >= 0xAC00 && lastCode <= 0xD7A3) {
    return (lastCode - 0xAC00) % 28 !== 0 ? withBatchim : withoutBatchim;
  }
  const ch = clean.slice(-1);
  if (/[013678lmnrLMNR]/.test(ch)) return withBatchim;
  return withoutBatchim;
}

function formatProductRelationMeaning(link = {}) {
  if (!link || typeof link !== 'object') return undefined;
  for (const rawNote of [link.description, link.summary]) {
    if (typeof rawNote !== 'string') continue;
    const note = rawNote.trim();
    if (note && !looksLikeInternalKey(note) && redactSensitiveText(note) === note && redactLocalPathsInSnippet(note) === note) {
      return note;
    }
  }
  const { relation, source, target } = link;
  if (relation === 'binds' && source === 'egdesk.card' && target === 'source.ref') {
    return '카드를 원본 참조로 실제 자료에 연결합니다.';
  }
  const srcLabel = typeof link.sourceLabel === 'string' && !looksLikeInternalKey(link.sourceLabel.trim()) ? link.sourceLabel.trim() : '';
  const tgtLabel = typeof link.targetLabel === 'string' && !looksLikeInternalKey(link.targetLabel.trim()) ? link.targetLabel.trim() : '';
  if (srcLabel && tgtLabel) {
    if (relation === 'wiki_link') {
      return `${srcLabel} 문서에서 ${tgtLabel}${koreanParticle(tgtLabel, '을', '를')} 참고합니다.`;
    }
    if (relation === 'used_by') {
      return `${tgtLabel}${koreanParticle(tgtLabel, '이', '가')} ${srcLabel}${koreanParticle(srcLabel, '을', '를')} 사용합니다.`;
    }
    if (relation === 'defines') {
      return `${srcLabel}${koreanParticle(srcLabel, '이', '가')} ${tgtLabel} 개념을 정의합니다.`;
    }
    if (relation === 'intertwines_with') {
      return `${srcLabel}${koreanParticle(srcLabel, '과', '와')} ${tgtLabel}${koreanParticle(tgtLabel, '이', '가')} 서로 맞물려 함께 동작합니다.`;
    }
    if (relation === 'organizes') {
      return `${srcLabel}${koreanParticle(srcLabel, '이', '가')} ${tgtLabel}${koreanParticle(tgtLabel, '을', '를')} 정리하고 구성합니다.`;
    }
  }
  const mapped = own(PRODUCT_RELATION_MEANINGS, relation);
  if (mapped) return mapped;
  if (srcLabel && tgtLabel) {
    const action = relation === 'binds' && target !== 'source.ref' ? '연결' : own(PRODUCT_RELATIONS, relation);
    if (action) {
      return `${srcLabel}${koreanParticle(srcLabel, '이', '가')} ${tgtLabel}${koreanParticle(tgtLabel, '과', '와')} ${action} 관계로 이어져 있습니다.`;
    }
    return `${srcLabel}${koreanParticle(srcLabel, '과', '와')} ${tgtLabel}${koreanParticle(tgtLabel, '이', '가')} 서로 이어져 있습니다.`;
  }
  return undefined;
}

// How a part stands to the part it was recorded under. Most are said of the upper one ("runs"),
// these few of the part itself, so their line points up.
const GRAPH_PART_RELATIONS = Object.freeze({
  composed_of: '부품', 'includes-part': '부품', part_of: '상위 구성', runs: '실행', installed_in: '설치 위치',
});
const SAID_OF_THE_PART = new Set(['instance_of', 'part_of', 'installed_in', 'is_a']);

export const ONTOLOGY_AGENCY_TEXT = Object.freeze({
  resolveKeepThis: '이 값으로 확정',
  resolvingConflict: '확정 중…',
  resolvedConflict: '이 값으로 확정했습니다.',
  resolveConflictFailed: '충돌을 해결하지 못했습니다. 다시 시도해 주세요.',
  restoreOldValue: '이 옛 값으로 복원',
  restoringOldValue: '복원 중…',
  restoredOldValue: '이전 값으로 복원했습니다.',
  restoreOldFailed: '복원하지 못했습니다. 다시 시도해 주세요.',
  forbidDirect: '지금 지우기',
  forbidConfirm: '정말 지우기',
  forbidCancel: '취소',
  forbidding: '지우는 중…',
  forbidDone: '기억에서 지웠습니다.',
  forbidFailed: '지우지 못했습니다. 다시 시도해 주세요.',
  revertDone: '최근 변경을 되돌렸습니다.',
  bannerUndo: '방금 작업 되돌리기',
  bannerUndoing: '되돌리는 중…',
  conflictPeersHeading: '충돌하는 기록',
  conflictCandidateBadge: (idx, total) => `충돌 후보 ${idx}/${total}`,
  olderVersionsHeading: '이전 값 기록',
  olderStepLabel: (depth) => `${depth}단계 전`,
  peerInspectHint: '눌러서 이 기록 보기',
  confirmedByMe: '내가 확정',
  confirmedByMeHint: '내가 직접 확정한 기억입니다. AI 추론으로 자동 덮어쓰기 되지 않습니다.',
  overviewSummary: (subjects, facts) => `${subjects}개 주제 · ${facts}개 사실`,
  copySummary: '요약 복사',
  copiedSummary: '복사했습니다',
  copySummaryHint: '이 주제의 기억을 마크다운으로 복사',
  copyFact: '복사',
  copiedFact: '복사됨',
  copyFactHint: '이 기억 내용을 클립보드에 복사',
  copyFactDone: '기억을 복사했습니다.',
  briefSummary: '브리프로 요약',
  briefSummaryHint: '이 주제의 기억을 시각 브리프로 정리해 보기',
  overviewBrief: '전체 브리프',
  overviewBriefHint: '모든 주제의 기억 현황을 시각 브리프로 보기',
  quickAddBtn: '+ 기억 추가',
  quickAddBtnHint: '내가 직접 확인한 기억을 바로 기록하기',
  quickAddTitle: '기억 직접 추가',
  quickAddClose: '닫기',
  quickAddSubjectLabel: '주제',
  quickAddSubjectPlaceholder: '예: 회사 서버, 배포 규칙, 프로젝트 일정',
  quickAddFactLabel: '기억할 내용',
  quickAddFactPlaceholder: '확실히 기억해 둘 사실이나 결정을 적어 주세요.',
  quickAddSliceLabel: '시점',
  quickAddSubmit: '기억 저장',
  quickAddSubmitting: '저장 중…',
  quickAddCancel: '취소',
  quickAddDone: '직접 기억을 추가했습니다.',
  quickAddValidation: '주제와 기억할 내용을 모두 입력해 주세요.',
  quickAddDuplicate: '같은 내용의 기억이 이미 있습니다.',
  quickAddFailed: '기억을 저장하지 못했습니다. 다시 시도해 주세요.',
  directRecordOrigin: '직접 기록한 기억',
  directEditOrigin: '직접 수정한 기억',
  editDirect: '직접 고치기',
  editTitle: '기억 직접 수정',
  editSubmit: '수정 저장',
  editSubmitting: '수정 중…',
  editDone: '기억을 직접 수정했습니다.',
  editNoChange: '기존 내용과 같습니다. 바꿀 내용을 입력해 주세요.',
  editFailed: '기억을 수정하지 못했습니다. 다시 시도해 주세요.',
  sliceFilterAll: '전체',
  sliceFilterAriaLabel: '시점 필터',
  emptyAddCta: '+ 첫 기억 추가',
  emptyAddCtaHint: '직접 확인한 첫 기억을 바로 기록해 보세요.',
  emptyTopicMsg: (label) => `"${label}" 주제에 아직 기록된 기억이 없습니다.`,
  emptyTopicAddCta: '+ 기억 추가',
  moreMenuLabel: '기억 지도 도구 더 보기',
  moreMenuAriaLabel: '기억 지도 추가 도구',
  exportAllMd: '마크다운 내보내기',
  exportAllMdHint: '모든 주제의 기억을 마크다운으로 복사하기',
  exportAllMdDone: '전체 기억을 마크다운으로 복사했습니다.',
  recentKindLabels: Object.freeze({
    person_record: '기억 추가',
    fact_note: '기억 추가',
    person_edit: '직접 수정',
    conflict_resolve: '충돌 확정',
    lint_repair: '자동 정리',
    merge_subjects: '주제 합치기',
    forbid: '기억 삭제',
  }),
  relatedSubjectsHeading: '연결된 주제',
  relatedSubjectsMore: (n) => `더 보기 (+${n})`,
  relatedSubjectsLess: '접기',
  codeLinksHeading: '연결된 코드',
  codeLinkOpen: '파일 열기',
  codeLinkOpening: '파일을 찾고 있습니다…',
  codeLinkNoBoard: '먼저 이 프로젝트의 보드를 선택하세요.',
  codeLinkNoProject: '선택한 보드에 프로젝트 폴더를 연결하세요.',
  codeLinkOtherRepo: '다른 저장소의 파일입니다. 원래 프로젝트의 보드를 선택하세요.',
  codeLinkChanged: '보드나 연결된 폴더가 바뀌었습니다. 다시 열어 주세요.',
  codeLinkMissing: '연결된 폴더에서 이 파일을 찾지 못했습니다.',
  codeLinkUnavailable: '코드 위치를 확인하지 못했습니다. 경로를 복사해 파일 카드에서 찾아보세요.',
  codeLinkCopy: '경로 복사',
  codeLinkCopied: '파일 경로를 복사했습니다.',
  codeLinkCopyFailed: '경로를 복사하지 못했습니다.',
  codeLinkFilter: '파일명, 함수명, 관계로 찾기',
  codeLinkNone: '일치하는 연결이 없습니다.',
  codeLinkProposed: '제안',
  codeLinkConfirmed: '확정됨',
  codeLinkNeedsBasis: '대화 근거와 코드 버전을 확인한 뒤 확정할 수 있습니다.',
  codeLinkConversation: '근거 대화 열기',
  codeLinkNoConversation: '현재 책상에서 근거 메시지를 확인할 수 없습니다. 해당 대화를 연 뒤 다시 확인해 주세요.',
  codeLinkRetry: '다시 확인',
  codeLinkDetails: '연결 근거',
  codeLinkReview: '연결이 바뀌었습니다. 지도를 새로 열어 근거를 확인하세요.',
  codeLinksConfirm: '확정',
  codeLinksConfirming: '확정 중…',
  codeLinksConfirmFailed: '확정하지 못했습니다. 잠시 후 다시 시도해 주세요.',
  codeLinksStatusActive: '유효',
  codeLinksStatusStale: '오래됨',
  codeLinksStatusStaleHint: '코드가 바뀌어 연결을 다시 확인해야 합니다.',
  codeLinkRelationLabels: Object.freeze({
    implemented_in: '구현',
    documented_in: '문서',
    tested_by: '시험',
    configured_in: '설정',
    affects: '영향',
    verified_by: '검증',
    refers_to: '참조',
  }),
  relatedFlowTitle: '주제 연결 지도',
  relatedEdgeLabel: (n) => `연결 ${n}건`,
  relatedSubjectHint: (label) => `"${label}" 주제로 이동`,
  mergeSuggestionPrefix: (label) => `비슷한 주제가 있어요: ${label}`,
  mergeAction: '합치기',
  merging: '합치는 중…',
  mergeDone: (sourceLabel, targetLabel) => `"${sourceLabel}" 주제를 "${targetLabel}"에 합쳤습니다.`,
  mergeFailed: '주제를 합치지 못했습니다. 다시 시도해 주세요.',
  duplicateJumpPill: (n) => `정리 후보 ${n}건`,
  duplicateJumpHint: (n) => `비슷한 주제 ${n}건 정리 대상으로 바로 이동`,
  resourceTimelinePill: '기기·사용량',
  resourceTimelinePillHint: '기기 상태, 사용량 초기화, 최근 기억 보기',
  resourceTimelineTitle: '기기·사용량과 최근 기억',
  resourceTimelineSubtitle: '실시간 기기 상태, 다가오는 사용량 초기화, 최근 기억을 한눈에 봅니다.',
  resourceTimelineLoading: '기기 상태를 불러오는 중…',
  resourceTimelineOfflineNote: '실시간 기기 연결이 없어 저장된 기억 기준으로 표시합니다.',
  resourceTimelineEmptyBand: '표시할 항목이 없습니다.',
  resourceTimelineBriefBtn: '현황 브리프',
  resourceTimelineBriefHint: '기기 상태, 사용량 초기화, 최근 기억을 브리프로 정리',
  resourceTimelineBandPresent: '현재 기기 상태',
  resourceTimelineBandUpcoming: '다가오는 초기화 · 목표',
  resourceTimelineBandRecent: '최근 기록된 기억',
  resourceTimelineMachineDefaultLabel: '로컬 기기',
  resourceTimelineQuotaDefaultLabel: 'AI 사용량',
  resourceTimelineMetricsCpu: (n) => `CPU ${n}%`,
  resourceTimelineMetricsRam: (n) => `RAM ${n}%`,
  resourceTimelineMetricsDisk: (gb) => `디스크 여유 ${gb}GB`,
  resourceTimelineMetricsBattery: (n) => `배터리 ${n}%`,
  resourceTimelineRemainingPct: (n) => `남은 사용량 ${n}%`,
  resourceTimelinePerishableBadge: '초기화 예정',
  resourceTimelineResetImminent: '곧 초기화',
  resourceTimelineResetMinutes: (m) => `${m}분 후 초기화`,
  resourceTimelineResetHours: (h) => `${h}시간 후 초기화`,
  resourceTimelineResetHoursMinutes: (h, m) => `${h}시간 ${m}분 후 초기화`,
  resourceTimelineResetDays: (d) => `${d}일 후 초기화`,
  resourceTimelineResetDaysHours: (d, h) => `${d}일 ${h}시간 후 초기화`,
  resourceTimelineLiveBadge: '실시간',
  resourceTimelineGoalBadge: '목표 · 일정',
  resourceTimelineBriefTitle: '기기·사용량과 최근 기억',
  resourceTimelineBriefEyebrow: '기기·사용량과 최근 기억 요약',
  resourceTimelineBriefTag: '기기·사용량',
  viewSwitchAriaLabel: '기억 지도 보기 전환',
  viewSwitchGraph: '그래프',
  viewSwitchList: '목록',
  viewSwitchTimeline: '기기·사용량',
  graphAriaLabel: '기억 주제와 연결 관계를 보는 인터랙티브 그래프',
  productRelationLabel: (relation, target) => relation === 'binds' && target !== 'source.ref' ? '연결' : own(PRODUCT_RELATIONS, relation),
  productRelationMeaning: (link) => formatProductRelationMeaning(link),
  graphProductNeighbors: (total, displayed) => total > displayed ? `이웃 ${total}개 중 ${displayed}개 표시` : `이웃 ${total}개`,
  graphFit: '맞춤',
  graphZoomIn: '확대',
  graphZoomOut: '축소',
  graphHint: '드래그 이동 · 휠 확대 · 항목 클릭 · 더블클릭으로 캔버스 이동',
  graphEmpty: '표시할 기억 노드가 아직 없습니다.',
  graphNodeFactsCount: (n) => `사실 ${n}건`,
  graphNodeLinksCount: (n) => `연결 ${n}건`,
  graphRelationCounts: (peers, rows) => `연결 대상 ${peers}개 · 관계 ${rows}개`,
  graphRelationsBelow: (n) => `아래 ${n}개 ↓`,
  graphRelationsStart: '처음으로 ↑',
  graphNodeLayerPhysical: '물리',
  graphNodeLayerVirtual: '가상',
  graphNodeLayerMixed: '물리·가상',
  productLayerPhysical: '실제로 있는 기기·물건',
  productLayerVirtual: '화면·기록 속 대상',
  productLayerMixed: '실물과 가상에 걸친 대상',
  graphNodeKindSubject: '주제',
  graphNodeKindPart: '구성 요소',
  graphNodeKindFact: '기억',
  graphNodeKindMachine: '실시간 기기',
  graphNodeKindQuota: '사용량 한도',
  graphNodeOpenList: '목록으로 보기',
  graphNodeClose: '상세 접기',
  graphEdgeRelated: '연결',
  graphEdgeDuplicate: '비슷한 주제',
  graphEdgePart: '구성',
  graphEdgeFact: '기억',
  // The word on a line. A name written with the relation comes first; a key nobody named is only said to be a link.
  graphLinkWord: ({ relation, target, label, shared }) => (shared ? `공통 · ${shared}` : '') || label
    || ONTOLOGY_AGENCY_TEXT.productRelationLabel(relation, target) || own(GRAPH_PART_RELATIONS, relation)
    || own(ONTOLOGY_HUMAN_MAP_TEXT.reader.link, relation) || ONTOLOGY_AGENCY_TEXT.graphEdgeRelated,
  graphFocusSummary: (subjects, links, total) => total > subjects
    ? `주제 ${total}개 중 ${subjects}개 · 연결 ${links}`
    : `주제 ${subjects} · 연결 ${links}`,
  graphLiveResourcesCount: (n) => `실물 ${n}`,
  graphSearchMatches: (n) => `검색 일치 ${n}개`,
  graphSearchNoMatch: '검색 결과 없음',
  statusCues: Object.freeze({
    cancelled: '취소됨',
    deferred: '보류',
    superseded: '이전 기록',
    expired: '기한 지남',
    shelved: '자동 치움',
  }),
  markdownCopy: Object.freeze({
    summaryLine: (active, confirmed, conflicts) => `- 활성 기억: ${active}건 · 내가 확정: ${confirmed}건 · 충돌: ${conflicts}건`,
    allTitle: '기억 지도 전체 백업',
    allSummaryLine: (topics, active, confirmed, conflicts) => `- 총 ${topics}개 주제 · 활성 기억 ${active}건 · 내가 확정 ${confirmed}건 · 충돌 ${conflicts}건`,
    allEmptyLine: '- 저장된 기억 주제가 아직 없습니다.',
    currentHeading: '현재 기억',
    pastHeading: '이전 기록',
    futureHeading: '향후 계획',
    extrasHeading: '목표 · 메모',
    emptyLine: '- 기록된 기억이 아직 없습니다.',
  }),
  overviewBriefCopy: Object.freeze({
    eyebrow: '기억 지도 전체 요약',
    title: '기억 지도 · 전체 현황',
    headline: '전체 기억 현황',
    metricsTitle: '전체 요약 지표',
    metricSubjects: '기억 주제',
    metricActive: '활성 기억',
    metricConfirmed: '내가 확정',
    metricConflicts: '충돌 핫스팟',
    metricDuplicates: '비슷한 주제',
    unitSubject: '개',
    unitCount: '건',
    chartTitle: '주제별 기억 분포',
    chartSubtitle: '상위 주제별 활성 기억 수',
    hotspotTitle: '확인이 필요한 충돌 주제',
    hotspotBody: '충돌이 남아 있는 주제를 우선 확인해 원하는 값을 확정해 주세요.',
    duplicateTitle: '합치기를 검토할 비슷한 주제',
    duplicateBody: '표기만 다른 비슷한 주제가 함께 있습니다. 기억 지도에서 하나로 합치면 대화가 더 정확하게 이어집니다.',
    duplicateEdgeLabel: '비슷한 주제',
    healthyTitle: '충돌 없는 안정적인 기억 상태',
    healthyBody: '모든 기억 주제에 미해결 충돌이 없습니다. 직접 확정한 기억은 자동 덮어쓰기에서 보호됩니다.',
    topicsChecklistTitle: '기억 주제 목록',
    recentTimelineTitle: '최근 기억 변경 흐름',
    emptyBody: '아직 저장된 기억 주제가 없습니다.',
    stepOverview: '전체 현황',
    stepTopics: '주제 분포 · 충돌',
    stepRecent: '최근 변경 흐름',
  }),
  briefCopy: Object.freeze({
    eyebrow: '기억 지도 요약',
    sourceLabel: '기억 지도',
    tagMain: '기억 지도',
    tagConfirmed: '내가 확정',
    tagConflict: '충돌 확인',
    tagDuplicate: '합치기 제안',
    titleSuffix: '기억 요약',
    metricsTitle: '기억 현황',
    metricActive: '활성 기억',
    metricConfirmed: '내가 확정',
    metricConflict: '충돌',
    metricTimeline: '시간 기록',
    metricDuplicate: '비슷한 주제',
    unitCount: '건',
    badgeActive: (n) => `활성 ${n}건`,
    badgeConfirmed: (n) => `내가 확정 ${n}건`,
    badgeConflict: (n) => `충돌 ${n}건`,
    badgeHistory: (n) => `이전 값 ${n}건`,
    badgeCancelled: (n) => `취소·철회 ${n}건`,
    badgeDuplicate: (n) => `비슷한 주제 ${n}건`,
    conflictTitle: '확인이 필요한 충돌 기억',
    conflictBody: '같은 주제에 서로 다른 값이 함께 기록되어 있습니다. 기억 지도에서 원하는 값을 확정할 수 있습니다.',
    duplicateTitle: '비슷한 주제 합치기 제안',
    duplicateBody: (peerLabel, topicLabel) => `"${peerLabel}" 주제가 "${topicLabel}"과 비슷한 이름으로 따로 남아 있습니다. 기억 지도에서 하나로 합치면 대화 기억이 깔끔하게 이어집니다.`,
    cancelledTitle: '취소·철회된 이전 기록',
    cancelledBody: '아래 항목은 취소되었거나 철회되어 현재 사실로 취급되지 않습니다.',
    confirmedCalloutTitle: '직접 확정한 핵심 결정',
    confirmedCalloutBody: '내가 직접 확정한 기억은 AI 추론으로 자동 덮어쓰기 되지 않고 안전하게 유지됩니다.',
    actionsTitle: '바로 이어서 하기',
    askSubjectLabel: (topic) => `${topic} 기억 바탕으로 질문`,
    askSubjectPrompt: (topic) => `기억 지도에 저장된 "${topic}" 관련 최신 기억을 바탕으로 핵심 현황과 다음 할 일을 정리해 줘.`,
    askOverviewLabel: '전체 기억 현황 질문하기',
    askOverviewPrompt: '기억 지도에 정리된 전체 주제와 핵심 결정을 바탕으로 지금 가장 우선 확인해야 할 항목을 요약해 줘.',
    openOntologyLabel: '기억 지도 열기',
    activeListTitle: '현재 기억과 확정 결정',
    timelineTitle: '시간 흐름 (과거 · 현재 · 미래)',
    lintTitle: '구조 점검 참고',
    emptyBody: '아직 이 주제에 기록된 기억이 없습니다.',
    spotlightTitle: '원본 기억 지도',
    spotlightLabel: (topic) => `${topic} 기억 지도`,
    oldBadge: '이전 값',
    conflictBadge: '충돌',
    stepOverview: '핵심 현황',
    stepActive: '현재 기억 · 충돌',
    stepTimeline: '시간 흐름 · 점검',
  }),
});

function briefSingleLine(value, max = 140) {
  let raw = '';
  if (value != null) {
    try {
      raw = String(value);
    } catch {
      return '';
    }
  }
  if (!raw) return '';
  const cleaned = redactOntologySecrets(raw)
    .replace(ONTOLOGY_UNSAFE_CTRL_RE, ' ')
    .replace(ONTOLOGY_LONE_SURROGATE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  return sliceOntologyUtf16Safe(cleaned, max);
}

const BRIEF_URL_RE = /https?:\/\/[^\s"'<>)\]}]+/gi;
const BRIEF_FILE_RE = /(?:^|[\s([{"'`/\\])([A-Za-z0-9_.-]+\.(?:json|ya?ml|toml|conf|cfg|env|ini|md|txt|sql|sh|mjs|cjs|js|ts|tsx|py|go|rs|dockerfile|nginx|xml|csv|pdf))\b/gi;

function extractBriefLinkedResourceHints(entries, { parentRef = '', maxHints = 2 } = {}) {
  const hints = [];
  const seen = new Set();
  const limit = Math.max(0, Number.isFinite(maxHints) ? Math.floor(maxHints) : 2);
  if (!limit || !Array.isArray(entries) || !entries.length) return hints;

  const pushHint = (sig, target) => {
    if (!sig || seen.has(sig) || hints.length >= limit) return;
    seen.add(sig);
    hints.push(target);
  };

  for (const item of entries) {
    if (hints.length >= limit) break;
    const chunks = typeof item === 'string'
      ? [item]
      : [item?.title, item?.displayFact, item?.value, item?.bodyText, item?.note, item?.provenance?.path, item?.evidence?.path];
    for (const rawChunk of chunks) {
      if (hints.length >= limit) break;
      const text = str(rawChunk);
      if (!text) continue;
      // 1. Safe HTTP(S) URLs -> browser cardRef with urlMatch
      let withoutUrls = text;
      for (const m of text.matchAll(BRIEF_URL_RE)) {
        if (hints.length >= limit) break;
        const candidateUrl = m[0].replace(/[.,;:!?]+$/, '');
        withoutUrls = withoutUrls.replace(m[0], ' ');
        try {
          const parsed = new URL(candidateUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
          if (parsed.username || parsed.password) continue;
          const host = str(parsed.hostname).toLowerCase();
          if (!host || !host.includes('.')) continue;
          pushHint(`url:${host}`, {
            label: briefSingleLine(host, 100),
            cardType: 'browser',
            urlMatch: briefSingleLine(host, 200),
            emphasis: 'spotlight',
            level: 'card',
            ...(parentRef ? { parentRef } : {}),
            zoomHint: 1.0,
          });
        } catch { /* ignore malformed URL */ }
      }
      // 2. Workspace / config filenames (skip internal ontology/facts paths & internal keys)
      if (/^(?:ontology|facts)\//i.test(text)) continue;
      for (const m of withoutUrls.matchAll(BRIEF_FILE_RE)) {
        if (hints.length >= limit) break;
        const baseName = str(m[1]);
        if (!baseName || baseName.length < 3 || looksLikeInternalKey(baseName)) continue;
        if (/^(?:ontology|seed|membrain)/i.test(baseName)) continue;
        pushHint(`file:${baseName.toLowerCase()}`, {
          label: briefSingleLine(baseName, 100),
          cardType: 'file',
          titleMatch: briefSingleLine(baseName, 100),
          emphasis: 'spotlight',
          level: 'card',
          ...(parentRef ? { parentRef } : {}),
          zoomHint: 1.0,
        });
      }
    }
  }
  return hints;
}

/**
 * buildSubjectVisualBrief(modelOrGraph, subjectId, options) -> Visual Brief v2.5 payload or null.
 * Pure builder converting any Ontology subject (from a Human/WorldLoop view-model, World model,
 * or raw graph) into a schema-valid Visual Brief (`hero` + `metrics` + `callout`/`checklist` + `timeline`).
 * Never exposes prohibited memories or raw internal UUIDs.
 */
export function buildSubjectVisualBrief(modelOrGraph, subjectId = null, options = {}) {
  if (!modelOrGraph || typeof modelOrGraph !== 'object') return null;
  const B = ONTOLOGY_AGENCY_TEXT.briefCopy;
  const slicesCopy = ONTOLOGY_HUMAN_MAP_TEXT.slices;

  let hvm = null;
  if (Array.isArray(modelOrGraph.topics) && ('focusedTopic' in modelOrGraph)) {
    if (subjectId && modelOrGraph.focusedTopic?.id !== subjectId && options.graph) {
      hvm = buildOntologyWorldLoopModel(options.graph, { subjectId, ...options });
    } else {
      hvm = modelOrGraph;
    }
  } else if (Array.isArray(modelOrGraph.subjects)) {
    // World model passed directly; prefer raw graph if available so P4/P15 & World Loop decoration apply
    if (options.graph) {
      hvm = buildOntologyWorldLoopModel(options.graph, { subjectId, ...options });
    } else {
      const targetSubj = (subjectId ? modelOrGraph.subjects.find((s) => s.id === subjectId) : null) || modelOrGraph.subjects[0] || null;
      if (!targetSubj) return null;
      const toEntry = (f, slice) => ({
        itemKey: f.itemKey,
        factId: f.id,
        kind: 'fact',
        title: formatHumanFactTitle(f, { factSplit: Boolean(options.factSplit) }),
        superseded: Boolean(f.supersededBy || f.retracted || f.putAway),
        retracted: Boolean(f.retracted),
        statusCue: f.retracted ? ONTOLOGY_AGENCY_TEXT.statusCues.cancelled : f.putAway ? ONTOLOGY_AGENCY_TEXT.statusCues[f.putAway] : '',
        ...(f.putAway ? { putAway: f.putAway } : {}),
        contradicts: Boolean(Array.isArray(f.contradicts) && f.contradicts.length),
        humanProtected: Boolean(f.humanDecision),
        humanConfirmed: Boolean(f.humanDecision),
        conflictKind: (Array.isArray(f.contradicts) && f.contradicts.length) ? 'contradicts' : (f.supersededBy ? 'superseded' : null),
        conflictLabel: (Array.isArray(f.contradicts) && f.contradicts.length) ? ONTOLOGY_WORLD_LOOP_COPY.conflictUndecided : '',
        asOfLine: f.time && !looksLikeInternalKey(f.time) ? f.time : '',
        olderVersions: [],
        provenance: { originLine: f.time && !looksLikeInternalKey(f.time) ? f.time : '' },
        slice,
      });
      hvm = {
        focusedTopic: {
          id: targetSubj.id,
          label: sanitizeHumanLabel(targetSubj.label),
          slices: TIME_COLUMNS.map((slice) => ({
            slice,
            label: slicesCopy[slice],
            entries: [
              ...(targetSubj.timeColumns?.[slice]?.facts || []).map((f) => toEntry(f, slice)),
              ...(targetSubj.timeColumns?.[slice]?.snapshots || []).map((sn) => ({
                itemKey: sn.itemKey,
                kind: 'snapshot',
                title: sanitizeHumanLabel(stripSliceTail(sn.label) || sn.label),
                bodyText: sn.planText ? sanitizeHumanLabel(sn.planText, '') : '',
                superseded: sn.status === 'superseded' || RETRACTED_STATUSES.has(str(sn.status).toLowerCase()),
                retracted: RETRACTED_STATUSES.has(str(sn.status).toLowerCase()),
                statusCue: RETRACTED_STATUSES.has(str(sn.status).toLowerCase()) ? ONTOLOGY_AGENCY_TEXT.statusCues.cancelled : '',
                contradicts: false,
                humanConfirmed: false,
                olderVersions: [],
                provenance: { originLine: sn.plannedTime || sn.pastTime || '' },
              })),
            ],
          })),
          extras: (targetSubj.thoughts || []).map((th) => ({
            itemKey: th.itemKey,
            kind: th.kind,
            title: sanitizeHumanLabel(th.statement || th.topic),
            note: th.kindLabel || '',
            superseded: Boolean(th.supersededBy),
            provenance: {},
          })),
        },
        topics: [{ id: targetSubj.id, label: sanitizeHumanLabel(targetSubj.label), active: true }],
      };
    }
  } else if (Array.isArray(modelOrGraph.nodes)) {
    hvm = buildOntologyWorldLoopModel(modelOrGraph, { subjectId, ...options });
  } else {
    return null;
  }

  const focused = hvm?.focusedTopic || null;
  if (!focused) return null;
  if (subjectId && focused.id !== subjectId) return null;

  const topicLabel = briefSingleLine(sanitizeHumanLabel(focused.label), 96);
  if (!topicLabel) return null;

  const allEntries = [];
  for (const sl of Array.isArray(focused.slices) ? focused.slices : []) {
    for (const entry of Array.isArray(sl.entries) ? sl.entries : []) {
      if (!entry || isProhibitedMemoryNode(entry)) continue;
      allEntries.push({ ...entry, _slice: sl.slice, _sliceLabel: sl.label || own(slicesCopy, sl.slice) || '' });
    }
  }
  const isCancelledEntry = (e) => Boolean(
    e
    && (
      e.retracted === true
      || e.statusCue === ONTOLOGY_AGENCY_TEXT.statusCues.cancelled
      || RETRACTED_STATUSES.has(str(e.status).toLowerCase())
    ),
  );
  const cancelledEntries = allEntries.filter((e) => isCancelledEntry(e));
  const activeEntries = allEntries.filter((e) => !e.superseded && !isCancelledEntry(e));
  const supersededEntries = allEntries.filter((e) => e.superseded && !isCancelledEntry(e));
  const confirmedEntries = activeEntries.filter((e) => e.humanProtected === true || e.humanConfirmed === true);
  const conflictEntries = activeEntries.filter((e) => e.conflictKind === 'contradicts' || e.conflictKind === 'protected_conflict' || e.contradicts === true);
  const extras = Array.isArray(focused.extras) ? focused.extras.filter((x) => x && !x.superseded && !isCancelledEntry(x) && !isProhibitedMemoryNode(x)) : [];
  const nearDupPeers = Array.isArray(focused.nearDuplicatePeers)
    ? focused.nearDuplicatePeers.filter((peer) => peer && sanitizeHumanLabel(peer.label, ''))
    : [];

  // Optional subject-scoped lint findings (never exposes prohibited subjects)
  const rawGraph = options.graph || (Array.isArray(modelOrGraph.nodes) ? modelOrGraph : null);
  let lintItems = [];
  if (Array.isArray(options.lintFindings)) {
    lintItems = options.lintFindings;
  } else if (rawGraph) {
    const lintProhibited = collectProhibitedRecords(rawGraph);
    const safeForLint = lintProhibited.ids.size > 0 || lintProhibited.hasProhibited === true
      ? filterProhibitedGraph(rawGraph, lintProhibited.ids)
      : rawGraph;
    const rawLintList = Array.isArray(safeForLint?.lint)
      ? safeForLint.lint
      : (Array.isArray(safeForLint?.lint?.findings) ? safeForLint.lint.findings : []);
    if (rawLintList.length) {
      const nodeMap = new Map((Array.isArray(safeForLint.nodes) ? safeForLint.nodes : []).map((n) => [n?.id, n]));
      lintItems = rawLintList
        .filter((item) => item && typeof item === 'object' && own(ONTOLOGY_MAP_V2_TEXT.lintKinds, item.kind))
        .filter((item) => item.subject === focused.id || (Array.isArray(item.refs) && item.refs.includes(focused.id)))
        .map((item) => {
          const sLabel = sanitizeHumanLabel(nodeMap.get(item.subject)?.label || topicLabel);
          const refLabels = (Array.isArray(item.refs) ? item.refs : [])
            .filter((r) => r && r !== item.subject)
            .map((r) => sanitizeHumanLabel(nodeMap.get(r)?.label || '', ''))
            .filter(Boolean);
          return {
            id: str(item.id),
            kind: item.kind,
            kindLabel: own(ONTOLOGY_MAP_V2_TEXT.lintKinds, item.kind),
            text: [sLabel, ...refLabels].filter(Boolean).join(' · '),
          };
        });
    }
  }

  const badges = [
    B.badgeActive(activeEntries.length),
    ...(confirmedEntries.length > 0 ? [B.badgeConfirmed(confirmedEntries.length)] : []),
    ...(conflictEntries.length > 0 ? [B.badgeConflict(conflictEntries.length)] : []),
    ...(nearDupPeers.length > 0 ? [B.badgeDuplicate(nearDupPeers.length)] : []),
    ...(cancelledEntries.length > 0 ? [B.badgeCancelled(cancelledEntries.length)] : []),
    ...(supersededEntries.length > 0 ? [B.badgeHistory(supersededEntries.length)] : []),
  ].slice(0, 6);

  const leadParts = [
    `${topicLabel}에 대해 활성 기억 ${activeEntries.length}건이 정리되어 있습니다.`,
    ...(confirmedEntries.length > 0 ? [`직접 확정한 기억 ${confirmedEntries.length}건은 AI 추론으로 덮어쓰기 되지 않습니다.`] : []),
    ...(conflictEntries.length > 0 ? [`확인이 필요한 충돌 ${conflictEntries.length}건이 있습니다.`] : []),
    ...(nearDupPeers.length > 0 ? [`비슷한 이름의 주제(${briefSingleLine(sanitizeHumanLabel(nearDupPeers[0].label), 48)})와 합칠 수 있습니다.`] : []),
    ...(cancelledEntries.length > 0 ? [`취소·철회된 과거 기록 ${cancelledEntries.length}건은 현재 사실과 분리되어 있습니다.`] : []),
  ];
  const lead = briefSingleLine(leadParts.join(' '), 460);

  const blocks = [
    {
      id: 'hero-subject',
      type: 'hero',
      eyebrow: B.eyebrow,
      headline: topicLabel,
      lead,
      tone: conflictEntries.length > 0 ? 'warning' : 'primary',
      ...(badges.length ? { badges } : {}),
    },
    {
      id: 'metrics-memory',
      type: 'metrics',
      title: B.metricsTitle,
      items: [
        { label: B.metricActive, value: String(activeEntries.length), unit: B.unitCount, tone: 'primary' },
        { label: B.metricConfirmed, value: String(confirmedEntries.length), unit: B.unitCount, tone: confirmedEntries.length > 0 ? 'success' : 'neutral' },
        { label: B.metricConflict, value: String(conflictEntries.length), unit: B.unitCount, tone: conflictEntries.length > 0 ? 'warning' : 'neutral' },
        { label: B.metricTimeline, value: String(allEntries.length), unit: B.unitCount, tone: 'info' },
        ...(nearDupPeers.length > 0 ? [{ label: B.metricDuplicate, value: String(nearDupPeers.length), unit: B.unitCount, tone: 'warning' }] : []),
      ],
    },
  ];

  if (conflictEntries.length > 0) {
    blocks.push({
      id: 'callout-conflicts',
      type: 'callout',
      tone: 'warning',
      title: B.conflictTitle,
      body: B.conflictBody,
      bullets: conflictEntries.slice(0, 6).map((e) => {
        const detail = e.asOfLine || e.provenance?.originLine || '';
        return briefSingleLine(detail ? `${e.title} (${detail})` : e.title, 170);
      }).filter(Boolean),
    });
  } else if (confirmedEntries.length > 0) {
    blocks.push({
      id: 'callout-confirmed',
      type: 'callout',
      tone: 'success',
      title: B.confirmedCalloutTitle,
      body: B.confirmedCalloutBody,
      bullets: confirmedEntries.slice(0, 5).map((e) => briefSingleLine(e.title, 170)).filter(Boolean),
    });
  }

  if (nearDupPeers.length > 0) {
    const primaryPeerLabel = briefSingleLine(sanitizeHumanLabel(nearDupPeers[0].label), 60);
    blocks.push({
      id: 'callout-duplicates',
      type: 'callout',
      tone: 'tip',
      title: B.duplicateTitle,
      body: briefSingleLine(B.duplicateBody(primaryPeerLabel, topicLabel), 280),
      bullets: nearDupPeers.slice(0, 4).map((peer) => {
        const pLabel = briefSingleLine(sanitizeHumanLabel(peer.label), 96);
        return peer.activeFactCount > 0 ? briefSingleLine(`${pLabel} · ${B.badgeActive(peer.activeFactCount)}`, 170) : pLabel;
      }).filter(Boolean),
    });
  }

  const checklistItems = [];
  const orderedActive = [
    ...confirmedEntries,
    ...conflictEntries.filter((e) => !confirmedEntries.includes(e)),
    ...activeEntries.filter((e) => !confirmedEntries.includes(e) && !conflictEntries.includes(e)),
  ];
  for (const [idx, e] of orderedActive.slice(0, 12).entries()) {
    const isConfirmed = e.humanProtected === true || e.humanConfirmed === true;
    const isConflict = e.conflictKind === 'contradicts' || e.conflictKind === 'protected_conflict' || e.contradicts === true;
    const label = briefSingleLine(e.title, 170);
    if (!label) continue;
    const detail = briefSingleLine(
      [e._sliceLabel, e.bodyText || '', e.asOfLine || e.provenance?.originLine || e.note || ''].filter(Boolean).join(' · '),
      220,
    );
    checklistItems.push({
      id: `mem-${idx + 1}`,
      label,
      status: isConflict ? 'warn' : isConfirmed ? 'done' : (e._slice === 'future' ? 'todo' : 'in-progress'),
      ...(isConfirmed ? { owner: ONTOLOGY_AGENCY_TEXT.confirmedByMe } : {}),
      ...(detail ? { detail } : {}),
    });
  }
  for (const [idx, x] of extras.slice(0, Math.max(0, 12 - checklistItems.length)).entries()) {
    const label = briefSingleLine(x.title, 170);
    if (!label) continue;
    checklistItems.push({
      id: `ext-${idx + 1}`,
      label,
      status: 'todo',
      ...(x.note ? { detail: briefSingleLine(x.note, 200) } : {}),
    });
  }
  if (checklistItems.length > 0) {
    blocks.push({
      id: 'checklist-active',
      type: 'checklist',
      variant: 'checklist',
      title: B.activeListTitle,
      items: checklistItems,
    });
  } else {
    blocks.push({
      id: 'callout-empty',
      type: 'callout',
      tone: 'info',
      title: topicLabel,
      body: B.emptyBody,
    });
  }

  if (cancelledEntries.length > 0) {
    blocks.push({
      id: 'callout-cancelled',
      type: 'callout',
      tone: 'info',
      title: B.cancelledTitle,
      body: B.cancelledBody,
      bullets: cancelledEntries.slice(0, 6).map((e) => {
        const cue = e.statusCue || ONTOLOGY_AGENCY_TEXT.statusCues.cancelled;
        const meta = e.asOfLine || e.provenance?.originLine || '';
        return briefSingleLine(meta ? `[${cue}] ${e.title} (${meta})` : `[${cue}] ${e.title}`, 170);
      }).filter(Boolean),
    });
  }

  // Chronological timeline (past -> superseded older -> present -> future)
  const timelineItems = [];
  const pastEntries = allEntries.filter((e) => e._slice === 'past' || isCancelledEntry(e));
  const presentOld = allEntries.filter((e) => e._slice === 'present' && e.superseded && !isCancelledEntry(e));
  const presentActive = allEntries.filter((e) => e._slice === 'present' && !e.superseded && !isCancelledEntry(e));
  const futureEntries = allEntries.filter((e) => e._slice === 'future' && !isCancelledEntry(e));
  const orderedTimeline = [...pastEntries, ...presentOld, ...presentActive, ...futureEntries].slice(0, 14);
  for (const [idx, e] of orderedTimeline.entries()) {
    const title = briefSingleLine(e.title, 115);
    if (!title) continue;
    const isConfirmed = e.humanProtected === true || e.humanConfirmed === true;
    const isConflict = e.conflictKind === 'contradicts' || e.conflictKind === 'protected_conflict' || e.contradicts === true;
    const isCancelled = isCancelledEntry(e);
    const status = isConflict
      ? 'warn'
      : isCancelled || e.superseded || e._slice === 'past'
        ? 'done'
        : e._slice === 'future'
          ? 'upcoming'
          : 'active';
    const badge = isConflict
      ? B.conflictBadge
      : isCancelled
        ? (e.statusCue || ONTOLOGY_AGENCY_TEXT.statusCues.cancelled)
        : e.superseded
          ? (e.putAway && e.statusCue) || B.oldBadge
          : isConfirmed
            ? ONTOLOGY_AGENCY_TEXT.confirmedByMe
            : e._sliceLabel;
    const time = briefSingleLine(e.provenance?.whenLabel || e._sliceLabel, 38);
    const detail = briefSingleLine(e.asOfLine || e.provenance?.originLine || e.bodyText || '', 260);
    timelineItems.push({
      id: `tl-${idx + 1}`,
      title,
      status,
      ...(time ? { time } : {}),
      ...(badge ? { badge: briefSingleLine(badge, 30) } : {}),
      ...(detail && detail !== title ? { detail } : {}),
    });
  }
  if (timelineItems.length > 0) {
    blocks.push({
      id: 'timeline-history',
      type: 'timeline',
      title: B.timelineTitle,
      items: timelineItems,
    });
  }

  const subjectRelated = Array.isArray(focused.relatedSubjects) ? focused.relatedSubjects.slice(0, 8) : [];
  if (subjectRelated.length > 0) {
    const relNodes = [
      {
        id: 'rel-0',
        label: briefSingleLine(topicLabel, 56),
        kind: 'start',
        tone: conflictEntries.length > 0 ? 'warning' : 'primary',
        badge: B.badgeActive(activeEntries.length),
        cardRef: { label: briefSingleLine(topicLabel, 100), cardType: 'ontology', titleMatch: briefSingleLine(topicLabel, 100), emphasis: 'spotlight', level: 'entity', parentRef: B.sourceLabel, zoomHint: 0.72 },
      },
      ...subjectRelated.map((rel, idx) => {
        const relLabel = briefSingleLine(sanitizeHumanLabel(rel.label), 100);
        return {
          id: `rel-${idx + 1}`,
          label: briefSingleLine(relLabel, 56),
          kind: 'process',
          tone: 'info',
          ...(rel.sharedLabel ? { sublabel: briefSingleLine(rel.sharedLabel, 72) } : {}),
          ...(rel.relationCount > 1 ? { badge: ONTOLOGY_AGENCY_TEXT.relatedEdgeLabel(rel.relationCount) } : {}),
          cardRef: { label: relLabel, cardType: 'ontology', titleMatch: relLabel, emphasis: 'spotlight', level: 'entity', parentRef: B.sourceLabel, zoomHint: 0.72 },
        };
      }),
    ];
    const relEdges = subjectRelated.map((rel, idx) => ({
      from: 'rel-0',
      to: `rel-${idx + 1}`,
      style: 'solid',
      tone: 'primary',
      ...(rel.relationCount > 1 ? { label: briefSingleLine(ONTOLOGY_AGENCY_TEXT.relatedEdgeLabel(rel.relationCount), 44) } : {}),
    }));
    blocks.push({
      id: 'flow-relations',
      type: 'flow',
      title: ONTOLOGY_AGENCY_TEXT.relatedFlowTitle,
      direction: 'horizontal',
      nodes: relNodes,
      edges: relEdges,
    });
  }

  if (lintItems.length > 0) {
    blocks.push({
      id: 'callout-lint',
      type: 'callout',
      tone: 'info',
      title: B.lintTitle,
      bullets: lintItems.slice(0, 6).map((item) => briefSingleLine(`${item.kindLabel}: ${item.text}`, 170)).filter(Boolean),
    });
  }

  const subjectSpotlightTarget = {
    label: briefSingleLine(B.spotlightLabel(topicLabel), 110),
    cardType: 'ontology',
    titleMatch: briefSingleLine(topicLabel, 100),
    emphasis: 'spotlight',
    level: 'entity',
    parentRef: B.sourceLabel,
    zoomHint: 0.72,
  };
  const subjectDeskMapTarget = {
    label: B.sourceLabel,
    cardType: 'ontology',
    titleMatch: '기억 지도',
    emphasis: 'spotlight',
    level: 'desk',
    zoomHint: 0.45,
  };
  const subjectCardParentRef = briefSingleLine(`${B.sourceLabel} › ${topicLabel}`, 96);
  const subjectResourceHints = extractBriefLinkedResourceHints(activeEntries, { parentRef: topicLabel, maxHints: 3 });
  if (Array.isArray(options.openCanvasCards) && options.openCanvasCards.length > 0 && subjectResourceHints.length < 3) {
    const matchedOpen = matchCanvasCardsForSubject(focused, options.openCanvasCards, { maxCards: 3 });
    const seenCardIds = new Set(subjectResourceHints.map((h) => h.cardId).filter(Boolean));
    for (const m of matchedOpen.matches) {
      if (subjectResourceHints.length >= 3 || !m?.cardId || seenCardIds.has(m.cardId)) continue;
      seenCardIds.add(m.cardId);
      const cardType = ['browser', 'file', 'memo', 'terminal', 'chat', 'canvas'].includes(m.kind) ? m.kind : undefined;
      subjectResourceHints.push({
        label: briefSingleLine(m.title, 100),
        cardId: m.cardId,
        ...(cardType ? { cardType } : {}),
        titleMatch: briefSingleLine(m.title, 100),
        emphasis: 'spotlight',
        level: 'card',
        parentRef: topicLabel,
        zoomHint: 1.0,
      });
    }
  }
  const subjectSpotlightTargets = [subjectSpotlightTarget, ...subjectResourceHints, subjectDeskMapTarget].slice(0, 6);

  if (options.includeSpotlight !== false) {
    blocks.push({
      id: 'spotlight-ontology',
      type: 'spotlight',
      title: B.spotlightTitle,
      targets: subjectSpotlightTargets,
    });
  }

  if (activeEntries.length > 0) {
    blocks.push({
      id: 'actions-subject',
      type: 'actions',
      title: B.actionsTitle,
      items: [
        {
          id: 'act-ask-subject',
          type: 'ask-chat',
          label: briefSingleLine(B.askSubjectLabel(topicLabel), 58),
          tone: 'primary',
          prompt: briefSingleLine(B.askSubjectPrompt(topicLabel), 460),
        },
        {
          id: 'act-open-ontology',
          type: 'spotlight-card',
          label: B.openOntologyLabel,
          tone: 'neutral',
          target: {
            label: briefSingleLine(B.spotlightLabel(topicLabel), 100),
            cardType: 'ontology',
            titleMatch: briefSingleLine(topicLabel, 100),
            emphasis: 'spotlight',
            level: 'entity',
            parentRef: B.sourceLabel,
            zoomHint: 0.72,
          },
        },
      ],
    });
  }

  const blockIds = new Set(blocks.map((b) => b.id));
  const steps = [];
  steps.push({
    id: 'step-overview',
    title: B.stepOverview,
    caption: briefSingleLine(`${topicLabel}의 활성 기억과 확정 상태를 한눈에 봅니다.`, 240),
    callout: briefSingleLine(`${topicLabel} · 활성 ${activeEntries.length}건, 확정 ${confirmedEntries.length}건`, 200),
    level: 'entity',
    parentRef: B.sourceLabel,
    zoomHint: 0.72,
    blockIds: ['hero-subject', 'metrics-memory'].filter((id) => blockIds.has(id)),
    spotlight: [subjectSpotlightTarget, ...subjectResourceHints.slice(0, 2)],
  });
  const activeStepBlocks = ['callout-conflicts', 'callout-confirmed', 'callout-duplicates', 'checklist-active', 'callout-empty'].filter((id) => blockIds.has(id));
  if (activeStepBlocks.length) {
    steps.push({
      id: 'step-active',
      title: B.stepActive,
      caption: briefSingleLine(conflictEntries.length > 0 ? B.conflictBody : B.activeListTitle, 240),
      callout: briefSingleLine(conflictEntries.length > 0 ? B.conflictTitle : B.activeListTitle, 200),
      level: 'card',
      parentRef: subjectCardParentRef,
      zoomHint: 1.0,
      blockIds: activeStepBlocks,
    });
  }
  const historyStepBlocks = ['callout-cancelled', 'timeline-history', 'flow-relations', 'callout-lint', 'spotlight-ontology', 'actions-subject'].filter((id) => blockIds.has(id));
  if (historyStepBlocks.length) {
    steps.push({
      id: 'step-timeline',
      title: B.stepTimeline,
      caption: briefSingleLine(B.timelineTitle, 240),
      callout: briefSingleLine(subjectRelated.length > 0 ? `${B.timelineTitle} · ${ONTOLOGY_AGENCY_TEXT.relatedFlowTitle}` : B.timelineTitle, 200),
      level: 'card',
      parentRef: subjectCardParentRef,
      zoomHint: 1.0,
      blockIds: historyStepBlocks,
    });
  }

  const tags = [
    B.tagMain,
    ...(confirmedEntries.length > 0 ? [B.tagConfirmed] : []),
    ...(conflictEntries.length > 0 ? [B.tagConflict] : []),
    ...(nearDupPeers.length > 0 ? [B.tagDuplicate] : []),
  ].slice(0, 6);

  return {
    version: 2,
    title: briefSingleLine(`${topicLabel} · ${B.titleSuffix}`, 140),
    subtitle: briefSingleLine(badges.join(' · '), 260),
    summary: lead,
    source: { agent: 'egdesk', label: B.sourceLabel },
    layout: 'story',
    accent: conflictEntries.length > 0 ? 'warning' : 'primary',
    displayMode: 'side-dock',
    tags,
    blocks,
    steps,
  };
}
/**
 * formatSubjectMemoryMarkdown(modelOrGraph, subjectId, options) -> clean Markdown string.
 * Formats a subject's active/confirmed/conflicting/past/future memories for pasting into
 * Antigravity, Claude Code, or a Desk Memo. Never exposes prohibited memories or raw UUIDs.
 */
export function formatSubjectMemoryMarkdown(modelOrGraph, subjectId = null, options = {}) {
  if (!modelOrGraph || typeof modelOrGraph !== 'object') return '';
  const M = ONTOLOGY_AGENCY_TEXT.markdownCopy;
  let hvm = null;
  if (Array.isArray(modelOrGraph.topics) && ('focusedTopic' in modelOrGraph)) {
    if (subjectId && modelOrGraph.focusedTopic?.id !== subjectId && options.graph) {
      hvm = buildOntologyWorldLoopModel(options.graph, { subjectId, ...options });
    } else {
      hvm = modelOrGraph;
    }
  } else if (Array.isArray(modelOrGraph.nodes)) {
    hvm = buildOntologyWorldLoopModel(modelOrGraph, { subjectId, ...options });
  } else if (Array.isArray(modelOrGraph.subjects) && options.graph) {
    hvm = buildOntologyWorldLoopModel(options.graph, { subjectId, ...options });
  } else {
    return '';
  }

  const focused = hvm?.focusedTopic || null;
  if (!focused) return '';
  if (subjectId && focused.id !== subjectId) return '';

  const topicLabel = briefSingleLine(sanitizeHumanLabel(focused.label), 96);
  if (!topicLabel) return '';

  const allEntries = [];
  for (const sl of Array.isArray(focused.slices) ? focused.slices : []) {
    for (const entry of Array.isArray(sl.entries) ? sl.entries : []) {
      if (!entry || isProhibitedMemoryNode(entry)) continue;
      allEntries.push({ ...entry, _slice: sl.slice });
    }
  }
  const active = allEntries.filter((e) => !e.superseded);
  const confirmed = active.filter((e) => e.humanProtected === true || e.humanConfirmed === true);
  const conflicts = active.filter((e) => e.conflictKind === 'contradicts' || e.conflictKind === 'protected_conflict' || e.contradicts === true);
  const presentActive = active.filter((e) => e._slice === 'present');
  const pastAndOld = allEntries.filter((e) => e._slice === 'past' || (e._slice === 'present' && e.superseded));
  const futureActive = active.filter((e) => e._slice === 'future');
  const extras = Array.isArray(focused.extras) ? focused.extras.filter((x) => x && !x.superseded && !isProhibitedMemoryNode(x)) : [];

  const formatEntryLine = (e) => {
    const tags = [];
    if (e.humanProtected === true || e.humanConfirmed === true) tags.push(`**[${ONTOLOGY_AGENCY_TEXT.confirmedByMe}]**`);
    if (e.conflictKind === 'contradicts' || e.conflictKind === 'protected_conflict' || e.contradicts === true) tags.push(`**[${ONTOLOGY_AGENCY_TEXT.briefCopy.conflictBadge}]**`);
    else if (e.superseded) tags.push(`[${ONTOLOGY_AGENCY_TEXT.briefCopy.oldBadge}]`);
    const title = briefSingleLine(e.title, 180);
    const meta = briefSingleLine(e.asOfLine || e.provenance?.originLine || '', 120);
    const parts = Array.isArray(e.parts) && e.parts.length
      ? `: ${e.parts.map((p) => briefSingleLine(p.label, 40)).filter(Boolean).join(', ')}`
      : '';
    const prefix = tags.length ? `${tags.join(' ')} ` : '';
    const tail = meta && meta !== title ? ` (${meta})` : '';
    return `- ${prefix}${title}${parts}${tail}`;
  };

  const lines = [`# ${topicLabel}`, '', M.summaryLine(active.length, confirmed.length, conflicts.length)];
  if (presentActive.length) {
    lines.push('', `## ${M.currentHeading}`);
    for (const e of presentActive) lines.push(formatEntryLine(e));
  }
  if (pastAndOld.length) {
    lines.push('', `## ${M.pastHeading}`);
    for (const e of pastAndOld) lines.push(formatEntryLine(e));
  }
  if (futureActive.length) {
    lines.push('', `## ${M.futureHeading}`);
    for (const e of futureActive) lines.push(formatEntryLine(e));
  }
  if (extras.length) {
    lines.push('', `## ${M.extrasHeading}`);
    for (const x of extras) {
      const title = briefSingleLine(x.title, 180);
      if (title) lines.push(`- ${title}`);
    }
  }
  if (!presentActive.length && !pastAndOld.length && !futureActive.length && !extras.length) {
    lines.push('', M.emptyLine);
  }
  return lines.join('\n');
}

/**
 * formatSingleMemoryCopyText(item, topicLabel) -> clean single-fact clipboard copy string.
 * Strips raw internal IDs/UUIDs/chg- markers while preserving the topic context and origin line.
 */
export function formatSingleMemoryCopyText(item, topicLabel = '') {
  if (!item || typeof item !== 'object' || isProhibitedMemoryNode(item)) return '';
  const safeTopic = briefSingleLine(topicLabel, 120);
  const safeTitle = briefSingleLine(item.title || item.label || '', 240);
  if (!safeTitle) return '';
  const head = safeTopic && !safeTitle.startsWith(safeTopic) ? `[${safeTopic}] ${safeTitle}` : safeTitle;
  const lines = [head];
  const body = briefSingleLine(item.bodyText || '', 320);
  if (body && body !== safeTitle) lines.push(body);
  const origin = briefSingleLine(item.asOfLine || item.provenance?.asOfLine || item.provenance?.originLine || '', 120);
  if (origin && origin !== safeTitle) lines.push(`(${origin})`);
  return lines.join('\n');
}

/**
 * formatAllMemoriesMarkdown(graphOrModel, options) -> clean full-store Markdown export string.
 * Strictly P4/P15 prohibited-filtered with zero raw UUIDs or internal change IDs.
 */
export function formatAllMemoriesMarkdown(graphOrModel, options = {}) {
  if (!graphOrModel || typeof graphOrModel !== 'object') return '';
  const M = ONTOLOGY_AGENCY_TEXT.markdownCopy;
  const rawGraph = options.graph || (Array.isArray(graphOrModel.nodes) ? graphOrModel : null);
  if (!rawGraph) return '';
  const safeGraph = filterProhibitedGraph(rawGraph);
  const factSplitOn = options.factSplit === undefined ? safeGraph?.factSplit === true : options.factSplit === true;
  const resolveRoomName = typeof options.resolveRoomName === 'function' ? options.resolveRoomName : null;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const world = buildOntologyWorldModel(safeGraph, {
    roomId: 'all',
    subjectId: null,
    resolveRoomName,
    ...(options.factSplit !== undefined ? { factSplit: factSplitOn } : {}),
    _alreadyFiltered: true,
  });
  const rawNodesById = new Map((Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).map((n) => [n?.id, n]));
  const rawLogsByNode = new Map();
  for (const entry of Array.isArray(safeGraph?.membrainLog) ? safeGraph.membrainLog : []) {
    if (!entry || entry.revertedAt) continue;
    for (const item of [...(entry.added || []), ...(entry.changes || [])]) {
      if (item?.collection === 'nodes' && item.key) pushMapList(rawLogsByNode, item.key, entry);
    }
  }
  const provOpts = {
    resolveRoomName,
    nowMs,
    ...(safeGraph?.vpcSources && typeof safeGraph.vpcSources === 'object' ? { vpcSources: safeGraph.vpcSources } : {}),
  };
  const subjectKindRank = { snapshot: 0, world: 1, concept: 2 };
  const orderedSubjects = (Array.isArray(world.subjects) ? world.subjects : [])
    .map((s, idx) => ({
      s,
      idx,
      conflicts: Array.isArray(s.facts) ? s.facts.filter((f) => Array.isArray(f.contradicts) && f.contradicts.length > 0).length : 0,
      kindRank: own(subjectKindRank, s?.kind) ?? 2,
    }))
    .sort((a, b) => {
      const ca = a.conflicts > 0 ? 1 : 0;
      const cb = b.conflicts > 0 ? 1 : 0;
      if (cb !== ca) return cb - ca;
      if (b.conflicts !== a.conflicts) return b.conflicts - a.conflicts;
      if (a.kindRank !== b.kindRank) return a.kindRank - b.kindRank;
      return a.idx - b.idx;
    })
    .map((item) => item.s);

  let totalActive = 0;
  let totalConfirmed = 0;
  let totalConflicts = 0;
  const topicSections = [];

  for (const subj of orderedSubjects) {
    const topicLabel = briefSingleLine(sanitizeHumanLabel(subj.label), 96);
    if (!topicLabel) continue;
    const allEntries = [];
    for (const slice of TIME_COLUMNS) {
      const col = subj.timeColumns?.[slice];
      if (!col) continue;
      for (const f of orderFactsForHuman(col.facts || [])) {
        const rn = rawNodesById.get(f.id) || null;
        const rl = rawLogsByNode.get(f.id) || [];
        const confirmed = Boolean(f.humanDecision || isHumanProtectedFact(rn, rl));
        const hasConflict = Boolean(Array.isArray(f.contradicts) && f.contradicts.length);
        const prov = buildHumanProvenance(f.evidence, provOpts);
        allEntries.push({
          title: formatHumanFactTitle(f, { factSplit: factSplitOn }),
          superseded: Boolean(f.supersededBy || f.putAway),
          humanConfirmed: confirmed,
          contradicts: hasConflict,
          meta: prov.originLine || '',
          parts: [],
          _slice: slice,
        });
      }
      for (const sn of col.snapshots || []) {
        const cleanTitle = stripSliceTail(sn.label);
        const heading = cleanTitle && cleanTitle !== topicLabel && !looksLikeInternalKey(cleanTitle)
          ? cleanTitle
          : ONTOLOGY_HUMAN_MAP_TEXT.partsHeading;
        allEntries.push({
          title: heading,
          superseded: sn.status === 'superseded' || sn.status === 'cancelled',
          humanConfirmed: false,
          contradicts: false,
          meta: sn.plannedTime || sn.pastTime || '',
          parts: [...(sn.parts?.physical || []), ...(sn.parts?.virtual || [])],
          _slice: slice,
        });
      }
      for (const th of col.thoughts || []) {
        allEntries.push({
          title: sanitizeHumanLabel(th.statement || th.topic),
          superseded: Boolean(th.supersededBy),
          humanConfirmed: false,
          contradicts: false,
          meta: th.kindLabel || '',
          parts: [],
          _slice: slice,
        });
      }
    }
    const active = allEntries.filter((e) => !e.superseded);
    const confirmed = active.filter((e) => e.humanConfirmed);
    const conflicts = active.filter((e) => e.contradicts);
    totalActive += active.length;
    totalConfirmed += confirmed.length;
    totalConflicts += conflicts.length;

    const presentActive = active.filter((e) => e._slice === 'present');
    const pastAndOld = allEntries.filter((e) => e._slice === 'past' || (e._slice === 'present' && e.superseded));
    const futureActive = active.filter((e) => e._slice === 'future');
    const extras = [
      ...(subj.timeColumns?.possible?.thoughts || []).filter((th) => !th.supersededBy).map((th) => sanitizeHumanLabel(th.statement || th.topic)),
      ...(subj.sourceStatements || []).map((st) => sanitizeHumanLabel(st.statement)),
    ].filter(Boolean);

    const formatLine = (e) => {
      const tags = [];
      if (e.humanConfirmed) tags.push(`**[${ONTOLOGY_AGENCY_TEXT.confirmedByMe}]**`);
      if (e.contradicts) tags.push(`**[${ONTOLOGY_AGENCY_TEXT.briefCopy.conflictBadge}]**`);
      else if (e.superseded) tags.push(`[${ONTOLOGY_AGENCY_TEXT.briefCopy.oldBadge}]`);
      const title = briefSingleLine(e.title, 180);
      const meta = briefSingleLine(e.meta, 120);
      const parts = e.parts.length
        ? `: ${e.parts.map((p) => briefSingleLine(sanitizeHumanLabel(p.label), 40)).filter(Boolean).join(', ')}`
        : '';
      const prefix = tags.length ? `${tags.join(' ')} ` : '';
      const tail = meta && meta !== title ? ` (${meta})` : '';
      return `- ${prefix}${title}${parts}${tail}`;
    };

    const lines = [`## ${topicLabel}`, '', M.summaryLine(active.length, confirmed.length, conflicts.length)];
    if (presentActive.length) {
      lines.push('', `### ${M.currentHeading}`);
      for (const e of presentActive) lines.push(formatLine(e));
    }
    if (pastAndOld.length) {
      lines.push('', `### ${M.pastHeading}`);
      for (const e of pastAndOld) lines.push(formatLine(e));
    }
    if (futureActive.length) {
      lines.push('', `### ${M.futureHeading}`);
      for (const e of futureActive) lines.push(formatLine(e));
    }
    if (extras.length) {
      lines.push('', `### ${M.extrasHeading}`);
      for (const x of extras) lines.push(`- ${briefSingleLine(x, 180)}`);
    }
    if (!presentActive.length && !pastAndOld.length && !futureActive.length && !extras.length) {
      lines.push('', M.emptyLine);
    }
    topicSections.push(lines.join('\n'));
  }

  const header = [
    `# ${M.allTitle}`,
    '',
    M.allSummaryLine(orderedSubjects.length, totalActive, totalConfirmed, totalConflicts),
  ];
  if (!topicSections.length) {
    header.push('', M.allEmptyLine);
    return header.join('\n');
  }
  return [...header, '', ...topicSections.flatMap((sec, idx) => (idx === 0 ? [sec] : ['', sec]))].join('\n');
}

/**
 * buildOverviewVisualBrief(modelOrGraph, options) -> Visual Brief v2.5 payload summarizing ALL
 * remembered topics, conflict hotspots, topic distribution bar-chart, and recent change timeline.
 * 100% P4/P15 prohibited-filtered and zero raw UUIDs / changeIds.
 */
export function buildOverviewVisualBrief(modelOrGraph, options = {}) {
  if (!modelOrGraph || typeof modelOrGraph !== 'object') return null;
  const B = ONTOLOGY_AGENCY_TEXT.briefCopy;
  const O = ONTOLOGY_AGENCY_TEXT.overviewBriefCopy;

  const rawGraph = options.graph || (Array.isArray(modelOrGraph.nodes) ? modelOrGraph : null);
  const ovProhibited = rawGraph ? collectProhibitedRecords(rawGraph) : null;
  const safeGraph = rawGraph
    ? (ovProhibited.ids.size > 0 || ovProhibited.hasProhibited === true
      ? filterProhibitedGraph(rawGraph, ovProhibited.ids)
      : rawGraph)
    : null;
  const world = safeGraph
    ? buildOntologyWorldModel(safeGraph, {
      roomId: 'all',
      subjectId: null,
      resolveRoomName: options.resolveRoomName || null,
      ...(options.factSplit !== undefined ? { factSplit: options.factSplit === true } : {}),
      _alreadyFiltered: true,
    })
    : (Array.isArray(modelOrGraph.subjects) ? modelOrGraph : null);

  if (!world) return null;

  const rawNodesById = new Map((Array.isArray(safeGraph?.nodes) ? safeGraph.nodes : []).map((n) => [n?.id, n]));
  const rawLogsByNode = new Map();
  for (const entry of Array.isArray(safeGraph?.membrainLog) ? safeGraph.membrainLog : []) {
    if (!entry || entry.revertedAt) continue;
    for (const item of [...(entry.added || []), ...(entry.changes || [])]) {
      if (item?.collection === 'nodes' && item.key) {
        if (!rawLogsByNode.has(item.key)) rawLogsByNode.set(item.key, []);
        rawLogsByNode.get(item.key).push(entry);
      }
    }
  }

  const subjectSummaries = (Array.isArray(world.subjects) ? world.subjects : []).map((subj, idx) => {
    const label = briefSingleLine(sanitizeHumanLabel(subj.label), 60);
    const facts = Array.isArray(subj.facts) ? subj.facts : [];
    const activeFacts = facts.filter((f) => !f.supersededBy && !f.retracted && !f.putAway && !RETRACTED_STATUSES.has(str(f.status).toLowerCase()));
    const confirmedCount = activeFacts.filter((f) => {
      const rn = rawNodesById.get(f.id) || null;
      const rl = rawLogsByNode.get(f.id) || [];
      return Boolean(f.humanDecision || isHumanProtectedFact(rn, rl));
    }).length;
    const conflictCount = activeFacts.filter((f) => Array.isArray(f.contradicts) && f.contradicts.length > 0).length;
    const snapCount = Array.isArray(subj.snapshots) ? subj.snapshots.filter((s) => s.status !== 'superseded' && !RETRACTED_STATUSES.has(str(s.status).toLowerCase())).length : 0;
    const itemCount = activeFacts.length + snapCount;
    let lastUpdatedMs = 0;
    for (const l of Array.isArray(subj.evidence?.logEntries) ? subj.evidence.logEntries : []) {
      if (l?.reverted) continue;
      const t = Date.parse(l?.at);
      if (Number.isFinite(t) && t > lastUpdatedMs) lastUpdatedMs = t;
    }
    return {
      id: subj.id,
      label: label || ONTOLOGY_HUMAN_MAP_TEXT.unnamedTopic,
      activeFacts: activeFacts.length,
      activeFactItems: activeFacts,
      confirmedCount,
      conflictCount,
      itemCount,
      lastUpdatedMs,
      relatedSubjects: Array.isArray(subj.relatedSubjects) ? subj.relatedSubjects.slice() : [],
      idx,
    };
  }).sort((a, b) => {
    const ca = a.conflictCount > 0 ? 1 : 0;
    const cb = b.conflictCount > 0 ? 1 : 0;
    if (cb !== ca) return cb - ca;
    if (b.conflictCount !== a.conflictCount) return b.conflictCount - a.conflictCount;
    if (b.itemCount !== a.itemCount) return b.itemCount - a.itemCount;
    if (b.lastUpdatedMs !== a.lastUpdatedMs) return b.lastUpdatedMs - a.lastUpdatedMs;
    return a.idx - b.idx;
  });

  // Detect near-duplicate subject pairs across visible subjects for health metrics & flow visualization
  const dupBuckets = new Map();
  for (const s of subjectSummaries) {
    const rawNode = rawNodesById.get(s.id);
    if (rawNode && (rawNode.type === 'place' || rawNode.scope != null || isProhibitedMemoryNode(rawNode))) continue;
    const keys = new Set(
      [rawNode?.label, s.label, ...(Array.isArray(rawNode?.aliases) ? rawNode.aliases : [])]
        .map(normSubjectCompact)
        .filter((k) => k.length >= 2),
    );
    for (const key of keys) {
      let bucket = dupBuckets.get(key);
      if (!bucket) { bucket = []; dupBuckets.set(key, bucket); }
      if (!bucket.includes(s.id)) bucket.push(s.id);
    }
  }
  const nearDupPairs = [];
  const seenDupPairs = new Set();
  const nearDupSubjectIds = new Set();
  for (const ids of dupBuckets.values()) {
    if (ids.length < 2) continue;
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = ids[i];
        const b = ids[j];
        const sig = a < b ? `${a}\0${b}` : `${b}\0${a}`;
        if (seenDupPairs.has(sig)) continue;
        seenDupPairs.add(sig);
        nearDupPairs.push({ fromId: a, toId: b });
        nearDupSubjectIds.add(a);
        nearDupSubjectIds.add(b);
      }
    }
  }

  const totalSubjects = subjectSummaries.length;
  const totalActive = subjectSummaries.reduce((acc, s) => acc + s.activeFacts, 0);
  const totalConfirmed = subjectSummaries.reduce((acc, s) => acc + s.confirmedCount, 0);
  const totalConflicts = subjectSummaries.reduce((acc, s) => acc + s.conflictCount, 0);
  const hotspotSubjects = subjectSummaries.filter((s) => s.conflictCount > 0);

  const badges = [
    `${O.metricSubjects} ${totalSubjects}${O.unitSubject}`,
    B.badgeActive(totalActive),
    ...(totalConfirmed > 0 ? [B.badgeConfirmed(totalConfirmed)] : []),
    ...(totalConflicts > 0 ? [B.badgeConflict(totalConflicts)] : []),
    ...(nearDupPairs.length > 0 ? [B.badgeDuplicate(nearDupPairs.length)] : []),
  ].slice(0, 6);

  const leadParts = [
    `기억 지도에 총 ${totalSubjects}개 주제, 활성 기억 ${totalActive}건이 정리되어 있습니다.`,
    ...(totalConfirmed > 0 ? [`직접 확정한 기억 ${totalConfirmed}건이 보호되고 있습니다.`] : []),
    ...(hotspotSubjects.length > 0 ? [`충돌 확인이 필요한 주제 ${hotspotSubjects.length}개가 상단에 표시됩니다.`] : []),
    ...(nearDupPairs.length > 0 ? [`합치기를 검토할 비슷한 주제 쌍 ${nearDupPairs.length}건이 있습니다.`] : []),
  ];
  const lead = briefSingleLine(leadParts.join(' '), 460);

  const blocks = [
    {
      id: 'hero-overview',
      type: 'hero',
      eyebrow: O.eyebrow,
      headline: O.headline,
      lead,
      tone: totalConflicts > 0 ? 'warning' : 'primary',
      ...(badges.length ? { badges } : {}),
    },
    {
      id: 'metrics-overview',
      type: 'metrics',
      title: O.metricsTitle,
      items: [
        { label: O.metricSubjects, value: String(totalSubjects), unit: O.unitSubject, tone: 'info' },
        { label: O.metricActive, value: String(totalActive), unit: O.unitCount, tone: 'primary' },
        { label: O.metricConfirmed, value: String(totalConfirmed), unit: O.unitCount, tone: totalConfirmed > 0 ? 'success' : 'neutral' },
        { label: O.metricConflicts, value: String(totalConflicts), unit: O.unitCount, tone: totalConflicts > 0 ? 'warning' : 'neutral' },
        ...(nearDupPairs.length > 0 ? [{ label: O.metricDuplicates, value: String(nearDupPairs.length), unit: O.unitCount, tone: 'warning' }] : []),
      ],
    },
  ];

  const chartItems = subjectSummaries
    .filter((s) => s.itemCount > 0)
    .slice(0, 10)
    .map((s) => ({
      label: s.label,
      value: s.itemCount,
      valueText: `${s.itemCount}${O.unitCount}`,
      tone: s.conflictCount > 0 ? 'warning' : (s.confirmedCount > 0 ? 'success' : 'primary'),
      ...(s.conflictCount > 0 ? { caption: `충돌 ${s.conflictCount}건` } : {}),
    }));
  if (chartItems.length > 0) {
    blocks.push({
      id: 'chart-topics',
      type: 'bar-chart',
      title: O.chartTitle,
      subtitle: O.chartSubtitle,
      unit: O.unitCount,
      items: chartItems,
    });
  }

  if (hotspotSubjects.length > 0) {
    blocks.push({
      id: 'callout-hotspots',
      type: 'callout',
      tone: 'warning',
      title: O.hotspotTitle,
      body: O.hotspotBody,
      bullets: hotspotSubjects.slice(0, 6).map((s) => briefSingleLine(`${s.label} · 충돌 ${s.conflictCount}건`, 160)),
    });
  } else if (totalSubjects > 0) {
    blocks.push({
      id: 'callout-health',
      type: 'callout',
      tone: 'success',
      title: O.healthyTitle,
      body: O.healthyBody,
      bullets: subjectSummaries.slice(0, 4).map((s) => briefSingleLine(`${s.label} · ${B.badgeActive(s.activeFacts)}`, 160)),
    });
  }

  const summaryById = new Map(subjectSummaries.map((s) => [s.id, s]));
  if (nearDupPairs.length > 0) {
    blocks.push({
      id: 'callout-duplicates',
      type: 'callout',
      tone: 'tip',
      title: O.duplicateTitle,
      body: O.duplicateBody,
      bullets: nearDupPairs.slice(0, 6).map((pair) => {
        const a = summaryById.get(pair.fromId)?.label || '';
        const b = summaryById.get(pair.toId)?.label || '';
        return briefSingleLine(a && b ? `${a} · ${b}` : (a || b), 160);
      }).filter(Boolean),
    });
  }

  // Interactive topic relationship flow diagram when >= 2 subjects or cross-subject relations exist
  const rawOverviewEdges = [];
  const seenOverviewPairs = new Set();
  for (const s of subjectSummaries) {
    for (const rel of s.relatedSubjects || []) {
      if (!rel?.id || rel.id === s.id || !summaryById.has(rel.id)) continue;
      const pairKey = s.id < rel.id ? `${s.id}\0${rel.id}` : `${rel.id}\0${s.id}`;
      if (seenOverviewPairs.has(pairKey)) continue;
      seenOverviewPairs.add(pairKey);
      rawOverviewEdges.push({ fromId: s.id, toId: rel.id, count: Number(rel.relationCount) || 1, kind: 'relation' });
    }
  }
  const overviewEntityRef = (s) => ({
    label: briefSingleLine(s.label, 100),
    cardType: 'ontology',
    titleMatch: briefSingleLine(s.label, 100),
    emphasis: 'spotlight',
    level: 'entity',
    parentRef: O.headline,
    zoomHint: 0.72,
  });
  if (rawOverviewEdges.length > 0) {
    const connectedIds = [];
    const seenConn = new Set();
    for (const e of rawOverviewEdges) {
      for (const sid of [e.fromId, e.toId]) {
        if (!seenConn.has(sid) && connectedIds.length < 10) {
          seenConn.add(sid);
          connectedIds.push(sid);
        }
      }
    }
    const flowIdBySubject = new Map(connectedIds.map((sid, idx) => [sid, `sub-${idx + 1}`]));
    const flowNodes = connectedIds.map((sid) => {
      const s = summaryById.get(sid);
      return {
        id: flowIdBySubject.get(sid),
        label: briefSingleLine(s.label, 56),
        kind: s.conflictCount > 0 ? 'decision' : (s.confirmedCount > 0 ? 'store' : 'process'),
        tone: s.conflictCount > 0 ? 'warning' : (s.confirmedCount > 0 ? 'success' : 'primary'),
        ...(s.conflictCount > 0
          ? { badge: B.badgeConflict(s.conflictCount) }
          : (s.confirmedCount > 0 ? { badge: B.badgeConfirmed(s.confirmedCount) } : {})),
        cardRef: overviewEntityRef(s),
      };
    });
    const flowEdges = rawOverviewEdges
      .filter((e) => flowIdBySubject.has(e.fromId) && flowIdBySubject.has(e.toId))
      .slice(0, 16)
      .map((e) => ({
        from: flowIdBySubject.get(e.fromId),
        to: flowIdBySubject.get(e.toId),
        style: 'solid',
        tone: 'primary',
        ...(e.count > 1 ? { label: briefSingleLine(ONTOLOGY_AGENCY_TEXT.relatedEdgeLabel(e.count), 44) } : {}),
      }));
    if (flowNodes.length >= 2 && flowEdges.length >= 1) {
      blocks.push({
        id: 'flow-relations',
        type: 'flow',
        title: ONTOLOGY_AGENCY_TEXT.relatedFlowTitle,
        direction: 'horizontal',
        nodes: flowNodes,
        edges: flowEdges,
      });
    }
  } else if (subjectSummaries.length >= 2) {
    const topSubjects = subjectSummaries.slice(0, 6);
    const flowIdBySubject = new Map(topSubjects.map((s, idx) => [s.id, `sub-${idx + 1}`]));
    const flowNodes = [
      {
        id: 'hub-map',
        label: briefSingleLine(B.sourceLabel, 56),
        kind: 'start',
        tone: totalConflicts > 0 || nearDupPairs.length > 0 ? 'warning' : 'primary',
        badge: `${totalSubjects}${O.unitSubject}`,
        cardRef: { label: B.sourceLabel, cardType: 'ontology', titleMatch: '기억 지도', emphasis: 'spotlight', level: 'desk', zoomHint: 0.45 },
      },
      ...topSubjects.map((s) => ({
        id: flowIdBySubject.get(s.id),
        label: briefSingleLine(s.label, 56),
        kind: s.conflictCount > 0 ? 'decision' : (s.confirmedCount > 0 ? 'store' : 'process'),
        tone: s.conflictCount > 0 || nearDupSubjectIds.has(s.id) ? 'warning' : (s.confirmedCount > 0 ? 'success' : 'primary'),
        ...(s.conflictCount > 0
          ? { badge: B.badgeConflict(s.conflictCount) }
          : (s.confirmedCount > 0 ? { badge: B.badgeConfirmed(s.confirmedCount) } : { badge: B.badgeActive(s.activeFacts) })),
        cardRef: overviewEntityRef(s),
      })),
    ];
    const flowEdges = [
      ...topSubjects.map((s) => ({
        from: 'hub-map',
        to: flowIdBySubject.get(s.id),
        style: 'solid',
        tone: s.conflictCount > 0 ? 'warning' : 'primary',
      })),
      ...nearDupPairs
        .filter((p) => flowIdBySubject.has(p.fromId) && flowIdBySubject.has(p.toId))
        .slice(0, 4)
        .map((p) => ({
          from: flowIdBySubject.get(p.fromId),
          to: flowIdBySubject.get(p.toId),
          style: 'dashed',
          tone: 'warning',
          label: O.duplicateEdgeLabel,
        })),
    ];
    blocks.push({
      id: 'flow-relations',
      type: 'flow',
      title: ONTOLOGY_AGENCY_TEXT.relatedFlowTitle,
      direction: 'horizontal',
      nodes: flowNodes,
      edges: flowEdges,
    });
  }

  if (subjectSummaries.length > 0) {
    blocks.push({
      id: 'checklist-topics',
      type: 'checklist',
      variant: 'checklist',
      title: O.topicsChecklistTitle,
      items: subjectSummaries.slice(0, 12).map((s, idx) => ({
        id: `topic-${idx + 1}`,
        label: s.label,
        status: s.conflictCount > 0 ? 'warn' : (s.confirmedCount > 0 ? 'done' : 'in-progress'),
        ...(s.confirmedCount > 0 ? { owner: B.badgeConfirmed(s.confirmedCount) } : {}),
        detail: briefSingleLine([
          B.badgeActive(s.activeFacts),
          ...(s.conflictCount > 0 ? [B.badgeConflict(s.conflictCount)] : []),
        ].join(' · '), 200),
      })),
    });
  } else {
    blocks.push({
      id: 'callout-empty',
      type: 'callout',
      tone: 'info',
      title: O.headline,
      body: O.emptyBody,
    });
  }

  // Recent changes timeline (human-readable, zero UUIDs/chg-)
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const recentLogs = (Array.isArray(world.logs) ? world.logs : [])
    .filter((l) => l && !l.reverted && !NON_MUTATING_AUDIT_KINDS.has(l.kind))
    .slice(0, 10);
  if (recentLogs.length > 0) {
    const tlItems = recentLogs.map((l, idx) => {
      const cleanSummary = briefSingleLine(sanitizeHumanLabel(l.reason || l.about || l.messageSnippet || l.kindLabel, l.kindLabel), 110);
      const when = formatHumanTime(l.at, nowMs);
      const detail = briefSingleLine([l.kindLabel, l.roomName && !looksLikeInternalKey(l.roomName) ? l.roomName : ''].filter(Boolean).join(' · '), 200);
      return {
        id: `recent-${idx + 1}`,
        title: cleanSummary || l.kindLabel,
        status: l.kind === 'conflict_resolve' ? 'done' : 'active',
        ...(when ? { time: briefSingleLine(when, 36) } : {}),
        badge: briefSingleLine(l.kindLabel, 30),
        ...(detail && detail !== cleanSummary ? { detail } : {}),
      };
    });
    if (tlItems.length) {
      blocks.push({
        id: 'timeline-recent',
        type: 'timeline',
        title: O.recentTimelineTitle,
        items: tlItems,
      });
    }
  }

  const overviewDeskTarget = {
    label: B.sourceLabel,
    cardType: 'ontology',
    titleMatch: '기억 지도',
    emphasis: 'spotlight',
    level: 'desk',
    zoomHint: 0.45,
  };
  const topEntitySpotlights = subjectSummaries.slice(0, 4).map((s) => ({
    label: briefSingleLine(s.label, 100),
    cardType: 'ontology',
    titleMatch: briefSingleLine(s.label, 100),
    emphasis: 'spotlight',
    level: 'entity',
    parentRef: O.headline,
    zoomHint: 0.72,
    note: briefSingleLine(
      s.conflictCount > 0
        ? `${B.badgeActive(s.activeFacts)} · ${B.badgeConflict(s.conflictCount)}`
        : B.badgeActive(s.activeFacts),
      180,
    ),
  }));
  const overviewResourceHints = extractBriefLinkedResourceHints(
    subjectSummaries.slice(0, 6).flatMap((s) => s.activeFactItems || []),
    { parentRef: O.headline, maxHints: 2 },
  );
  const overviewSpotlightTargets = [
    overviewDeskTarget,
    ...topEntitySpotlights.slice(0, 3),
    ...overviewResourceHints,
  ].slice(0, 6);

  if (options.includeSpotlight !== false) {
    blocks.push({
      id: 'spotlight-ontology',
      type: 'spotlight',
      title: B.spotlightTitle,
      targets: overviewSpotlightTargets,
    });
  }

  if (totalSubjects > 0) {
    blocks.push({
      id: 'actions-overview',
      type: 'actions',
      title: B.actionsTitle,
      items: [
        {
          id: 'act-ask-overview',
          type: 'ask-chat',
          label: B.askOverviewLabel,
          tone: 'primary',
          prompt: B.askOverviewPrompt,
        },
        {
          id: 'act-open-overview',
          type: 'spotlight-card',
          label: B.openOntologyLabel,
          tone: 'neutral',
          target: overviewDeskTarget,
        },
      ],
    });
  }

  const blockIds = new Set(blocks.map((b) => b.id));
  const steps = [
    {
      id: 'step-overview',
      title: O.stepOverview,
      caption: briefSingleLine(lead, 240),
      callout: briefSingleLine(`${O.metricSubjects} ${totalSubjects}${O.unitSubject} · ${B.badgeActive(totalActive)}`, 200),
      level: 'desk',
      zoomHint: 0.45,
      blockIds: ['hero-overview', 'metrics-overview'].filter((id) => blockIds.has(id)),
      spotlight: [overviewDeskTarget],
    },
  ];
  const midBlocks = ['chart-topics', 'flow-relations', 'callout-hotspots', 'callout-health', 'callout-duplicates', 'checklist-topics', 'callout-empty'].filter((id) => blockIds.has(id));
  if (midBlocks.length) {
    steps.push({
      id: 'step-topics',
      title: O.stepTopics,
      caption: briefSingleLine(hotspotSubjects.length > 0 ? O.hotspotBody : O.chartSubtitle, 240),
      callout: briefSingleLine(hotspotSubjects.length > 0 ? O.hotspotTitle : O.healthyTitle, 200),
      level: 'entity',
      parentRef: O.headline,
      zoomHint: 0.72,
      blockIds: midBlocks,
      ...(topEntitySpotlights.length ? { spotlight: topEntitySpotlights } : {}),
    });
  }
  const tailBlocks = ['timeline-recent', 'spotlight-ontology', 'actions-overview'].filter((id) => blockIds.has(id));
  if (tailBlocks.length) {
    const leadTopic = subjectSummaries[0]?.label || '';
    steps.push({
      id: 'step-recent',
      title: O.stepRecent,
      caption: briefSingleLine(O.recentTimelineTitle, 240),
      callout: briefSingleLine(O.recentTimelineTitle, 200),
      level: leadTopic ? 'entity' : 'card',
      parentRef: O.headline,
      zoomHint: leadTopic ? 0.72 : 1.0,
      blockIds: tailBlocks,
    });
  }

  const tags = [
    B.tagMain,
    ...(totalConfirmed > 0 ? [B.tagConfirmed] : []),
    ...(totalConflicts > 0 ? [B.tagConflict] : []),
    ...(nearDupPairs.length > 0 ? [B.tagDuplicate] : []),
  ].slice(0, 6);

  return {
    version: 2,
    title: O.title,
    subtitle: briefSingleLine(badges.join(' · '), 260),
    summary: lead,
    source: { agent: 'egdesk', label: B.sourceLabel },
    layout: 'story',
    accent: totalConflicts > 0 ? 'warning' : 'primary',
    displayMode: 'side-dock',
    tags,
    blocks,
    steps,
  };
}

// ---- Phase O7: Unified "기기·사용량" Pure View-Model & Visual Brief ----

function isEphemeralResourceNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.ephemeralResourceProjection === true) return true;
  if (node.type === 'resource') return true;
  const id = str(node.id);
  return /^(?:resource[:-]|fact:resource[:-])/i.test(id);
}

function isMachineResourceNode(node) {
  if (!node || typeof node !== 'object' || node.type === 'fact') return false;
  const id = str(node.id);
  if (/^resource(?::local-machine|-machine)/i.test(id)) return true;
  if (node.type === 'resource' && (node.resourceKind === 'transient_local' || node.layer === 'physical' || (node.metrics && typeof node.metrics === 'object'))) return true;
  return false;
}

function isQuotaResourceNode(node) {
  if (!node || typeof node !== 'object' || node.type === 'fact') return false;
  const id = str(node.id);
  if (/^resource(?::quota:|-quota)/i.test(id)) return true;
  return node.type === 'resource' && !isMachineResourceNode(node);
}

function formatMachineMetricsSummary(node, A) {
  const m = node?.metrics && typeof node.metrics === 'object' ? node.metrics : (node || {});
  const parts = [];
  const cpuRaw = m.cpuPct ?? m.cpuPercent ?? m.cpu;
  if (cpuRaw != null && Number.isFinite(Number(cpuRaw))) {
    parts.push(A.resourceTimelineMetricsCpu(Math.round(Number(cpuRaw))));
  }
  const ramPctRaw = m.ramPct ?? m.memoryPct ?? m.memPct;
  const memRatioRaw = m.memUsedRatio ?? m.memoryUsedRatio;
  if (ramPctRaw != null && Number.isFinite(Number(ramPctRaw))) {
    parts.push(A.resourceTimelineMetricsRam(Math.round(Number(ramPctRaw))));
  } else if (memRatioRaw != null && Number.isFinite(Number(memRatioRaw))) {
    const num = Number(memRatioRaw);
    const pct = num <= 1 ? Math.round(num * 100) : Math.round(num);
    parts.push(A.resourceTimelineMetricsRam(pct));
  }
  const diskRaw = m.diskFreeGb ?? m.diskFreeGB ?? m.diskGb;
  if (diskRaw != null && Number.isFinite(Number(diskRaw))) {
    parts.push(A.resourceTimelineMetricsDisk(Math.round(Number(diskRaw))));
  }
  const batteryRaw = m.batteryPct ?? m.batteryPercent;
  if (batteryRaw != null && Number.isFinite(Number(batteryRaw))) {
    parts.push(A.resourceTimelineMetricsBattery(Math.round(Number(batteryRaw))));
  }
  return parts.join(' · ');
}

function formatResourceCountdown(resetsAt, nowMs, A) {
  const ms = typeof resetsAt === 'number'
    ? resetsAt
    : (typeof resetsAt === 'string' && resetsAt.trim() ? Date.parse(resetsAt) : NaN);
  if (!Number.isFinite(ms)) return '';
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = ms - now;
  if (diffMs <= 60000) return A.resourceTimelineResetImminent;
  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) return A.resourceTimelineResetMinutes(totalMin);
  const totalHours = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (totalHours < 24) {
    return remMin > 0
      ? A.resourceTimelineResetHoursMinutes(totalHours, remMin)
      : A.resourceTimelineResetHours(totalHours);
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0
    ? A.resourceTimelineResetDaysHours(days, remHours)
    : A.resourceTimelineResetDays(days);
}

function extractRemainingPct(node) {
  const cap = node?.capacity && typeof node.capacity === 'object' ? node.capacity : {};
  const remPctRaw = cap.remainingPct ?? node?.remainingPct;
  if (remPctRaw != null && Number.isFinite(Number(remPctRaw))) {
    return Math.max(0, Math.min(100, Math.round(Number(remPctRaw))));
  }
  const remRatioRaw = cap.remainingRatio ?? node?.remainingRatio;
  if (remRatioRaw != null && Number.isFinite(Number(remRatioRaw))) {
    const v = Number(remRatioRaw);
    return Math.max(0, Math.min(100, Math.round(v <= 1 ? v * 100 : v)));
  }
  const usedRatioRaw = cap.usedRatio ?? node?.usedRatio;
  if (usedRatioRaw != null && Number.isFinite(Number(usedRatioRaw))) {
    const v = Number(usedRatioRaw);
    const pct = v <= 1 ? (1 - v) * 100 : (100 - v);
    return Math.max(0, Math.min(100, Math.round(pct)));
  }
  return null;
}

function dedupeMachineDetailText(metricsLine, textDesc) {
  const desc = str(textDesc);
  if (!desc) return '';
  if (!metricsLine) return desc;
  const metricSet = new Set(
    metricsLine
      .split(/\s*[·|]\s*/)
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean),
  );
  const hasCpu = /\bcpu\b/i.test(metricsLine);
  const hasRam = /\bram\b/i.test(metricsLine);
  const hasDisk = /디스크/.test(metricsLine);
  const hasBattery = /배터리/.test(metricsLine);
  const kept = [];
  const seen = new Set();
  for (const rawPart of desc.split(/\s*[·|]\s*/)) {
    const part = rawPart.trim();
    if (!part) continue;
    const norm = part.toLowerCase();
    if (metricSet.has(norm) || seen.has(norm)) continue;
    if (hasDisk && /(?:저장\s*공간\s*여유|디스크\s*여유)/.test(part)) continue;
    if (hasBattery && /배터리\s*\d+%/.test(part)) continue;
    if (hasCpu && /\bcpu\s*\d+%/i.test(part)) continue;
    if (hasRam && /\bram\s*\d+%/i.test(part)) continue;
    seen.add(norm);
    kept.push(part);
  }
  return kept.join(' · ');
}

function dedupeQuotaDetailText(summaryText, fallbackText, { label = '', badge = '', staleHint = '', omitSavedBalance = false } = {}) {
  const desc = str(fallbackText);
  if (!desc) return '';
  const combinedHead = [label, summaryText, badge].filter(Boolean).join(' · ');
  const headParts = new Set(
    combinedHead
      .split(/\s*[·|]\s*/)
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean),
  );
  const hasRemaining = /남은\s*사용량|\d+%\s*남음/.test(combinedHead);
  const hasReset = /초기화/.test(combinedHead);
  const kept = [];
  const seen = new Set();
  for (const rawPart of desc.split(/\s*[·|]\s*/)) {
    const part = rawPart.trim();
    if (!part) continue;
    const norm = part.toLowerCase();
    if (headParts.has(norm) || seen.has(norm)) continue;
    // Never restore an old generated balance through the fallback detail.
    if ((staleHint || omitSavedBalance) && /^남은 사용량 \d+%(?: \(사용 \d+%\))?$/.test(part)) continue;
    if (staleHint) {
      if (part === staleHint) continue;
    } else {
      if (hasRemaining && /(?:남은\s*사용량|\d+%\s*남음)/.test(part)) continue;
      if (hasReset && /(?:주기\s*초기화\s*(?:대상|예정)|초기화\s*예정|갱신\s*예정)/.test(part)) continue;
    }
    seen.add(norm);
    kept.push(part);
  }
  return kept.join(' · ');
}

// A paid credit can have a billing reference date, not an expiry. Use the
// bridge's explicit classification only; legacy schedules still count down.
function isPaidCreditResource(node) {
  return node?.isPaidCredit === true || node?.resourceKind === 'non_perishable_paid';
}

function quotaReferenceStamp(resetsAtMs) {
  if (!isValidOntologyDateMs(resetsAtMs)) return '';
  try {
    return new Date(resetsAtMs).toISOString().slice(0, 16).replaceAll('-', '.').replace('T', ' ');
  } catch {
    return '';
  }
}

function paidCreditReference(node, resetFact, resetsAtMs) {
  if (!isPaidCreditResource(node) && !isPaidCreditResource(resetFact)) return null;
  const stamp = quotaReferenceStamp(resetsAtMs);
  return { badge: '만료 없음', summary: stamp ? `사용량 기준일 ${stamp}` : '만료 없음' };
}

function indexResourceFacts(nodes) {
  const resets = new Map(), states = new Map(), capacities = new Map();
  for (const fact of Array.isArray(nodes) ? nodes : []) {
    if (!fact || typeof fact !== 'object' || fact.type !== 'fact') continue;
    const sid = str(fact.subjectId) || str(fact.about);
    if (!sid) continue;
    if (fact.predicate === 'resets_at' || fact.timeSlice === 'future') resets.set(sid, fact);
    else if (fact.predicate === 'has_physical_state') states.set(sid, fact);
    else if (fact.predicate === 'has_quota_capacity' && fact.ephemeralResourceProjection === true
      && fact.id === 'fact:' + sid + ':capacity' && !isProhibitedMemoryNode(fact)) capacities.set(sid, fact);
  }
  return { resets, states, capacities };
}

// The bridge projects the explicit remaining percentage as capacity text, not
// as a number on a paid reset. Never infer a balance from usage or free text.
function projectedRemainingPct(capacity, reset) {
  if (capacity.timeSlice !== 'present' || capacity.subjectId !== reset.subjectId
    || capacity.isPaidCredit !== reset.isPaidCredit || capacity.resourceKind !== reset.resourceKind
    || capacity.perishable !== reset.perishable || typeof capacity.value !== 'string') return null;
  const match = /^남은 사용량 (100|[1-9]?\d)% \(사용 (?:100|[1-9]?\d)%\) · (만료 없음|주기 초기화 대상)$/.exec(capacity.value);
  const hint = isPaidCreditResource(reset) ? '만료 없음' : '주기 초기화 대상';
  return match && match[2] === hint ? Number(match[1]) : null;
}

function resetRemainingPct(node, reset, savedAt, resetsAtMs) {
  // A subscription reset can explicitly carry a balance; a paid reset cannot.
  if (!isPaidCreditResource(reset) && typeof reset.value === 'string') {
    const match = /^(\d{4}\.\d{2}\.\d{2} \d{2}:\d{2}) 주기 초기화 예정 · 남은 사용량 (100|[1-9]?\d)%$/.exec(reset.value);
    if (match && match[1] === quotaReferenceStamp(resetsAtMs)) return Number(match[2]);
  }
  if (Date.parse(savedAt) !== resetsAtMs) return null;
  const pct = node.capacity?.remainingPct ?? node.remainingPct;
  if (pct != null) return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? Math.round(pct) : null;
  const ratio = node.capacity?.remainingRatio ?? node.remainingRatio;
  return Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? Math.round(ratio * 100) : null;
}

// Date.parse alone fills in missing fields and rolls invalid days forward.
function hasProjectedResetTime(at) {
  const match = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(at);
  if (!match || !Number.isFinite(Date.parse(at))) return false;
  return new Date(match[1] + 'T00:00:00Z').toISOString().slice(0, 10) === match[1];
}

// The bridge preserves a saved quota with the same ID. Resolve its date,
// classification and capacity once so both views sort by the displayed date.
function quotaDisplayContext(node, resetFact, capacityFact) {
  const timelineReset = Array.isArray(node.timeline)
    ? node.timeline.find(ev => ev && (ev.kind === 'quota_reset' || ev.timeSlice === 'future') && ev.at)
    : null;
  const savedAt = str(node.resetsAt) || str(node.capacity?.resetsAt) || str(timelineReset?.at);
  const factAt = str(resetFact?.at);
  const liveReset = resetFact?.predicate === 'resets_at' && resetFact.ephemeralResourceProjection === true
    && node.ephemeralResourceProjection !== true;
  const liveSubscription = liveReset && resetFact.resourceKind === 'perishable_resetting'
    && resetFact.perishable === true && resetFact.isPaidCredit === false;
  const livePaid = liveReset && isPaidCreditResource(resetFact);
  // A partial projection can still establish the classification. Its missing
  // date is not permission to reuse an older schedule or infer its balance.
  const useCurrent = liveSubscription || livePaid;
  const unknownDate = useCurrent && !hasProjectedResetTime(factAt);
  const resetsAt = unknownDate ? '' : useCurrent ? factAt
    : savedAt || factAt || (node.timeSlice === 'future' ? str(node.at) : '');
  const resetsAtMs = resetsAt ? Date.parse(resetsAt) : NaN;
  const isFutureReset = Boolean(resetsAt || node.timeSlice === 'future' || resetFact);
  const reference = isFutureReset && !liveSubscription ? paidCreditReference(node, resetFact, resetsAtMs) : null;
  const staleHint = liveSubscription && isPaidCreditResource(node) ? '만료 없음'
    : livePaid && !isPaidCreditResource(node) ? '주기 초기화 대상' : '';
  const remainingPct = !useCurrent ? extractRemainingPct(node)
    : capacityFact ? projectedRemainingPct(capacityFact, resetFact)
      : unknownDate ? null : resetRemainingPct(node, resetFact, savedAt, resetsAtMs);
  const omitSavedBalance = useCurrent && remainingPct === null;
  const dateText = unknownDate ? ONTOLOGY_MAP_V2_TEXT.timeSlices.unknown : reference?.summary;
  const fallbackText = sanitizeHumanLabel(node.summary || node.value || (!unknownDate && resetFact?.value) || '', '');
  const perishable = !reference && Boolean(liveSubscription || node.perishable || resetsAt);
  return { reference, staleHint, isFutureReset, resetsAt, resetsAtMs, remainingPct, omitSavedBalance,
    dateText, fallbackText, perishable };
}

/**
 * buildResourceTimelineModel(graph, options)
 * Pure 3-band chronological stream combining live ephemeral machine/quota resource nodes
 * with active confirmed facts, future goals/schedules, and recent recorded memories.
 * Strictly P4/P15 prohibition-filtered, deterministic, and zero-DOM.
 */
export function buildResourceTimelineModel(graph, {
  resourceGraph = null,
  nowMs = Date.now(),
  resolveRoomName = null,
  offline = false,
} = {}) {
  const A = ONTOLOGY_AGENCY_TEXT;
  const H = ONTOLOGY_HUMAN_MAP_TEXT;
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  const prohibited = collectProhibitedRecords(graph);
  const safeGraph = (prohibited.ids.size > 0 || prohibited.hasProhibited === true)
    ? filterProhibitedGraph(graph, prohibited.ids)
    : (graph && typeof graph === 'object' ? graph : { nodes: [], edges: [], snapshots: [], occurrences: [], membrainLog: [] });

  let safeResourceGraph = null;
  if (resourceGraph && typeof resourceGraph === 'object') {
    const resProh = collectProhibitedRecords(resourceGraph);
    safeResourceGraph = (resProh.ids.size > 0 || resProh.hasProhibited === true)
      ? filterProhibitedGraph(resourceGraph, resProh.ids)
      : resourceGraph;
  }

  const graphNodes = Array.isArray(safeGraph?.nodes) ? safeGraph.nodes.filter((n) => n && typeof n === 'object') : [];
  const resGraphNodes = Array.isArray(safeResourceGraph?.nodes) ? safeResourceGraph.nodes.filter((n) => n && typeof n === 'object') : [];
  const resourceSourceNodes = resGraphNodes.some(isEphemeralResourceNode)
    ? resGraphNodes.filter(isEphemeralResourceNode)
    : graphNodes.filter(isEphemeralResourceNode);

  const { resets: resetFactBySubject, states: stateFactBySubject, capacities } = indexResourceFacts(resourceSourceNodes);

  const machineItems = [];
  const presentResourceItems = [];
  const quotaResetItems = [];
  const seenResourceIds = new Set();

  for (const rn of resourceSourceNodes) {
    if (rn.type === 'fact' || isProhibitedMemoryNode(rn)) continue;
    const id = str(rn.id);
    if (!id || seenResourceIds.has(id)) continue;
    seenResourceIds.add(id);

    if (isMachineResourceNode(rn)) {
      const label = sanitizeHumanLabel(rn.label, A.resourceTimelineMachineDefaultLabel);
      const metricsLine = formatMachineMetricsSummary(rn, A);
      const stateFact = stateFactBySubject.get(id);
      const textDesc = sanitizeHumanLabel(rn.summary || rn.body || rn.value || stateFact?.value || stateFact?.summary || '', '');
      const summary = metricsLine || textDesc || label;
      const detail = metricsLine ? dedupeMachineDetailText(metricsLine, textDesc) : '';
      const whenLabel = formatHumanTime(rn.observedAt || rn.at || stateFact?.at, now);
      machineItems.push({
        id,
        kind: 'machine',
        title: label,
        summary,
        ...(detail ? { detail } : {}),
        whenLabel,
        timeSlice: 'present',
        ephemeral: true,
      });
      continue;
    }

    if (isQuotaResourceNode(rn)) {
      const label = sanitizeHumanLabel(rn.label, A.resourceTimelineQuotaDefaultLabel);
      const resetFact = resetFactBySubject.get(id);
      const { reference, staleHint, isFutureReset, resetsAt, resetsAtMs, remainingPct, omitSavedBalance,
        dateText, fallbackText, perishable } = quotaDisplayContext(rn, resetFact, capacities.get(id));
      const remainingText = remainingPct != null ? A.resourceTimelineRemainingPct(remainingPct) : '';
      const countdownText = resetsAt && !reference ? formatResourceCountdown(resetsAt, now, A) : '';

      if (isFutureReset) {
        const badge = reference?.badge ?? A.resourceTimelinePerishableBadge;
        const parts = [countdownText, remainingText, dateText].filter(Boolean);
        const summary = parts.length ? parts.join(' · ') : (fallbackText || label);
        const detail = parts.length
          ? dedupeQuotaDetailText(summary, fallbackText, { label, badge, staleHint, omitSavedBalance })
          : '';
        quotaResetItems.push({
          id,
          kind: reference ? 'resource' : 'quota_reset',
          title: label,
          summary,
          ...(detail ? { detail } : {}),
          countdownText,
          remainingPct,
          resetsAt: resetsAt || null,
          resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : Number.MAX_SAFE_INTEGER,
          perishable,
          badge: reference?.badge ?? '',
          timeSlice: 'future',
          ephemeral: true,
        });
      } else {
        const summary = remainingText || fallbackText || label;
        const detail = remainingText
          ? dedupeQuotaDetailText(summary, fallbackText, { label, badge: A.resourceTimelineLiveBadge })
          : '';
        const whenLabel = formatHumanTime(rn.observedAt || rn.at, now);
        presentResourceItems.push({
          id,
          kind: 'resource',
          title: label,
          summary,
          ...(detail ? { detail } : {}),
          whenLabel,
          timeSlice: 'present',
          ephemeral: true,
        });
      }
    }
  }

  // Standalone future reset facts whose parent quota node was not present in resourceSourceNodes
  for (const [sid, resetFact] of resetFactBySubject.entries()) {
    if (seenResourceIds.has(sid) || isProhibitedMemoryNode(resetFact)) continue;
    seenResourceIds.add(sid);
    const resetsAt = str(resetFact.at);
    const resetsAtMs = resetsAt ? Date.parse(resetsAt) : NaN;
    const reference = paidCreditReference(null, resetFact, resetsAtMs);
    const countdownText = resetsAt && !reference ? formatResourceCountdown(resetsAt, now, A) : '';
    const label = sanitizeHumanLabel(resetFact.label, A.resourceTimelineQuotaDefaultLabel);
    const summary = reference?.summary || countdownText || sanitizeHumanLabel(resetFact.value || resetFact.summary, label);
    quotaResetItems.push({
      id: str(resetFact.id) || sid,
      kind: reference ? 'resource' : 'quota_reset',
      title: reference ? label.replace(/(?:^|\s+)초기화 예정$/, '') || A.resourceTimelineQuotaDefaultLabel : label,
      summary,
      countdownText,
      remainingPct: null,
      resetsAt: resetsAt || null,
      resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : Number.MAX_SAFE_INTEGER,
      perishable: !reference && Boolean(resetFact.perishable || resetsAt),
      badge: reference?.badge ?? '',
      timeSlice: 'future',
      ephemeral: true,
    });
  }

  quotaResetItems.sort((a, b) => (a.resetsAtMs - b.resetsAtMs) || (a.id < b.id ? -1 : 1));

  // Build world model from safeGraph to collect confirmed present facts, future goals/schedules, and recent memories
  const world = buildOntologyWorldModel(safeGraph, {
    roomId: 'all',
    subjectId: null,
    ...(resolveRoomName ? { resolveRoomName } : {}),
    _alreadyFiltered: true,
  });
  const rawNodesById = new Map(graphNodes.map((n) => [n.id, n]));
  const rawLogsByNode = new Map();
  for (const entry of Array.isArray(safeGraph?.membrainLog) ? safeGraph.membrainLog : []) {
    if (!entry || typeof entry !== 'object') continue;
    for (const item of Array.isArray(entry.added) ? entry.added : []) {
      const key = str(item?.key) || str(item?.record?.id);
      if (key) pushMapList(rawLogsByNode, key, entry);
    }
    for (const item of Array.isArray(entry.changes) ? entry.changes : []) {
      const key = str(item?.key);
      if (key) pushMapList(rawLogsByNode, key, entry);
    }
    if (str(entry.aboutConceptId)) pushMapList(rawLogsByNode, str(entry.aboutConceptId), entry);
    if (str(entry.subjectId)) pushMapList(rawLogsByNode, str(entry.subjectId), entry);
  }

  const latestAtMsForItem = (item, rawNode) => {
    let best = 0;
    for (const le of Array.isArray(item?.evidence?.logEntries) ? item.evidence.logEntries : []) {
      if (!le || le.reverted) continue;
      const t = Date.parse(le.at);
      if (Number.isFinite(t) && t > best) best = t;
    }
    const rawAt = Date.parse(rawNode?.at || rawNode?.updatedAt || rawNode?.createdAt || '');
    if (Number.isFinite(rawAt) && rawAt > best) best = rawAt;
    return best;
  };

  const confirmedPresentFacts = [];
  const futureGoalItems = [];
  const recentFactItems = [];
  const seenGoalThoughtIds = new Set();

  const pushFutureThought = (thought, subjId, subjLabel) => {
    if (!thought || typeof thought !== 'object') return;
    const thoughtId = str(thought.id);
    if (thoughtId && seenGoalThoughtIds.has(thoughtId)) return;
    const rawNode = thoughtId ? (rawNodesById.get(thoughtId) || null) : null;
    if (isEphemeralResourceNode(rawNode) || thought.supersededBy) return;
    const isGoal = thought.kind === 'goal' || rawNode?.type === 'goal';
    if (thought.timeSlice !== 'future' && !isGoal && thought.kind !== 'future_option') return;
    if (thoughtId) seenGoalThoughtIds.add(thoughtId);

    const rawTitle = isGoal
      ? (str(rawNode?.label) || str(rawNode?.statement) || thought.topic || thought.statement)
      : (thought.statement || thought.topic);
    const title = sanitizeHumanLabel(rawTitle);
    const normTitle = title.replace(/\s+/g, ' ').trim();
    const rawGoalSummary = isGoal
      ? sanitizeHumanLabel(str(rawNode?.summary) || str(rawNode?.value) || '', '')
      : '';
    const normSummary = rawGoalSummary.replace(/\s+/g, ' ').trim();
    const hasDistinctGoalSummary = Boolean(normSummary && normSummary !== normTitle);
    const cleanSubjLabel = subjLabel && subjLabel.replace(/\s+/g, ' ').trim() !== normTitle ? subjLabel : '';
    let summary = '';
    if (hasDistinctGoalSummary) {
      summary = cleanSubjLabel && !normSummary.includes(cleanSubjLabel)
        ? `${cleanSubjLabel} · ${rawGoalSummary}`
        : rawGoalSummary;
    } else if (cleanSubjLabel) {
      summary = cleanSubjLabel;
    }
    const atMs = latestAtMsForItem(thought, rawNode);
    const kindNote = thought.kindLabel && !looksLikeInternalKey(thought.kindLabel) ? thought.kindLabel : A.resourceTimelineGoalBadge;
    futureGoalItems.push({
      id: thought.id,
      itemKey: thought.itemKey,
      subjectId: subjId || null,
      subjectLabel: subjLabel || '',
      kind: 'future_goal',
      title,
      summary,
      whenLabel: atMs > 0 ? formatHumanTime(atMs, now) : '',
      badge: kindNote,
      timeSlice: 'future',
      humanConfirmed: false,
      atMs,
    });
  };

  for (const subj of world.subjects) {
    const rawSubj = rawNodesById.get(subj.id);
    if (isEphemeralResourceNode(rawSubj) || isEphemeralResourceNode({ id: subj.id, type: subj.kind })) continue;
    const subjLabel = sanitizeHumanLabel(subj.label);

    for (const fact of Array.isArray(subj.facts) ? subj.facts : []) {
      const rawNode = rawNodesById.get(fact.id) || null;
      if (isEphemeralResourceNode(rawNode) || isEphemeralResourceNode({ id: fact.id })) continue;
      if (fact.supersededBy || fact.retracted || fact.deferred || fact.putAway) continue;
      const rawLogs = rawLogsByNode.get(fact.id) || [];
      const humanConfirmed = Boolean(fact.humanDecision || isHumanProtectedFact(rawNode, rawLogs));
      const title = formatHumanFactTitle(fact, { factSplit: safeGraph?.factSplit === true });
      const atMs = latestAtMsForItem(fact, rawNode);
      const whenLabel = atMs > 0 ? formatHumanTime(atMs, now) : (fact.time && !looksLikeInternalKey(fact.time) ? fact.time : '');

      if (fact.timeSlice === 'present' && humanConfirmed) {
        confirmedPresentFacts.push({
          id: fact.id,
          itemKey: fact.itemKey,
          subjectId: subj.id,
          subjectLabel: subjLabel,
          kind: 'confirmed_fact',
          title,
          summary: subjLabel,
          whenLabel,
          badge: A.confirmedByMe,
          timeSlice: 'present',
          humanConfirmed: true,
          atMs,
        });
      }

      if (fact.timeSlice === 'future' || fact.kind === 'schedule') {
        const note = fact.time && !looksLikeInternalKey(fact.time) ? fact.time : '';
        futureGoalItems.push({
          id: fact.id,
          itemKey: fact.itemKey,
          subjectId: subj.id,
          subjectLabel: subjLabel,
          kind: 'future_goal',
          title,
          summary: [subjLabel, note].filter(Boolean).join(' · '),
          whenLabel: note || whenLabel,
          badge: humanConfirmed ? A.confirmedByMe : A.resourceTimelineGoalBadge,
          timeSlice: 'future',
          humanConfirmed,
          atMs,
        });
      }

      if (fact.timeSlice === 'past' || fact.timeSlice === 'present') {
        const sliceName = H.slices?.[fact.timeSlice] || '';
        recentFactItems.push({
          id: fact.id,
          itemKey: fact.itemKey,
          subjectId: subj.id,
          subjectLabel: subjLabel,
          kind: 'recent_fact',
          title,
          summary: [subjLabel, sliceName].filter(Boolean).join(' · '),
          whenLabel,
          badge: humanConfirmed ? A.confirmedByMe : sliceName,
          timeSlice: fact.timeSlice,
          humanConfirmed,
          atMs,
        });
      }
    }

    for (const thought of Array.isArray(subj.thoughts) ? subj.thoughts : []) {
      pushFutureThought(thought, subj.id, subjLabel);
    }

    for (const snap of Array.isArray(subj.snapshots) ? subj.snapshots : []) {
      const snapStatus = str(snap.status).toLowerCase();
      if (snap.timeSlice !== 'future' || RETRACTED_STATUSES.has(snapStatus) || snapStatus === 'superseded') continue;
      const rawNode = rawNodesById.get(snap.id) || null;
      const planText = str(snap.planText);
      const title = sanitizeHumanLabel(planText || stripSliceTail(snap.label), subjLabel);
      const note = snap.plannedTime && !looksLikeInternalKey(snap.plannedTime) ? snap.plannedTime : '';
      if (!planText && !note && title === subjLabel) continue;
      const atMs = latestAtMsForItem(snap, rawNode);
      futureGoalItems.push({
        id: snap.id || snap.snapshotId,
        itemKey: snap.itemKey,
        subjectId: subj.id,
        subjectLabel: subjLabel,
        kind: 'future_goal',
        title,
        summary: [subjLabel !== title ? subjLabel : '', note].filter(Boolean).join(' · '),
        whenLabel: note || (atMs > 0 ? formatHumanTime(atMs, now) : ''),
        badge: A.resourceTimelineGoalBadge,
        timeSlice: 'future',
        humanConfirmed: false,
        atMs,
      });
    }
  }

  for (const thought of Array.isArray(world.thoughts) ? world.thoughts : []) {
    pushFutureThought(thought, thought.subjectId || null, '');
  }

  confirmedPresentFacts.sort((a, b) => (b.atMs - a.atMs) || (a.id < b.id ? -1 : 1));
  futureGoalItems.sort((a, b) => (b.atMs - a.atMs) || (a.id < b.id ? -1 : 1));
  recentFactItems.sort((a, b) => (b.atMs - a.atMs) || (Number(b.humanConfirmed) - Number(a.humanConfirmed)) || (a.id < b.id ? -1 : 1));

  const cappedFutureGoals = futureGoalItems.slice(0, 8);
  const cappedRecent = recentFactItems.slice(0, 12);

  const hasLiveResources = machineItems.length > 0 || quotaResetItems.length > 0 || presentResourceItems.length > 0;

  return {
    hasLiveResources,
    offlineFallback: offline === true,
    machineCount: machineItems.length,
    quotaResetCount: quotaResetItems.filter(item => item.kind === 'quota_reset').length,
    confirmedFactCount: confirmedPresentFacts.length,
    futureGoalCount: futureGoalItems.length,
    recentFactCount: recentFactItems.length,
    bands: [
      {
        id: 'present_physical',
        timeSlice: 'present',
        title: A.resourceTimelineBandPresent,
        items: [...machineItems, ...presentResourceItems],
      },
      {
        id: 'upcoming_resets_goals',
        timeSlice: 'future',
        title: A.resourceTimelineBandUpcoming,
        items: [...quotaResetItems, ...cappedFutureGoals],
      },
      {
        id: 'recent_memories',
        timeSlice: 'past',
        title: A.resourceTimelineBandRecent,
        items: cappedRecent,
      },
    ],
  };
}

/**
 * buildResourceTimelineVisualBrief(modelOrGraph, options)
 * Builds a schema-valid Visual Brief v2 payload summarizing the unified "기기·사용량" view.
 */
export function buildResourceTimelineVisualBrief(modelOrGraph, options = {}) {
  const A = ONTOLOGY_AGENCY_TEXT;
  const B = A.briefCopy;
  const rt = (modelOrGraph && Array.isArray(modelOrGraph.bands))
    ? modelOrGraph
    : buildResourceTimelineModel(modelOrGraph, options);

  const [presentBand, upcomingBand, recentBand] = rt.bands;
  const badges = [
    ...(rt.machineCount > 0 ? [`기기 ${rt.machineCount}대`] : []),
    ...(rt.quotaResetCount > 0 ? [`초기화 예정 ${rt.quotaResetCount}건`] : []),
    ...(rt.confirmedFactCount > 0 ? [B.badgeConfirmed(rt.confirmedFactCount)] : []),
    ...(rt.futureGoalCount > 0 ? [`목표·일정 ${rt.futureGoalCount}건`] : []),
  ].slice(0, 5);

  const leadParts = [
    rt.hasLiveResources
      ? `실시간 기기 ${rt.machineCount}대, 다가오는 사용량 초기화 ${rt.quotaResetCount}건과 최근 기억을 함께 정리했습니다.`
      : A.resourceTimelineOfflineNote,
    ...(rt.confirmedFactCount > 0 ? [`확정된 현재 기억 ${rt.confirmedFactCount}건이 활성 상태입니다.`] : []),
    ...(rt.futureGoalCount > 0 ? [`예정된 목표·일정 ${rt.futureGoalCount}건이 이어집니다.`] : []),
  ];
  const lead = briefSingleLine(leadParts.join(' '), 420);

  const blocks = [
    {
      id: 'hero-resource-timeline',
      type: 'hero',
      eyebrow: A.resourceTimelineBriefEyebrow,
      headline: A.resourceTimelineBriefTitle,
      lead,
      tone: rt.quotaResetCount > 0 ? 'warning' : 'primary',
      ...(badges.length ? { badges } : {}),
    },
    {
      id: 'metrics-resource-timeline',
      type: 'metrics',
      title: A.resourceTimelineBriefTitle,
      items: [
        { label: A.resourceTimelineBandPresent, value: String(presentBand?.items?.length || 0), unit: B.unitCount, tone: 'primary' },
        { label: A.resourceTimelineBandUpcoming, value: String(upcomingBand?.items?.length || 0), unit: B.unitCount, tone: rt.quotaResetCount > 0 ? 'warning' : 'info' },
        { label: A.resourceTimelineBandRecent, value: String(recentBand?.items?.length || 0), unit: B.unitCount, tone: 'success' },
      ],
    },
  ];

  const toTimelineItems = (band, prefix) => (band?.items || []).slice(0, 8).map((item, idx) => ({
    id: `${prefix}-${idx + 1}`,
    title: briefSingleLine(item.title, 110),
    status: item.kind === 'quota_reset' ? 'warn' : (item.humanConfirmed ? 'done' : 'active'),
    ...(item.whenLabel ? { time: briefSingleLine(item.whenLabel, 36) } : {}),
    ...(item.badge ? { badge: briefSingleLine(item.badge, 30) } : {}),
    ...(item.summary ? { detail: briefSingleLine(item.summary, 200) } : {}),
  }));

  if (presentBand?.items?.length) {
    blocks.push({
      id: 'timeline-present-physical',
      type: 'timeline',
      title: presentBand.title,
      items: toTimelineItems(presentBand, 'present'),
    });
  }
  if (upcomingBand?.items?.length) {
    blocks.push({
      id: 'timeline-upcoming-resets',
      type: 'timeline',
      title: upcomingBand.title,
      items: toTimelineItems(upcomingBand, 'upcoming'),
    });
  }
  if (recentBand?.items?.length) {
    blocks.push({
      id: 'timeline-recent-memories',
      type: 'timeline',
      title: recentBand.title,
      items: toTimelineItems(recentBand, 'recent'),
    });
  }
  if (!rt.hasLiveResources && rt.offlineFallback) {
    blocks.push({
      id: 'callout-resource-offline',
      type: 'callout',
      tone: 'info',
      title: A.resourceTimelineTitle,
      body: A.resourceTimelineOfflineNote,
    });
  }

  const blockIds = new Set(blocks.map((b) => b.id));
  const steps = [
    {
      id: 'step-rt-overview',
      title: A.resourceTimelineBriefTitle,
      caption: briefSingleLine(lead, 240),
      callout: briefSingleLine(badges.join(' · ') || A.resourceTimelineTitle, 200),
      level: 'desk',
      zoomHint: 0.48,
      blockIds: ['hero-resource-timeline', 'metrics-resource-timeline'].filter((id) => blockIds.has(id)),
    },
  ];
  const detailBlocks = ['timeline-present-physical', 'timeline-upcoming-resets', 'timeline-recent-memories', 'callout-resource-offline'].filter((id) => blockIds.has(id));
  if (detailBlocks.length) {
    steps.push({
      id: 'step-rt-bands',
      title: A.resourceTimelineTitle,
      caption: briefSingleLine(A.resourceTimelineSubtitle, 240),
      callout: briefSingleLine(A.resourceTimelineBandUpcoming, 200),
      level: 'entity',
      zoomHint: 0.72,
      blockIds: detailBlocks,
    });
  }

  return {
    version: 2,
    title: A.resourceTimelineBriefTitle,
    subtitle: briefSingleLine(badges.join(' · ') || A.resourceTimelineSubtitle, 260),
    summary: lead,
    source: { agent: 'egdesk', label: B.sourceLabel },
    layout: 'story',
    accent: rt.quotaResetCount > 0 ? 'warning' : 'primary',
    displayMode: 'side-dock',
    tags: [B.tagMain, A.resourceTimelineBriefTag],
    blocks,
    steps,
  };
}

// ---- Smart Canvas Card Auto-Matcher for [관련 카드 묶기] ----
const CARD_MATCH_STOPWORDS = new Set([
  '현재', '과거', '미래', '사실', '기록', '계획', '메모', '주제', '내용', '항목', '상태', '설정',
  '사용', '운영', '진행', '예정', '완료', '변경', '확인', '정리', '기준', '방식', '환경', '정보',
  '있다', '없다', '한다', '했다', '이다', '입니다', '합니다', '된다', '됐다', '중이다', '한다',
  '그리고', '또한', '또는', '대한', '관련', '통해', '위해', '경우', '기준', '기본',
  '에서', '으로', '에서는', '으로는', '에서도', '으로도', '이랑', '까지', '부터', '한테', '에게', '처럼', '보다', '하고',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'have', 'has',
  'not', 'but', 'all', 'any', 'can', 'will', 'new', 'old', 'use', 'uses', 'used', 'using',
  'http', 'https', 'www', 'com', 'org', 'net', 'io', 'kr', 'co', 'app', 'dev', 'html', 'htm',
  'php', 'jsp', 'asp', 'index', 'home', 'page', 'dashboard', 'project', 'projects', 'docs',
  'file', 'files', 'users', 'tmp', 'var', 'etc', 'src', 'dist', 'build', 'main', 'json', 'md',
  'txt', 'yaml', 'yml', 'toml', 'conf', 'cfg', 'env', 'log', 'mjs', 'cjs', 'js', 'ts', 'css',
]);

const KO_CARD_PARTICLE_RE = /(?:에서는|으로는|에서도|으로도|에서|으로|이랑|부터|까지|한테|에게|처럼|보다|의|은|는|이|가|을|를|로|와|과|랑|도|만)$/;
const KO_SUFFIX_RE = /(?:에서는|으로는|에서도|으로도|까지는|부터는|이라고|합니다|입니다|사용한다|운영한다|진행한다|이랑|에서|으로|까지|부터|한테|에게|처럼|보다|하고|이며|이고|이나|이다|했다|한다|된다|은|는|이|가|을|를|의|에|로|도|만|와|과|랑)$/;

function stripSafeKoreanParticleForCard(token) {
  if (typeof token !== 'string' || !token) return '';
  const dotMatch = token.match(/^(.+?)(\.+)$/);
  const core = dotMatch ? dotMatch[1] : token;
  const trailingDots = dotMatch ? dotMatch[2] : '';
  const match = core.match(KO_CARD_PARTICLE_RE);
  if (!match) return token;
  const stem = core.slice(0, core.length - match[0].length);
  if (!stem) return token;
  const hangulCount = (stem.match(/[가-힣]/g) || []).length;
  if (hangulCount >= 2) return `${stem}${trailingDots}`;
  const latinDigitCount = (stem.match(/[a-z0-9]/gi) || []).length;
  if (latinDigitCount >= 2 && /^[a-z0-9가-힣._-]+$/i.test(stem)) return `${stem}${trailingDots}`;
  return token;
}

function normCardParticleCompact(rawText) {
  const clean = str(rawText).normalize('NFKC').toLowerCase();
  if (!clean) return '';
  const stripped = clean.replace(/[^\s,/?!()[\]{}:;"']+/g, (tok) => stripSafeKoreanParticleForCard(tok));
  return normSubjectCompact(stripped);
}

function extractCardMatchTokens(rawText) {
  const clean = str(rawText).normalize('NFKC').toLowerCase();
  if (!clean) return [];
  const raw = clean.match(/[a-z][a-z0-9_-]{1,}|[가-힣]{2,}/g) || [];
  const out = [];
  const seen = new Set();
  const push = (t) => {
    if (!t || t.length < 2 || CARD_MATCH_STOPWORDS.has(t) || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };
  const words = clean.split(/[\s,/?!()[\]{}:;"']+/).filter(Boolean);
  const wordStems = [];
  for (const word of words) {
    const safeStem = stripSafeKoreanParticleForCard(word);
    wordStems.push(safeStem);
    const safeCompact = normSubjectCompact(safeStem);
    if (safeStem !== word && safeCompact.length >= 2) {
      push(safeCompact);
    } else if ((/[-_·]/.test(safeStem) || (/[a-z0-9]/.test(safeStem) && /[가-힣]/.test(safeStem))) && safeCompact.length >= 2) {
      push(safeCompact);
    }
    if (/[a-z0-9]/.test(safeStem) && /[가-힣]/.test(safeStem)) {
      const segs = safeStem.match(/[a-z0-9][a-z0-9._-]*|[가-힣]+/g) || [];
      for (const seg of segs) {
        const segStem = /[가-힣]/.test(seg) ? stripSafeKoreanParticleForCard(seg) : seg;
        const segCompact = normSubjectCompact(segStem);
        if (segCompact.length >= 2) push(segCompact);
      }
    }
  }
  for (let i = 0; i + 1 < wordStems.length; i += 1) {
    const left = wordStems[i];
    const right = wordStems[i + 1];
    if (
      /^[a-z][a-z0-9]*$/.test(left)
      && /^[a-z][a-z0-9]*$/.test(right)
      && (left.length <= 4 || right.length <= 4)
      && !CARD_MATCH_STOPWORDS.has(left)
      && !CARD_MATCH_STOPWORDS.has(right)
    ) {
      const joined = `${left}${right}`;
      if (joined.length >= 4 && joined.length <= 32) push(joined);
    }
  }
  for (const tok of raw) {
    if (/[가-힣]/.test(tok)) {
      const safeParticle = stripSafeKoreanParticleForCard(tok);
      if (safeParticle !== tok && safeParticle.length >= 2) push(safeParticle);
      const stripped = tok.replace(KO_SUFFIX_RE, '');
      const strippedHangul = (stripped.match(/[가-힣]/g) || []).length;
      if (strippedHangul >= 2) push(stripped);
      push(tok);
    } else {
      push(tok);
      if (tok.includes('-') || tok.includes('_')) {
        const compactTok = normSubjectCompact(tok);
        if (compactTok.length >= 2) push(compactTok);
        for (const sub of tok.split(/[-_]+/)) push(sub);
      }
    }
  }
  return out;
}

function parseUrlSegments(rawUrl) {
  const raw = str(rawUrl);
  if (!raw) return { host: '', path: '' };
  try {
    const u = new URL(raw);
    const hostParts = u.hostname
      .toLowerCase()
      .split('.')
      .filter((p) => p && !CARD_MATCH_STOPWORDS.has(p) && p.length >= 2);
    let decodedPath = u.pathname;
    try { decodedPath = decodeURIComponent(u.pathname); } catch { /* keep raw */ }
    return {
      host: hostParts.join(' '),
      path: decodedPath.replace(/[/?&#=]+/g, ' '),
    };
  } catch {
    return { host: '', path: raw.replace(/[/?&#=]+/g, ' ') };
  }
}

function extractSubjectTerms(subjectModel) {
  const weighted = new Map();
  const addTerm = (term, weight, isPrimary = false) => {
    const clean = str(term).normalize('NFKC').toLowerCase();
    if (!clean || clean.length < 2 || CARD_MATCH_STOPWORDS.has(clean)) return;
    const prev = weighted.get(clean);
    if (!prev || weight > prev.weight || (isPrimary && !prev.isPrimary)) {
      weighted.set(clean, {
        term: clean,
        compact: normSubjectCompact(clean),
        weight: Math.max(weight, prev?.weight || 0),
        isPrimary: Boolean(isPrimary || prev?.isPrimary),
      });
    }
  };
  const ingestText = (text, baseWeight, isPrimary = false) => {
    const clean = str(text);
    if (!clean) return;
    const compact = normSubjectCompact(clean);
    if (isPrimary && compact.length >= 2 && compact.length <= 40 && !CARD_MATCH_STOPWORDS.has(compact)) {
      addTerm(compact, baseWeight + 1.0, true);
    }
    for (const tok of extractCardMatchTokens(clean)) {
      const isLatinProper = /^[a-z][a-z0-9_-]{2,}$/.test(tok);
      const boost = isLatinProper ? 0.5 : 0;
      addTerm(tok, baseWeight + boost, isPrimary);
    }
  };

  if (!subjectModel || typeof subjectModel !== 'object') return [];
  if (isProhibitedMemoryNode(subjectModel)) return [];

  ingestText(subjectModel.label || subjectModel.title, 3.2, true);
  if (Array.isArray(subjectModel.aliases)) {
    for (const alias of subjectModel.aliases) ingestText(alias, 3.0, true);
  }
  if (Array.isArray(subjectModel.keywords)) {
    for (const kw of subjectModel.keywords) ingestText(kw, 2.4, false);
  }
  if (typeof subjectModel.summary === 'string' && !looksLikeInternalKey(subjectModel.summary)) {
    ingestText(subjectModel.summary, 1.8, false);
  }

  // HumanModel / WorldLoopModel focusedTopic shape: slices[].entries[]
  if (Array.isArray(subjectModel.slices)) {
    for (const sl of subjectModel.slices) {
      for (const entry of Array.isArray(sl?.entries) ? sl.entries : []) {
        if (!entry || entry.superseded || isProhibitedMemoryNode(entry)) continue;
        ingestText(entry.title, 2.2, false);
        ingestText(entry.bodyText, 2.0, false);
        ingestText(entry.note, 1.6, false);
        if (Array.isArray(entry.parts)) {
          for (const part of entry.parts) {
            if (!part || part.superseded || isProhibitedMemoryNode(part)) continue;
            ingestText(part.title || part.label, 2.2, false);
            ingestText(part.bodyText || part.note, 1.8, false);
          }
        }
      }
    }
  }

  // WorldModel subject shape: facts[] and snapshots[]
  if (Array.isArray(subjectModel.facts)) {
    for (const fact of subjectModel.facts) {
      if (!fact || fact.superseded || fact.supersededBy || fact.putAway || isProhibitedMemoryNode(fact)) continue;
      if (typeof fact === 'string') {
        ingestText(fact, 2.2, false);
      } else {
        ingestText(fact.displayFact || fact.value || fact.text || fact.title || fact.summary, 2.2, false);
        ingestText(fact.note, 1.6, false);
      }
    }
  }
  if (Array.isArray(subjectModel.snapshots)) {
    for (const snap of subjectModel.snapshots) {
      if (!snap || snap.status === 'superseded' || snap.status === 'cancelled' || isProhibitedMemoryNode(snap)) continue;
      ingestText(snap.title || snap.label, 2.0, false);
      ingestText(snap.summary || snap.body, 1.8, false);
      const snapParts = Array.isArray(snap.parts) ? snap.parts : (Array.isArray(snap.parts?.all) ? snap.parts.all : []);
      for (const part of snapParts) {
        if (!part || isProhibitedMemoryNode(part)) continue;
        ingestText(part.label || part.title, 2.2, false);
      }
    }
  }

  return [...weighted.values()].sort((a, b) => (b.weight - a.weight) || (a.term < b.term ? -1 : 1));
}

function fieldMatchesTerm(fieldTokens, fieldCompact, termObj, fieldNormCompact = '') {
  if (!fieldCompact && !fieldNormCompact) return false;
  if (fieldTokens.has(termObj.term)) return true;
  if (termObj.compact && termObj.compact.length >= 2) {
    if (fieldTokens.has(termObj.compact)) return true;
    const inCompact = (fieldCompact && fieldCompact.includes(termObj.compact))
      || (fieldNormCompact && fieldNormCompact.includes(termObj.compact));
    if (inCompact) {
      // For short ASCII terms (2 chars like 'qa' or 'db'), require token boundary to avoid matching inside unrelated English words
      if (/^[a-z0-9]{2}$/.test(termObj.compact)) return fieldTokens.has(termObj.compact);
      return true;
    }
  }
  return false;
}

/**
 * matchCanvasCardsForSubject(subjectModel, openCards, options?)
 * Pure scorer matching open Canvas cards (Browser title/URL, File path/name, Memo text)
 * against a subject's label, aliases, and active key fact terms for [관련 카드 묶기].
 */
export function matchCanvasCardsForSubject(subjectModel, openCards = [], { minScore = 2.0, maxCards = 8 } = {}) {
  const subjectId = str(subjectModel?.id || subjectModel?.subjectId);
  const label = str(subjectModel?.label || subjectModel?.title || subjectId);
  const termEntries = extractSubjectTerms(subjectModel);
  const terms = termEntries.slice(0, 24).map((t) => t.term);
  if (!termEntries.length || !Array.isArray(openCards) || !openCards.length) {
    return { subjectId, label, terms, matchedCardIds: [], matches: [] };
  }

  const scored = [];
  const seenCardIds = new Set();

  for (const card of openCards) {
    if (!card || typeof card !== 'object') continue;
    const cardId = str(card.id || card.cardId);
    if (!cardId || seenCardIds.has(cardId)) continue;
    const kind = str(card.kind || card.type).toLowerCase();
    const className = str(card.className);
    if (card.isOntology === true || kind === 'ontology' || className.includes('egd-ontology-card')) continue;
    seenCardIds.add(cardId);

    const titleRaw = str(card.title || card.label);
    const urlRaw = str(card.url || card.browserUri || card.uri);
    const filePathRaw = str(card.filePath || card.path);
    const fileNameRaw = str(card.fileName || (filePathRaw ? filePathRaw.split(/[\\/]/).pop() : ''));
    const textRaw = str(card.text || card.memoText || card.content || card.body);

    const { host: urlHost, path: urlPath } = parseUrlSegments(urlRaw);
    const fileSegments = filePathRaw.replace(/[\\/.]+/g, ' ');

    const fields = [
      { name: 'title', raw: titleRaw, mult: 1.4 },
      { name: 'urlHost', raw: urlHost, mult: 1.35 },
      { name: 'fileName', raw: fileNameRaw, mult: 1.35 },
      { name: 'filePath', raw: fileSegments, mult: 1.15 },
      { name: 'urlPath', raw: urlPath, mult: 1.1 },
      { name: 'text', raw: textRaw, mult: 1.0 },
    ]
      .filter((f) => f.raw)
      .map((f) => ({
        ...f,
        tokens: new Set(extractCardMatchTokens(f.raw)),
        compact: normSubjectCompact(f.raw),
        normCompact: normCardParticleCompact(f.raw),
      }));

    if (!fields.length) continue;

    let totalScore = 0;
    const matchedTerms = [];
    let matchedPrimary = false;

    for (const termObj of termEntries) {
      let bestMult = 0;
      for (const field of fields) {
        if (fieldMatchesTerm(field.tokens, field.compact, termObj, field.normCompact)) {
          if (field.mult > bestMult) bestMult = field.mult;
        }
      }
      if (bestMult > 0) {
        totalScore += termObj.weight * bestMult;
        matchedTerms.push(termObj.term);
        if (termObj.isPrimary) matchedPrimary = true;
      }
    }

    if (!matchedTerms.length) continue;
    if (matchedTerms.length > 1) totalScore += Math.min(2.5, (matchedTerms.length - 1) * 0.5);
    if (matchedPrimary) totalScore += 0.5;
    const rounded = Math.round(totalScore * 100) / 100;
    if (rounded >= minScore) {
      scored.push({
        cardId,
        kind: kind || 'card',
        title: titleRaw || fileNameRaw || urlRaw || cardId,
        score: rounded,
        matchedTerms: matchedTerms.slice(0, 6),
      });
    }
  }

  scored.sort((a, b) => (b.score - a.score) || (b.matchedTerms.length - a.matchedTerms.length) || (a.cardId < b.cardId ? -1 : 1));
  const limit = Number.isFinite(maxCards) && maxCards > 0 ? Math.floor(maxCards) : 8;
  const matches = scored.slice(0, limit);
  return {
    subjectId,
    label,
    terms,
    matchedCardIds: matches.map((m) => m.cardId),
    matches,
  };
}

const ONTO_GRAPHEME_SEGMENTER = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

function splitVisualGraphemes(text) {
  const nfc = str(text).normalize('NFC');
  if (!nfc) return [];
  if (ONTO_GRAPHEME_SEGMENTER) {
    const out = [];
    for (const seg of ONTO_GRAPHEME_SEGMENTER.segment(nfc)) out.push(seg.segment);
    return out;
  }
  return Array.from(nfc);
}

function clipVisualGraphLabel(value, max = 18) {
  const clean = str(value).normalize('NFC').replace(/\s+/g, ' ');
  if (!clean) return clean;
  const graphemes = splitVisualGraphemes(clean);
  if (graphemes.length <= max) return clean;
  const clipped = graphemes.slice(0, Math.max(1, max - 1)).join('').trimEnd();
  return `${clipped}\u2026`;
}

/**
 * A name that was cut short is written out as far as the place beside it is free: up to the next name, dot or line, and
 * the edge of the picture. The dots stay where they stand.
 */
function writeOutNames(nodes, edges, view, bounds = null) {
  const M = ONTOLOGY_GRAPH_LAYOUT_METRICS;
  const nameBox = (n, text, aside = 0) => {
    const size = n.kind === 'subject' ? M.subjectFontSize : (n.isLiveResource ? M.liveResourceFontSize : M.defaultFontSize);
    const below = n.isLiveResource && n.subLabel;
    const width = Math.ceil(Math.max(estimateVisualGraphLabelPx(text, size), below ? estimateVisualGraphLabelPx(n.subLabel, M.subLabelFontSize) : 0) + 18);
    const x = n.x + (Number.isFinite(n.labelDx) ? n.labelDx : 0) + aside, y = n.y + resolveOntologyGraphLabelY(n);
    const left = n.labelAnchor === 'start' ? x - 7 : (n.labelAnchor === 'end' ? x + 7 - width : x - width / 2);
    return [left, y - size - 2, left + width, y + (below ? M.subLabelLineGap + 7 : 5)];
  };
  const meets = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  // Whether a straight line passes through the box.
  const passes = ([a, b], box) => {
    let from = 0, to = 1;
    for (const [start, along, low, high] of [[a.x, b.x - a.x, box[0], box[2]], [a.y, b.y - a.y, box[1], box[3]]]) {
      if (Math.abs(along) < 1e-6) { if (start < low || start > high) return false; continue; }
      const p = (low - start) / along, q = (high - start) / along;
      from = Math.max(from, Math.min(p, q));
      to = Math.min(to, Math.max(p, q));
    }
    return from <= to;
  };
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lines = edges.map((e) => [byId.get(e.source), byId.get(e.target)]).filter(([a, b]) => a && b);
  const names = new Map(nodes.map((n) => [n.id, nameBox(n, n.shortLabel)]));
  let minX = bounds && Number.isFinite(bounds.minX) ? bounds.minX : Infinity;
  let maxX = bounds && Number.isFinite(bounds.maxX) ? bounds.maxX : -Infinity;
  let widened = false;
  for (const n of nodes) {
    const whole = clipVisualGraphLabel(n.name || n.label, 28), short = str(n.shortLabel);
    if (!short.endsWith('\u2026') || !whole.startsWith(short.slice(0, -1))) continue;
    const now = names.get(n.id);
    const taken = nodes.filter((o) => o !== n).flatMap((o) => [names.get(o.id), [o.x - o.radius - 3, o.y - o.radius - 3, o.x + o.radius + 3, o.y + o.radius + 3]]);
    // Only what the name would newly cover has to be free, with a little room at its end.
    const isFree = (box) => box[0] >= view.x + 10 && box[2] <= view.x + view.width - 10
      && [[box[0] - 10, box[1] - 4, now[0], box[3] + 4], [now[2], box[1] - 4, box[2] + 10, box[3] + 4]]
        .every((side, i) => (i ? box[2] < now[2] + 1 : box[0] > now[0] - 1) || !(taken.some((other) => meets(side, other)) || lines.some((line) => passes(line, side))));
    search: for (let length = splitVisualGraphemes(whole).length; length > splitVisualGraphemes(short).length; length -= 1) {
      const text = clipVisualGraphLabel(n.name || n.label, length), grown = nameBox(n, text), more = (grown[2] - grown[0] - now[2] + now[0]) / 2;
      // A name over or under its dot may grow to the one side that is free.
      for (const aside of n.labelAnchor === 'start' || n.labelAnchor === 'end' ? [0] : [0, -more, more]) {
        const box = nameBox(n, text, aside);
        if (!isFree(box)) continue;
        n.shortLabel = text;
        if (aside) n.labelDx = Math.round((Number.isFinite(n.labelDx) ? n.labelDx : 0) + aside);
        const placed = nameBox(n, text);
        names.set(n.id, placed);
        if (placed[0] < minX) { minX = placed[0]; widened = true; }
        if (placed[2] > maxX) { maxX = placed[2]; widened = true; }
        break search;
      }
    }
  }
  if (!bounds || !widened) return bounds;
  return {
    ...bounds,
    minX: Math.round(minX * 10) / 10,
    maxX: Math.round(maxX * 10) / 10,
  };
}

function readNodeOffset(nodeOffsets, id) {
  if (!nodeOffsets || !id) return null;
  const hit = typeof nodeOffsets.get === 'function'
    ? nodeOffsets.get(id)
    : (typeof id === 'string' && Object.prototype.hasOwnProperty.call(nodeOffsets, id) ? nodeOffsets[id] : null);
  if (!hit || typeof hit !== 'object') return null;
  const dx = Number(hit.dx);
  const dy = Number(hit.dy);
  if (!Number.isFinite(dx) && !Number.isFinite(dy)) return null;
  return { dx: Number.isFinite(dx) ? dx : 0, dy: Number.isFinite(dy) ? dy : 0 };
}

/**
 * Single source of truth for Visual Graph node/label/viewBox/zoom layout metrics
 * shared between EGDeskOntologyMapV2.sys.mjs (bounds calculation) and
 * EGDeskSurfaceOntology.mjs (SVG rendering and camera zoom clamping).
 */
export const ONTOLOGY_GRAPH_LAYOUT_METRICS = Object.freeze({
  haloMargin: 8,
  subjectLabelOffset: 18,
  liveResourceLabelOffset: 19,
  defaultLabelOffset: 17,
  subLabelLineGap: 22,
  subLabelBottomPad: 37,
  subjectFontSize: 15,
  subjectRestFontSize: 14,
  liveResourceFontSize: 13.5,
  defaultFontSize: 13,
  subLabelFontSize: 13.5,
  viewBoxPadX: 36,
  viewBoxPadTop: 96,
  viewBoxPadBottom: 64,
  zoomMin: 0.45,
  zoomMax: 2.6,
});

export function resolveOntologyGraphLabelY(node) {
  if (Number.isFinite(node?.labelDy)) return node.labelDy;
  const rawR = Number(node?.radius);
  const r = Number.isFinite(rawR) ? rawR : 0;
  const offset = node?.kind === 'subject'
    ? ONTOLOGY_GRAPH_LAYOUT_METRICS.subjectLabelOffset
    : (node?.isLiveResource
      ? ONTOLOGY_GRAPH_LAYOUT_METRICS.liveResourceLabelOffset
      : ONTOLOGY_GRAPH_LAYOUT_METRICS.defaultLabelOffset);
  return r + offset;
}

/**
 * Where something lies says what it is: what has a body lies under the ground line, what has none lies over it.
 * The middle keeps the company of its own layer around it. What is of the other layer stands across the line: what is
 * joined to the middle in rows, each under what it was recorded under, and the rest in the free places beside them.
 * @returns the height of the ground line.
 */
function standAcrossGround({ hub, home, apart, upperOf, below, lead, rowWidth, boxOf, nameBeside }) {
  const GAP = 22;
  const dir = below ? 1 : -1;
  const y0 = below ? Math.max(...home.map(n => boxOf(n).maxY)) + 14 : Math.min(...home.map(n => boxOf(n).minY)) - 14;
  const placed = new Map(home.map(n => [n.id, n]));
  const stood = [];
  // Every row starts at its own height and is as wide as what already stands in it.
  const rows = [];
  let from = y0 + dir * lead;
  // A subject joined only to another one over here stands next to it.
  const leans = n => n.kind === 'subject' && apart.some(o => o.kind === 'subject' && o.id === upperOf(n));
  let waiting = apart.filter(n => upperOf(n) && !leans(n));
  let beside = apart.filter(n => !waiting.includes(n));
  // The name of a thing that others hang from stands beside its dot, and leaves the way to them open.
  const holds = new Set(waiting.map(upperOf));
  for (const n of apart) if (holds.has(n.id)) nameBeside(n);
  const reach = n => {
    const box = boxOf(n), far = below ? box.maxY - n.y : n.y - box.minY;
    // Between a thing and what hangs from it there is room for a word on the line.
    return { left: n.x - box.minX, right: box.maxX - n.x, near: below ? n.y - box.minY : box.maxY - n.y, far: holds.has(n.id) ? Math.max(far, n.radius + 19) : far };
  };
  const stand = (n, rowFrom) => {
    n.rowFrom = rowFrom;
    placed.set(n.id, n);
    stood.push(n);
    from = dir * Math.max(dir * from, dir * n.y + reach(n).far + 12);
  };
  const wide = row => row.map(reach).reduce((sum, size) => sum + size.left + size.right + GAP, -GAP);
  const standRow = (row, middle) => {
    const half = wide(row) / 2;
    const start = from;
    // One alone stands right under the thing it hangs from, whatever the side of its name.
    let x = middle - (row.length > 1 ? half : reach(row[0]).left);
    const minX = x - GAP;
    for (const n of row) {
      const { left, right, near } = reach(n);
      n.x = x + left;
      // A long row hangs a little, like the lines that hold it.
      n.y = start + dir * (near + (row.length > 3 ? (1 - ((n.x - middle) / half) ** 2) * GAP : 0));
      x += left + right + GAP;
      stand(n, start);
    }
    rows.push({ from: start, minX, maxX: x });
  };
  while (waiting.length) {
    // Whatever its own upper part has just been given a place, and a ring in the record cannot hold the rest back.
    const held = new Set(waiting.map(n => n.id));
    const ready = waiting.filter(n => !held.has(upperOf(n)));
    const next = ready.length ? ready : waiting;
    waiting = waiting.filter(n => !next.includes(n));
    // In the order their upper parts stand in, so that no line crosses another.
    const upperX = n => placed.get(upperOf(n))?.x ?? hub.x;
    next.sort((a, b) => upperX(a) - upperX(b));
    const uppers = next.map(n => placed.get(upperOf(n))).filter(Boolean);
    const middle = uppers.length ? uppers.reduce((sum, n) => sum + n.x, 0) / uppers.length : hub.x;
    for (let i = 0; i < next.length;) {
      let end = i + 1;
      while (end < next.length && wide(next.slice(i, end + 1)) <= rowWidth) end += 1;
      standRow(next.slice(i, end), middle);
      i = end;
    }
  }
  while (beside.length) {
    const n = beside.find(o => placed.has(upperOf(o))) || beside.find(o => !upperOf(o)) || beside[0];
    beside = beside.filter(o => o !== n);
    const other = placed.get(upperOf(n)) || null;
    const { left, right, near } = reach(n);
    const boxes = stood.map(boxOf);
    const between = ({ x, row }) => other && row.from === other.rowFrom
      ? stood.filter(o => o.rowFrom === row.from && (o.x - other.x) * (o.x - x) < 0).length * 90 : 0;
    const cost = at => at.cost + between(at) + Math.abs(at.x - (other || hub).x) / 4;
    const free = (x, y) => {
      n.x = x;
      n.y = y;
      const box = boxOf(n);
      return boxes.every(o => box.minX >= o.maxX + 14 || box.maxX <= o.minX - 14 || box.minY >= o.maxY + 8 || box.maxY <= o.minY - 8);
    };
    const spot = [...rows, { from, minX: hub.x, maxX: hub.x, empty: true }].flatMap((row, i) => {
      const y = row.from + dir * near;
      const x = (other || hub).x;
      return row.empty ? [{ row, x, y, minX: x - left, maxX: x + right, cost: 90 + i * 60 }] : [
        { row, x: row.maxX + GAP + left, y, minX: row.minX, maxX: row.maxX + GAP + left + right, cost: i * 60 },
        { row, x: row.minX - GAP - right, y, minX: row.minX - GAP - left - right, maxX: row.maxX, cost: i * 60 + 1 },
      ];
    }).filter(at => at.row.empty || at.maxX - at.minX <= rowWidth)
      .sort((p, q) => cost(p) - cost(q))
      .find(at => free(at.x, at.y));
    if (spot.row.empty) rows.push({ from, minX: spot.minX, maxX: spot.maxX });
    else Object.assign(spot.row, { minX: spot.minX, maxX: spot.maxX });
    n.x = spot.x;
    n.y = spot.y;
    stand(n, spot.row.from);
  }
  for (const n of stood) delete n.rowFrom;
  return Math.round(y0 * 10) / 10;
}

const VISUAL_GRAPH_LAYOUT_CACHE = new WeakMap();
const VISUAL_GRAPH_CACHE_MAX_PER_GRAPH = 8;

function fnv1aHashStep(h, value) {
  const s = String(value ?? '');
  let out = h >>> 0;
  for (let i = 0; i < s.length; i += 1) {
    out ^= s.charCodeAt(i);
    out = Math.imul(out, 16777619) >>> 0;
  }
  out ^= 0x1f;
  return Math.imul(out, 16777619) >>> 0;
}

function visualGraphInputStamp(g) {
  if (!g || typeof g !== 'object') return '0';
  const nodes = Array.isArray(g.nodes) ? g.nodes : [];
  const edges = Array.isArray(g.edges) ? g.edges : [];
  const snaps = Array.isArray(g.snapshots) ? g.snapshots : [];
  const occs = Array.isArray(g.occurrences) ? g.occurrences : [];
  const refs = Array.isArray(g.referenceEdges) ? g.referenceEdges : [];
  const logs = Array.isArray(g.changeLog) ? g.changeLog : (Array.isArray(g.logs) ? g.logs : []);
  let h = 2166136261;
  h = fnv1aHashStep(h, nodes.length);
  h = fnv1aHashStep(h, edges.length);
  h = fnv1aHashStep(h, snaps.length);
  h = fnv1aHashStep(h, occs.length);
  h = fnv1aHashStep(h, refs.length);
  h = fnv1aHashStep(h, logs.length);
  if (g.factSplit === true) h = fnv1aHashStep(h, 'fs1');
  if (g.updatedAt) h = fnv1aHashStep(h, g.updatedAt);
  // #W67-1: Include vpcSources status/notice/timestamps so P15 VPC purge/archive flips invalidate cached view models.
  const vpcSources = g.vpcSources && typeof g.vpcSources === 'object' ? g.vpcSources : null;
  if (vpcSources) {
    const vpcKeys = Object.keys(vpcSources).sort();
    h = fnv1aHashStep(h, vpcKeys.length);
    for (let i = 0; i < vpcKeys.length; i += 1) {
      const vid = vpcKeys[i];
      const src = vpcSources[vid];
      h = fnv1aHashStep(h, vid);
      if (src && typeof src === 'object') {
        h = fnv1aHashStep(h, src.status || '');
        h = fnv1aHashStep(h, src.notice || '');
        h = fnv1aHashStep(h, src.label || '');
        if (src.purgedAt !== undefined && src.purgedAt !== null) h = fnv1aHashStep(h, src.purgedAt);
        if (src.archivedAt !== undefined && src.archivedAt !== null) h = fnv1aHashStep(h, src.archivedAt);
      }
    }
  }
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!n || typeof n !== 'object') continue;
    h = fnv1aHashStep(h, n.id);
    h = fnv1aHashStep(h, n.type);
    h = fnv1aHashStep(h, n.label);
    if (n.value !== undefined) h = fnv1aHashStep(h, n.value);
    if (n.displayFact !== undefined) h = fnv1aHashStep(h, n.displayFact);
    if (n.prohibited || n.forbidden || n.doNotRemember) h = fnv1aHashStep(h, 'P1');
    if (n.status) h = fnv1aHashStep(h, n.status);
    if (n.memoryPolicy) h = fnv1aHashStep(h, n.memoryPolicy);
    if (n.supersededBy) h = fnv1aHashStep(h, n.supersededBy);
    if (n.resetsAt || n.resets_at) h = fnv1aHashStep(h, n.resetsAt || n.resets_at);
    if (n.remainingPct !== undefined) h = fnv1aHashStep(h, n.remainingPct);
    if (n.summary) h = fnv1aHashStep(h, n.summary);
  }
  for (let i = 0; i < edges.length; i += 1) {
    const e = edges[i];
    if (!e || typeof e !== 'object') continue;
    h = fnv1aHashStep(h, e.source);
    h = fnv1aHashStep(h, e.target);
    h = fnv1aHashStep(h, e.relation);
  }
  for (const list of [g.prohibitions, g.tombstones, g.doNotRemember, g.forbidRules]) {
    if (!Array.isArray(list) || !list.length) continue;
    h = fnv1aHashStep(h, `pr:${list.length}`);
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (typeof item === 'string') h = fnv1aHashStep(h, item);
      else if (item && typeof item === 'object') {
        h = fnv1aHashStep(h, item.factId || item.nodeId || item.targetId || item.snapshotId || item.refId || item.id);
      }
    }
  }
  if (Array.isArray(g.membrainLog) && g.membrainLog.length) {
    h = fnv1aHashStep(h, `ml:${g.membrainLog.length}`);
  }
  return `${nodes.length}:${edges.length}:${snaps.length}:${occs.length}:${refs.length}:${h.toString(36)}`;
}

function estimateVisualGraphLabelPx(text, fontSize) {
  const s = str(text).normalize('NFC');
  let total = 0;
  for (const ch of s) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x0300 && code <= 0x036F) || code === 0x200D || code === 0xFE0F || code === 0xFE0E) {
      continue;
    }
    if ((code >= 0x1100 && code <= 0x11FF) || (code >= 0x3000 && code <= 0x9FFF) || (code >= 0xAC00 && code <= 0xD7AF) || code >= 0x1F300) {
      total += fontSize * 1.02;
    } else if ((code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 37) {
      total += fontSize * 0.78;
    } else {
      total += fontSize * 0.62;
    }
  }
  return total;
}

/**
 * buildOntologyVisualGraphModel(graph, options?)
 * Pure Obsidian-style constellation view-model builder for the interactive SVG graph.
 * Strictly respects P4/P15 prohibition filtering and strips internal keys/UUIDs.
 * No DOM, no timers, no mutation of the input graph.
 */
export function buildOntologyVisualGraphModel(graph, options = {}) {
  let safeOpts = options && typeof options === 'object' ? options : {};
  const focus = safeOpts.focusedSubjectId || safeOpts.hvm?.focusedTopic?.id;
  const product = (safeOpts.hvm?.productView || (!safeOpts.hvm && safeOpts.productFocus !== false)) &&
    (productConceptView(graph, focus, safeOpts.relatedId) ||
      (safeOpts.relatedId ? productConceptView(graph, focus) : null));
  if (product) {
    graph = product;
    safeOpts = { ...safeOpts, hvm: null, resourceGraph: null };
  } else if (safeOpts.hvm?.productView) {
    graph = { nodes: [], edges: [] };
    safeOpts = { ...safeOpts, hvm: null, resourceGraph: null };
  }
  try {
    return _buildOntologyVisualGraphModelImpl(graph, safeOpts);
  } catch (err) {
    if (safeOpts._sanitized === true) throw err;
    const nextOpts = { ...safeOpts, _sanitized: true };
    if (nextOpts.resourceGraph && typeof nextOpts.resourceGraph === 'object') {
      nextOpts.resourceGraph = safeCloneOntologyGraph(nextOpts.resourceGraph);
    }
    return _buildOntologyVisualGraphModelImpl(safeCloneOntologyGraph(graph), nextOpts);
  }
}

function _buildOntologyVisualGraphModelImpl(graph, options = {}) {
  const {
    hvm = null,
    resourceGraph = null,
    nowMs,
    focusedSubjectId = null,
    selectedNodeId = null,
    query = '',
    width = 920,
    height = 400,
    nodeOffsets = null,
    maxSatellites = 6,
  } = options || {};
  const A = ONTOLOGY_AGENCY_TEXT;
  const W = Math.max(420, Number.isFinite(Number(width)) ? Number(width) : 920);
  const H = Math.max(240, Number.isFinite(Number(height)) ? Number(height) : 400);
  // Keep the requested neighbour in the plot at any size. The adjacent
  // list retains all public spokes even when labels need more room.
  const product = productViews.has(graph);
  // A low, wide map lies above its list, with nothing in its own corners: the dots may come close to its edge.
  const low = product && Boolean(options.fitProductDetails) && H < 400 && H >= 300 && W >= 520;
  const hubLimit = product && options.fitProductDetails
    ? (low ? 7 : H < 400 ? 2 : W < 520 ? 7 : H < 460 ? 9 : W < 820 ? 14 : H < 560 ? 18 : 28)
    : 28;
  const hasExplicitNow = Number.isFinite(nowMs);
  const now = hasExplicitNow ? nowMs : Date.now();
  const qClean = str(query);
  const qTokens = searchKeys(qClean);
  const searchActive = qTokens.length > 0;
  const satLimit = Math.max(0, Math.min(12, Number(maxSatellites) || 6));

  // Read-only WeakMap layout cache keyed by structural stamp + layout inputs (never mutates graph).
  let cacheBucket = null;
  let cacheKey = null;
  let defaultCacheKey = null;
  let cachedLayout = null;
  if (graph && typeof graph === 'object') {
    const rawArr = Array.isArray(graph.nodes) ? graph.nodes : [];
    const resArr = Array.isArray(resourceGraph?.nodes) ? resourceGraph.nodes : [];
    let hasLiveResCandidate = false;
    for (let i = 0; i < resArr.length; i += 1) {
      if (resArr[i] && isEphemeralResourceNode(resArr[i])) { hasLiveResCandidate = true; break; }
    }
    if (!hasLiveResCandidate) {
      for (let i = 0; i < rawArr.length; i += 1) {
        if (rawArr[i] && isEphemeralResourceNode(rawArr[i])) { hasLiveResCandidate = true; break; }
      }
    }
    const gStamp = visualGraphInputStamp(graph);
    const rStamp = resourceGraph && typeof resourceGraph === 'object' ? visualGraphInputStamp(resourceGraph) : '0';
    const nowKey = hasLiveResCandidate ? (hasExplicitNow ? String(now) : String(Math.floor(now / 15000))) : '0';
    const useProvidedHvm = !searchActive && hvm && Array.isArray(hvm.topics);
    const effectiveFocusId = focusedSubjectId || (useProvidedHvm ? (hvm.focusedTopic?.id || '') : '');
    const baseKeyPrefix = `${gStamp}|${rStamp}|${effectiveFocusId}|${W}x${H}|${satLimit}|${nowKey}|` +
      (product ? `${hubLimit}|${options.relatedId || ''}|` : '') + (options.found ? `found:${options.found.join()}|` : '');
    let topicsKey = 'default';
    if (useProvidedHvm) {
      let th = 2166136261;
      for (let i = 0; i < hvm.topics.length; i += 1) {
        const t = hvm.topics[i];
        th = fnv1aHashStep(th, t?.id);
        th = fnv1aHashStep(th, t?.activeFactCount || 0);
        th = fnv1aHashStep(th, t?.conflictCount || 0);
        th = fnv1aHashStep(th, t?.label || '');
      }
      th = fnv1aHashStep(th, hvm.focusedTopic?.id || '');
      th = fnv1aHashStep(th, hvm.factSplitEnabled === true ? 'fs1' : 'fs0');
      const fSlices = Array.isArray(hvm.focusedTopic?.slices) ? hvm.focusedTopic.slices : [];
      let hashedEntries = 0;
      for (let si = 0; si < fSlices.length && hashedEntries < 16; si += 1) {
        const ents = Array.isArray(fSlices[si]?.entries) ? fSlices[si].entries : [];
        th = fnv1aHashStep(th, fSlices[si]?.slice || '');
        for (let ei = 0; ei < ents.length && hashedEntries < 16; ei += 1) {
          const e = ents[ei];
          th = fnv1aHashStep(th, e?.id || '');
          th = fnv1aHashStep(th, e?.title || '');
          th = fnv1aHashStep(th, e?.bodyText || '');
          th = fnv1aHashStep(th, e?.superseded ? 's1' : 's0');
          hashedEntries += 1;
        }
      }
      topicsKey = `h:${hvm.topics.length}:${th.toString(36)}`;
    }
    cacheKey = `${baseKeyPrefix}${topicsKey}`;
    const isDefaultFocusedHub = Boolean(
      useProvidedHvm
      && (focusedSubjectId || (hvm.focusedTopic?.id || '') === (hvm.topics[0]?.id || '')),
    );
    const isUnfilteredHvm = Boolean(
      useProvidedHvm
      && isDefaultFocusedHub
      && !hvm.query
      && (!hvm.activeFilter || hvm.activeFilter === 'all')
      && (!hvm.activeSliceFilter || hvm.activeSliceFilter === 'all')
      && hvm.hideSuperseded !== true
      && graph.factSplit !== true
      && !hvm.isEmpty,
    );
    if (isUnfilteredHvm) {
      defaultCacheKey = `${gStamp}|${rStamp}|${focusedSubjectId || ''}|${W}x${H}|${satLimit}|${nowKey}|default`;
    }
    cacheBucket = VISUAL_GRAPH_LAYOUT_CACHE.get(graph);
    if (cacheBucket) {
      cachedLayout = cacheBucket.get(cacheKey) || (defaultCacheKey ? cacheBucket.get(defaultCacheKey) : null) || null;
    }
  }

  let nodes;
  let nodeById;
  let allEdges;
  let viewBox;
  let fitScale;
  let contentBounds;
  let searchCorpusBySubject;
  let focusedId;
  let subjectCount;
  let totalSubjectCount;
  let liveResourceCount;
  let productIndex;
  // Recorded relations between two dots that have no line of their own.
  let between;
  // The height of the line between the two layers, when there is something of both.
  let ground = null;

  if (cachedLayout) {
    nodes = cachedLayout.baseNodes.map((bn) => ({ ...bn }));
    nodeById = new Map();
    for (let i = 0; i < nodes.length; i += 1) nodeById.set(nodes[i].id, nodes[i]);
    allEdges = cachedLayout.allEdges;
    viewBox = cachedLayout.viewBox;
    fitScale = cachedLayout.fitScale;
    contentBounds = cachedLayout.contentBounds;
    searchCorpusBySubject = cachedLayout.searchCorpusBySubject;
    focusedId = cachedLayout.focusedId;
    subjectCount = cachedLayout.subjectCount;
    totalSubjectCount = cachedLayout.totalSubjectCount;
    liveResourceCount = cachedLayout.liveResourceCount;
    productIndex = cachedLayout.productIndex;
    between = cachedLayout.between;
    ground = cachedLayout.ground;
  } else {
  const prohibited = collectProhibitedRecords(graph);
  const safeGraph = (prohibited.ids.size > 0 || prohibited.hasProhibited === true)
    ? filterProhibitedGraph(graph, prohibited.ids)
    : graph;
  const humanModel = (!searchActive && hvm && Array.isArray(hvm.topics))
    ? hvm
    : buildOntologyHumanModel(safeGraph, { subjectId: focusedSubjectId });

  let safeResourceGraph = null;
  if (resourceGraph && typeof resourceGraph === 'object') {
    const resProh = collectProhibitedRecords(resourceGraph);
    safeResourceGraph = (resProh.ids.size > 0 || resProh.hasProhibited === true)
      ? filterProhibitedGraph(resourceGraph, resProh.ids)
      : resourceGraph;
  }

  const topics = Array.isArray(humanModel?.topics) ? humanModel.topics : [];
  const rawNodesAll = Array.isArray(safeGraph?.nodes) ? safeGraph.nodes.filter((n) => n && typeof n === 'object') : [];
  const resNodesAll = Array.isArray(safeResourceGraph?.nodes) ? safeResourceGraph.nodes.filter((n) => n && typeof n === 'object') : [];
  const liveResourceSourceNodes = resNodesAll.some(isEphemeralResourceNode)
    ? resNodesAll.filter(isEphemeralResourceNode)
    : rawNodesAll.filter(isEphemeralResourceNode);

  if (!topics.length && !liveResourceSourceNodes.length) {
    return {
      isEmpty: true,
      width: W,
      height: H,
      viewBox: { x: 0, y: 0, width: W, height: H },
      fitScale: 1,
      contentBounds: { minX: 0, minY: 0, maxX: W, maxY: H },
      nodes: [],
      edges: [],
      selectedNodeId: null,
      selectedNode: null,
      focusedSubjectId: null,
      highlightedNodeIds: [],
      highlightedEdgeIds: [],
      subjectCount: 0,
      totalSubjectCount: 0,
      edgeCount: 0,
      liveResourceCount: 0,
      searchQuery: qClean,
      searchActive,
      searchMatchNodeIds: [],
      searchMatchCount: 0,
      searchTopMatchNodeId: null,
    };
  }

  const rawNodes = rawNodesAll;
  const rawEdges = Array.isArray(safeGraph?.edges) ? safeGraph.edges.filter((e) => e && typeof e === 'object') : [];
  const rawSnapshots = Array.isArray(safeGraph?.snapshots) ? safeGraph.snapshots.filter((s) => s && typeof s === 'object') : [];
  const rawOccurrences = Array.isArray(safeGraph?.occurrences) ? safeGraph.occurrences.filter((o) => o && typeof o === 'object') : [];
  const rawRefEdges = Array.isArray(safeGraph?.referenceEdges) ? safeGraph.referenceEdges.filter((e) => e && typeof e === 'object') : [];

  const rawNodeById = new Map();
  for (const n of rawNodes) if (n.id) rawNodeById.set(n.id, n);
  const snapshotById = new Map();
  for (const s of rawSnapshots) if (s.snapshotId) snapshotById.set(s.snapshotId, s);
  const occByRef = new Map();
  for (const o of rawOccurrences) if (o.refId) occByRef.set(o.refId, o);

  const topicIds = new Set(topics.map((t) => t.id));
  focusedId = (focusedSubjectId && topicIds.has(focusedSubjectId))
    ? focusedSubjectId
    : (humanModel?.focusedTopic?.id && topicIds.has(humanModel.focusedTopic.id)
      ? humanModel.focusedTopic.id
      : (topics[0]?.id || null));

  // Map arbitrary node/ref IDs to their owning visible topic ID
  const ownerSubjectOf = (id) => {
    if (!id) return null;
    if (topicIds.has(id)) return id;
    const occ = occByRef.get(id);
    if (occ) {
      const snap = occ.snapshotId ? snapshotById.get(occ.snapshotId) : null;
      if (snap?.subjectId && topicIds.has(snap.subjectId)) return snap.subjectId;
      if (occ.conceptId && topicIds.has(occ.conceptId)) return occ.conceptId;
    }
    const n = rawNodeById.get(id);
    if (!n) return null;
    if (n.subjectId && topicIds.has(n.subjectId)) return n.subjectId;
    if (n.about && topicIds.has(n.about)) return n.about;
    if (n.aboutConceptId && topicIds.has(n.aboutConceptId)) return n.aboutConceptId;
    if (n.snapshotId) {
      const snap = snapshotById.get(n.snapshotId);
      if (snap?.subjectId && topicIds.has(snap.subjectId)) return snap.subjectId;
    }
    return null;
  };

  // Determine layer & snippets & searchable text for each topic
  const rawNodesByTopicId = new Map();
  const addTopicRawNode = (tid, n) => {
    if (!tid || !topicIds.has(tid)) return;
    let list = rawNodesByTopicId.get(tid);
    if (!list) { list = []; rawNodesByTopicId.set(tid, list); }
    list.push(n);
  };
  for (const n of rawNodes) {
    if (n.subjectId) addTopicRawNode(n.subjectId, n);
    if (n.about && n.about !== n.subjectId) addTopicRawNode(n.about, n);
  }
  // The words a thing goes by: its names, and what is remembered of it as the person said it.
  const saidOf = new Map();
  for (const entry of Array.isArray(safeGraph.membrainLog) ? safeGraph.membrainLog : []) {
    if (!entry || entry.revertedAt) continue;
    const { messageSnippet, evidence } = entry.provenance || {};
    const said = [messageSnippet, ...(Array.isArray(evidence) ? evidence.map((one) => one?.quote) : [])].map(str).filter(Boolean);
    for (const item of Array.isArray(entry.added) ? entry.added : []) if (item?.collection === 'nodes') for (const words of said) pushMapList(saidOf, str(item.key), words);
  }
  const wordsOfFact = (n) => (n.type !== 'fact' || n.supersededBy || n.prohibited || putAwayOf(n) ? []
    : [n.displayFact, n.value, n.label].map(str).filter((txt, i, all) => txt && all.indexOf(txt) === i && !looksLikeInternalKey(txt)));
  // A memory of a part is found under the first subject that has the part, which is where the list keeps it.
  const wordsOfDot = (key) => { const n = str(key).startsWith('fact:') && rawNodeById.get(key.slice(5)); return n ? [...wordsOfFact(n), ...(saidOf.get(n.id) || [])] : []; };
  const wordsOfPart = new Map();
  const partsOfTopic = new Map();
  const topicOfPart = new Map();
  for (const o of rawOccurrences) {
    const concept = o.parentRef && rawNodeById.get(o.conceptId), owner = snapshotById.get(o.snapshotId)?.subjectId;
    if (!concept || !topicIds.has(owner)) continue;
    if (!topicOfPart.has(concept.id)) {
      topicOfPart.set(concept.id, owner);
      wordsOfPart.set(concept.id, [concept.label, ...(Array.isArray(concept.aliases) ? concept.aliases : [])].map(str).filter(Boolean));
    }
    let parts = partsOfTopic.get(owner);
    if (!parts) partsOfTopic.set(owner, parts = new Map());
    if (!parts.has(concept.id)) parts.set(concept.id, [str(o.label), ...wordsOfPart.get(concept.id)]);
  }
  for (const n of rawNodes) {
    if (!topicOfPart.has(n.about)) continue;
    const words = wordsOfFact(n);
    wordsOfPart.get(n.about).push(...words);
    partsOfTopic.get(topicOfPart.get(n.about)).get(n.about).push(...words, ...(words.length ? saidOf.get(n.id) || [] : []));
  }
  const topicLayerMap = new Map();
  // The layer a subject itself is recorded in. Only when nothing says so do its memories decide.
  const topicSide = new Map();
  searchCorpusBySubject = new Map();
  for (const t of topics) {
    const raw = rawNodeById.get(t.id);
    let phys = 0;
    let virt = 0;
    const corpus = [t.label];
    if (raw) {
      if (layerOf(raw.layer, raw.type) === 'physical') phys += 1;
      else virt += 1;
      if (Array.isArray(raw.aliases)) {
        for (const al of raw.aliases) if (str(al)) corpus.push(str(al));
      }
      if (str(raw.summary) && !looksLikeInternalKey(raw.summary)) corpus.push(str(raw.summary));
    }
    for (const n of rawNodesByTopicId.get(t.id) || []) {
      if (layerOf(n.layer, n.type) === 'physical') phys += 1;
      else virt += 1;
      const words = wordsOfFact(n);
      if (words.length || n.snapshotId) corpus.push(...words, ...(saidOf.get(n.id) || []));
    }
    for (const words of partsOfTopic.get(t.id)?.values() || []) corpus.push(...words);
    topicLayerMap.set(t.id, phys > 0 && virt > 0 ? 'mixed' : (phys > 0 ? 'physical' : 'virtual'));
    topicSide.set(t.id, raw && (str(raw.layer) === 'virtual' || layerOf(raw.layer, raw.type) === 'physical')
      ? layerOf(raw.layer, raw.type) : (phys > 0 ? 'physical' : 'virtual'));
    searchCorpusBySubject.set(t.id, corpus);
  }

  // Collect clean Korean top snippets per subject
  const snippetsBySubject = new Map();
  const focusedTopicObj = humanModel?.focusedTopic || null;
  if (focusedTopicObj?.id) {
    const slices = Array.isArray(focusedTopicObj.slices) ? focusedTopicObj.slices : [];
    const orderedSlices = [
      ...slices.filter((s) => s?.slice === 'present'),
      ...slices.filter((s) => s?.slice !== 'present'),
    ];
    const snips = [];
    for (const sl of orderedSlices) {
      for (const entry of Array.isArray(sl?.entries) ? sl.entries : []) {
        if (!entry || entry.superseded) continue;
        const txt = sanitizeHumanLabel(entry.title || entry.bodyText || '', '');
        if (txt && !looksLikeInternalKey(txt) && !snips.includes(txt)) {
          snips.push(txt);
          if (snips.length >= 3) break;
        }
      }
      if (snips.length >= 3) break;
    }
    snippetsBySubject.set(focusedTopicObj.id, snips);
  }
  for (const t of topics) {
    if (snippetsBySubject.has(t.id)) continue;
    const snips = [];
    for (const n of rawNodesByTopicId.get(t.id) || []) {
      if (n.type !== 'fact' || n.supersededBy || n.prohibited || putAwayOf(n)) continue;
      const cand = str(n.displayFact || n.value || n.label);
      if (!cand || looksLikeInternalKey(cand)) continue;
      if (!snips.includes(cand)) {
        snips.push(cand);
        if (snips.length >= 3) break;
      }
    }
    snippetsBySubject.set(t.id, snips);
  }

  // Build subject-to-subject edges (related + duplicate)
  const edgeMap = new Map();
  const upsertEdge = (a, b, kind, weight = 1, relation = null, link = null) => {
    if (!a || !b || a === b) return;
    const [u, v] = a < b ? [a, b] : [b, a];
    const key = `${kind}:${u}::${v}`;
    const existing = edgeMap.get(key);
    const said = link ? { source: a, target: b, ...link } : null;
    if (existing) {
      existing.weight += weight;
      if (said && !existing.links?.some(l => l.source === a && l.target === b && l.relation === said.relation && l.label === said.label)) {
        existing.links = [...(existing.links || []), said];
      }
      if (relation && !existing.relations.some(r => r.source === a && r.target === b && r.relation === relation)) {
        existing.relations.push({ source: a, target: b, relation });
      }
      return;
    }
    edgeMap.set(key, {
      id: `edge:${kind}:${u}:${v}`,
      source: relation ? a : u,
      target: relation ? b : v,
      ...(relation ? { relations: [{ source: a, target: b, relation }] } : {}),
      ...(said ? { links: [said] } : {}),
      kind,
      weight,
    });
  };
  // What the record itself says about the two, and which way. It never comes from two dots standing close.
  const linkOf = e => ({ relation: str(e.relation), label: sanitizeHumanLabel(e.label || e.relationLabel || '', '').slice(0, 40) });

  for (const e of rawEdges) {
    if (e.relation === 'supersedes' || e.relation === 'contradicts' || e.relation === 'discussed_at') continue;
    const s = ownerSubjectOf(e.source);
    const t = ownerSubjectOf(e.target);
    if (s && t && s !== t) upsertEdge(s, t, 'related', 1, productViews.has(graph) ? e.relation : null, productViews.has(graph) ? null : linkOf(e));
  }
  for (const e of rawRefEdges) {
    const s = ownerSubjectOf(e.sourceRef || e.source);
    const t = ownerSubjectOf(e.targetRef || e.target);
    if (s && t && s !== t) upsertEdge(s, t, 'related', 1, null, linkOf(e));
  }
  if (!productViews.has(graph) && Array.isArray(focusedTopicObj?.relatedSubjects)) {
    for (const rel of focusedTopicObj.relatedSubjects) {
      if (rel?.id && topicIds.has(rel.id) && rel.id !== focusedTopicObj.id) {
        upsertEdge(focusedTopicObj.id, rel.id, 'related', Number(rel.relationCount) || 1, null,
          rel.sharedLabel ? { relation: '', label: '', shared: rel.sharedLabel } : null);
      }
    }
  }
  if (Array.isArray(focusedTopicObj?.nearDuplicatePeers)) {
    for (const peer of focusedTopicObj.nearDuplicatePeers) {
      if (peer?.id && topicIds.has(peer.id) && peer.id !== focusedTopicObj.id) {
        upsertEdge(focusedTopicObj.id, peer.id, 'duplicate', 1);
      }
    }
  }
  // Detect near-duplicate edges across all visible topics cleanly
  const compactKeyToTopics = new Map();
  for (const t of topics) {
    const key = normSubjectCompact(t.label);
    if (!key) continue;
    let bucket = compactKeyToTopics.get(key);
    if (!bucket) { bucket = []; compactKeyToTopics.set(key, bucket); }
    bucket.push(t);
  }
  const dupPeerBySubject = new Map();
  for (const bucket of compactKeyToTopics.values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i += 1) {
      for (let j = i + 1; j < bucket.length; j += 1) {
        upsertEdge(bucket[i].id, bucket[j].id, 'duplicate', 1);
        if (!dupPeerBySubject.has(bucket[i].id)) dupPeerBySubject.set(bucket[i].id, { id: bucket[j].id, label: bucket[j].label });
        if (!dupPeerBySubject.has(bucket[j].id)) dupPeerBySubject.set(bucket[j].id, { id: bucket[i].id, label: bucket[i].label });
      }
    }
  }
  if (focusedTopicObj?.id && Array.isArray(focusedTopicObj.nearDuplicatePeers) && focusedTopicObj.nearDuplicatePeers.length) {
    dupPeerBySubject.set(focusedTopicObj.id, {
      id: focusedTopicObj.nearDuplicatePeers[0].id,
      label: focusedTopicObj.nearDuplicatePeers[0].label,
    });
  }

  // Cap visible hub topics for crisp readability & sub-millisecond layout.
  // When they do not all fit, what was looked for comes first, then what the record joins to the middle.
  const joined = new Set(topics.length > hubLimit
    ? [...edgeMap.values()].flatMap((e) => (e.source === focusedId ? [e.target] : e.target === focusedId ? [e.source] : [])) : []);
  const others = topics.filter((t) => t.id !== focusedId && t.id !== options.relatedId);
  const found = others.filter((t) => options.found?.includes(t.id)), rest = others.filter((t) => !options.found?.includes(t.id));
  const orderedTopics = [
    ...topics.filter((t) => t.id === focusedId),
    ...topics.filter((t) => t.id !== focusedId && t.id === options.relatedId),
    ...found,
    ...rest.filter((t) => joined.has(t.id)),
    ...rest.filter((t) => !joined.has(t.id)),
  ].slice(0, hubLimit);
  if (product && topics.length > orderedTopics.length) {
    const topicIds = new Set(topics.map(t => t.id));
    productIndex = {
      labels: topics.map(t => [t.id, t.label]),
      edges: [...edgeMap.values()].filter(e => e.relations?.length && topicIds.has(e.source) && topicIds.has(e.target)),
    };
  }
  const keptTopicIds = new Set(orderedTopics.map((t) => t.id));

  // Filter subject edges to kept topics
  const subjectEdges = [...edgeMap.values()].filter((e) => keptTopicIds.has(e.source) && keptTopicIds.has(e.target));
  const degreeMap = new Map();
  const neighborSetOf = (id) => {
    const out = new Set();
    for (const e of subjectEdges) {
      if (e.source === id) out.add(e.target);
      else if (e.target === id) out.add(e.source);
    }
    return out;
  };
  for (const e of subjectEdges) {
    degreeMap.set(e.source, (degreeMap.get(e.source) || 0) + 1);
    degreeMap.set(e.target, (degreeMap.get(e.target) || 0) + 1);
  }

  // Pre-collect focused subject's satellite candidates so dense hubs reserve clean radial space
  const satCandidates = [];
  if (focusedId && focusedTopicObj && focusedTopicObj.id === focusedId && satLimit > 0) {
    const seenFactLabels = new Set();
    const seenHeadingLabels = new Set();
    const seenPartLabels = new Set();
    const seenPartPlaces = new Set();
    const slices = Array.isArray(focusedTopicObj.slices) ? focusedTopicObj.slices : [];
    const orderedSlices = [
      ...slices.filter((s) => s?.slice === 'present'),
      ...slices.filter((s) => s?.slice !== 'present'),
    ];
    const facts = [], parts = [], headings = [];
    const add = (list, raw, seen, key, make) => {
      const label = sanitizeHumanLabel(raw || '', '');
      const dedupeKey = key ?? label;
      if (list.length >= 64 || !label || looksLikeInternalKey(label) || seen.has(dedupeKey)) return false;
      seen.add(dedupeKey);
      list.push({ subjectId: focusedId, label, snippet: label, hasConflict: false, ...make(label) });
      return true;
    };
    for (const sl of orderedSlices) {
      for (const entry of Array.isArray(sl?.entries) ? sl.entries : []) {
        if (!entry || entry.superseded) continue;
        // Within one snapshot, parts keep their own seat (ref, or parent + itemKey) so two same-named
        // devices both stand on the map; across snapshots/slices and in flat legacy part lists, names dedupe.
        const entryPartLabels = new Set();
        for (const part of Array.isArray(entry.parts) ? entry.parts : []) {
          const partLabel = sanitizeHumanLabel(part?.label || '', '');
          if (!partLabel || seenPartLabels.has(partLabel)) continue;
          const place = part.ref || (part.parentRef && part.itemKey ? `${part.parentRef}::${part.itemKey}` : null);
          const makePart = (label) => ({
            id: `sat:${part.itemKey || `part:${place || label}`}`,
            kind: 'part',
            itemKey: part.itemKey || null,
            layer: part.layer === 'physical' ? 'physical' : 'virtual',
            ref: part.ref || null,
            parentRef: part.parentRef || null,
            relation: part.relation || '',
            ...toldIn([part.provenance?.conversationId]),
          });
          if (place) {
            if (add(parts, partLabel, seenPartPlaces, place, makePart)) entryPartLabels.add(partLabel);
          } else {
            add(parts, partLabel, seenPartLabels, partLabel, makePart);
          }
        }
        for (const label of entryPartLabels) seenPartLabels.add(label);
        const isHeading = entry.kind === 'snapshot' || entry.kind === 'parts';
        add(isHeading ? headings : facts, entry.title, isHeading ? seenHeadingLabels : seenFactLabels, null, (label) => ({
          id: `sat:${entry.itemKey || label}`,
          kind: 'fact',
          itemKey: entry.itemKey || null,
          layer: entry.layer === 'physical' || entry.layer === 'virtual' ? entry.layer : (topicSide.get(focusedId) || 'virtual'),
          hasConflict: Boolean(entry.contradicts || entry.conflictKind === 'contradicts' || entry.conflictKind === 'protected_conflict'),
          ...(entry.aboutPart ? { aboutPart: entry.aboutPart } : {}),
          ...toldIn([entry.provenance?.conversationId]),
        }));
      }
    }
    // What the subject is made of keeps its seats however much is remembered of it: first what the memories shown are about, with all it is part of.
    // What stands across the ground line has rows of its own there and takes no seat from around the middle.
    const side = topicSide.get(focusedId) || 'virtual';
    const lineTo = (part) => {
      const line = [];
      for (let one = part; one && !line.includes(one); one = parts.find((other) => other.ref && other.ref === line[0].parentRef)) line.unshift(one);
      return line;
    };
    const seats = new Set(facts.slice(0, satLimit).flatMap(({ aboutPart }) => lineTo(aboutPart && parts.find((part) => part.itemKey === aboutPart))));
    const least = Math.max(Math.floor(satLimit / 2), Math.min(satLimit, seats.size));
    for (const part of parts) seats.add(part);
    const held = [...seats].slice(0, least);
    const across = held.filter((part) => part.layer !== side);
    // The line down to them comes out between the memories around the middle, so fewer of those stand there.
    let free = (across.length ? Math.min(satLimit, 4) : satLimit) - (held.length - across.length);
    const told = facts.filter((fact) => across.some((part) => part.itemKey === fact.aboutPart) || (free -= 1) >= 0).slice(0, satLimit);
    const kept = [...seats].slice(0, Math.max(least, satLimit - told.length));
    const usableHeadings = headings.filter((h) => !seenFactLabels.has(h.label) && !seenPartLabels.has(h.label));
    satCandidates.push(...told, ...parts.filter((part) => kept.includes(part)), ...usableHeadings.slice(0, Math.max(0, satLimit - told.length - kept.length)));
    for (const sat of told) {
      const part = sat.aboutPart && kept.find((other) => other.itemKey === sat.aboutPart);
      if (!part) { delete sat.aboutPart; continue; }
      sat.layer = part.layer;
      // The line to the part says what it is about.
      if (sat.label.startsWith(`${part.label} · `)) sat.name = sat.label.slice(part.label.length + 3);
    }
  }
  // What is of the same layer as the middle lies around it. The rest is given its place across the ground line at the end.
  const homeSide = focusedId ? (topicSide.get(focusedId) || 'virtual') : (liveResourceSourceNodes.some(isQuotaResourceNode) ? 'virtual' : 'physical');
  const groundBelow = homeSide !== 'physical';
  const apart = [];
  // A memory stays with what it is about, the subject or the one part the record names: a subject, a part and a device are the things that have a place of their own.
  const aroundMiddle = satCandidates.filter((sat) => (sat.kind === 'fact' && !sat.aboutPart) || sat.layer === homeSide);
  // One whose line comes from across the ground chooses first. One about a part that stands there too comes right after that part, and so beside it.
  const fromAcross = (sat) => Number(satCandidates.some((other) => sat.parentRef && other.ref === sat.parentRef && other.layer !== sat.layer));
  const homeSats = aroundMiddle.filter((sat) => !sat.aboutPart).sort((a, b) => fromAcross(b) - fromAcross(a))
    .flatMap((sat) => [sat, ...aroundMiddle.filter((other) => other.aboutPart && other.aboutPart === sat.itemKey)]);
  const homeTopic = (t) => (topicSide.get(t.id) || 'virtual') === homeSide;
  const denseSatHub = homeSats.length >= 5;
  const satCount = homeSats.length;
  const singleOrbit = orderedTopics.length === 1 ? Math.min(128, H * 0.31) : Math.min(82, H * 0.21);
  const denseBase = orderedTopics.length === 1
    ? Math.min(138, H * 0.33)
    : Math.min(96, Math.max(84, H * 0.22));
  const densityBoost = satCount >= 5 ? Math.min(24, (satCount - 4) * 5) : 0;
  const innerSatOrbit = denseBase + densityBoost * 0.4;
  const outerSatOrbit = innerSatOrbit + 32;

  // Deterministic Obsidian-style constellation positioning
  const cx = W * 0.5;
  const cy = H * 0.5;
  const padX = Math.min(82, W * 0.12);
  const padY = Math.min(54, H * 0.13);
  const focusedNeighbors = focusedId ? neighborSetOf(focusedId) : new Set();
  const innerPeers = orderedTopics.filter((t) => t.id !== focusedId && focusedNeighbors.has(t.id) && homeTopic(t));
  const outerPeers = orderedTopics.filter((t) => t.id !== focusedId && !focusedNeighbors.has(t.id) && homeTopic(t));
  const joinedAcross = homeSats.length < satCandidates.length || orderedTopics.some((t) => focusedNeighbors.has(t.id) && !homeTopic(t));
  // With something joined across the ground line, that side of the middle is left open for the lines.
  const turnOf = (idx, count, phase) => joinedAcross
    ? (groundBelow ? -1 : 1) * Math.PI / 2 + (idx % 2 ? 1 : -1) * Math.ceil(idx / 2) * Math.min(Math.PI / 3, (Math.PI * 1.2) / Math.max(1, count))
    : (-Math.PI / 2) + phase + (2 * Math.PI * idx) / Math.max(1, count);

  const hubPositions = new Map();
  const radiusXInner = denseSatHub
    ? Math.max(Math.min(W * 0.36, 330), outerSatOrbit + 78)
    : Math.min(W * 0.33, 310);
  const radiusYInner = denseSatHub
    ? Math.max(Math.min(H * 0.38, 195), outerSatOrbit * 0.86 + 66)
    : Math.min(H * 0.31, 138);
  const radiusXOuter = Math.max(Math.min(W * 0.44, 430), radiusXInner + 76);
  const radiusYOuter = Math.max(Math.min(H * 0.42, 235), radiusYInner + 50);

  if (focusedId) hubPositions.set(focusedId, { x: cx, y: cy });
  innerPeers.forEach((t, idx) => {
    const angle = turnOf(idx, innerPeers.length, 0);
    hubPositions.set(t.id, {
      x: cx + Math.cos(angle) * radiusXInner,
      y: cy + Math.sin(angle) * radiusYInner,
    });
  });
  outerPeers.forEach((t, idx) => {
    const phase = innerPeers.length > 0 ? Math.PI / Math.max(2, outerPeers.length) : 0;
    // Not straight behind the first of the inner ones.
    const angle = turnOf(joinedAcross && innerPeers.length ? idx + 1 : idx, outerPeers.length, phase);
    hubPositions.set(t.id, {
      x: cx + Math.cos(angle) * radiusXOuter,
      y: cy + Math.sin(angle) * radiusYOuter,
    });
  });

  // Lightweight deterministic spring relaxation (12 iterations) so connected clusters group nicely
  if (orderedTopics.length > 2) {
    const ids = orderedTopics.map((t) => t.id).filter((id) => hubPositions.has(id));
    const relaxMinX = Math.min(padX, cx - radiusXOuter - 24);
    const relaxMaxX = Math.max(W - padX, cx + radiusXOuter + 24);
    const relaxMinY = Math.min(padY, cy - radiusYOuter - 24);
    const relaxMaxY = Math.max(H - padY, cy + radiusYOuter + 24);
    for (let iter = 0; iter < 12; iter += 1) {
      const fx = new Map();
      const fy = new Map();
      for (const id of ids) { fx.set(id, 0); fy.set(id, 0); }
      for (let i = 0; i < ids.length; i += 1) {
        const aId = ids[i];
        const a = hubPositions.get(aId);
        for (let j = i + 1; j < ids.length; j += 1) {
          const bId = ids[j];
          const b = hubPositions.get(bId);
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          const dist = Math.hypot(dx, dy) || 1;
          const minDist = denseSatHub && (aId === focusedId || bId === focusedId)
            ? Math.round(outerSatOrbit + 72)
            : 112;
          if (dist < minDist * 1.9) {
            const rep = (minDist * minDist) / (dist * dist + 140);
            const ux = dx / dist;
            const uy = dy / dist;
            fx.set(aId, fx.get(aId) + ux * rep * 4.5);
            fy.set(aId, fy.get(aId) + uy * rep * 4.5);
            fx.set(bId, fx.get(bId) - ux * rep * 4.5);
            fy.set(bId, fy.get(bId) - uy * rep * 4.5);
          }
        }
      }
      for (const e of subjectEdges) {
        // One end may wait on the other side of the ground line.
        const a = hubPositions.get(e.source);
        const b = hubPositions.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 1;
        const desired = e.kind === 'duplicate'
          ? 124
          : (denseSatHub && (e.source === focusedId || e.target === focusedId) ? Math.round(outerSatOrbit + 86) : 168);
        const pull = (dist - desired) * 0.045;
        const ux = dx / dist;
        const uy = dy / dist;
        fx.set(e.source, fx.get(e.source) + ux * pull);
        fy.set(e.source, fy.get(e.source) + uy * pull);
        fx.set(e.target, fx.get(e.target) - ux * pull);
        fy.set(e.target, fy.get(e.target) - uy * pull);
      }
      for (const id of ids) {
        if (id === focusedId) continue;
        const pos = hubPositions.get(id);
        const gx = (cx - pos.x) * 0.015;
        const gy = (cy - pos.y) * 0.015;
        const dx = Math.max(-18, Math.min(18, fx.get(id) + gx));
        const dy = Math.max(-18, Math.min(18, fy.get(id) + gy));
        pos.x = Math.max(relaxMinX, Math.min(relaxMaxX, pos.x + dx));
        pos.y = Math.max(relaxMinY, Math.min(relaxMaxY, pos.y + dy));
      }
    }
  }

  // Build subject hub node records (base positions first; drag offsets apply after repulsion & viewBox fit)
  nodes = [];
  nodeById = new Map();
  for (const t of orderedTopics) {
    const basePos = hubPositions.get(t.id) || { x: cx, y: cy };
    const x = basePos.x;
    const y = basePos.y;
    const activeFacts = Number.isFinite(t.activeFactCount) ? t.activeFactCount : 0;
    const conflictCount = Number.isFinite(t.conflictCount) ? t.conflictCount : 0;
    const deg = degreeMap.get(t.id) || 0;
    const radius = Math.max(15, Math.min(24, 15 + Math.round(Math.min(5, activeFacts) * 1.1 + Math.min(4, deg) * 0.9)));
    const label = sanitizeHumanLabel(t.label, ONTOLOGY_HUMAN_MAP_TEXT.unnamedTopic);
    const peer = dupPeerBySubject.get(t.id) || null;
    const rec = {
      id: t.id,
      kind: 'subject',
      subjectId: t.id,
      itemKey: null,
      label,
      shortLabel: clipVisualGraphLabel(label, 18),
      ...(t.originalLabel ? { originalLabel: t.originalLabel } : {}),
      layer: topicLayerMap.get(t.id) || 'virtual',
      x,
      y,
      radius,
      activeFactCount: activeFacts,
      conflictCount,
      isFocused: t.id === focusedId,
      hasDuplicatePeer: Boolean(peer),
      mergePeer: peer,
      mergeNodeId: t.id === focusedTopicObj?.id ? (focusedTopicObj.mergeNodeId || t.id) : t.id,
      topSnippets: snippetsBySubject.get(t.id) || [],
      ...(t.talks ? { talks: t.talks } : {}),
    };
    (t.id === focusedId || homeTopic(t) ? nodes : apart).push(rec);
    nodeById.set(rec.id, rec);
  }

  const estimateLabelPx = estimateVisualGraphLabelPx;

  // Helper to compute outward radial satellite label placement from hub center
  const computeRadialSatLabel = (ux, uy, r) => {
    if (Math.abs(ux) > 0.35) {
      return {
        labelAnchor: ux > 0 ? 'start' : 'end',
        labelDx: (ux > 0 ? 1 : -1) * Math.round(r + 7 + Math.abs(ux) * 3),
        labelDy: Math.round(uy * 6 + 3.5),
      };
    }
    if (uy < 0) {
      return { labelAnchor: 'middle', labelDx: 0, labelDy: -(r + 8) };
    }
    return { labelAnchor: 'middle', labelDx: 0, labelDy: r + 14 };
  };

  // Add satellite nodes around the focused subject with dynamic dense-hub ring radius,
  // alternating inner/outer staggered rings when satelliteCount >= 5, and outward radial label
  // repulsion away from neighboring subject circles & duplicate/relation edges
  const satelliteEdges = [];
  const partLink = (upper, { id, relation }) => SAID_OF_THE_PART.has(relation)
    ? { source: id, target: upper, relation } : { source: upper, target: id, relation };
  between = (productViews.has(graph) ? graph.between || [] : []).filter(e => keptTopicIds.has(e.source) && keptTopicIds.has(e.target));
  const focusedHub = focusedId ? (nodeById.get(focusedId) || null) : null;
  if (focusedHub && satCandidates.length > 0) {
    const M = ONTOLOGY_GRAPH_LAYOUT_METRICS;
    // Precompute neighbor & focused hub label geometry once (eliminates thousands of redundant label width scans)
    const neighborHubs = nodes
      .filter((n) => n.kind === 'subject' && n.id !== focusedHub.id)
      .map((other) => {
        const oLblW = Math.ceil(estimateLabelPx(other.shortLabel, M.subjectFontSize) + 18);
        const oLy = other.y + other.radius + M.subjectLabelOffset;
        return {
          x: other.x,
          y: other.y,
          radius: other.radius,
          dupWeight: (other.id === focusedHub.mergePeer?.id || other.mergePeer?.id === focusedHub.id) ? 2.6 : 1.0,
          oMinX: other.x - oLblW * 0.5 - 6,
          oMaxX: other.x + oLblW * 0.5 + 6,
          oMinY: oLy - M.subjectFontSize - 6,
          oMaxY: oLy + 9,
          haloR: other.radius + 16,
        };
      });
    const fLblW = Math.ceil(estimateLabelPx(focusedHub.shortLabel, M.subjectFontSize) + 18);
    const fLy = focusedHub.y + focusedHub.radius + M.subjectLabelOffset;
    const fMinX = focusedHub.x - fLblW * 0.5 - 6;
    const fMaxX = focusedHub.x + fLblW * 0.5 + 6;
    const fMinY = fLy - M.subjectFontSize - 6;
    const fMaxY = fLy + 9;
    const satShortWidths = homeSats.map((sat) => Math.ceil(estimateLabelPx(clipVisualGraphLabel(sat.name || sat.label, 14), M.defaultFontSize) + 18));
    const incidentEdges = [];
    for (const e of subjectEdges) {
      if (e.source !== focusedHub.id && e.target !== focusedHub.id) continue;
      const otherId = e.source === focusedHub.id ? e.target : e.source;
      const other = nodeById.get(otherId);
      if (other && !apart.includes(other)) {
        const abx = other.x - focusedHub.x;
        const aby = other.y - focusedHub.y;
        incidentEdges.push({
          ax: focusedHub.x,
          ay: focusedHub.y,
          abx,
          aby,
          lenSq: abx * abx + aby * aby,
          edgeWeight: e.kind === 'duplicate' ? 4.5 : 1.5,
        });
      }
    }

    const pointToSegDistSq = (px, py, ax, ay, abx, aby, lenSq) => {
      if (lenSq < 1e-6) {
        const dx = px - ax;
        const dy = py - ay;
        return dx * dx + dy * dy;
      }
      const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
      const dx = px - (ax + t * abx);
      const dy = py - (ay + t * aby);
      return dx * dx + dy * dy;
    };

    const rectToCirclePenalty = (minX, minY, maxX, maxY, cx0, cy0, radius) => {
      const nearX = Math.max(minX, Math.min(cx0, maxX));
      const nearY = Math.max(minY, Math.min(cy0, maxY));
      const dx = cx0 - nearX;
      const dy = cy0 - nearY;
      const d2 = dx * dx + dy * dy;
      if (d2 >= radius * radius) return 0;
      const d = Math.sqrt(d2);
      return (radius - d) * (radius - d);
    };

    const rectToRectOverlapArea = (aMinX, aMinY, aMaxX, aMaxY, bMinX, bMinY, bMaxX, bMaxY) => {
      const ox = Math.min(aMaxX, bMaxX) - Math.max(aMinX, bMinX);
      if (ox <= 0) return 0;
      const oy = Math.min(aMaxY, bMaxY) - Math.max(aMinY, bMinY);
      return oy > 0 ? ox * oy : 0;
    };

    const underOf = (sat) => (sat.aboutPart ? satCandidates.find((other) => other.itemKey === sat.aboutPart)
      : sat.parentRef ? satCandidates.find((other) => other !== sat && other.ref === sat.parentRef) : null);
    const acrossOf = (sat) => underOf(sat) && underOf(sat).layer !== sat.layer;
    const scoreSatPlacement = (angle, ringOrbit, lblW, r, placedSats = [], sat = null) => {
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const orbitY = ringOrbit * (satCount >= 5 ? 0.86 : 0.82);
      const sx = focusedHub.x + ux * ringOrbit;
      const sy = focusedHub.y + uy * orbitY;
      const { labelAnchor, labelDx, labelDy } = computeRadialSatLabel(ux, uy, r);
      const bgX = labelAnchor === 'start'
        ? Math.round(labelDx - 7)
        : (labelAnchor === 'end' ? Math.round(labelDx - lblW + 7) : Math.round(labelDx - lblW / 2));
      const bgTop = Math.round(labelDy - M.defaultFontSize - 2);
      const lblH = Math.max(16, Math.ceil(labelDy + 5) - bgTop);
      const lMinX = sx + bgX;
      const lMaxX = lMinX + lblW;
      const lMinY = sy + bgTop;
      const lMaxY = lMinY + lblH;
      const lMinXp = lMinX - 6;
      const lMaxXp = lMaxX + 6;
      const lMinYp = lMinY - 4;
      const lMaxYp = lMaxY + 4;
      const lMidX = (lMinX + lMaxX) * 0.5;
      const lMidY = (lMinY + lMaxY) * 0.5;

      let penalty = 0;
      for (let i = 0; i < neighborHubs.length; i += 1) {
        const other = neighborHubs[i];
        const dupWeight = other.dupWeight;
        const cdx = sx - other.x;
        const cdy = sy - other.y;
        const safeCircleGap = other.radius + r + 48;
        const cd2 = cdx * cdx + cdy * cdy;
        if (cd2 < safeCircleGap * safeCircleGap) {
          const diff = safeCircleGap - Math.sqrt(cd2);
          penalty += diff * diff * 2.5 * dupWeight;
        }
        // Repel satellite label box from neighboring subject circle + halo
        penalty += rectToCirclePenalty(lMinXp, lMinYp, lMaxXp, lMaxYp, other.x, other.y, other.haloR) * 5.0 * dupWeight;
        // Repel satellite label box from neighboring subject's own label box (exact SVG pill bounds)
        const oOverlap = rectToRectOverlapArea(lMinXp, lMinYp, lMaxXp, lMaxYp, other.oMinX, other.oMinY, other.oMaxX, other.oMaxY);
        if (oOverlap > 0) penalty += (12000 + oOverlap * 12) * dupWeight;
      }

      // Repel satellite label box from focused hub's own label box
      const fOverlap = rectToRectOverlapArea(lMinXp, lMinYp, lMaxXp, lMaxYp, fMinX, fMinY, fMaxX, fMaxY);
      if (fOverlap > 0) penalty += 14000 + fOverlap * 14;

      // Repel satellite circle & label box from already-chosen satellites
      for (let i = 0; i < placedSats.length; i += 1) {
        const prev = placedSats[i];
        const sdx = sx - prev.x;
        const sdy = sy - prev.y;
        const minSatDist = r + prev.r + 30;
        const sd2 = sdx * sdx + sdy * sdy;
        if (sd2 < minSatDist * minSatDist) {
          const diff = minSatDist - Math.sqrt(sd2);
          penalty += diff * diff * 4.0;
        }
        const sOverlap = rectToRectOverlapArea(lMinXp, lMinYp, lMaxXp, lMaxYp, prev.lMinX - 6, prev.lMinY - 4, prev.lMaxX + 6, prev.lMaxY + 4);
        if (sOverlap > 0) penalty += 14000 + sOverlap * 14;
      }

      const satEdgeThresh = r + 24;
      const satEdgeThreshSq = satEdgeThresh * satEdgeThresh;
      for (let i = 0; i < incidentEdges.length; i += 1) {
        const edgeInfo = incidentEdges[i];
        const edgeWeight = edgeInfo.edgeWeight;
        const { ax, ay, abx, aby, lenSq } = edgeInfo;
        const dSq0 = pointToSegDistSq(sx, sy, ax, ay, abx, aby, lenSq);
        if (dSq0 < satEdgeThreshSq) {
          const diff = satEdgeThresh - Math.sqrt(dSq0);
          penalty += diff * diff * 3.0 * edgeWeight;
        }
        // Check left, center, and right sample points of the satellite label against the edge segment
        const dSqL = pointToSegDistSq(lMinX, lMidY, ax, ay, abx, aby, lenSq);
        if (dSqL < 484) {
          const diff = 22 - Math.sqrt(dSqL);
          penalty += diff * diff * 3.2 * edgeWeight;
        }
        const dSqM = pointToSegDistSq(lMidX, lMidY, ax, ay, abx, aby, lenSq);
        if (dSqM < 484) {
          const diff = 22 - Math.sqrt(dSqM);
          penalty += diff * diff * 3.2 * edgeWeight;
        }
        const dSqR = pointToSegDistSq(lMaxX, lMidY, ax, ay, abx, aby, lenSq);
        if (dSqR < 484) {
          const diff = 22 - Math.sqrt(dSqR);
          penalty += diff * diff * 3.2 * edgeWeight;
        }
      }

      // Mild tie-breaker favoring open lower-right / upper-right quadrants and avoiding top-left legend corner
      if (sy < focusedHub.y - ringOrbit * 0.45 && sx < focusedHub.x - ringOrbit * 0.25) {
        penalty += 18;
      }
      if (joinedAcross && satCount < 5) {
        const away = (focusedHub.y - sy) * (groundBelow ? 1 : -1);
        if (away < -8) penalty += 9000;
        // Its line comes from across the ground: beside the middle that line passes it by, and on the left it is clear of the names, which stand to the right of their points there.
        else if (acrossOf(sat)) penalty += Math.abs(away) * 24 + (sx > focusedHub.x ? 600 : 0);
      }
      const beside = sat?.aboutPart && placedSats.find((prev) => prev.itemKey === sat.aboutPart);
      if (beside) penalty += Math.hypot(sx - beside.x, sy - beside.y) * 40;
      return { penalty, sx, sy, lMinX, lMaxX, lMinY, lMaxY };
    };

    const chosenAngles = [];
    const chosenOrbits = [];
    if (satCount >= 5) {
      const steps = 36;
      let bestOffset = -Math.PI * 0.85;
      let bestScore = Infinity;
      for (let s = 0; s < steps; s += 1) {
        const offset = (-Math.PI * 0.85) + (2 * Math.PI * s) / steps;
        let total = 0;
        const placed = [];
        for (let idx = 0; idx < homeSats.length; idx += 1) {
          const sat = homeSats[idx];
          const angle = offset + (2 * Math.PI * idx) / satCount;
          const isOuterRing = (idx % 2 === 1);
          const ringOrbit = isOuterRing ? outerSatOrbit : innerSatOrbit;
          const r = sat.kind === 'part' ? 9 : 8;
          const res = scoreSatPlacement(angle, ringOrbit, satShortWidths[idx], r, placed);
          total += res.penalty;
          if (total >= bestScore) break;
          placed.push({ x: res.sx, y: res.sy, r, lMinX: res.lMinX, lMaxX: res.lMaxX, lMinY: res.lMinY, lMaxY: res.lMaxY });
        }
        if (total < bestScore) {
          bestScore = total;
          bestOffset = offset;
        }
      }
      for (let idx = 0; idx < homeSats.length; idx += 1) {
        chosenAngles.push(bestOffset + (2 * Math.PI * idx) / satCount);
        chosenOrbits.push((idx % 2 === 1) ? outerSatOrbit : innerSatOrbit);
      }
    } else {
      const steps = 36;
      const minAngSep = Math.min(Math.PI * 0.45, ((2 * Math.PI) / Math.max(2, satCount)) * 0.72);
      const angularDist = (a, b) => {
        const d = Math.abs(a - b) % (2 * Math.PI);
        return d > Math.PI ? (2 * Math.PI) - d : d;
      };
      const orbitMultipliers = [1, 1.32, 1.66];
      const placed = [];
      for (let idx = 0; idx < homeSats.length; idx += 1) {
        const sat = homeSats[idx];
        const r = sat.kind === 'part' ? 9 : 8;
        const satLblW = satShortWidths[idx];
        let bestAngle = (-Math.PI * 0.85) + (2 * Math.PI * idx) / Math.max(1, satCount);
        let bestOrbit = singleOrbit;
        let bestScore = Infinity;
        let bestPlaced = null;
        for (let oi = 0; oi < orbitMultipliers.length; oi += 1) {
          const candOrbit = singleOrbit * orbitMultipliers[oi];
          const orbitCost = oi * 140;
          for (let s = 0; s < steps; s += 1) {
            const cand = (-Math.PI * 0.85) + (2 * Math.PI * s) / steps;
            let sepPenalty = 0;
            for (const prev of chosenAngles) {
              const ad = angularDist(cand, prev);
              if (ad < minAngSep) {
                const deficit = minAngSep - ad;
                sepPenalty += 12000 + deficit * deficit * 6000;
              }
            }
            if (sepPenalty + orbitCost >= bestScore) continue;
            const res = scoreSatPlacement(cand, candOrbit, satLblW, r, placed, sat);
            const score = res.penalty + sepPenalty + orbitCost;
            if (score < bestScore) {
              bestScore = score;
              bestAngle = cand;
              bestOrbit = candOrbit;
              bestPlaced = { itemKey: sat.itemKey, x: res.sx, y: res.sy, r, lMinX: res.lMinX, lMaxX: res.lMaxX, lMinY: res.lMinY, lMaxY: res.lMaxY };
            }
          }
        }
        chosenAngles.push(bestAngle);
        chosenOrbits.push(bestOrbit);
        if (bestPlaced) placed.push(bestPlaced);
      }
    }

    satCandidates.forEach((sat) => {
      const idx = homeSats.indexOf(sat);
      const angle = chosenAngles[idx] ?? ((-Math.PI * 0.85) + (2 * Math.PI * idx) / Math.max(1, satCount));
      const isOuterRing = satCount >= 5 && (idx % 2 === 1);
      const ringOrbit = chosenOrbits[idx] ?? (satCount >= 5 ? (isOuterRing ? outerSatOrbit : innerSatOrbit) : singleOrbit);
      const ux = Math.cos(angle);
      const uy = Math.sin(angle);
      const orbitX = ringOrbit;
      const orbitY = ringOrbit * (satCount >= 5 ? 0.86 : 0.82);
      const x = focusedHub.x + ux * orbitX;
      const y = focusedHub.y + uy * orbitY;
      const r = sat.kind === 'part' ? 9 : 8;
      const { labelAnchor, labelDx, labelDy } = computeRadialSatLabel(ux, uy, r);

      const satRec = {
        id: sat.id,
        kind: sat.kind,
        subjectId: sat.subjectId,
        itemKey: sat.itemKey,
        label: sat.label,
        ...(sat.name ? { name: sat.name } : {}),
        shortLabel: clipVisualGraphLabel(sat.name || sat.label, 14),
        layer: sat.layer,
        x,
        y,
        radius: r,
        labelDx,
        labelDy,
        labelAnchor,
        ...(idx < 0 ? { labelAnchor: 'middle', labelDx: 0, labelDy: groundBelow ? r + 14 : -(r + 8) } : {}),
        satelliteRing: idx >= 0 && satCount >= 5 ? (isOuterRing ? 'outer' : 'inner') : 'single',
        satelliteOrbit: Math.round(ringOrbit),
        activeFactCount: sat.kind === 'fact' ? 1 : 0,
        conflictCount: sat.hasConflict ? 1 : 0,
        isFocused: false,
        hasDuplicatePeer: false,
        mergePeer: null,
        mergeNodeId: focusedHub.mergeNodeId,
        topSnippets: [sat.snippet],
        words: sat.kind === 'part' ? wordsOfPart.get(occByRef.get(sat.ref)?.conceptId) || [] : wordsOfDot(sat.itemKey),
        ...(sat.talks ? { talks: sat.talks } : {}),
      };
      (idx < 0 ? apart : nodes).push(satRec);
      nodeById.set(satRec.id, satRec);
      // The part it was recorded under may be on the map as well. Around the middle the line to the subject then only says it
      // belongs there; across the ground line it is drawn from that part, as it was recorded.
      const under = underOf(sat);
      const fromUnder = under && (idx < 0 || sat.aboutPart || acrossOf(sat));
      satelliteEdges.push({
        id: `edge:${sat.kind}:${focusedId}:${sat.id}`,
        source: fromUnder ? under.id : focusedId,
        target: sat.id,
        kind: sat.kind,
        weight: 1,
        ...(sat.kind === 'part' && (fromUnder || !under) && sat.relation && sat.relation !== 'contains'
          ? { links: [partLink(fromUnder ? under.id : focusedId, sat)] } : {}),
      });
      if (under && !fromUnder) between.push(partLink(under.id, sat));
    });
  }

  // Enrich constellation with live ephemeral physical machine & expiring quota nodes
  const liveResourceNodes = [];
  if (liveResourceSourceNodes.length > 0) {
    const { resets: resetFactByRes, states: stateFactByRes, capacities } = indexResourceFacts(liveResourceSourceNodes);

    const machineSpecs = [];
    const quotaSpecs = [];
    const seenResIds = new Set();
    for (const rn of liveResourceSourceNodes) {
      if (rn.type === 'fact' || isProhibitedMemoryNode(rn)) continue;
      const id = str(rn.id);
      if (!id || seenResIds.has(id) || nodeById.has(id)) continue;
      seenResIds.add(id);

      if (isMachineResourceNode(rn)) {
        const label = sanitizeHumanLabel(rn.label, A.resourceTimelineMachineDefaultLabel);
        const metricsLine = formatMachineMetricsSummary(rn, A);
        const stateFact = stateFactByRes.get(id);
        const textDesc = sanitizeHumanLabel(rn.summary || rn.body || rn.value || stateFact?.value || stateFact?.summary || '', '');
        const liveStatus = metricsLine || textDesc || label;
        const liveDetail = metricsLine ? dedupeMachineDetailText(metricsLine, textDesc) : '';
        const compactSub = metricsLine
          ? metricsLine.split(' · ').slice(0, 2).join(' · ')
          : A.resourceTimelineLiveBadge;
        machineSpecs.push({
          id,
          kind: 'resource-machine',
          layer: 'physical',
          label,
          shortLabel: clipVisualGraphLabel(label, 14),
          subLabel: clipVisualGraphLabel(compactSub, 22),
          liveStatus,
          liveDetail,
          liveBadge: A.resourceTimelineLiveBadge,
          perishable: false,
          resetsAt: null,
          resetsAtMs: Number.MAX_SAFE_INTEGER,
          remainingPct: null,
          countdownText: '',
          topSnippets: [liveStatus, ...(liveDetail ? [liveDetail] : [])].filter(Boolean),
          radius: 13,
        });
      } else if (isQuotaResourceNode(rn)) {
        const label = sanitizeHumanLabel(rn.label, A.resourceTimelineQuotaDefaultLabel);
        const resetFact = resetFactByRes.get(id);
        const { reference, staleHint, isFutureReset, resetsAt, resetsAtMs, remainingPct, omitSavedBalance,
          dateText, fallbackText, perishable } = quotaDisplayContext(rn, resetFact, capacities.get(id));
        const remainingText = remainingPct != null ? A.resourceTimelineRemainingPct(remainingPct) : '';
        const countdownText = resetsAt && !reference ? formatResourceCountdown(resetsAt, now, A) : '';
        const liveBadge = reference?.badge ?? (isFutureReset ? A.resourceTimelinePerishableBadge : A.resourceTimelineLiveBadge);
        const parts = [countdownText, remainingText, dateText].filter(Boolean);
        const liveStatus = parts.length ? parts.join(' · ') : (fallbackText || label);
        const liveDetail = parts.length
          ? dedupeQuotaDetailText(liveStatus, fallbackText, { label, badge: liveBadge, staleHint, omitSavedBalance })
          : '';
        const subLabel = (remainingText && countdownText)
          ? `${remainingText} · ${countdownText}`
          : (countdownText || remainingText || liveBadge);
        quotaSpecs.push({
          id,
          kind: 'resource-quota',
          layer: 'virtual',
          label,
          shortLabel: clipVisualGraphLabel(label, 14),
          subLabel: clipVisualGraphLabel(subLabel, 30),
          liveStatus,
          liveDetail,
          liveBadge,
          perishable,
          resetsAt: resetsAt || null,
          resetsAtMs: Number.isFinite(resetsAtMs) ? resetsAtMs : Number.MAX_SAFE_INTEGER,
          remainingPct,
          countdownText,
          topSnippets: [liveStatus, ...(liveDetail ? [liveDetail] : [])].filter(Boolean),
          radius: 12,
        });
      }
    }

    quotaSpecs.sort((a, b) => (a.resetsAtMs - b.resetsAtMs) || (a.id < b.id ? -1 : 1));
    const chosenResources = [...machineSpecs.slice(0, 2), ...quotaSpecs.slice(0, 4)].slice(0, 6);

    if (chosenResources.length > 0) {
      const rx = Math.max(Math.min(W * 0.44, W * 0.5 - 64), radiusXOuter + 52);
      const ry = Math.max(Math.min(H * 0.38, H * 0.5 - 48), radiusYOuter * 0.85);
      const homeResources = chosenResources.filter((spec) => spec.layer === homeSide);
      // With a ground line in the map they keep to their own side of the middle and do not push it away.
      const twoLayers = apart.length > 0 || homeResources.length < chosenResources.length;
      const arcStart = -Math.PI * (twoLayers && !groundBelow ? 0.04 : 0.36);
      const arcEnd = Math.PI * (twoLayers && groundBelow ? 0.04 : 0.36);

      chosenResources.forEach((spec) => {
        const idx = homeResources.indexOf(spec);
        const ratio = homeResources.length < 2 ? 0.25 : idx / (homeResources.length - 1);
        const angle = arcStart + (arcEnd - arcStart) * ratio;
        const x = cx + Math.cos(angle) * rx;
        const y = cy + Math.sin(angle) * ry;
        const resRec = {
          id: spec.id,
          kind: spec.kind,
          subjectId: null,
          itemKey: null,
          label: spec.label,
          shortLabel: spec.shortLabel,
          subLabel: spec.subLabel,
          liveStatus: spec.liveStatus,
          liveDetail: spec.liveDetail,
          liveBadge: spec.liveBadge,
          perishable: spec.perishable,
          resetsAt: spec.resetsAt,
          remainingPct: spec.remainingPct,
          countdownText: spec.countdownText,
          isLiveResource: true,
          ephemeral: true,
          layer: spec.layer,
          x,
          y,
          radius: spec.radius,
          activeFactCount: 0,
          conflictCount: 0,
          isFocused: false,
          hasDuplicatePeer: false,
          mergePeer: null,
          mergeNodeId: null,
          topSnippets: spec.topSnippets,
        };
        (idx < 0 ? apart : nodes).push(resRec);
        liveResourceNodes.push(resRec);
        nodeById.set(resRec.id, resRec);
      });
      // No line from a topic to this computer, or from it to a limit: nothing records the one, and the other belongs to an account.
    }
  }

  const M = ONTOLOGY_GRAPH_LAYOUT_METRICS;

  // Precompute invariant label pill width/fontSize/sublabel metadata once per node (eliminates repeated char scans).
  const labelMetaOf = (n) => {
    const fontSize = n.kind === 'subject'
      ? M.subjectFontSize
      : (n.isLiveResource ? M.liveResourceFontSize : M.defaultFontSize);
    const hasSub = Boolean(n.isLiveResource && n.subLabel);
    const primaryW = estimateLabelPx(n.shortLabel, fontSize);
    const subW = hasSub ? estimateLabelPx(n.subLabel, M.subLabelFontSize) : 0;
    const bgW = Math.ceil(Math.max(primaryW, subW) + 18);
    return { fontSize, hasSub, bgW };
  };
  const nodeLabelMeta = nodes.map(labelMetaOf);
  const nodeMetaByRef = new Map();
  for (let i = 0; i < nodes.length; i += 1) nodeMetaByRef.set(nodes[i], nodeLabelMeta[i]);

  // Matches rendered SVG label background rect geometry in EGDeskSurfaceOntology.mjs
  // (primary + optional sublabel width + 18px pill padding, exact anchor offsets and vertical bounds).
  const computeNodeLabelBox = (n, meta = nodeMetaByRef.get(n)) => {
    const fontSize = meta ? meta.fontSize : (n.kind === 'subject' ? M.subjectFontSize : (n.isLiveResource ? M.liveResourceFontSize : M.defaultFontSize));
    const hasSub = meta ? meta.hasSub : Boolean(n.isLiveResource && n.subLabel);
    const bgW = meta ? meta.bgW : Math.ceil(Math.max(estimateLabelPx(n.shortLabel, fontSize), hasSub ? estimateLabelPx(n.subLabel, M.subLabelFontSize) : 0) + 18);
    const lx = Number.isFinite(n.labelDx) ? n.labelDx : 0;
    const ly = resolveOntologyGraphLabelY(n);
    const anchor = n.labelAnchor || 'middle';
    const bgX = anchor === 'start'
      ? Math.round(lx - 7)
      : (anchor === 'end' ? Math.round(lx - bgW + 7) : Math.round(lx - bgW / 2));
    const bgTop = Math.round(ly - fontSize - 2);
    const bgBottom = hasSub ? Math.ceil(ly + M.subLabelLineGap + 7) : Math.ceil(ly + 5);
    const bgH = Math.max(16, bgBottom - bgTop);
    return {
      minX: n.x + bgX,
      maxX: n.x + bgX + bgW,
      minY: n.y + bgTop,
      maxY: n.y + bgTop + bgH,
    };
  };

  const refreshSatelliteLabels = () => {
    if (!focusedHub) return;
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (n.kind !== 'fact' && n.kind !== 'part') continue;
      const vx = n.x - focusedHub.x;
      const vy = n.y - focusedHub.y;
      const len = Math.hypot(vx, vy) || 1;
      const { labelAnchor, labelDx, labelDy } = computeRadialSatLabel(vx / len, vy / len, n.radius);
      n.labelAnchor = labelAnchor;
      n.labelDx = labelDx;
      n.labelDy = labelDy;
    }
  };

  // Deterministic post-layout circle + label-AABB + label-dot repulsion pass across ALL nodes
  // (subject, satellite, resource-machine, resource-quota).
  // Enforces dist >= rA + rB + 26 (strictly >= rA + rB + 22), vertical sublabel clearance below
  // live resources, zero label-label AABB overlap (with CJK-accurate width + margin), and zero
  // label-vs-other-node-dot overlap while staying compact, deterministic, and bounded.
  if (nodes.length > 1) {
    const isSatNode = (n) => n.kind === 'fact' || n.kind === 'part';
    const LABEL_GAP_X = 12;
    const LABEL_GAP_Y = 8;
    const DOT_LABEL_PAD = 10;
    const MAX_LABEL_STEP = 26;
    const labelBoxes = new Array(nodes.length);
    for (let i = 0; i < nodes.length; i += 1) {
      labelBoxes[i] = { minX: 0, maxX: 0, minY: 0, maxY: 0 };
    }

    const fillLabelBoxes = () => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        const meta = nodeLabelMeta[i];
        const lx = Number.isFinite(n.labelDx) ? n.labelDx : 0;
        const ly = resolveOntologyGraphLabelY(n);
        const anchor = n.labelAnchor || 'middle';
        const bgW = meta.bgW;
        const bgX = anchor === 'start'
          ? Math.round(lx - 7)
          : (anchor === 'end' ? Math.round(lx - bgW + 7) : Math.round(lx - bgW / 2));
        const bgTop = Math.round(ly - meta.fontSize - 2);
        const bgBottom = meta.hasSub ? Math.ceil(ly + M.subLabelLineGap + 7) : Math.ceil(ly + 5);
        const bgH = Math.max(16, bgBottom - bgTop);
        const box = labelBoxes[i];
        box.minX = n.x + bgX;
        box.maxX = box.minX + bgW;
        box.minY = n.y + bgTop;
        box.maxY = box.minY + bgH;
      }
    };

    const pairWeights = (a, b) => {
      if (a.isFocused) return [0, 1];
      if (b.isFocused) return [1, 0];
      if (isSatNode(a) && b.kind === 'subject') return [0.25, 0.75];
      if (isSatNode(b) && a.kind === 'subject') return [0.75, 0.25];
      if (isSatNode(a) && b.isLiveResource) return [0.2, 0.8];
      if (isSatNode(b) && a.isLiveResource) return [0.8, 0.2];
      return [0.5, 0.5];
    };

    const maxRepulsionIters = nodes.length > 16 ? 160 : 64;
    for (let iter = 0; iter < maxRepulsionIters; iter += 1) {
      let maxPush = 0;
      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const baseGap = (a.kind === 'subject' && b.kind === 'subject')
            ? 36
            : ((a.isLiveResource || b.isLiveResource) ? 34 : 26);
          const minDist = a.radius + b.radius + baseGap;
          const d2 = dx * dx + dy * dy;
          let wa = 0.5;
          let wb = 0.5;
          let weightsReady = false;
          if (d2 < minDist * minDist) {
            [wa, wb] = pairWeights(a, b);
            weightsReady = true;
            const dist = Math.sqrt(d2);
            let ux = 0;
            let uy = 0;
            if (dist < 0.001) {
              const fallbackAngle = (((i * 17 + j * 31) % 360) * Math.PI) / 180;
              ux = Math.cos(fallbackAngle);
              uy = Math.sin(fallbackAngle);
            } else {
              ux = dx / dist;
              uy = dy / dist;
            }
            const push = (minDist - dist) + 0.5;
            a.x -= ux * push * wa;
            a.y -= uy * push * wa;
            b.x += ux * push * wb;
            b.y += uy * push * wb;
            if (push > maxPush) maxPush = push;
          }

          // Vertical sublabel clearance below live resource nodes (e.g. 로컬 컴퓨터 CPU/RAM line)
          if (a.isLiveResource && Math.abs(b.x - a.x) < 116) {
            const vGap = b.y - a.y;
            const minVGap = a.radius + b.radius + 53;
            if (vGap >= -4 && vGap < minVGap) {
              if (!weightsReady) { [wa, wb] = pairWeights(a, b); weightsReady = true; }
              const vPush = (minVGap - vGap) + 0.5;
              a.y -= vPush * wa;
              b.y += vPush * wb;
              if (vPush > maxPush) maxPush = vPush;
            }
          } else if (b.isLiveResource && Math.abs(a.x - b.x) < 116) {
            const vGap = a.y - b.y;
            const minVGap = a.radius + b.radius + 53;
            if (vGap >= -4 && vGap < minVGap) {
              if (!weightsReady) { [wa, wb] = pairWeights(a, b); weightsReady = true; }
              const vPush = (minVGap - vGap) + 0.5;
              b.y -= vPush * wb;
              a.y += vPush * wa;
              if (vPush > maxPush) maxPush = vPush;
            }
          }
        }
      }

      // Sync outward radial satellite labels before checking label AABB & label-dot collisions
      refreshSatelliteLabels();
      fillLabelBoxes();

      for (let i = 0; i < nodes.length; i += 1) {
        const a = nodes[i];
        const la = labelBoxes[i];
        const dotAR = a.radius + DOT_LABEL_PAD;
        for (let j = i + 1; j < nodes.length; j += 1) {
          const b = nodes[j];
          const lb = labelBoxes[j];
          const dotBR = b.radius + DOT_LABEL_PAD;

          // 1) Label AABB vs Label AABB separation
          const lOx = Math.min(la.maxX, lb.maxX) - Math.max(la.minX, lb.minX) + LABEL_GAP_X;
          const lOy = lOx > 0 ? (Math.min(la.maxY, lb.maxY) - Math.max(la.minY, lb.minY) + LABEL_GAP_Y) : 0;
          let wa = 0.5;
          let wb = 0.5;
          let weightsReady = false;
          if (lOx > 0 && lOy > 0) {
            [wa, wb] = pairWeights(a, b);
            weightsReady = true;
            const laMidX = (la.minX + la.maxX) * 0.5;
            const laMidY = (la.minY + la.maxY) * 0.5;
            const lbMidX = (lb.minX + lb.maxX) * 0.5;
            const lbMidY = (lb.minY + lb.maxY) * 0.5;
            if (lOy * 1.55 <= lOx) {
              const step = Math.min(MAX_LABEL_STEP, lOy * 0.65 + 0.5);
              const dir = Math.abs(lbMidY - laMidY) > 0.5
                ? (lbMidY >= laMidY ? 1 : -1)
                : (b.y !== a.y ? (b.y > a.y ? 1 : -1) : ((i + j) % 2 === 0 ? 1 : -1));
              a.y -= dir * step * wa;
              b.y += dir * step * wb;
              la.minY -= dir * step * wa;
              la.maxY -= dir * step * wa;
              lb.minY += dir * step * wb;
              lb.maxY += dir * step * wb;
              if (step > maxPush) maxPush = step;
            } else {
              const step = Math.min(MAX_LABEL_STEP, lOx * 0.65 + 0.5);
              const dir = Math.abs(lbMidX - laMidX) > 0.5
                ? (lbMidX >= laMidX ? 1 : -1)
                : (b.x !== a.x ? (b.x > a.x ? 1 : -1) : ((i + j) % 2 === 0 ? 1 : -1));
              a.x -= dir * step * wa;
              b.x += dir * step * wb;
              la.minX -= dir * step * wa;
              la.maxX -= dir * step * wa;
              lb.minX += dir * step * wb;
              lb.maxX += dir * step * wb;
              if (step > maxPush) maxPush = step;
            }
          }

          // 2) Label AABB of A vs Node dot of B
          const abOx = Math.min(la.maxX, b.x + dotBR) - Math.max(la.minX, b.x - dotBR);
          const abOy = abOx > 0 ? (Math.min(la.maxY, b.y + dotBR) - Math.max(la.minY, b.y - dotBR)) : 0;
          if (abOx > 0 && abOy > 0) {
            if (!weightsReady) { [wa, wb] = pairWeights(a, b); weightsReady = true; }
            const curLaMidX = (la.minX + la.maxX) * 0.5;
            const curLaMidY = (la.minY + la.maxY) * 0.5;
            if (abOy * 1.4 <= abOx) {
              const step = Math.min(MAX_LABEL_STEP, abOy * 0.7 + 0.5);
              const dir = curLaMidY >= a.y ? (b.y >= a.y ? 1 : -1) : (b.y < curLaMidY ? -1 : 1);
              a.y -= dir * step * wa;
              b.y += dir * step * wb;
              la.minY -= dir * step * wa;
              la.maxY -= dir * step * wa;
              lb.minY += dir * step * wb;
              lb.maxY += dir * step * wb;
              if (step > maxPush) maxPush = step;
            } else {
              const step = Math.min(MAX_LABEL_STEP, abOx * 0.7 + 0.5);
              const dir = b.x < curLaMidX ? -1 : 1;
              a.x -= dir * step * wa;
              b.x += dir * step * wb;
              la.minX -= dir * step * wa;
              la.maxX -= dir * step * wa;
              lb.minX += dir * step * wb;
              lb.maxX += dir * step * wb;
              if (step > maxPush) maxPush = step;
            }
          }

          // 3) Label AABB of B vs Node dot of A
          const baOx = Math.min(lb.maxX, a.x + dotAR) - Math.max(lb.minX, a.x - dotAR);
          const baOy = baOx > 0 ? (Math.min(lb.maxY, a.y + dotAR) - Math.max(lb.minY, a.y - dotAR)) : 0;
          if (baOx > 0 && baOy > 0) {
            if (!weightsReady) { [wa, wb] = pairWeights(a, b); weightsReady = true; }
            const curLbMidX = (lb.minX + lb.maxX) * 0.5;
            const curLbMidY = (lb.minY + lb.maxY) * 0.5;
            if (baOy * 1.4 <= baOx) {
              const step = Math.min(MAX_LABEL_STEP, baOy * 0.7 + 0.5);
              const dir = curLbMidY >= b.y ? (a.y >= b.y ? 1 : -1) : (a.y < curLbMidY ? -1 : 1);
              b.y -= dir * step * wb;
              a.y += dir * step * wa;
              lb.minY -= dir * step * wb;
              lb.maxY -= dir * step * wb;
              la.minY += dir * step * wa;
              la.maxY += dir * step * wa;
              if (step > maxPush) maxPush = step;
            } else {
              const step = Math.min(MAX_LABEL_STEP, baOx * 0.7 + 0.5);
              const dir = a.x < curLbMidX ? -1 : 1;
              b.x -= dir * step * wb;
              a.x += dir * step * wa;
              lb.minX -= dir * step * wb;
              lb.maxX -= dir * step * wb;
              la.minX += dir * step * wa;
              la.maxX += dir * step * wa;
              if (step > maxPush) maxPush = step;
            }
          }
        }
      }
      if (maxPush < 0.05) break;
    }
  }

  // Final refresh of satellite outward radial label offsets so labels stay strictly outside the hub vector
  refreshSatelliteLabels();

  // W5-03: Post-repulsion satellite pill bounding-box collision avoidance against ALL visible subject,
  // live-resource, and sibling satellite labels + circles so dense hubs never occlude adjacent labels.
  if (focusedHub && nodes.length > 1) {
    const satEntries = [];
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      if (n.kind === 'fact' || n.kind === 'part') satEntries.push({ node: n, index: i, meta: nodeLabelMeta[i] });
    }
    if (satEntries.length > 0) {
      const SAT_PAD_X = 6;
      const SAT_PAD_Y = 4;
      const evalSatCandidate = (sat, satMeta, cx0, cy0, labelCfg, otherBoxes, cutoff = Infinity) => {
        const vx = cx0 - focusedHub.x;
        const vy = cy0 - focusedHub.y;
        const dot = vx * labelCfg.labelDx + vy * labelCfg.labelDy;
        if (!(dot > 0)) return Infinity;
        if (labelCfg.labelAnchor === 'start' && !(labelCfg.labelDx > 0)) return Infinity;
        if (labelCfg.labelAnchor === 'end' && !(labelCfg.labelDx < 0)) return Infinity;
        const bgW = satMeta.bgW;
        const lx = labelCfg.labelDx;
        const ly = labelCfg.labelDy;
        const anchor = labelCfg.labelAnchor || 'middle';
        const bgX = anchor === 'start'
          ? Math.round(lx - 7)
          : (anchor === 'end' ? Math.round(lx - bgW + 7) : Math.round(lx - bgW / 2));
        const bgTop = Math.round(ly - satMeta.fontSize - 2);
        const bgH = Math.max(16, Math.ceil(ly + 5) - bgTop);
        const lbMinX = cx0 + bgX;
        const lbMaxX = lbMinX + bgW;
        const lbMinY = cy0 + bgTop;
        const lbMaxY = lbMinY + bgH;

        let penalty = 0;
        for (let i = 0; i < otherBoxes.length; i += 1) {
          const item = otherBoxes[i];
          const o = item.node;
          if (o === sat) continue;
          const dx = cx0 - o.x;
          const dy = cy0 - o.y;
          const minDist = sat.radius + o.radius + (o.isFocused ? 42 : 28);
          const d2 = dx * dx + dy * dy;
          if (d2 < minDist * minDist) {
            const diff = minDist - Math.sqrt(d2);
            penalty += 6000 + diff * diff * 10;
            if (penalty >= cutoff) return penalty;
          }
          const ob = item.box;
          const ox = Math.min(lbMaxX, ob.maxX) - Math.max(lbMinX, ob.minX) + SAT_PAD_X;
          if (ox > 0) {
            const oy = Math.min(lbMaxY, ob.maxY) - Math.max(lbMinY, ob.minY) + SAT_PAD_Y;
            if (oy > 0) {
              penalty += 25000 + ox * oy * 20;
              if (penalty >= cutoff) return penalty;
            }
          }
          const dotR = o.radius + 10;
          const dox = Math.min(lbMaxX, o.x + dotR) - Math.max(lbMinX, o.x - dotR) + 2;
          if (dox > 0) {
            const doy = Math.min(lbMaxY, o.y + dotR) - Math.max(lbMinY, o.y - dotR) + 2;
            if (doy > 0) {
              penalty += 18000 + dox * doy * 15;
              if (penalty >= cutoff) return penalty;
            }
          }
        }
        return penalty;
      };

      const labelVariantsFor = (ux, uy, r) => {
        const base = computeRadialSatLabel(ux, uy, r);
        const list = [base];
        const sideDx = Math.round(r + 8 + Math.abs(ux) * 3);
        const sideDy = Math.round(uy * (r + 8) + 3.5);
        list.push({ labelAnchor: 'start', labelDx: sideDx, labelDy: sideDy });
        list.push({ labelAnchor: 'end', labelDx: -sideDx, labelDy: sideDy });
        if (uy < 0) list.push({ labelAnchor: 'middle', labelDx: 0, labelDy: -(r + 10) });
        if (uy > 0) list.push({ labelAnchor: 'middle', labelDx: 0, labelDy: r + 16 });
        return list;
      };

      const otherBoxes = nodes.map((n, idx) => ({ node: n, box: computeNodeLabelBox(n, nodeLabelMeta[idx]) }));
      for (let pass = 0; pass < 2; pass += 1) {
        let movedAny = false;
        for (let si = 0; si < satEntries.length; si += 1) {
          const { node: sat, index: satIdx, meta: satMeta } = satEntries[si];
          const curCfg = { labelAnchor: sat.labelAnchor, labelDx: sat.labelDx, labelDy: sat.labelDy };
          const curPenalty = evalSatCandidate(sat, satMeta, sat.x, sat.y, curCfg, otherBoxes, Infinity);
          if (curPenalty === 0) continue;

          const curVx = sat.x - focusedHub.x;
          const curVy = sat.y - focusedHub.y;
          const curDist = Math.max(58, Math.hypot(curVx, curVy));
          const curAngle = Math.atan2(curVy, curVx);

          let best = {
            x: sat.x,
            y: sat.y,
            cfg: curCfg,
            score: curPenalty,
          };

          // 1. Try outward-safe label anchor shifts at the current node position first
          const curUx = curVx / curDist;
          const curUy = curVy / curDist;
          for (const cfg of labelVariantsFor(curUx, curUy, sat.radius)) {
            const p = evalSatCandidate(sat, satMeta, sat.x, sat.y, cfg, otherBoxes, best.score - 2);
            if (p + 2 < best.score) {
              best = { x: sat.x, y: sat.y, cfg, score: p + 2 };
            }
          }

          // 2. If still colliding, search candidate (orbit, angle, labelVariant) slots around focusedHub
          if (best.score > 10) {
            const orbitScales = [1.0, 1.18, 1.38, 1.62, 1.9, 2.2];
            const angleSteps = 36;
            for (let oi = 0; oi < orbitScales.length; oi += 1) {
              const candDist = curDist * orbitScales[oi];
              for (let s = 0; s < angleSteps; s += 1) {
                const dAngle = ((s % 2 === 0 ? 1 : -1) * Math.ceil(s / 2) * (2 * Math.PI)) / angleSteps;
                const candAngle = curAngle + dAngle;
                const ux = Math.cos(candAngle);
                const uy = Math.sin(candAngle);
                const cx0 = focusedHub.x + ux * candDist;
                const cy0 = focusedHub.y + uy * candDist;
                const driftCost = Math.hypot(cx0 - sat.x, cy0 - sat.y) * 0.45 + oi * 24;
                if (driftCost >= best.score) continue;
                for (const cfg of labelVariantsFor(ux, uy, sat.radius)) {
                  const p = evalSatCandidate(sat, satMeta, cx0, cy0, cfg, otherBoxes, best.score - driftCost);
                  if (!Number.isFinite(p)) continue;
                  const total = p + driftCost;
                  if (total < best.score) {
                    best = { x: cx0, y: cy0, cfg, score: total };
                  }
                }
              }
              if (best.score < 500) break;
            }
          }

          if (best.x !== sat.x || best.y !== sat.y
            || best.cfg.labelAnchor !== sat.labelAnchor
            || best.cfg.labelDx !== sat.labelDx
            || best.cfg.labelDy !== sat.labelDy) {
            sat.x = best.x;
            sat.y = best.y;
            sat.labelAnchor = best.cfg.labelAnchor;
            sat.labelDx = best.cfg.labelDx;
            sat.labelDy = best.cfg.labelDy;
            otherBoxes[satIdx].box = computeNodeLabelBox(sat, satMeta);
            movedAny = true;
          }
        }
        if (!movedAny) break;
      }
    }
  }

  if (apart.length && nodes.length) {
    const upper = new Map(satelliteEdges.map((e) => [e.target, e.source]));
    for (const e of subjectEdges) {
      for (const [id, other] of [[e.source, e.target], [e.target, e.source]]) {
        // Under the middle when the two are joined, or else under the first thing the record joins it to.
        if (id !== focusedId && (other === focusedId || !upper.has(id))) upper.set(id, other);
      }
    }
    const boxOf = (n) => {
      const label = computeNodeLabelBox(n, labelMetaOf(n));
      const hr = n.radius + M.haloMargin;
      return { minX: Math.min(n.x - hr, label.minX), maxX: Math.max(n.x + hr, label.maxX), minY: Math.min(n.y - hr, label.minY), maxY: Math.max(n.y + hr, label.maxY) };
    };
    const homeBoxes = nodes.map(boxOf);
    const homeHeight = Math.max(...homeBoxes.map((b) => b.maxY)) - Math.min(...homeBoxes.map((b) => b.minY));
    ground = standAcrossGround({
      hub: focusedHub || { x: cx, y: cy },
      home: nodes,
      apart,
      upperOf: (n) => upper.get(n.id) || null,
      below: groundBelow,
      // The line down from the middle comes out from under its name. Where the card has the height for it,
      // the first row stands low enough for a word on that line to be clear of the name.
      lead: groundBelow && H >= 440 ? 26 : 18,
      // As wide as the card would show anyway once the whole height fits in it.
      rowWidth: Math.max(360, W, (homeHeight + M.viewBoxPadTop + M.viewBoxPadBottom + 110) * W / H) - 2 * M.viewBoxPadX,
      boxOf,
      nameBeside: (n) => Object.assign(n, { labelAnchor: 'start', labelDx: n.radius + 10, labelDy: Math.round(labelMetaOf(n).fontSize * 0.33) }),
    });
  }
  for (const n of apart) {
    nodes.push(n);
    nodeLabelMeta.push(labelMetaOf(n));
  }

  // Auto-compute constellation bounds & viewBox (before user drag offsets) so all nodes + labels fit cleanly
  let rawMinX = Infinity;
  let rawMaxX = -Infinity;
  let rawMinY = Infinity;
  let rawMaxY = -Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const meta = nodeLabelMeta[i];
    const hr = n.radius + M.haloMargin;
    const fontSize = meta.fontSize;
    const lb = computeNodeLabelBox(n, meta);
    const ly = resolveOntologyGraphLabelY(n);
    const labelBottomPad = meta.hasSub
      ? M.subLabelBottomPad
      : Math.ceil(fontSize * 0.72);
    const nMinX = Math.min(n.x - hr, lb.minX);
    const nMaxX = Math.max(n.x + hr, lb.maxX);
    const nMinY = Math.min(n.y - hr, lb.minY, n.y + ly - fontSize);
    const nMaxY = Math.max(n.y + hr, lb.maxY, n.y + ly + labelBottomPad);
    if (nMinX < rawMinX) rawMinX = nMinX;
    if (nMaxX > rawMaxX) rawMaxX = nMaxX;
    if (nMinY < rawMinY) rawMinY = nMinY;
    if (nMaxY > rawMaxY) rawMaxY = nMaxY;
  }
  if (!Number.isFinite(rawMinX)) {
    rawMinX = 0; rawMaxX = W; rawMinY = 0; rawMaxY = H;
  }
  const vbPadX = M.viewBoxPadX;
  // Reserve generous top clearance above the top-most node halo/label so its circle clears
  // both the SVG top edge and the floating top-left legend pill (~38px) even at 680x450 / 680x420.
  const padTop = low ? 14 : M.viewBoxPadTop;
  const padBottom = low ? 14 : M.viewBoxPadBottom;
  const fitMinX = rawMinX - vbPadX;
  const fitMaxX = rawMaxX + vbPadX;
  const fitMinY = rawMinY - padTop;
  const fitMaxY = rawMaxY + padBottom;
  viewBox = { x: 0, y: 0, width: W, height: H };
  fitScale = 1;
  if (fitMinX < 0 || fitMaxX > W || fitMinY < 0 || fitMaxY > H) {
    const spanW = Math.max(W, fitMaxX - fitMinX);
    const spanH = Math.max(H, fitMaxY - fitMinY);
    fitScale = Math.min(W / spanW, H / spanH);
    const vbW = Math.round((W / fitScale) * 10) / 10;
    const vbH = Math.round((H / fitScale) * 10) / 10;
    const midX = (fitMinX + fitMaxX) * 0.5;
    const midY = (fitMinY + fitMaxY) * 0.5;
    viewBox = {
      x: Math.round((midX - vbW * 0.5) * 10) / 10,
      y: Math.round((midY - vbH * 0.5) * 10) / 10,
      width: vbW,
      height: vbH,
    };
  }
  contentBounds = {
    minX: Math.round(rawMinX * 10) / 10,
    minY: Math.round(rawMinY * 10) / 10,
    maxX: Math.round(rawMaxX * 10) / 10,
    maxY: Math.round(rawMaxY * 10) / 10,
  };
  allEdges = [...subjectEdges, ...satelliteEdges];
  subjectCount = orderedTopics.length;
  totalSubjectCount = topics.length;
  liveResourceCount = liveResourceNodes.length;

  if (graph && typeof graph === 'object' && cacheKey) {
    if (!cacheBucket) {
      cacheBucket = new Map();
      VISUAL_GRAPH_LAYOUT_CACHE.set(graph, cacheBucket);
    }
    const baseSnapshot = {
      baseNodes: nodes.map((n) => ({ ...n })),
      allEdges,
      viewBox,
      fitScale,
      contentBounds,
      searchCorpusBySubject,
      focusedId,
      subjectCount,
      totalSubjectCount,
      liveResourceCount,
      productIndex,
      between,
      ground,
    };
    if (cacheBucket.size >= VISUAL_GRAPH_CACHE_MAX_PER_GRAPH) {
      const oldestKey = cacheBucket.keys().next().value;
      if (oldestKey !== undefined) cacheBucket.delete(oldestKey);
    }
    cacheBucket.set(cacheKey, baseSnapshot);
    if (defaultCacheKey && defaultCacheKey !== cacheKey) {
      if (cacheBucket.size >= VISUAL_GRAPH_CACHE_MAX_PER_GRAPH) {
        const oldestKey = cacheBucket.keys().next().value;
        if (oldestKey !== undefined) cacheBucket.delete(oldestKey);
      }
      cacheBucket.set(defaultCacheKey, baseSnapshot);
    }
  }
  } // end cache miss layout block

  // The list above the picture looks through every topic. One that did not fit is laid in, so that both find the same.
  if (searchActive && !options.found && totalSubjectCount > subjectCount) {
    const found = [...searchCorpusBySubject].filter(([, corpus]) => matchesTokens(qTokens, corpus)).map(([id]) => id).slice(0, hubLimit);
    if (found.some((id) => !nodeById.has(id))) return _buildOntologyVisualGraphModelImpl(graph, { ...options, found });
  }

  // Apply explicit user drag offsets after deterministic layout and auto-fit bounds
  for (const n of nodes) {
    const off = readNodeOffset(nodeOffsets, n.id);
    if (off) {
      n.x += off.dx;
      n.y += off.dy;
    }
  }
  contentBounds = writeOutNames(nodes, allEdges, viewBox, contentBounds);

  // Live Obsidian-style search highlight across all constellation nodes
  const searchMatchSet = new Set();
  const scoredSearchMatches = [];
  if (searchActive) {
    for (const n of nodes) {
      const labelMatches = matchesTokens(qTokens, [n.label, n.shortLabel]);
      let corpus = [n.label, n.shortLabel, ...(Array.isArray(n.topSnippets) ? n.topSnippets : []), ...(n.words || [])];
      if (n.kind === 'subject' && searchCorpusBySubject.has(n.id)) {
        corpus = [...corpus, ...searchCorpusBySubject.get(n.id)];
      } else if (n.isLiveResource) {
        corpus = [...corpus, n.subLabel, n.liveStatus, n.liveDetail, n.liveBadge];
      }
      if (!labelMatches && !matchesTokens(qTokens, corpus)) continue;
      searchMatchSet.add(n.id);
      const kindRank = n.kind === 'subject' ? 3 : (n.isLiveResource ? 2 : 1);
      const score = (labelMatches ? 10 : 0) + kindRank + (n.isFocused ? 0.5 : 0);
      scoredSearchMatches.push({ id: n.id, score, facts: n.activeFactCount || 0 });
    }
    scoredSearchMatches.sort((a, b) => (b.score - a.score) || (b.facts - a.facts) || (a.id < b.id ? -1 : 1));
  }
  const searchMatchNodeIds = scoredSearchMatches.map((m) => m.id);
  const searchTopMatchNodeId = searchMatchNodeIds[0] || null;

  const activeSelectedId = (selectedNodeId && nodeById.has(selectedNodeId))
    ? selectedNodeId
    : (focusedId && nodeById.has(focusedId) ? focusedId : nodes[0]?.id || null);

  const highlightedEdgeSet = new Set();
  const highlightedNodeSet = new Set();
  const neighborLabelsByNode = new Map();
  for (const n of nodes) neighborLabelsByNode.set(n.id, []);
  for (const e of allEdges) {
    const src = nodeById.get(e.source);
    const tgt = nodeById.get(e.target);
    if (src && tgt) {
      neighborLabelsByNode.get(e.source).push(tgt.label);
      neighborLabelsByNode.get(e.target).push(src.label);
    }
    if (searchActive) {
      if (searchMatchSet.has(e.source) || searchMatchSet.has(e.target)) {
        highlightedEdgeSet.add(e.id);
      }
    } else if (activeSelectedId && (e.source === activeSelectedId || e.target === activeSelectedId)) {
      highlightedEdgeSet.add(e.id);
      highlightedNodeSet.add(e.source);
      highlightedNodeSet.add(e.target);
    }
  }
  if (searchActive) {
    for (const id of searchMatchSet) highlightedNodeSet.add(id);
  } else if (activeSelectedId) {
    highlightedNodeSet.add(activeSelectedId);
  }

  const decoratedNodes = nodes.map((n) => {
    const neighbors = neighborLabelsByNode.get(n.id) || [];
    const isSelected = n.id === activeSelectedId;
    const isSearchMatch = searchActive && searchMatchSet.has(n.id);
    const isHighlighted = searchActive ? isSearchMatch : highlightedNodeSet.has(n.id);
    const isDimmed = searchActive
      ? !isSearchMatch
      : Boolean(activeSelectedId && !isHighlighted && nodes.length > 1);
    return {
      ...n,
      neighborCount: neighbors.length,
      neighborLabels: neighbors.slice(0, 5),
      isSelected,
      isSearchMatch,
      isHighlighted,
      isDimmed,
    };
  });

  const decoratedEdges = allEdges.map((e) => ({
    ...e,
    isHighlighted: highlightedEdgeSet.has(e.id),
  }));

  const selectedNode = decoratedNodes.find((n) => n.id === activeSelectedId) || null;

  return {
    isEmpty: false,
    width: W,
    height: H,
    viewBox,
    fitScale: Math.round(fitScale * 1000) / 1000,
    contentBounds,
    nodes: decoratedNodes,
    edges: decoratedEdges,
    between,
    ...(ground == null ? {} : { ground }),
    ...(productIndex ? { productIndex } : {}),
    selectedNodeId: activeSelectedId,
    selectedNode,
    focusedSubjectId: focusedId,
    highlightedNodeIds: [...highlightedNodeSet],
    highlightedEdgeIds: [...highlightedEdgeSet],
    subjectCount,
    totalSubjectCount,
    // Recorded links only: the dashed lines to this computer and to the quotas are drawn, not recorded.
    edgeCount: decoratedEdges.filter((edge) => edge.kind !== 'resource-machine' && edge.kind !== 'resource-quota').length,
    liveResourceCount,
    searchQuery: qClean,
    searchActive,
    searchMatchNodeIds,
    searchMatchCount: searchMatchNodeIds.length,
    searchTopMatchNodeId,
  };
}
