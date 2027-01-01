// 저장 자리와 표 모양. 정본은 EG-Desk 본체의 Agent Wiki 데이터베이스이고, 이 플러그인만 쓰는 상태는 옆의 보조 파일에 둔다.
//
// - 정본 `<데이터 폴더>/agent-wiki/<agentId>.sqlite`: 본체 `egdesk-wiki-adapter.mjs`의 DDL을 글자 그대로 옮겼다. 열이나 표를 더하지 않는다.
//   시험(`schema-and-sanitizer.test.mjs`)이 실제 어댑터가 만든 파일과 sqlite_master를 견준다.
// - 보조 `<데이터 폴더>/agent-wiki/.<agentId>.t3-index.sqlite`(본체는 점으로 시작하는 파일을 에이전트로 세지 않는다): 검색 색인, 파일 규칙, 멱등 장부, 세션 전달 기록. 정본과 씨앗 목록에서 다시 만들 수 있다.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

export const DEFAULT_AGENT_ID = 'egdesk-dev-wiki'
export const MAIN_SCHEMA_VERSION = 1
export const DEV_KINDS = Object.freeze(['rule', 'vision', 'protocol', 'decision', 'concept', 'ref'])
export const WRITABLE_KINDS = Object.freeze(['decision', 'rule', 'protocol', 'ref'])
export const EVIDENCE_KINDS = Object.freeze(['said', 'repo_doc', 'code', 'merge'])
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export class WikiError extends Error {
  constructor(code, message, details) {
    super(message)
    this.code = code
    if (details) this.details = details
  }
}
const fail = (code, message, details) => { throw new WikiError(code, message, details) }

/** 본체 `egdesk-context-store.mjs`의 appDataDirectory와 같은 규칙. */
export function appDataDirectory(env = process.env, home = os.homedir(), platform = os.platform()) {
  if (env.EGDESK_DATA_DIR) {
    if (!path.isAbsolute(env.EGDESK_DATA_DIR)) fail('INVALID_DATA_DIR', 'EGDESK_DATA_DIR은 절대 경로여야 해요')
    return env.EGDESK_DATA_DIR
  }
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'EG-Desk')
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'EG-Desk')
  return path.join(env.XDG_STATE_HOME || path.join(home, '.local', 'state'), 'egdesk')
}

export function storagePaths(env = process.env) {
  const agentId = env.EGDESK_DEV_WIKI_AGENT_ID || DEFAULT_AGENT_ID
  if (!AGENT_ID.test(agentId)) fail('INVALID_AGENT_ID', 'EGDESK_DEV_WIKI_AGENT_ID는 영문, 숫자, 점, 밑줄, 붙임표만 쓸 수 있어요')
  const dataDir = appDataDirectory(env, env.HOME || env.USERPROFILE || os.homedir())
  const rootDir = path.join(dataDir, 'agent-wiki')
  return {
    agentId, dataDir, rootDir,
    mainPath: path.join(rootDir, `${agentId}.sqlite`),
    indexPath: path.join(rootDir, `.${agentId}.t3-index.sqlite`),
    oldIndexPath: path.join(rootDir, `${agentId}.t3-index.sqlite`),
    aclPath: path.join(rootDir, 'acl-policy.json'),
    ontologyDir: path.join(dataDir, 'ontology', 'profiles'),
  }
}

// ---- 정본 표 (본체 DDL 그대로) ----

const EVENTS_DDL = `
    CREATE TABLE IF NOT EXISTS agent_wiki_events (
      agent_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('file','page','command','utterance','procedure','task','seed','board','card','note')),
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      body TEXT NOT NULL,
      source_ref TEXT,
      board_id TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      page_links_json TEXT NOT NULL DEFAULT '[]',
      occurred_at TEXT NOT NULL,
      registered_at TEXT NOT NULL,
      expires_at TEXT,
      scope TEXT NOT NULL,
      ownership TEXT NOT NULL DEFAULT 'personal' CHECK (ownership = 'personal'),
      provenance_json TEXT NOT NULL,
      PRIMARY KEY (agent_id, event_id),
      UNIQUE (agent_id, idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_occurred ON agent_wiki_events (agent_id, occurred_at, event_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_source_ref ON agent_wiki_events (agent_id, source_ref);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_board ON agent_wiki_events (agent_id, board_id, occurred_at, event_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_expires ON agent_wiki_events (agent_id, expires_at, event_id);`
const SHARES_DDL = `
    CREATE TABLE IF NOT EXISTS agent_wiki_org_shares (
      org_id TEXT NOT NULL,
      owner_agent_id TEXT NOT NULL,
      item_type TEXT NOT NULL CHECK (item_type IN ('page', 'event')),
      item_id TEXT NOT NULL,
      approved_by TEXT NOT NULL,
      share_reason TEXT,
      shared_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (org_id, owner_agent_id, item_type, item_id)
    );
    CREATE INDEX IF NOT EXISTS agent_wiki_org_shares_org ON agent_wiki_org_shares (org_id, shared_at, owner_agent_id, item_type, item_id);
    CREATE INDEX IF NOT EXISTS agent_wiki_org_shares_owner_item ON agent_wiki_org_shares (owner_agent_id, item_type, item_id);`
const MAIN_DDL = `
      CREATE TABLE agent_wiki_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE agent_wiki_pages (
        agent_id TEXT NOT NULL,
        id TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT,
        body TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'note' CHECK (kind IN ('entity','topic','event','decision','todo','answer','note')),
        status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('plan','done','superseded','unknown')),
        time_slice TEXT NOT NULL DEFAULT 'unknown' CHECK (time_slice IN ('past','present','planned','hypothetical','unknown')),
        time_at TEXT,
        state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active','archived')),
        revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
        scope TEXT NOT NULL,
        board_id TEXT,
        source_ref TEXT,
        ownership TEXT NOT NULL DEFAULT 'personal' CHECK (ownership = 'personal'),
        provenance_json TEXT NOT NULL,
        links_json TEXT NOT NULL DEFAULT '[]',
        superseded_by TEXT,
        superseded_at TEXT,
        correction_reason TEXT,
        corrected_at TEXT,
        corrected_by TEXT,
        expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, id)
      );
      CREATE INDEX agent_wiki_pages_agent_title ON agent_wiki_pages (agent_id, title);
      CREATE INDEX agent_wiki_pages_agent_state ON agent_wiki_pages (agent_id, state, updated_at);
      CREATE INDEX agent_wiki_pages_agent_board ON agent_wiki_pages (agent_id, board_id, updated_at, id);
      CREATE INDEX agent_wiki_pages_agent_superseded ON agent_wiki_pages (agent_id, superseded_by);
      CREATE INDEX agent_wiki_pages_agent_expires ON agent_wiki_pages (agent_id, expires_at, id);${EVENTS_DDL}${SHARES_DDL}
      INSERT INTO agent_wiki_meta (key, value) VALUES ('contract', 'agent-wiki-w0-minimal');
      INSERT INTO agent_wiki_meta (key, value) VALUES ('schema_version', '${MAIN_SCHEMA_VERSION}');
      PRAGMA user_version=${MAIN_SCHEMA_VERSION};`
// 본체 v1의 예전 파일에 없을 수 있는 열. 본체 어댑터가 여는 순간 더하는 것과 같다.
const MAIN_LATER_COLUMNS = {
  agent_wiki_pages: ['summary', 'board_id', 'source_ref', 'superseded_by', 'superseded_at', 'correction_reason', 'corrected_at', 'corrected_by', 'expires_at'],
  agent_wiki_events: ['board_id', 'expires_at'],
}

// ---- 보조 표 ----

export const RULE_CHANGE_KINDS = Object.freeze([
  'workerMin', 'workerMax', 'workerRange', 'workerWithdrawn', 'workerClarify',
  'workerRequestStarted', 'workerRequestEnded', 'workerSessionRestored',
  'paused', 'resumed', 'readOnlyStarted', 'readOnlyEnded',
])
export const FEEDBACK_CUES = Object.freeze(['refocus', 'reconsider', 'precedence', 'broaden'])
export const PROMPT_ROUTES = Object.freeze(['local', 'model', 'fallback'])
export const PROMPT_STAGES = Object.freeze(['none', 'blocked', 'attempted', 'answered', 'unconfirmed', 'invalidReply'])
export const PROMPT_EDITION_LIMIT = 32
export const PROMPT_EDITION_BYTES = 8192
export const DECISION_ROUTE_CHANNELS = Object.freeze(['common', 'antigravity'])
export const DECISION_ROUTE_PURPOSES = Object.freeze(['prompt', 'delegation', 'assignment'])
export const ASSIGNMENT_ROUTE_EVENTS = Object.freeze(['switchOff', 'switchOn', 'local'])
export const DECISION_ROUTE_EVENTS = Object.freeze([
  ...ASSIGNMENT_ROUTE_EVENTS, 'priority', 'model', 'fallback', 'attempted', 'blocked', 'answered', 'unconfirmed',
])
export const PRE_TOOL_ENTRY_KINDS = Object.freeze({
  common: Object.freeze(['command', 'functionsWrapper', 'read', 'edit', 'delegate', 't3Delegate', 't3Followup']),
  antigravity: Object.freeze(['command', 'read', 'edit']),
})

const DAILY_HOOK_SCOPE = {
  scope_hash: "TEXT NOT NULL CHECK (typeof(scope_hash) = 'text' AND length(scope_hash) = 64 AND instr(scope_hash, char(0)) = 0 AND scope_hash NOT GLOB '*[^a-f0-9]*')",
  utc_day: 'TEXT NOT NULL CHECK (length(utc_day) = 10 AND instr(utc_day, char(0)) = 0 AND date(utc_day) IS utc_day)',
}
const DAILY_HOOK_COUNT = `INTEGER NOT NULL CHECK (typeof(count) = 'integer' AND count BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})`
const traceHash = (name, nullable = false) => `TEXT ${nullable ? '' : 'NOT NULL '}CHECK (${nullable ? name + ' IS NULL OR ' : ''}
  (typeof(${name}) = 'text' AND length(${name}) = 64 AND instr(${name}, char(0)) = 0 AND ${name} NOT GLOB '*[^a-f0-9]*'))`
const traceKey = 'context_key, serial, scope_hash'
const traceInteger = name => `INTEGER NOT NULL CHECK (typeof(${name}) = 'integer' AND ${name} BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})`
const traceStage = name => `TEXT NOT NULL CHECK (${name} IN ('${PROMPT_STAGES.join("','")}'))`

const INDEX_TABLES = {
  dev_wiki_meta: { columns: { key: 'TEXT PRIMARY KEY', value: 'TEXT NOT NULL' } },
  dev_wiki_pages: {
    columns: {
      id: 'TEXT PRIMARY KEY', kind: "TEXT NOT NULL DEFAULT 'ref'", area: "TEXT NOT NULL DEFAULT 'general'", read_when: "TEXT NOT NULL DEFAULT ''",
      aliases_json: "TEXT NOT NULL DEFAULT '[]'", paired_tests_json: "TEXT NOT NULL DEFAULT '[]'", sources_json: "TEXT NOT NULL DEFAULT '[]'",
      provenance_json: "TEXT NOT NULL DEFAULT '{}'", authored_by: "TEXT NOT NULL DEFAULT 'ai'", decided_by: 'TEXT', said_at: 'TEXT',
      corrects: 'TEXT', correction_state: 'TEXT', replaced_by: 'TEXT', doc_status: 'TEXT',
      rank_tier: 'INTEGER NOT NULL DEFAULT 4', pinned: 'INTEGER NOT NULL DEFAULT 0', rev: 'INTEGER NOT NULL DEFAULT 1',
      content_hash: "TEXT NOT NULL DEFAULT ''", app_edited: 'INTEGER NOT NULL DEFAULT 0', updated_at: "TEXT NOT NULL DEFAULT ''",
    },
  },
  dev_wiki_revisions: {
    columns: { page_id: 'TEXT NOT NULL', rev: 'INTEGER NOT NULL', title: 'TEXT NOT NULL', body: 'TEXT NOT NULL', written_by: "TEXT NOT NULL DEFAULT 'ai'", at: 'TEXT NOT NULL', about_json: "TEXT NOT NULL DEFAULT '{}'" },
    key: 'page_id, rev',
  },
  dev_wiki_file_rules: {
    columns: { page_id: 'TEXT NOT NULL', pattern: 'TEXT NOT NULL', position: 'INTEGER NOT NULL DEFAULT 0' },
    key: 'page_id, pattern',
  },
  dev_wiki_requests: {
    columns: { request_id: 'TEXT PRIMARY KEY', payload_hash: 'TEXT NOT NULL', page_id: 'TEXT', rev: 'INTEGER', status: 'TEXT NOT NULL', at: 'TEXT NOT NULL' },
  },
  dev_wiki_forgotten: { columns: { id: 'TEXT PRIMARY KEY', at: 'TEXT NOT NULL' } },
  dev_wiki_sources: {
    columns: {
      root_key: 'TEXT NOT NULL', page_id: 'TEXT NOT NULL', path: 'TEXT NOT NULL', source_sha256: 'TEXT', base_sha256: 'TEXT', lines_json: "TEXT NOT NULL DEFAULT '[]'",
      missing: 'INTEGER NOT NULL DEFAULT 0', stale: 'INTEGER NOT NULL DEFAULT 0', mtime_ms: 'REAL', size: 'INTEGER', checked_at: 'TEXT NOT NULL',
    },
    key: 'root_key, page_id, path',
  },
  session_state: {
    columns: { session_id: 'TEXT NOT NULL', agent_key: "TEXT NOT NULL DEFAULT 'main'", epoch: 'INTEGER NOT NULL DEFAULT 1', updated_at: 'TEXT NOT NULL' },
    key: 'session_id, agent_key',
  },
  // 훅이 직접 읽은 이번 대화의 작업자 수 조건. 실제 발언과 위임문은 쓰지 않는다.
  // 전역 위키 지시와 별도로, 작업 폴더·세션이 같은 부모와 자식만 함께 읽는다.
  session_worker_rules: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT', context_key: 'TEXT NOT NULL',
      scope: "TEXT NOT NULL CHECK (scope IN ('agents','codex'))",
      mode: "TEXT NOT NULL CHECK (mode IN ('min','max','range','withdrawn','clarify'))",
      minimum: 'INTEGER', maximum: 'INTEGER', at: 'TEXT NOT NULL',
      // 기존 기록은 세션 조건이다. 이번 요청이 끝나도 한시 조건의 이력은 남긴다.
      lifetime: "TEXT NOT NULL DEFAULT 'session' CHECK (lifetime IN ('session','request','ended'))",
    },
    index: 'context_key, serial',
  },
  // 중단과 이번 요청의 읽기 전용 조건은 범위별로 최신 판만 둔다.
  session_action_rules: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT',
      context_key: "TEXT NOT NULL UNIQUE CHECK (length(context_key) = 64 AND context_key NOT GLOB '*[^a-f0-9]*')",
      paused: 'INTEGER NOT NULL CHECK (paused IN (0, 1))',
      read_only: 'INTEGER NOT NULL CHECK (read_only IN (0, 1) AND (paused = 1 OR read_only = 1))',
      at: 'TEXT NOT NULL',
    },
  },
  // 자원 조건마다 유효한 판이 하나씩 있다. 조건을 정한 말과 한도 수치는 기록하지 않는다.
  session_resource_rules: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT',
      context_key: "TEXT NOT NULL CHECK (typeof(context_key) = 'text' AND length(context_key) = 64 AND instr(context_key, char(0)) = 0 AND context_key NOT GLOB '*[^a-f0-9]*')",
      kind: "TEXT NOT NULL CHECK (kind IN ('serialHeavy','entitlement'))",
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
    },
    unique: 'context_key, kind',
  },
  // 크레딧 사용 금지는 전환 조건을 단순히 거둔 경우와 구별한다.
  session_credit_holds: {
    columns: {
      serial: `INTEGER PRIMARY KEY AUTOINCREMENT CHECK (serial BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})`,
      context_key: "TEXT NOT NULL UNIQUE CHECK (typeof(context_key) = 'text' AND length(context_key) = 64 AND instr(context_key, char(0)) = 0 AND context_key NOT GLOB '*[^a-f0-9]*')",
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
    },
  },
  // Codex 속도 지시만 별도로 둔다. 비용 조건과 실제 실행 상태는 이 행으로 판단하지 않는다.
  session_codex_tiers: {
    columns: {
      serial: `INTEGER PRIMARY KEY AUTOINCREMENT CHECK (serial BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})`,
      context_key: traceHash('context_key'),
      mode: "TEXT NOT NULL CHECK (mode IN ('standard','fast'))",
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at, '+0 days') IS at)",
    },
    unique: 'context_key',
  },
  // 요청 시각을 기준으로 마감과 당시 잔량을 기록한다. 마감과 잔량이 모두 비어 있으면 철회다.
  session_deadline_rules: {
    columns: {
      serial: `INTEGER PRIMARY KEY AUTOINCREMENT CHECK (serial BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER})`,
      context_key: traceHash('context_key'),
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at, '+0 days') IS at)",
      until: `TEXT CHECK (until IS NULL OR (strftime('%Y-%m-%dT%H:%M:%fZ', until, '+0 days') IS until
        AND until > at AND until <= strftime('%Y-%m-%dT%H:%M:%fZ', at, '+30 days')))`,
      remaining: "INTEGER CHECK (remaining IS NULL OR (until IS NOT NULL AND typeof(remaining) = 'integer' AND remaining BETWEEN 0 AND 100))",
    },
    index: 'context_key, serial DESC',
  },
  // 구버전에서 빠진 조건은 새 요청 또는 변경이 오기 전 한 번만 복구한다.
  session_condition_fences: {
    columns: {
      context_key: traceHash('context_key'),
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at, '+0 days') IS at)",
      scope_hash: traceHash('scope_hash', true),
      proof_hash: traceHash('proof_hash', true) + ' CHECK ((scope_hash IS NULL) = (proof_hash IS NULL))',
    },
    key: 'context_key',
  },
  // 변동의 종류와 순서만 기억한다. 원문, 경로, 작업자 수는 이력에 넣지 않는다.
  session_rule_changes: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT',
      context_key: "TEXT NOT NULL CHECK (length(context_key) = 64 AND context_key NOT GLOB '*[^a-f0-9]*')",
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
      kind: `TEXT NOT NULL CHECK (kind IN ('${RULE_CHANGE_KINDS.join("','")}'))`,
    },
    index: 'context_key, serial',
  },
  // 지금 요청의 교정 신호 한 건만 둔다. 발언과 식별자는 남기지 않는다.
  session_feedback_cues: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT',
      context_key: "TEXT NOT NULL UNIQUE CHECK (length(context_key) = 64 AND context_key NOT GLOB '*[^a-f0-9]*')",
      turn_hash: "TEXT CHECK (turn_hash IS NULL OR (length(turn_hash) = 64 AND turn_hash NOT GLOB '*[^a-f0-9]*'))",
      cue: `TEXT NOT NULL CHECK (cue IN ('${FEEDBACK_CUES.join("','")}'))`,
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
    },
  },
  // 요청이 겹쳤는지 대조할 때만 쓰는 최신 판이다. 발언과 요청 식별자는 저장하지 않는다.
  session_prompt_heads: {
    columns: {
      serial: 'INTEGER PRIMARY KEY AUTOINCREMENT',
      context_key: "TEXT NOT NULL UNIQUE CHECK (length(context_key) = 64 AND context_key NOT GLOB '*[^a-f0-9]*')",
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
    },
  },
  // 다음 직접 요청 또는 초기화가 앞선 답 점검을 만료시킨다. 원문과 대화 번호는 넣지 않는다.
  session_answer_checks: {
    columns: {
      serial: 'INTEGER PRIMARY KEY REFERENCES session_prompt_heads(serial) ON DELETE CASCADE',
      turn_hash: traceHash('turn_hash', true),
      candidate_no: 'INTEGER CHECK (candidate_no IS NULL OR candidate_no BETWEEN 1 AND 9999999)',
    },
  },
  // 종료 점검의 재개 표지. 원문 대신 현재 요청·직전 답·이미 짚은 일의 지문만 남긴다.
  session_answer_review_state: {
    columns: {
      serial: 'INTEGER PRIMARY KEY REFERENCES session_answer_checks(serial) ON DELETE CASCADE',
      prompt_hash: traceHash('prompt_hash', true),
      answer_hash: traceHash('answer_hash', true),
      continued: 'INTEGER NOT NULL DEFAULT 0 CHECK (continued BETWEEN 0 AND 8)',
      revised: 'INTEGER NOT NULL DEFAULT 0 CHECK (revised IN (0, 1))',
      tool_used: 'INTEGER NOT NULL DEFAULT 0 CHECK (tool_used IN (0, 1))',
      reasons_json: "TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(reasons_json) AND json_type(reasons_json) = 'array' AND json_array_length(reasons_json) <= 8)",
    },
  },
  t3_answer_review_state: {
    columns: {
      scope_hash: traceHash('scope_hash') + ' PRIMARY KEY',
      anchor_hash: traceHash('anchor_hash'),
      run_hash: traceHash('run_hash'),
      answer_hash: traceHash('answer_hash'),
      at: 'INTEGER NOT NULL',
      continued: 'INTEGER NOT NULL CHECK (continued BETWEEN 0 AND 8)',
      revised: 'INTEGER NOT NULL CHECK (revised IN (0, 1))',
      tool_used: 'INTEGER NOT NULL CHECK (tool_used IN (0, 1))',
      reasons_json: "TEXT NOT NULL CHECK (json_valid(reasons_json) AND json_type(reasons_json) = 'array' AND json_array_length(reasons_json) <= 8)",
    },
  },
  // 확인을 청한 답은 내용 대신 지문만 둔다. 다음 직접 발언이 오면 함께 지운다.
  session_wiki_confirmations: {
    columns: {
      serial: 'INTEGER PRIMARY KEY REFERENCES session_prompt_heads(serial) ON DELETE CASCADE',
      answer_hash: traceHash('answer_hash'),
    },
  },
  // 동의를 켜기 전에 시작한 요청은 늦게 끝나도 기록하지 않는다. 다음 요청이나 만료 때 함께 사라진다.
  session_prompt_exclusions: {
    columns: { serial: 'INTEGER PRIMARY KEY REFERENCES session_prompt_heads(serial) ON DELETE CASCADE' },
  },
  // 명시적으로 허용한 대화의 준비 결과만 둔다. 원문과 식별자, 호스트 수신 여부는 넣지 않는다.
  session_prompt_traces: {
    columns: {
      scope_hash: traceHash('scope_hash'), context_key: traceHash('context_key'),
      serial: traceInteger('serial'),
      at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)",
      prepared_at: `TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', prepared_at) IS prepared_at
        AND prepared_at BETWEEN at AND strftime('%Y-%m-%dT%H:%M:%fZ', at, '+10 minutes'))`,
      turn_hash: traceHash('turn_hash', true), prompt_hash: traceHash('prompt_hash'), text_hash: traceHash('text_hash', true),
      route: `TEXT NOT NULL CHECK (route IN ('${PROMPT_ROUTES.join("','")}') AND (route != 'model' OR pick_s2 = 'answered'))`,
      pick_s1: traceStage('pick_s1'), pick_s2: traceStage('pick_s2'), classify_turn: traceStage('classify_turn'),
      selected: "INTEGER NOT NULL CHECK (typeof(selected) = 'integer' AND selected BETWEEN 0 AND 1000)",
      included: `INTEGER NOT NULL CHECK (typeof(included) = 'integer' AND included BETWEEN 0 AND selected
        AND (included = 0 OR text_hash IS NOT NULL))`,
    },
    key: traceKey,
  },
  // 준비 시점의 바이트 위치만 보관한다. 동의 철회, 초기화, 만료와 개수 제한은 준비 행을 따른다.
  session_prompt_cursors: {
    columns: {
      context_key: traceHash('context_key'), serial: traceInteger('serial'), scope_hash: traceHash('scope_hash'),
      cursor: traceInteger('cursor'),
    },
    key: traceKey,
    parent: 'session_prompt_traces',
  },
  // 해당 요청에서 저장한 조건만 연결한다. 값이 없는 항목과 명시적인 철회를 구분한다.
  session_prompt_conditions: {
    columns: {
      context_key: traceHash('context_key'), serial: traceInteger('serial'), scope_hash: traceHash('scope_hash'),
      saved_at: "TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', saved_at, '+0 days') IS saved_at)",
      deadline: `TEXT CHECK (deadline IS NULL OR deadline = 'withdraw' OR
        (strftime('%Y-%m-%dT%H:%M:%fZ', deadline, '+0 days') IS deadline AND deadline > saved_at))`,
      tier: `TEXT CHECK (tier IS NULL OR tier IN ('withdraw','standard','fast'))
        CHECK (deadline IS NOT NULL OR tier IS NOT NULL)`,
    },
    key: traceKey,
    parent: 'session_prompt_traces',
  },
  // 새로 준비한 안내에 들어간 판만 순서대로 둔다. 쪽 이름과 원문은 저장하지 않는다.
  session_prompt_editions: {
    columns: {
      context_key: traceHash('context_key'), serial: traceInteger('serial'), scope_hash: traceHash('scope_hash'),
      editions_json: `TEXT NOT NULL CHECK (typeof(editions_json) = 'text'
        AND length(CAST(editions_json AS BLOB)) BETWEEN 1 AND ${PROMPT_EDITION_BYTES}
        AND instr(editions_json, char(0)) = 0 AND json_valid(editions_json)
        AND json_type(editions_json) = 'array' AND json_array_length(editions_json) BETWEEN 1 AND ${PROMPT_EDITION_LIMIT})`,
      binding_hash: traceHash('binding_hash'),
    },
    key: traceKey,
    parent: 'session_prompt_traces',
  },
  session_deliveries: {
    columns: { session_id: 'TEXT NOT NULL', agent_key: "TEXT NOT NULL DEFAULT 'main'", epoch: 'INTEGER NOT NULL DEFAULT 1', item_key: 'TEXT NOT NULL', rev: 'INTEGER NOT NULL DEFAULT 1', channel: "TEXT NOT NULL DEFAULT 'hook'", at: 'TEXT NOT NULL' },
    key: 'session_id, agent_key, epoch, item_key, rev',
  },
  session_handoffs: {
    columns: { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', session_id: 'TEXT NOT NULL', agent_type: "TEXT NOT NULL DEFAULT ''", items_json: 'TEXT NOT NULL', at: 'TEXT NOT NULL', taken_by: 'TEXT' },
  },
  // 질문의 근거 준비 단계만 센다. 날짜와 범위별 합계이며 대화·세션·쪽을 가리키는 칸은 없다.
  hook_context_daily: {
    columns: {
      scope_hash: 'TEXT NOT NULL', utc_day: 'TEXT NOT NULL',
      channel: "TEXT NOT NULL CHECK (channel IN ('common','antigravity'))",
      section: "TEXT NOT NULL CHECK (section IN ('hookEvidence','composition','design'))",
      prepared: 'INTEGER NOT NULL DEFAULT 0', repeated: 'INTEGER NOT NULL DEFAULT 0', missing: 'INTEGER NOT NULL DEFAULT 0',
    },
    key: 'scope_hash, utc_day, channel, section',
  },
  // 로컬 지시와 행동 판단을 준비한 횟수만 센다. 외부 모델 호출과는 별개다.
  local_decision_daily: {
    columns: {
      scope_hash: "TEXT NOT NULL CHECK (length(scope_hash) = 64 AND scope_hash NOT GLOB '*[^a-f0-9]*')",
      utc_day: 'TEXT NOT NULL CHECK (length(utc_day) = 10 AND date(utc_day) IS utc_day)',
      channel: "TEXT NOT NULL CHECK (channel IN ('common','antigravity'))",
      event: `TEXT NOT NULL CHECK (event IN (
        'guidancePrepared','guidanceRepeated','rulePrepared','ruleUncertain','ruleEnded','ruleUnrecorded',
        'delegationChecked','delegationConflict','directiveReplaced','directiveExpired','directiveWithdrawn','directiveUncertain'))`,
      count: "INTEGER NOT NULL CHECK (typeof(count) = 'integer' AND count > 0)",
    },
    key: 'scope_hash, utc_day, channel, event',
  },
  // 훅에서 관측한 설정과 선별 경로만 센다. 요청별 비용 장부와 연결하지 않는다.
  decision_route_daily: {
    columns: {
      ...DAILY_HOOK_SCOPE,
      channel: `TEXT NOT NULL CHECK (channel IN ('${DECISION_ROUTE_CHANNELS.join("','")}'))`,
      purpose: `TEXT NOT NULL CHECK (purpose IN ('${DECISION_ROUTE_PURPOSES.join("','")}') AND (purpose != 'assignment' OR channel = 'common'))`,
      event: `TEXT NOT NULL CHECK (event IN ('${DECISION_ROUTE_EVENTS.join("','")}')
        AND (purpose != 'assignment' OR event IN ('${ASSIGNMENT_ROUTE_EVENTS.join("','")}')))`,
      count: DAILY_HOOK_COUNT,
      // 기존 event 제약을 유지하고, 형식 오류를 관측한 훅 수만 시도 행에 더한다.
      invalid_reply_count: `INTEGER NOT NULL DEFAULT 0 CHECK (typeof(invalid_reply_count) = 'integer'
        AND invalid_reply_count BETWEEN 0 AND count AND (event = 'attempted' OR invalid_reply_count = 0))`,
    },
    key: 'scope_hash, utc_day, channel, purpose, event',
  },
  // 실행 전 훅에 들어온 도구의 분류만 남긴다. 도구 입력과 세션 식별자는 저장하지 않는다.
  pre_tool_entry_daily: {
    columns: {
      ...DAILY_HOOK_SCOPE,
      channel: `TEXT NOT NULL CHECK (channel IN ('${Object.keys(PRE_TOOL_ENTRY_KINDS).join("','")}'))`,
      kind: `TEXT NOT NULL CHECK (kind IN ('${PRE_TOOL_ENTRY_KINDS.common.join("','")}')
        AND (channel = 'common' OR kind IN ('${PRE_TOOL_ENTRY_KINDS.antigravity.join("','")}')))`,
      count: DAILY_HOOK_COUNT,
    },
    key: 'scope_hash, utc_day, channel, kind',
  },
  // 결정 모델에 쓴 값(decision-ledger.mjs). 다시 만들 수 없는 기록이라 정본이 새것이 돼도 지우지 않는다.
  decision_ledger: {
    columns: {
      request_id: 'TEXT PRIMARY KEY', month: 'TEXT NOT NULL', kind: 'TEXT NOT NULL', provider: "TEXT NOT NULL DEFAULT 'gemini'", model: "TEXT NOT NULL DEFAULT 'gemini-decision-2'",
      status: "TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'denied', 'unmetered'))", reserved_tokens: 'INTEGER NOT NULL DEFAULT 0', input_tokens: 'INTEGER NOT NULL DEFAULT 0',
      estimated_tokens: 'INTEGER NOT NULL DEFAULT 0', price_per_1m_usd: 'REAL NOT NULL DEFAULT 0.1', cost_usd: 'REAL NOT NULL DEFAULT 0', latency_ms: 'INTEGER', error_code: 'TEXT', created_at: 'TEXT NOT NULL', settled_at: 'TEXT',
      cached_tokens: 'INTEGER NOT NULL DEFAULT 0',
    },
    index: 'month, status',
  },
  wiki_routing_state: {
    columns: { scope_key: 'TEXT NOT NULL', slot: 'TEXT NOT NULL', value_json: 'TEXT NOT NULL', at: 'TEXT NOT NULL' },
    key: 'scope_key, slot', index: 'at',
  },
  // T3 기록을 다시 찾아 판을 고치는 데 필요한 지문과 처리 상태만 적는다.
  editor_signals: {
    columns: {
      scope: 'TEXT NOT NULL', digest: 'TEXT NOT NULL', at: 'INTEGER NOT NULL',
    },
    key: 'scope, digest',
  },
  editor_jobs: {
    columns: {
      scope: 'TEXT NOT NULL', source_id: 'TEXT NOT NULL', digest: 'TEXT NOT NULL', said_at: 'TEXT NOT NULL',
      queued_at: 'INTEGER NOT NULL', state: "TEXT NOT NULL CHECK (state IN ('queued','ignored','saved','deferred'))",
      attempts: 'INTEGER NOT NULL DEFAULT 0', failures: 'INTEGER NOT NULL DEFAULT 0', retry_at: 'INTEGER NOT NULL DEFAULT 0', failure: 'TEXT',
    },
    key: 'scope, source_id', index: 'scope, state, retry_at',
  },
  editor_leases: {
    columns: {
      scope: 'TEXT PRIMARY KEY', token: 'TEXT NOT NULL', until_at: 'INTEGER NOT NULL', scanned_at: 'INTEGER NOT NULL',
    },
  },
  editor_upkeep: {
    columns: { job_key: 'TEXT NOT NULL', retry_at: 'INTEGER NOT NULL' },
    key: 'job_key',
  },
  // 한 번에 되지 않은 손질을 몇 번 해 봤는지. 자꾸 막히는 일이 남는 차례를 다 쓰지 않게 한다.
  editor_tries: {
    columns: { job_key: 'TEXT PRIMARY KEY', tries: 'INTEGER NOT NULL' },
  },
  // 저장소의 커밋을 어디까지 보았는지, 마지막으로 정리 담당에게 보인 때, 답을 얻지 못하고 지나간 묶음.
  editor_commits: {
    columns: { scope: 'TEXT PRIMARY KEY', revision: 'TEXT NOT NULL', reviewed_at: 'INTEGER NOT NULL', skipped_json: "TEXT NOT NULL DEFAULT '[]'" },
  },
  editor_calls: {
    columns: { scope: 'TEXT NOT NULL', kind: 'TEXT NOT NULL', calls: 'INTEGER NOT NULL', elapsed_ms: 'INTEGER NOT NULL' },
    key: 'scope, kind',
  },
  editor_page_work: {
    columns: { page_id: 'TEXT NOT NULL', kind: 'TEXT NOT NULL', data_json: 'TEXT NOT NULL' },
    key: 'page_id, kind',
  },
  // 앞 답에 대한 반응(feedback-tracker.mjs). 말, 인용, 직전 답을 담을 열이 없다.
  turn_feedback: {
    columns: {
      session_hash: 'TEXT NOT NULL', turn_no: 'INTEGER NOT NULL', recorded_at: 'TEXT NOT NULL', reaction_pct: 'INTEGER', strongly: 'INTEGER NOT NULL DEFAULT 0', flags_json: "TEXT NOT NULL DEFAULT '{}'",
      attached_pages_json: "TEXT NOT NULL DEFAULT '[]'", cause: "TEXT CHECK (cause IS NULL OR cause IN ('absent', 'unattached', 'outdated', 'unheeded', 'machinery', 'unrelated'))", cause_page: 'TEXT', proposed_fix: 'INTEGER NOT NULL DEFAULT 0',
    },
    key: 'session_hash, turn_no', index: 'recorded_at',
  },
}

function assertRuntime() {
  const version = String(process.versions.sqlite ?? '')
  const [major, minor, patch] = version.split('.').map(Number)
  const patched = major === 3 && (minor > 51 || (minor === 51 && patch >= 3) || (minor === 50 && patch >= 7) || (minor === 44 && patch >= 6))
  if (Number(process.versions.node.split('.')[0]) < 24 || !patched) {
    fail('UNSUPPORTED_RUNTIME', `Node 24 이상과 SQLite 3.51.3 이상이 필요해요(지금 Node ${process.versions.node}, SQLite ${version || '없음'}). 저장소의 고정 Node를 써 주세요`)
  }
}

const isBusy = error => (error?.errcode & 0xff) === 5 || (error?.errcode & 0xff) === 6 || /is locked/i.test(error?.message ?? '')
const isDamage = error => [11, 26].includes(error?.errcode & 0xff) || /malformed|not a database/i.test(error?.message ?? '')
const sleeper = new Int32Array(new SharedArrayBuffer(4))

let lockLimit = Infinity
/** 훅은 엔진이 정한 시한에 끊긴다. 다른 프로세스가 잠근 파일은 이때까지만 기다린다. */
export const waitForLocksUntil = at => { lockLimit = at }

/** 남은 시간이 이 연결이 기다리는 시간보다 짧으면 남은 만큼만 기다리게 한다. 때가 지났어도 다른 훅이 잠깐 쓰는 만큼(0.1초)은 기다린다. */
function shortenWait(db) {
  const left = Math.max(100, Math.floor(lockLimit - Date.now()))
  if (left < 5000 && left < db.prepare('PRAGMA busy_timeout').get().timeout) db.exec(`PRAGMA busy_timeout=${left};`)
}

/** 여러 프로세스가 동시에 처음 열 때의 잠금만 짧게 다시 해 본다. */
export function retryBusy(action, attempts = 25) {
  for (let attempt = 0; ; attempt += 1) {
    try { return action() } catch (error) {
      if (!isBusy(error) || attempt >= attempts - 1 || Date.now() >= lockLimit) throw error
      Atomics.wait(sleeper, 0, 0, Math.min(80, 8 * (attempt + 1)) + Math.floor(Math.random() * 6))
    }
  }
}

export function transaction(db, action, attempts) {
  retryBusy(() => {
    shortenWait(db)
    try { db.exec('BEGIN IMMEDIATE') } finally { shortenWait(db) } // 기다리다 때가 지났으면 이 연결의 다음 문장도 오래 기다리지 않는다.
  }, attempts)
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try { db.exec('ROLLBACK') } catch { /* 처음 오류를 남긴다 */ }
    throw error
  }
}

const DARWIN_SYSTEM_LINKS = new Set(['/tmp', '/var', '/etc'])
const unsafe = () => fail('UNSAFE_PATH', '위키 폴더와 파일은 심볼릭 링크가 아닌, 본인만 읽을 수 있는 실제 폴더와 파일이어야 해요')
const stat = target => { try { return fs.lstatSync(target) } catch (error) { if (error.code === 'ENOENT') return null; throw error } }
const isPrivate = info => process.platform === 'win32' || (info.uid === process.getuid() && (info.mode & 0o077) === 0)

export function assertPlainAncestors(dir) {
  const { root } = path.parse(dir)
  let current = root
  for (const part of dir.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const info = stat(current)
    if (!info) return
    if (info.isSymbolicLink() && !(process.platform === 'darwin' && info.uid === 0 && DARWIN_SYSTEM_LINKS.has(current))) unsafe()
    if (!info.isSymbolicLink() && !info.isDirectory()) unsafe()
  }
}

/** 본체가 거절할 파일은 우리도 만들거나 열지 않는다. */
function preparePrivateFile(file) {
  const dir = path.dirname(file)
  assertPlainAncestors(dir)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  assertPlainAncestors(dir)
  if (!isPrivate(fs.lstatSync(dir))) unsafe()
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const info = stat(file + suffix)
    if (info && (!info.isFile() || info.nlink > 1 || (info.nlink === 1 && !isPrivate(info)))) unsafe()
  }
  fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0), 0o600))
}

/** 이 크기까지는 열 때마다 전체를 점검한다(본체와 같은 값). 더 큰 파일은 wiki_sync의 상태 점검이 맡는다. */
const CHECK_BYTES = 2 * 1024 * 1024

/** 본체와 같은 설정으로 연다. 설정이 실제로 먹었는지 되물어 보고, 아니면 쓰지 않고 멈춘다. */
function openWal(file, timeoutMs = 5000) {
  const db = new DatabaseSync(file)
  const ask = name => Object.values(db.prepare(`PRAGMA ${name}`).get())[0]
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;')
    db.exec(`PRAGMA busy_timeout=${timeoutMs};`)
    shortenWait(db)
    const mode = retryBusy(() => (ask('journal_mode') === 'wal' ? 'wal' : ask('journal_mode=WAL')), timeoutMs < 5000 ? 2 : undefined)
    if (mode !== 'wal') fail('WIKI_OPEN_FAILED', '위키 데이터베이스를 WAL로 열 수 없어 쓰지 않았어요')
    db.exec('PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=200; PRAGMA journal_size_limit=4194304;')
    if (ask('synchronous') !== 2) fail('WIKI_OPEN_FAILED', '위키 데이터베이스에 쓴 것이 디스크에 남는지 보장할 수 없어 쓰지 않았어요')
    const bytes = ['', '-wal'].reduce((sum, suffix) => sum + (stat(file + suffix)?.size ?? 0), 0)
    if (bytes <= CHECK_BYTES && ask('quick_check') !== 'ok') throw new Error('database disk image is malformed')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

const tableNames = db => new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name))
const columnNames = (db, table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name))

// 공동 판은 로컬 앱과 색인의 파일을 절대 초기화하지 않는다.
export function openTeamDatabase(dir, { timeoutMs } = {}) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('TEAM_INVALID', '전용 폴더가 필요해요')
  assertRuntime()
  const file = path.join(dir, 'coordination.sqlite')
  preparePrivateFile(file)
  const db = openWal(file, timeoutMs === undefined ? undefined : Math.min(75, timeoutMs))
  try {
    transaction(db, () => {
      const id = db.prepare('PRAGMA application_id').get().application_id
      const version = db.prepare('PRAGMA user_version').get().user_version
      if (id === 0 && version === 0 && tableNames(db).size === 0) {
        db.exec('PRAGMA application_id=0x45475431; PRAGMA user_version=1;')
      } else if (id !== 0x45475431 || version !== 1) fail('TEAM_SCHEMA', '공동 판의 종류나 버전이 맞지 않아요')
    }, 3)
    return db
  } catch (error) { db.close(); throw error }
}

export function openMainDatabase(file) {
  assertRuntime()
  preparePrivateFile(file)
  let db
  try {
    db = openWal(file)
    const version = () => db.prepare('PRAGMA user_version').get().user_version
    if (version() === 0) {
      transaction(db, () => {
        if (version() === MAIN_SCHEMA_VERSION) return
        if (tableNames(db).size) fail('UNSUPPORTED_SCHEMA', '모르는 모양의 위키 데이터베이스예요. 초기화하지 않았어요')
        db.exec(MAIN_DDL)
      })
    }
    if (version() !== MAIN_SCHEMA_VERSION) fail('UNSUPPORTED_SCHEMA', '더 새 버전의 위키 데이터베이스예요. 초기화하지 않았어요')
    upgradeMain(db)
    return db
  } catch (error) {
    try { db?.close() } catch { /* 처음 오류를 남긴다 */ }
    if (isDamage(error)) fail('WIKI_CORRUPT', '위키 데이터베이스가 깨져 있어요. 지우거나 초기화하지 않았어요')
    throw error
  }
}

function upgradeMain(db) {
  const missing = () => {
    const tables = tableNames(db)
    if (!tables.has('agent_wiki_meta') || !tables.has('agent_wiki_pages')) fail('WIKI_CORRUPT', '위키 표가 빠져 있어요. 초기화하지 않았어요')
    const statements = []
    if (!tables.has('agent_wiki_events')) statements.push(EVENTS_DDL)
    if (!tables.has('agent_wiki_org_shares')) statements.push(SHARES_DDL)
    for (const [table, columns] of Object.entries(MAIN_LATER_COLUMNS)) {
      if (!tables.has(table)) continue
      const have = columnNames(db, table)
      for (const column of columns) if (!have.has(column)) statements.push(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT;`)
    }
    return statements
  }
  if (!missing().length) return
  transaction(db, () => {
    for (const sql of missing()) db.exec(sql)
    db.exec(`CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_board ON agent_wiki_pages (agent_id, board_id, updated_at, id);
      CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_superseded ON agent_wiki_pages (agent_id, superseded_by);
      CREATE INDEX IF NOT EXISTS agent_wiki_pages_agent_expires ON agent_wiki_pages (agent_id, expires_at, id);
      CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_board ON agent_wiki_events (agent_id, board_id, occurred_at, event_id);
      CREATE INDEX IF NOT EXISTS agent_wiki_events_agent_expires ON agent_wiki_events (agent_id, expires_at, event_id);`)
  })
}

const createTable = (name, { columns, key, unique, index, parent }) => {
  const fields = Object.entries(columns).map(([column, type]) => `${column} ${type}`)
  if (key) fields.push(`PRIMARY KEY (${key})`)
  if (parent) fields.push(`FOREIGN KEY (${key}) REFERENCES ${parent} (${key}) ON DELETE CASCADE`)
  if (unique) fields.push(`UNIQUE (${unique})`)
  return `CREATE TABLE IF NOT EXISTS ${name} (${fields.join(', ')});${index ? `CREATE INDEX IF NOT EXISTS ${name}_by ON ${name} (${index});` : ''}`
}

function indexNeedsWork(db) {
  const tables = tableNames(db)
  if (!tables.has('dev_wiki_fts')) return true
  return Object.entries(INDEX_TABLES).some(([name, { columns }]) => {
    if (!tables.has(name)) return true
    const have = columnNames(db, name)
    return Object.keys(columns).some(column => !have.has(column))
  })
}

function prepareIndex(db) {
  if (!indexNeedsWork(db)) return
  transaction(db, () => {
    const tables = tableNames(db)
    // 예전 전달 기록은 작업자와 구간 구분이 없고 쪽 칸 이름이 달랐다. 버리지 않고 'main' 작업자의 기록으로 옮긴다.
    if (tables.has('session_deliveries')) {
      const have = columnNames(db, 'session_deliveries')
      if (!['agent_key', 'epoch', 'item_key', 'rev'].every(column => have.has(column))) {
        const pick = (names, fallback) => names.find(name => have.has(name)) ?? fallback
        db.exec(`ALTER TABLE session_deliveries RENAME TO session_deliveries_before; ${createTable('session_deliveries', INDEX_TABLES.session_deliveries)}
          INSERT OR IGNORE INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at)
            SELECT session_id, ${pick(['agent_key', 'agent_id'], "'main'")}, ${pick(['epoch'], '1')}, ${pick(['item_key', 'page_id', 'id'], "''")}, ${pick(['rev', 'revision'], '1')}, ${pick(['channel'], "'hook'")}, ${pick(['at', 'delivered_at'], "''")}
            FROM session_deliveries_before;
          DROP TABLE session_deliveries_before;`)
      }
    }
    for (const [name, spec] of Object.entries(INDEX_TABLES)) {
      db.exec(createTable(name, spec))
      const have = columnNames(db, name)
      for (const [column, type] of Object.entries(spec.columns)) if (!have.has(column)) db.exec(`ALTER TABLE ${name} ADD COLUMN ${column} ${type}`)
    }
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS dev_wiki_fts USING fts5(id UNINDEXED, title, aliases, read_when, body, tokenize='trigram')")
    db.exec("INSERT INTO dev_wiki_fts(dev_wiki_fts, rank) VALUES('secure-delete', 1)")
  })
}

/** 예전 판이 점 없이 둔 보조 파일을 새 이름으로 옮긴다. 새 파일이 이미 있으면 버린다. 다른 프로세스가 쓰는 중이면 다음에 한다. */
export function moveOldIndex(old, file) {
  try {
    const info = stat(old)
    if (!info?.isFile() || info.nlink !== 1 || !isPrivate(info)) return
    const waiting = () => stat(`${old}-wal`)?.size > 0
    if (waiting()) {
      const db = new DatabaseSync(new URL(`${pathToFileURL(old).href}?mode=rw`))
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } finally { db.close() }
      if (waiting()) return
    }
    if (stat(file)) fs.rmSync(old)
    else fs.renameSync(old, file)
    for (const suffix of ['-wal', '-shm']) fs.rmSync(old + suffix, { force: true })
  } catch { /* 옮기지 못해도 새 파일로 일한다 */ }
}

/** 보조 파일은 다시 만들 수 있는 파생물이라, 깨졌으면 지우고 새로 만든다. 정본에는 이 규칙을 쓰지 않는다. */
export function openIndexDatabase(file) {
  if (file === ':memory:') {
    const db = new DatabaseSync(file)
    prepareIndex(db)
    return db
  }
  preparePrivateFile(file)
  const attempt = () => {
    const db = openWal(file)
    try {
      prepareIndex(db)
      db.prepare('SELECT count(*) AS n FROM dev_wiki_pages').get()
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }
  try { return attempt() } catch (error) {
    if (!isDamage(error)) throw error
    for (const suffix of ['', '-wal', '-shm', '-journal']) fs.rmSync(file + suffix, { force: true })
    preparePrivateFile(file)
    const db = attempt()
    db.prepare('INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES (?, ?)').run('rebuilt-at', new Date().toISOString())
    return db
  }
}

export function memoryMainDatabase() {
  const db = new DatabaseSync(':memory:')
  db.exec(MAIN_DDL)
  return db
}

/** 남의 데이터베이스를 흔적 없이 읽는다. 쓰는 중이면(-wal에 내용이 있으면) 그 내용까지 보이게 보통 읽기 전용으로 연다. 링크나 특수 파일은 열지 않는다. */
export function openReadOnlyDatabase(file) {
  const [, wal] = ['', '-wal', '-shm'].map(suffix => {
    const info = stat(file + suffix)
    if (info ? !info.isFile() : !suffix) unsafe()
    return info
  })
  const db = wal?.size ? new DatabaseSync(file, { readOnly: true }) : new DatabaseSync(new URL(`${pathToFileURL(file).href}?immutable=1`), { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1500;')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// ---- 본체 위키 쪽으로 옮기기 ----

const KIND_TO_WIKI = { rule: 'decision', decision: 'decision', vision: 'topic', protocol: 'topic', concept: 'entity', ref: 'note' }
export const WIKI_TO_KIND = { decision: 'decision', topic: 'protocol', entity: 'concept', event: 'ref', todo: 'ref', answer: 'ref', note: 'ref' }
const STATUS_TO_TIME = { Proposed: ['plan', 'planned'], Sunset: ['done', 'past'] }

/** 개발 위키 쪽 하나를 본체 Agent Wiki `putPage` 입력 하나로 옮긴다. 본체에 칸이 없는 것(언제 읽나, 별칭, 파일 규칙)은 보조 파일에만 있다. */
export function toAgentWikiPage(page) {
  const pending = page.correctionState === 'pending'
  const [status, slice] = pending ? ['plan', 'planned'] : STATUS_TO_TIME[page.docStatus] ?? ['done', 'present']
  const sourcePath = page.sources?.[0]?.path
  return {
    id: page.id,
    title: page.title,
    ...(page.summary ? { summary: page.summary } : {}),
    body: page.body,
    kind: pending ? 'note' : KIND_TO_WIKI[page.kind] ?? 'note',
    status,
    state: 'active',
    time: { slice, ...(page.saidAt ? { at: page.saidAt } : {}) },
    ...(sourcePath ? { sourceRef: `repo:${sourcePath}` } : {}),
    provenance: page.authoredBy === 'ai' || pending
      ? { kind: 'agent_note', by: 'dev-wiki agent', basis: page.decidedBy === 'user' ? 'attributed_report' : 'inference' }
      : { kind: 'document', by: 'dev-wiki seed', basis: 'record_based' },
    links: [
      ...(page.corrects ? [{ type: 'refers_to', to: page.corrects }] : []),
      ...(page.links ?? []).map(to => ({ type: 'refers_to', to })),
    ],
  }
}
