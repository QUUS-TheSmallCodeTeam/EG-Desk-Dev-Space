// 쪽을 읽고 쓰는 한 곳. 글(제목, 요약, 본문, 판 번호)의 정본은 본체 위키 데이터베이스이고, 나머지 칸은 보조 파일에 있다.
// 읽을 때마다 정본과 보조를 맞춘다: 본체에서 고친 쪽은 고친 대로, 잊은 쪽은 검색 색인과 판 이력까지 지운다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import {
  ASSIGNMENT_ROUTE_EVENTS, DECISION_ROUTE_CHANNELS, DECISION_ROUTE_EVENTS, DECISION_ROUTE_PURPOSES, PRE_TOOL_ENTRY_KINDS, PROMPT_ROUTES, PROMPT_STAGES,
  EVIDENCE_KINDS, FEEDBACK_CUES, MAIN_SCHEMA_VERSION, RULE_CHANGE_KINDS, SAFE_ID, WIKI_TO_KIND, WRITABLE_KINDS, WikiError,
  assertPlainAncestors, memoryMainDatabase, moveOldIndex, openIndexDatabase, openMainDatabase, openReadOnlyDatabase, storagePaths, toAgentWikiPage, transaction,
} from './schema.mjs'
import { directiveInstant, evidenceDetail, hasHashedQuote, normalizeDirective, omits, sameDirective, verifyCorrectionEvidence } from './corrections.mjs'
import { createDecisionLedger } from './decision-ledger.mjs'
import { createFeedbackTracker } from './feedback-tracker.mjs'
import { assertNoSecrets, cleanText, clip, containsSecret, scrubPersonal } from './sanitizer.mjs'

const fail = (code, message, details) => { throw new WikiError(code, message, details) }
const sha256 = text => createHash('sha256').update(text).digest('hex')
// 없는 번호를 공용 세션으로 만들지 않는다. 유효한 번호 자체는 바꾸지 않는다.
export const validHookSession = id => typeof id === 'string' && id.length <= 200
  && !/\p{Cc}/u.test(id) && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(id)
const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback } catch { return fallback } }
const SEED_BY = /^dev-wiki seed (\d+)$/
const AGENT_BY = 'dev-wiki agent'
/** 사람이 확인한 정정을 반영한 쪽. 글은 AI가 옮겼지만 정한 것은 사람이다. */
const APPLIED_BY = 'dev-wiki applied'
const EVENT_PREFIX = 'dev-wiki:'
const SESSION_RULE_TTL = 30 * 86_400_000
const FEEDBACK_CUE_TTL = 10 * 60_000
const TEST_ACTIVITY_SCOPE = "session_id = ? AND agent_key IN ('#test-edit', '#test-requested') AND epoch = 1 AND channel = 'test-activity'"
const RULE_CHANGE_LIMIT = 32
const WORKER_CHANGE = { min: 'workerMin', max: 'workerMax', range: 'workerRange', withdrawn: 'workerWithdrawn', clarify: 'workerClarify' }
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
const AREA = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,39}$/u
const FILE_PATTERN = /^[^\u0000-\u001f\\]{1,240}$/
const READ_WHEN_LINE = /^읽을 때: (.+)$/m
const PAGE_TABLES = [['dev_wiki_pages', 'id'], ['dev_wiki_revisions', 'page_id'], ['dev_wiki_file_rules', 'page_id'], ['dev_wiki_sources', 'page_id'], ['dev_wiki_fts', 'id']]

const OBSERVATION_DAYS = 14
const observationFirstDay = (now, days) => new Date(now - (Math.min(days, OBSERVATION_DAYS) - 1) * 86_400_000).toISOString().slice(0, 10)
const observationScope = scope => typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope)
const PROMPT_TRACE_LIMIT = 32
const promptTraceCutoff = (now, days = OBSERVATION_DAYS) => new Date(now - Math.min(days, OBSERVATION_DAYS) * 86_400_000).toISOString()
const validTraceTime = value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString() === value
const validDeadline = (until, remaining) => until === null ? remaining === null :
  validTraceTime(until) && (remaining === null || (Number.isSafeInteger(remaining) && remaining >= 0 && remaining <= 100))
const deadlineInRange = (at, until) => until === null || (until > at && Date.parse(until) - Date.parse(at) <= SESSION_RULE_TTL)

function deadlineInput(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))
    || Reflect.ownKeys(patch).length !== 3) bad('마감 조건의 입력 항목을 확인해 주세요')
  const [until, remaining, promptSerial] = ['until', 'remaining', 'promptSerial'].map(k => Object.getOwnPropertyDescriptor(patch, k)?.value)
  if (!validDeadline(until, remaining) || !Number.isSafeInteger(promptSerial) || promptSerial < 1) {
    bad('마감 시각, 잔량과 요청 번호를 확인해 주세요')
  }
  return { until, remaining, promptSerial }
}

// 직접 받은 값만 쓴다. 접근자를 실행하거나 원문 등 다른 필드를 넘기지 않는다.
function conditionFields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    bad('대화 조건을 확인해 주세요')
  }
  const fields = Object.create(null)
  for (const key of Reflect.ownKeys(input)) {
    const field = Object.getOwnPropertyDescriptor(input, key)
    if (!allowed.includes(key) || !field || !Object.hasOwn(field, 'value')) bad('대화 조건의 항목을 확인해 주세요')
    fields[key] = field.value
  }
  return fields
}

function recoveryInput(input) {
  const fields = conditionFields(input, ['scope', 'proof', 'deadline', 'tier'])
  if (!observationScope(fields.scope) || !observationScope(fields.proof) || !('deadline' in fields || 'tier' in fields)) {
    bad('복구 근거와 조건을 확인해 주세요')
  }
  if ('deadline' in fields) {
    fields.deadline = conditionFields(fields.deadline, ['at', 'until', 'remaining'])
    const { at, until, remaining } = fields.deadline
    if (!validTraceTime(at) || until === null || !validDeadline(until, remaining) || !deadlineInRange(at, until)) {
      bad('마감 지시의 시각과 잔량을 확인해 주세요')
    }
  }
  if ('tier' in fields) {
    fields.tier = conditionFields(fields.tier, ['at', 'mode'])
    const { at, mode } = fields.tier
    if (!validTraceTime(at) || mode !== 'standard') bad('복구할 Codex 속도 지시를 확인해 주세요')
  }
  return fields
}

function workingInput(input) {
  const fields = conditionFields(input, ['promptSerial', 'deadline', 'resources', 'restriction', 'worker'])
  if (!Number.isSafeInteger(fields.promptSerial) || fields.promptSerial < 1) bad('요청 번호를 확인해 주세요')
  if ('deadline' in fields) {
    fields.deadline = conditionFields(fields.deadline, ['until', 'remaining'])
    const { until, remaining } = fields.deadline
    if (until === null || !validDeadline(until, remaining)) bad('마감 시각과 잔량을 확인해 주세요')
  }
  if ('resources' in fields) {
    const r = conditionFields(fields.resources, ['codexTier', 'serialHeavy', 'creditHold', 'entitlement'])
    if (!Object.keys(r).length || ('codexTier' in r && !['standard', 'fast'].includes(r.codexTier))
      || ('serialHeavy' in r && r.serialHeavy !== true)
      || (('creditHold' in r || 'entitlement' in r) && !(r.creditHold === true && r.entitlement === false))) {
      bad('속도, 직렬 실행 또는 크레딧 사용 금지 조건을 확인해 주세요')
    }
    fields.resources = r
  }
  if ('restriction' in fields) {
    fields.restriction = conditionFields(fields.restriction, ['paused', 'readOnly'])
    const { paused, readOnly } = fields.restriction
    if (typeof paused !== 'boolean' || typeof readOnly !== 'boolean' || !(paused || readOnly)) bad('중단이나 읽기 전용을 지정해 주세요')
  }
  if ('worker' in fields && typeof fields.worker !== 'function') bad('작업자 수 조건 변경 함수를 확인해 주세요')
  const { deadline, resources, restriction, worker } = fields
  // 크레딧 금지와 전환 해제는 한 조건이다. 기존에 적용 중인 조건은 세지 않는다.
  const conditions = [deadline, resources?.codexTier, resources?.serialHeavy, resources?.creditHold, restriction, worker]
  if (!(deadline || resources?.codexTier) || conditions.filter(Boolean).length < 2) bad('마감 또는 속도를 포함해 두 가지 이상 지정해 주세요')
  return fields
}

function workerBounds(result) {
  const fields = conditionFields(result, ['next', 'temporary', 'notice'])
  fields.next = conditionFields(fields.next, ['scope', 'mode', 'min', 'max'])
  if (!['min', 'max', 'range'].includes(fields.next.mode) || ('temporary' in fields && typeof fields.temporary !== 'boolean')) {
    bad('작업자 수의 상한, 하한 또는 범위를 확인해 주세요')
  }
  return fields
}

function requireRuleWrite(saved) {
  if (saved?.changes !== 1) fail('WIKI_WRITE_FAILED', '대화 조건을 저장할 수 없어요')
}

// 시작 시각이 없는 구버전 동의와, 값이 손상된 동의를 구분한다.
const PROMPT_CONSENT = `SELECT stamp.key IS NULL AS legacy, stamp.value AS since
  FROM main.dev_wiki_meta AS opt LEFT JOIN main.dev_wiki_meta AS stamp ON stamp.key = ?
  WHERE opt.key = ? AND opt.value = 'on'`
const promptConsentKeys = key => ['codex-prompt-since:' + key, 'codex-prompt:' + key]
function promptSince(row, now) {
  if (!row || !Number.isSafeInteger(now) || !Number.isFinite(new Date(now).getTime())) return null
  if (row.legacy === 1) return 'legacy'
  return validTraceTime(row.since) && Date.parse(row.since) <= now ? row.since : null
}

const validTraceTurn = id => id === null || (typeof id === 'string' && id.length <= 200 && id.trim().length > 0)
  || (Number.isSafeInteger(id) && id >= 0)
const traceTurnHash = (scope, sessionId, turnId) => sha256(JSON.stringify([scope, sessionId, 'turn', turnId]))
function promptProof(sessionId, input) {
  try {
    const { scope, turnId, promptHash } = conditionFields(input, ['scope', 'turnId', 'promptHash'])
    if (turnId !== null && validTraceTurn(turnId) && observationScope(scope) && observationScope(promptHash)) {
      return { scope, promptHash, turnHash: traceTurnHash(scope, sessionId, turnId) }
    }
  } catch { /* 선택 근거가 없어도 직접 지시는 처리한다. */ }
  return null
}

function savedConditions(row, at, deadline, tier) {
  if (!row.cursor || !row.textHash || !row.turnHash || !validTraceTime(at) || at < row.at || at > row.preparedAt
    || (deadline === null && tier === null) || ![null, 'withdraw', 'standard', 'fast'].includes(tier)) return null
  if (deadline !== null && deadline !== 'withdraw'
    && (!validTraceTime(deadline) || deadline <= at || !deadlineInRange(row.at, deadline))) return null
  return { at, ...(deadline && { deadline }), ...(tier && { tier }) }
}

// 선택 정보가 손상돼도 정상인 준비 기록은 읽는다. 큰 정수와 NUL이 든 값은
// SQLite에서 제외해 JS 변환 오류나 잘린 문자열을 유효한 기록으로 오인하지 않는다.
const SAVED_COLUMNS = ['saved_at', 'deadline', 'tier'].map(name =>
  `, CASE WHEN s.${name} IS NULL OR (typeof(s.${name}) = 'text' AND instr(s.${name}, char(0)) = 0)
    THEN s.${name} ELSE '' END AS ${name}`).join('')

const traceInputKeys = ['serial', 'turnId', 'promptHash', 'textHash', 'route', 'pick_s1', 'pick_s2', 'classify_turn', 'selected', 'included']
const validTraceFields = ({ serial, promptHash, textHash, route, pick_s1, pick_s2, classify_turn, selected, included }) =>
  Number.isSafeInteger(serial) && serial > 0 && observationScope(promptHash) && (textHash === null || observationScope(textHash))
  && PROMPT_ROUTES.includes(route) && [pick_s1, pick_s2, classify_turn].every(stage => PROMPT_STAGES.includes(stage))
  && (route !== 'model' || pick_s2 === 'answered')
  && Number.isSafeInteger(selected) && selected >= 0 && selected <= 1000
  && Number.isSafeInteger(included) && included >= 0 && included <= selected && (included === 0 || textHash !== null)
const PREPARED_TRACE_COLUMNS = `serial, at, prepared_at AS preparedAt, turn_hash AS turnHash,
  prompt_hash AS promptHash, text_hash AS textHash, route, pick_s1, pick_s2, classify_turn, selected, included`
const validPreparedTrace = (row, now) => validTraceFields(row) && (row.turnHash === null || observationScope(row.turnHash))
  && validTraceTime(row.at) && validTraceTime(row.preparedAt) && row.preparedAt >= row.at
  && Date.parse(row.preparedAt) <= now && Date.parse(row.preparedAt) - Date.parse(row.at) <= FEEDBACK_CUE_TTL

const preToolKind = (channel, kind) => typeof channel === 'string' && Object.hasOwn(PRE_TOOL_ENTRY_KINDS, channel)
  && PRE_TOOL_ENTRY_KINDS[channel].includes(kind)
const hasPreToolTable = db => db.prepare("PRAGMA main.table_list('pre_tool_entry_daily')").get()?.type === 'table'

// 설정과 최종 선별은 훅마다 하나씩이다. 여러 단계에서 답과 미확인이 함께
// 생길 수 있고, 한도에 걸리면 시도하기 전에 막힐 수도 있다.
function decisionRouteCounts(channel, purpose, rows) {
  if (!DECISION_ROUTE_CHANNELS.includes(channel) || !DECISION_ROUTE_PURPOSES.includes(purpose)) return null
  if (purpose === 'assignment' && channel !== 'common') return null
  const allowed = purpose === 'assignment' ? ASSIGNMENT_ROUTE_EVENTS : DECISION_ROUTE_EVENTS
  const counts = {}
  for (const { event, count, invalid } of rows) {
    if (!allowed.includes(event) || Object.hasOwn(counts, event) || !Number.isSafeInteger(count) || count < 1) return null
    if (!Number.isSafeInteger(invalid) || invalid < 0 || (invalid && event !== 'attempted')) return null
    counts[event] = count
    if (invalid) counts.invalidReply = invalid
  }
  return validRouteTotals(purpose, counts) ? counts : null
}

function validRouteTotals(purpose, counts) {
  const { switchOn = 0, switchOff = 0, priority = 0, local = 0, model = 0, fallback = 0,
    attempted = 0, blocked = 0, answered = 0, unconfirmed = 0, invalidReply = 0 } = counts
  const hooks = switchOn + switchOff
  if (!Number.isSafeInteger(hooks) || !hooks || hooks !== local + model + fallback) return false
  if (switchOff + priority > local || attempted > switchOn - priority || blocked > switchOn - priority) return false
  if (model > answered || answered > attempted || unconfirmed > attempted || invalidReply > attempted) return false
  // 위임은 한 번만 묻는다. 질문에서는 분류, 목차, 본문 단계의 결과가 다를 수 있다.
  return purpose !== 'delegation' || answered + unconfirmed + invalidReply <= attempted
}

const emptyTestActivity = () => ({ edits: [], requests: [], unspecified: null })
function isActivityPath(file) {
  if (typeof file !== 'string' || file.length > 500 || !/^[\p{L}\p{M}\p{N}_./+-]+$/u.test(file)) return false
  const parts = file.split('/')
  return parts.length <= 48 && !parts.some(part => !part || part === '.' || part === '..' || part === '.git')
    && !/^(?:Users|home)\//i.test(file) && scrubPersonal(file) === file && !containsSecret(file)
}

const contentHash = row => sha256(JSON.stringify([row.title, row.summary ?? null, row.body, row.kind, row.status, row.time_slice, row.source_ref ?? null]))
const seedVersionOf = row => Number(parse(row.provenance_json, {}).by?.match(SEED_BY)?.[1] ?? NaN)
const isLive = (row, now) => row.state === 'active' && row.status !== 'superseded' && !row.superseded_by && !(row.expires_at && Date.parse(row.expires_at) <= now)
const refsOf = meta => [...(meta?.sources ?? []).map(source => source.path), ...(meta?.provenance?.path ? [meta.provenance.path] : [])].map(path => `repo:${path}`)
// 지시 본문은 처음 쓴 판만 검증했다. 이력으로 넘기면서 한 번 올리는 판 외에
// 본체가 새로 쓴 판은 원래 발언으로 전달하지 않는다.
const verifiedDirective = (row, meta) => !meta.appEdited && meta.provenance.verified === 'said'
  && parse(row.provenance_json, {}).by === AGENT_BY && row.time_at === meta.saidAt
  && row.revision === (row.status === 'superseded' ? 2 : 1)
/** 본체 열 이름으로 옮긴 글. 견주기와 저장이 같은 값을 쓰게 한 곳에서 자른다. */
const columnsOf = wiki => ({
  title: clip(wiki.title, 160), summary: wiki.summary ? clip(wiki.summary, 400) : null, body: clip(wiki.body, 64 * 1024), kind: wiki.kind, status: wiki.status,
  time_slice: wiki.time.slice, time_at: wiki.time.at ?? null, source_ref: wiki.sourceRef ? clip(wiki.sourceRef, 300) : null,
})

export function openDevWikiStore(options) { return new DevWikiStore(options) }

const PROMPT_TRACE_READER = Symbol('prompt trace reader')

// 쓰기용 열기 함수는 폴더와 파일을 만들거나 손상된 색인을 교체할 수 있다.
// 여기서는 같은 소유권과 권한을 확인하되 이미 있는 로컬 색인만 읽는다.
function openPromptTraceIndex({ rootDir, indexPath }) {
  const unsafe = () => fail('UNSAFE_PATH', '추적 색인의 위치와 접근 권한을 확인할 수 없어요')
  const unavailable = () => fail('WIKI_OPEN_FAILED', '기존 추적 색인을 읽기 전용으로 열 수 없어요')
  const check = (file, directory = false) => {
    const info = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!info) return null
    if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) unsafe()
    if (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) unsafe()
    return info
  }
  let db
  try {
    if (process.platform === 'win32' ? !/^[a-z]:\\/i.test(rootDir) : !rootDir.startsWith('/')) unsafe()
    assertPlainAncestors(rootDir)
    if (!check(rootDir, true) || !check(indexPath)?.size) unavailable()
    const wal = check(indexPath + '-wal')
    const shm = check(indexPath + '-shm')
    // WAL을 읽을 때 SQLite가 빠진 공유 메모리 파일을 새로 만들지 않게 한다.
    if (check(indexPath + '-journal')?.size || (wal?.size && !shm?.size)) unavailable()
    db = openReadOnlyDatabase(indexPath)
    if (db.prepare('PRAGMA query_only').get()?.query_only !== 1 ||
        db.prepare("PRAGMA main.table_list('dev_wiki_meta')").get()?.type !== 'table') unavailable()
    return db
  } catch (error) {
    db?.close()
    if (error instanceof WikiError) throw error
    unavailable()
  }
}

export function openPromptTraceStore({ env = process.env } = {}) {
  const store = new DevWikiStore({ env }, PROMPT_TRACE_READER)
  return Object.freeze({
    get rootKey() { return store.rootKey },
    set rootKey(value) { store.rootKey = value },
    codexPromptOptIn: store.codexPromptOptIn.bind(store),
    codexPromptSince: store.codexPromptSince.bind(store),
    promptTraces: store.promptTraces.bind(store),
    promptTraceBoundary: store.promptTraceBoundary.bind(store),
    close: store.close.bind(store),
  })
}

class DevWikiStore {
  #main; #index; #now; #paths
  #seenVersion = null
  #conditionProofs = new Map()

  constructor({ env = process.env, readOnly = false, now = Date.now } = {}, mode) {
    this.readOnly = readOnly
    this.rootKey = ''
    this.#now = now
    this.#paths = storagePaths(env)
    this.agentId = this.#paths.agentId
    // 기존 readOnly 모드는 세션 키를 생략한다. 추적 조회는 원래 키를 쓰고
    // SQLite의 읽기 전용 연결과 위 조회 전용 인터페이스로 쓰기를 차단한다.
    if (mode === PROMPT_TRACE_READER) {
      this.#index = openPromptTraceIndex(this.#paths)
      return
    }
    if (readOnly) {
      this.#index = openIndexDatabase(':memory:')
      this.#main = this.#readOnlyCopy()
    } else {
      this.#main = openMainDatabase(this.#paths.mainPath)
      moveOldIndex(this.#paths.oldIndexPath, this.#paths.indexPath)
      try { this.#index = openIndexDatabase(this.#paths.indexPath) } catch (error) { this.#main.close(); throw error }
    }
    this.ledger = createDecisionLedger(this.#index, now)
    this.feedback = createFeedbackTracker(this.#index, now)
  }

  close() {
    this.#conditionProofs.clear()
    for (const db of [this.#main, this.#index]) try { db?.close() } catch { /* 이미 닫힘 */ }
  }

  #iso(now = this.#now()) { return new Date(now).toISOString() }
  #row(id) { return this.#main.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND id = ?').get(this.agentId, id) }

  /** 읽기 전용: 디스크 내용을 메모리로 옮겨 놓고 쓴다. 디스크에는 옆 파일 하나도 만들지 않는다. */
  #readOnlyCopy() {
    assertPlainAncestors(this.#paths.rootDir)
    const memory = memoryMainDatabase()
    const copy = (file, tables, target) => {
      if (!fs.existsSync(file)) return
      const source = openReadOnlyDatabase(file)
      try {
        for (const [table, where, ...values] of tables) {
          const rows = source.prepare(`SELECT * FROM ${table} ${where}`).all(...values)
          if (!rows.length) continue
          const have = new Set(target.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name))
          const columns = Object.keys(rows[0]).filter(column => have.has(column))
          const insert = target.prepare(`INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
          for (const row of rows) insert.run(...columns.map(column => row[column]))
        }
      } finally { source.close() }
    }
    try {
      copy(this.#paths.mainPath, [['agent_wiki_pages', 'WHERE agent_id = ?', this.agentId], ['agent_wiki_events', 'WHERE agent_id = ? AND idempotency_key LIKE ?', this.agentId, `${EVENT_PREFIX}%`]], memory)
    } catch (error) {
      memory.close()
      if (/malformed|not a database|no such table/i.test(error.message)) fail('WIKI_CORRUPT', '위키 데이터베이스를 읽을 수 없어요. 고치거나 지우지 않았어요')
      throw error
    }
    const { indexPath, oldIndexPath } = this.#paths
    try { copy(fs.existsSync(indexPath) ? indexPath : oldIndexPath, [['dev_wiki_forgotten', ''], ['decision_ledger', ''], ['turn_feedback', '']], this.#index) } catch { /* 보조 파일은 없어도 된다 */ }
    return memory
  }

  // ---- 본체 권한 회수 ----

  #sourceRefs(row, meta, target, db = this.#main) {
    const refs = [...(row.source_ref ? [row.source_ref] : []), ...refsOf(meta), ...refsOf(target)]
    // 폐기된 씨앗은 새 색인에 원문 목록이 없다. 정본에 남은 출처도 같은 권한으로 본다.
    if (meta.provenance.directive && meta.corrects && (!target?.sources?.length || db !== this.#main)) {
      const source = db.prepare('SELECT source_ref FROM agent_wiki_pages WHERE agent_id = ? AND id = ?').get(this.agentId, meta.corrects)
      if (source?.source_ref) refs.push(source.source_ref)
    }
    return refs
  }

  #revoked() {
    let text
    try { text = fs.readFileSync(this.#paths.aclPath, 'utf8') } catch (error) {
      if (error.code === 'ENOENT') return () => false
      fail('ACL_UNAVAILABLE', '본체의 권한 회수 목록을 읽을 수 없어 위키를 보여 주지 않아요')
    }
    const policy = parse(text, null)
    if (!Number.isSafeInteger(policy?.epoch) || policy.epoch < 1 || !Array.isArray(policy.revokedSources) || !Array.isArray(policy.auditLog)) {
      fail('ACL_UNAVAILABLE', '본체의 권한 회수 목록이 깨져 있어 위키를 보여 주지 않아요')
    }
    const normalize = value => {
      let out = value
      for (let i = 0; i < 3; i += 1) try { out = decodeURIComponent(out) } catch { break }
      return out.normalize('NFC').toLowerCase()
    }
    // 본체보다 넓게 걸린다(부분 일치). 덜 막는 쪽보다 더 막는 쪽이 안전하다.
    const rules = policy.revokedSources
      .filter(rule => typeof rule?.sourcePattern === 'string' && rule.sourcePattern && (!rule.agentId || rule.agentId === '*' || rule.agentId === this.agentId))
      .map(rule => new RegExp(normalize(rule.sourcePattern).split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*'), 's'))
    return refs => rules.length > 0 && refs.some(ref => rules.some(rule => rule.test(normalize(ref))))
  }

  // ---- 정본과 보조 맞추기 ----

  #mainVersion() { return this.#main.prepare('PRAGMA data_version').get().data_version }

  #indexDelta() {
    const known = new Map(this.#index.prepare('SELECT id, rev, replaced_by, authored_by FROM dev_wiki_pages').all().map(row => [row.id, row]))
    const rows = this.#main.prepare('SELECT id, revision, superseded_by FROM agent_wiki_pages WHERE agent_id = ?').all(this.agentId)
    const changed = rows.filter(row => {
      const have = known.get(row.id)
      return !have || have.rev !== row.revision || (have.replaced_by || null) !== (row.superseded_by || null)
    })
    const present = new Set(rows.map(row => row.id))
    const gone = [...known.values()].filter(row => !present.has(row.id))
    return { rows, changed, gone }
  }

  #sync() {
    // data_version은 다른 연결이 쓴 때만 바뀐다. 이 연결이 쓴 것은 쓸 때 보조에 바로 반영한다.
    const version = this.#mainVersion()
    if (version === this.#seenVersion) return
    const delta = this.#indexDelta()
    if (delta.changed.length || delta.gone.length) {
      const purged = transaction(this.#index, () => {
        // 보조 잠금을 기다리는 사이 새로 등록한 쪽을 잊음 처리하지 않는다.
        const { rows, changed, gone } = this.#indexDelta()
        if (!changed.length && !gone.length) return false
        if (rows.length) for (const row of gone) this.#purge(row.id, row.authored_by === 'repo_doc')
        else {
          // 정본이 통째로 새것이다. 하나씩 잊은 것이 아니므로 잊음 표시를 남기지 않는다.
          for (const table of [...PAGE_TABLES.map(([name]) => name), 'dev_wiki_requests', 'dev_wiki_forgotten']) this.#index.exec(`DELETE FROM ${table}`)
        }
        const visited = new Set()
        for (const row of changed) this.#adopt(row.id, visited)
        return gone.length > 0
      })
      if (purged) this.#index.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    }
    this.#seenVersion = version
  }

  #purge(id, isSeed) {
    for (const [table, column] of PAGE_TABLES) this.#index.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(id)
    this.#index.prepare("UPDATE dev_wiki_requests SET status = 'forgotten' WHERE page_id = ?").run(id)
    if (isSeed) this.#index.prepare('INSERT OR REPLACE INTO dev_wiki_forgotten (id, at) VALUES (?, ?)').run(id, this.#iso())
  }

  /** 정본의 쪽 하나를 보조에 반영한다. 보조에 없던 쪽의 칸은 기록 사건, 앞 쪽, 본체 갈래 차례로 채운다. */
  #adopt(id, visited) {
    if (visited.has(id)) return
    visited.add(id)
    const row = this.#row(id)
    if (!row) return
    const hash = contentHash(row)
    const have = this.#meta(id)
    if (have?.contentHash === hash) {
      this.#index.prepare('UPDATE dev_wiki_pages SET rev = ?, replaced_by = ? WHERE id = ?').run(row.revision, row.superseded_by || null, id)
      return
    }
    const provenance = parse(row.provenance_json, {})
    const meta = have ?? this.#metaFromEvent(row) ?? this.#metaFromPredecessor(row, visited) ?? {
      kind: WIKI_TO_KIND[row.kind] ?? 'ref', rankTier: row.kind === 'decision' ? 3 : 4, authoredBy: SEED_BY.test(provenance.by ?? '') ? 'repo_doc' : 'ai', readWhen: row.summary ?? row.title,
    }
    if (!SEED_BY.test(provenance.by ?? '') && provenance.by !== AGENT_BY) {
      meta.appEdited = true
      meta.authoredBy = row.corrected_by === 'user' || provenance.kind === 'utterance' ? 'user' : 'ai'
    }
    this.#putMeta({ ...meta, id }, row)
  }

  #metaFromEvent(row) {
    const event = this.#main.prepare(`SELECT payload_json FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ?
      AND json_extract(payload_json, '$.pageId') = ? ORDER BY json_extract(payload_json, '$.rev') DESC LIMIT 1`).get(this.agentId, `${EVENT_PREFIX}%`, row.id)
    const payload = event && parse(event.payload_json, null)
    if (!payload) return null
    return {
      kind: payload.devKind, area: payload.area, fileGlobs: payload.fileGlobs, corrects: payload.corrects, correctionState: payload.corrects ? 'pending' : null,
      authoredBy: payload.status === 'applied' ? 'user' : 'ai', decidedBy: payload.decidedBy, saidAt: payload.saidAt, provenance: payload.evidence, rankTier: 3,
      readWhen: row.body.match(READ_WHEN_LINE)?.[1] ?? row.title,
    }
  }

  #metaFromPredecessor(row, visited) {
    const before = this.#main.prepare('SELECT id FROM agent_wiki_pages WHERE agent_id = ? AND superseded_by = ? ORDER BY updated_at DESC LIMIT 1').get(this.agentId, row.id)
    if (!before) return null
    if (!this.#meta(before.id)) this.#adopt(before.id, visited)
    const prior = this.#meta(before.id)
    // 뒤 쪽의 사건이 없으면 앞 지시의 발언 시각, 검증, 권한을 대신 쓰지 않는다.
    if (prior?.provenance.directive) return { kind: prior.kind, area: prior.area, correctionState: 'unverified' }
    return prior
  }

  #meta(id) {
    const row = this.#index.prepare('SELECT * FROM dev_wiki_pages WHERE id = ?').get(id)
    return row ? toMeta(row, this.#index.prepare('SELECT pattern FROM dev_wiki_file_rules WHERE page_id = ? ORDER BY position, pattern').all(id).map(rule => rule.pattern)) : null
  }

  #putMeta(meta, row) {
    this.#index.prepare(`INSERT OR REPLACE INTO dev_wiki_pages
      (id, kind, area, read_when, aliases_json, paired_tests_json, sources_json, provenance_json, authored_by, decided_by, said_at, corrects, correction_state, replaced_by, doc_status, rank_tier, pinned, rev, content_hash, app_edited, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      meta.id, meta.kind ?? 'ref', meta.area ?? 'general', meta.readWhen ?? '', JSON.stringify(meta.aliases ?? []), JSON.stringify(meta.pairedTests ?? []),
      JSON.stringify(meta.sources ?? []), JSON.stringify(meta.provenance ?? {}), meta.authoredBy ?? 'ai', meta.decidedBy ?? null, meta.saidAt ?? null,
      meta.corrects ?? null, meta.correctionState ?? null, row.superseded_by || null, meta.docStatus ?? null, meta.rankTier ?? 4, meta.pinned ? 1 : 0,
      row.revision, contentHash(row), meta.appEdited ? 1 : 0, this.#iso())
    this.#index.prepare('DELETE FROM dev_wiki_file_rules WHERE page_id = ?').run(meta.id)
    const addRule = this.#index.prepare('INSERT OR IGNORE INTO dev_wiki_file_rules (page_id, pattern, position) VALUES (?, ?, ?)')
    for (const [position, pattern] of (meta.fileGlobs ?? []).entries()) addRule.run(meta.id, pattern, position)
    this.#index.prepare('DELETE FROM dev_wiki_fts WHERE id = ?').run(meta.id)
    this.#index.prepare('INSERT INTO dev_wiki_fts (id, title, aliases, read_when, body) VALUES (?, ?, ?, ?, ?)')
      .run(meta.id, row.title, (meta.aliases ?? []).join(' '), meta.readWhen ?? '', `${row.summary ?? ''}\n${row.body}`)
    this.#index.prepare('INSERT OR IGNORE INTO dev_wiki_revisions (page_id, rev, title, body, written_by, at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(meta.id, row.revision, row.title, row.body, meta.authoredBy ?? 'ai', row.updated_at)
  }

  // ---- 읽기 ----

  /** 평소에는 현재 쪽만. 명시한 과거 시각으로는 지시만 살피며, 읽기 권한은 언제나 지금 것으로 확인한다. */
  listPages({ directiveAsOf } = {}) {
    this.#sync()
    const revoked = this.#revoked()
    const now = this.#now()
    const asOf = directiveAsOf === undefined ? null : Date.parse(directiveInstant(directiveAsOf))
    if (asOf !== null && asOf > now) bad('아직 오지 않은 시각의 지시는 조회할 수 없어요')
    const rules = Map.groupBy(this.#index.prepare('SELECT page_id, pattern FROM dev_wiki_file_rules ORDER BY position, pattern').all(), rule => rule.page_id)
    const metas = new Map(this.#index.prepare('SELECT * FROM dev_wiki_pages').all().map(row => [row.id, toMeta(row, (rules.get(row.id) ?? []).map(rule => rule.pattern))]))
    const states = Map.groupBy(this.sourceStates(), row => row.page_id)
    const pages = []
    for (const row of this.#main.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? ORDER BY id').all(this.agentId)) {
      const meta = metas.get(row.id)
      if (!meta || (meta.correctionState && meta.correctionState !== 'pending')) continue
      const directive = meta.provenance.directive
      if (directive && (!verifiedDirective(row, meta) || directive.action === 'withdraw' || Date.parse(meta.saidAt) > (asOf ?? now))) continue
      if (asOf === null) {
        if (!isLive(row, now)) continue
      } else {
        if (!directive) continue
        // [발언 시각, 교체·철회 시각 또는 기한). 만료된 후속 지시가 앞 지시를 되살리지 않는다.
        if (row.expires_at && Date.parse(row.expires_at) <= asOf) continue
        if (!isLive(row, asOf) && !(row.status === 'superseded' && Date.parse(row.superseded_at) > asOf)) continue
      }
      if (revoked(this.#sourceRefs(row, meta, metas.get(meta.corrects)))) continue
      const seen = states.get(row.id) ?? []
      pages.push({
        ...meta, title: row.title, summary: row.summary ?? '', body: row.body, rev: row.revision, updatedAt: row.updated_at,
        links: parse(row.links_json, []).map(link => link.to).filter(to => to !== meta.corrects),
        sources: meta.sources.map(source => {
          const state = seen.find(item => item.path === source.path)
          return state ? { ...source, lines: parse(state.lines_json, []), missing: state.missing === 1, stale: state.stale === 1 } : source
        }),
        stale: seen.some(item => item.stale === 1 || item.missing === 1),
      })
    }
    return pages.sort((a, b) => a.rankTier - b.rankTier || (a.id < b.id ? -1 : 1))
  }

  getPage(id) { return this.listPages().find(page => page.id === id) ?? null }
  pendingFor(id) { return this.listPages().filter(page => page.corrects === id && page.correctionState === 'pending') }

  /** 이전 구간에서 받은 지시의 후속 쪽도 재개 후보에 넣는다. 전달 기록 자체는 바꾸지 않는다. */
  resumedPages(pages, before) {
    const ids = new Set(before)
    const visible = new Set(pages.map(page => page.id))
    let revoked
    for (const id of before) {
      if (visible.has(id) || !/^(fix|note)\//.test(id)) continue
      const change = this.#latestDirective(id, revoked ??= this.#revoked())
      if (change?.kind === 'replace') ids.add(change.id)
    }
    return pages.filter(page => ids.has(page.id))
  }

  /** 선별이나 브리지 응답을 기다리는 사이 철회, 교체, 기한 만료, 권한 회수가 있을 수 있다. */
  currentSelection(items, pageOf = page => page) {
    if (!items.some(item => pageOf(item)?.provenance?.directive)) return items
    const live = this.readOnly ? this.#liveReadOnlyDirectives(items.map(pageOf)) : new Map(this.listPages().map(page => [page.id, page.rev]))
    return items.filter(item => {
      const page = pageOf(item)
      return !page?.provenance?.directive || live.get(page.id) === page.rev
    })
  }

  // 읽기 전용 저장소는 열 때 만든 사본이다. 브리지 대기 뒤에는 전체를 다시
  // 복사하지 않고 전달 후보인 지시만 정본에서 기본 키로 확인한다.
  #liveReadOnlyDirectives(pages) {
    const live = new Map()
    assertPlainAncestors(this.#paths.rootDir)
    if (!fs.existsSync(this.#paths.mainPath)) return live
    const revoked = this.#revoked()
    const source = openReadOnlyDatabase(this.#paths.mainPath)
    try {
      const get = source.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND id = ?')
      for (const page of pages) {
        if (!page?.provenance?.directive || live.has(page.id)) continue
        const row = get.get(this.agentId, page.id)
        if (!row || !isLive(row, this.#now()) || !verifiedDirective(row, page) || contentHash(row) !== page.contentHash) continue
        if (!revoked(this.#sourceRefs(row, page, page.corrects && this.#meta(page.corrects), source))) live.set(page.id, row.revision)
      }
      return live
    } finally { source.close() }
  }

  revisions(id) {
    return this.#index.prepare('SELECT rev, title, body, written_by AS writtenBy, at FROM dev_wiki_revisions WHERE page_id = ? ORDER BY rev').all(id).map(row => ({ ...row }))
  }

  /** FTS5 trigram 점수(클수록 관련). 세 글자가 안 되는 낱말은 여기서 못 찾으므로 선별기가 따로 센다. */
  searchText(terms, options) {
    const phrases = [...new Set(terms)].filter(term => [...term].length >= 3).slice(0, 24).map(term => `"${term.replaceAll('"', '""')}"`)
    if (!phrases.length) return new Map()
    // 한도를 채우기 전에 지난 지시와 읽을 수 없는 쪽을 제외한다.
    const ids = this.listPages(options).map(page => page.id)
    return new Map(this.#index.prepare('SELECT id, -bm25(dev_wiki_fts, 0, 6, 5, 4, 1) AS score FROM dev_wiki_fts WHERE dev_wiki_fts MATCH ? AND id IN (SELECT value FROM json_each(?)) ORDER BY score DESC LIMIT 50')
      .all(phrases.join(' OR '), JSON.stringify(ids)).map(row => [row.id, row.score]))
  }

  // ---- 정본 쓰기 ----

  /**
   * 쪽이 실제로 가리킬 수 있는 연결만 남긴다. 앱에서 잊어 없어진 쪽과 자기 자신은 빼고, 앱에서 새 쪽으로 바뀐 것은 새 쪽을 가리킨다.
   * 본체의 점검(auditWikiHealth)은 없는 쪽을 가리키는 연결을 고장으로 센다. next(id)는 바뀐 새 쪽의 id, 그대로면 null, 없는 쪽이면 undefined다.
   */
  #linksOf(wiki, next = id => { const row = this.#row(id); return row && (row.superseded_by || null) }) {
    const kept = new Map()
    for (const link of wiki.links) {
      let to = link.to
      let after = next(to)
      for (let hop = 0; after && hop < 64; hop += 1) { to = after; after = next(to) }
      if (after === null && to !== wiki.id) kept.set(`${link.type}\n${to}`, { ...link, to })
    }
    return JSON.stringify([...kept.values()].slice(0, 32))
  }

  #upsertMain(wiki, by, at, next, { reason = null, expiresAt = null } = {}) {
    const column = columnsOf(wiki)
    const done = this.#main.prepare(`INSERT INTO agent_wiki_pages
      (agent_id, id, title, summary, body, kind, status, time_slice, time_at, state, revision, scope, board_id, source_ref, ownership, provenance_json, links_json, expires_at, created_at, updated_at, correction_reason, corrected_at, corrected_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, ?, 'personal', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, id) DO UPDATE SET title = excluded.title, summary = excluded.summary, body = excluded.body, kind = excluded.kind, status = excluded.status,
        time_slice = excluded.time_slice, time_at = excluded.time_at, state = excluded.state, revision = agent_wiki_pages.revision + 1, source_ref = excluded.source_ref,
        provenance_json = excluded.provenance_json, links_json = excluded.links_json, updated_at = excluded.updated_at,
        correction_reason = excluded.correction_reason, corrected_at = excluded.corrected_at, corrected_by = excluded.corrected_by
      WHERE agent_wiki_pages.status != 'superseded' AND (agent_wiki_pages.superseded_by IS NULL OR agent_wiki_pages.superseded_by = '')`).run(
      this.agentId, wiki.id, column.title, column.summary, column.body, column.kind, column.status, column.time_slice, column.time_at,
      wiki.state, `agent:${this.agentId}`, column.source_ref, JSON.stringify({ ...wiki.provenance, by }), this.#linksOf(wiki, next), expiresAt, at, at,
      reason && clip(reason, 400), reason && at, reason && 'user')
    if (!Number(done.changes)) fail('CONFLICT', '그 쪽은 이미 다른 쪽으로 바뀌었어요. 새 쪽을 확인해 주세요')
    return this.#row(wiki.id)
  }

  /**
   * 씨앗 목록을 반영한다. 정본은 글이 실제로 달라졌고 씨앗 판이 더 새것일 때만 고친다.
   * 여러 worktree가 서로 다른 판의 씨앗을 들고 있어도 옛 씨앗이 새 글을 되돌리지 않는다. 사람이 앱에서 고치거나 잊은 쪽은 건드리지 않는다.
   */
  putSeedPages(pages, { catalogVersion = 1, force = false } = {}) {
    assertNoSecrets(pages.map(page => [page.title, page.summary, page.body, page.readWhen]))
    this.#sync()
    let plan = this.#seedPlan(pages, catalogVersion, force)
    if (plan.steps.length || this.#mainVersion() !== this.#seenVersion) {
      transaction(this.#main, () => {
        // 다른 훅이 먼저 등록했으면 쓰기 잠금을 잡은 뒤 새 정본에서 다시 판단한다.
        // 같은 씨앗의 판을 한 번 더 올리면 이미 보낸 파일 규칙이 또 전달된다.
        if (this.#mainVersion() !== this.#seenVersion) {
          this.#sync()
          plan = this.#seedPlan(pages, catalogVersion, force)
        }
        const { steps, metas, next, report } = plan
        const at = this.#iso()
        for (const [action, meta, page] of steps) {
          if (action === 'linked') {
            this.#main.prepare("UPDATE agent_wiki_pages SET links_json = ?, provenance_json = json_set(provenance_json, '$.by', ?) WHERE agent_id = ? AND id = ?")
              .run(this.#linksOf(page, next), `dev-wiki seed ${catalogVersion}`, this.agentId, page.id)
            continue
          }
          if (action === 'retired') this.#main.prepare(`UPDATE agent_wiki_pages SET state = 'archived', revision = revision + 1,
              provenance_json = json_set(provenance_json, '$.by', ?), updated_at = ? WHERE agent_id = ? AND id = ?`)
            .run(`dev-wiki seed ${catalogVersion}`, at, this.agentId, page.id)
          metas.push([meta, action === 'retired' ? this.#row(page.id) : this.#upsertMain(page, `dev-wiki seed ${catalogVersion}`, at, next)])
          report[action] += 1
        }
      })
    }
    // 이미 같은 칸이면 보조 파일도 쓰지 않는다(훅이 부를 때마다 디스크를 쓰지 않게).
    const different = plan.metas.filter(([meta, row]) => !this.#sameMeta(meta, row))
    if (different.length) transaction(this.#index, () => {
      const moved = this.#mainVersion() !== this.#seenVersion
      for (const [meta, row] of different) {
        if (moved) {
          const latest = this.#row(row.id)
          if (!latest || latest.revision !== row.revision || seedVersionOf(latest) > catalogVersion ||
              latest.superseded_by !== row.superseded_by || contentHash(latest) !== contentHash(row)) continue
        }
        if (this.#sameMeta(meta, row)) continue
        this.#putMeta(meta, row)
      }
    })
    return plan.report
  }

  #seedPlan(pages, catalogVersion, force) {
    const forgotten = new Set(this.#index.prepare('SELECT id FROM dev_wiki_forgotten').all().map(row => row.id))
    // 지금 있는 쪽과 이번에 새로 들어갈 쪽만 연결할 수 있다.
    const ahead = new Map(pages.filter(page => !forgotten.has(page.id)).map(page => [page.id, null]))
    for (const row of this.#main.prepare('SELECT id, superseded_by FROM agent_wiki_pages WHERE agent_id = ?').all(this.agentId)) ahead.set(row.id, row.superseded_by || null)
    const next = id => ahead.get(id)
    const metas = []
    const steps = []
    const report = { added: 0, updated: 0, kept: 0, skipped: 0, retired: 0 }
    for (const page of pages) {
      if (forgotten.has(page.id)) { report.skipped += 1; continue }
      const meta = { ...page, authoredBy: 'repo_doc', provenance: { kind: 'repo_doc' }, corrects: null, correctionState: null, appEdited: false }
      const wiki = toAgentWikiPage(meta)
      let row = this.#row(page.id)
      if (!row) { steps.push(['added', meta, wiki]); continue }
      // 앱에서 바로잡은 쪽: 글은 사람의 새 쪽을 쓰고, 언제 읽나와 파일 규칙 같은 칸만 씨앗을 따른다.
      for (let hop = 0; row?.superseded_by && hop < 64; hop += 1) row = this.#row(row.superseded_by)
      const seedVersion = row ? seedVersionOf(row) : NaN
      if (!row || !Number.isInteger(seedVersion)) {
        // 정정을 반영한 쪽은 그 뒤에 이 쪽의 씨앗 글이 새로 쓰였을 때만 다시 씨앗을 따른다. 다른 쪽 때문에 목록의 판만 오른 것으로는 되돌리지 않는다.
        const over = row && this.#appliedOver(row)
        if (over && catalogVersion > over.version && contentHash(columnsOf(wiki)) !== over.hash) { steps.push(['updated', meta, wiki]); continue }
        report.skipped += 1
        const { authoredBy = 'user', decidedBy, saidAt, provenance } = (row && this.#meta(row.id)) ?? {}
        if (row && !(over && over.version > catalogVersion)) metas.push([{ ...meta, id: row.id, authoredBy, decidedBy, saidAt, provenance, appEdited: true }, row])
        continue
      }
      const retired = row.state === 'archived'
      if (retired && this.#meta(row.id)?.docStatus !== 'Retired') { report.skipped += 1; continue }
      const same = contentHash(row) === contentHash(columnsOf(wiki))
      const newer = seedVersion < catalogVersion || (force && seedVersion === catalogVersion)
      if (newer && (!same || retired)) steps.push(['updated', meta, wiki])
      else {
        report[same ? 'kept' : 'skipped'] += 1
        if (!same || seedVersion > catalogVersion) continue
        metas.push([meta, row])
        // 글이 같아도 가장 최근에 본 목록 판은 남긴다. 중간 판이 파일 규칙이나 뒤이은 사람의 정정을 덮지 않게 한다.
        if (seedVersion < catalogVersion || this.#linksOf(wiki, next) !== row.links_json) steps.push(['linked', meta, wiki])
      }
    }
    const wanted = new Set(pages.map(page => page.id))
    for (const row of this.#main.prepare("SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND state = 'active' AND superseded_by IS NULL").all(this.agentId)) {
      if (seedVersionOf(row) < catalogVersion && !wanted.has(row.id)) steps.push(['retired', { ...this.#meta(row.id), docStatus: 'Retired' }, row])
    }
    return { steps, metas, next, report }
  }

  /** 정정을 반영한 쪽이 덮은 씨앗의 판과 글. 씨앗을 덮은 것이 아니면 null이다. */
  #appliedOver(row) {
    if (parse(row.provenance_json, {}).by !== APPLIED_BY) return null
    const event = this.#main.prepare(`SELECT json_extract(payload_json, '$.seed') AS seed FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ?
      AND json_extract(payload_json, '$.pageId') = ? AND json_extract(payload_json, '$.status') = 'applied' ORDER BY json_extract(payload_json, '$.rev') DESC LIMIT 1`).get(this.agentId, `${EVENT_PREFIX}%`, row.id)
    return parse(event?.seed, null)
  }

  #sameMeta(meta, row) {
    const have = this.#meta(meta.id)
    const pick = page => JSON.stringify([page.kind, page.area, page.readWhen, page.aliases ?? [], page.pairedTests ?? [], page.sources ?? [], page.fileGlobs ?? [], page.docStatus ?? null, page.rankTier ?? 4, Boolean(page.pinned), page.authoredBy, page.decidedBy ?? null, page.saidAt ?? null, Boolean(page.appEdited)])
    return Boolean(have) && have.rev === row.revision && have.contentHash === contentHash(row) && (have.replacedBy ?? null) === (row.superseded_by || null) && pick(have) === pick(meta)
  }

  // 같은 쪽의 다른 제한은 별개다. 같은 제한도 '새 지시'만으로는 덮지 못한다.
  // 닫힌 쪽도 시각 검사에 포함해야 철회 뒤 늦게 도착한 옛 지시가 살아나지 않는다.
  #directivePredecessor({ directive, saidAt, area, fileGlobs }, corrects) {
    this.#sync()
    const rows = this.#index.prepare("SELECT id, said_at, provenance_json FROM dev_wiki_pages WHERE decided_by = 'user' AND area = ? AND corrects IS ? ORDER BY said_at DESC").all(area, corrects)
    const latest = rows.find(row => sameDirective(parse(row.provenance_json, {}).directive, directive))
    const conflict = () => fail('CONFLICT', '같은 권한과 범위에서 지금 유효한 지시와 그 뒤에 한 말을 확인해 주세요')
    if (latest && latest.said_at >= saidAt) conflict()
    if (directive.action === 'set') {
      if (latest) {
        const last = parse(latest.provenance_json, {}).directive
        if (last.action !== 'withdraw' && (!last.until || last.until > saidAt)) conflict()
      }
      return null
    }
    if (latest?.id !== directive.previousId) conflict()
    // 교체가 늦게 접수돼도 앞 지시의 기한은 발언 시각으로 본다. 본체에서
    // 본문이 바뀌어도 앞 지시의 식별 정보만으로 닫을 수 있고 권한은 지금 확인한다.
    const row = this.#row(directive.previousId)
    const prior = this.#meta(directive.previousId)
    if (!row || !prior || !isLive(row, Date.parse(saidAt)) || prior.provenance.verified !== 'said') conflict()
    if (this.#revoked()(this.#sourceRefs(row, prior, corrects && this.#meta(corrects)))) conflict()
    if (fileGlobs && JSON.stringify(fileGlobs.toSorted()) !== JSON.stringify(prior.fileGlobs.toSorted())) conflict()
    return prior
  }

  /** 일하다 알게 된 바로잡음이나 결정을 남긴다. 적용 기준, 비전, 저장소 문서, 사람이 쓴 쪽은 그대로 두고 대기 정정으로 붙인다. */
  recordCorrection({ userMessage, previousAnswer, ...input }) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 기록할 수 없어요')
    assertNoSecrets(input)
    let clean = normalizeCorrection(input)
    // 사람의 말을 함께 받았으면 인용을 대조하고, 말 대신 해시와 위치만 남긴다.
    if (userMessage !== undefined) clean = { ...clean, evidence: verified({ userMessage, previousAnswer, input, clean }) }
    if (input.directive !== undefined) {
      clean.directive = normalizeDirective(input.directive, { userMessage, quote: input.evidence.quote, verified: clean.evidence.verified, saidAt: input.saidAt })
    }
    if (clean.saidAt && Date.parse(clean.saidAt) > this.#now()) fail('INVALID_INPUT', 'saidAt이 지금보다 나중이에요')
    const requestId = clean.requestId ?? `auto-${sha256(JSON.stringify(clean)).slice(0, 40)}`
    const payloadHash = sha256(`${requestId}\n${JSON.stringify(clean)}`)
    const at = this.#iso()
    const { result, meta, row, previous } = transaction(this.#main, () => {
      const repeated = this.#repeated(requestId, payloadHash)
      if (repeated) return { result: repeated }
      const target = this.#correctionTarget(clean)
      const { directive } = clean
      if (target?.provenance.directive || (directive && target?.correctionState)) bad('지시를 바꿀 때는 원래 대상 쪽과 directive.previousId를 적어 주세요')
      const direct = !directive && target !== null && (target.correctionState === 'pending' || (target.authoredBy === 'ai' && !['rule', 'vision'].includes(target.kind)))
      if (direct && clean.baseRev === undefined) fail('BASE_REV_REQUIRED', '이 쪽은 바로 고쳐지므로 읽은 판 번호(baseRev)가 필요해요', { id: target.id, currentRev: target.rev })
      const corrects = direct ? target.corrects : target?.id ?? null
      const prior = directive && this.#directivePredecessor(clean, corrects)
      const withdrawn = directive?.action === 'withdraw'
      const status = withdrawn ? 'withdrawn' : direct ? 'updated' : corrects ? 'pending' : 'saved'
      const decidedBy = clean.evidence.kind === 'said' ? 'user' : null
      const saidAt = decidedBy && (clean.saidAt ?? at)
      if (clean.evidence.verified && direct && clean.body && omits(target.body, clean.body)) refuseEvidence('UNEXPLAINED_OMISSION')
      const newer = !directive && decidedBy && target && [target, direct && corrects ? this.getPage(corrects) : null, ...this.pendingFor(corrects ?? target.id)].find(page => page?.decidedBy === 'user' && !page.provenance.directive && page.saidAt > saidAt)
      if (newer) fail('CONFLICT', '그 쪽에는 사람이 더 나중에 한 말이 이미 있어요. 그 글을 읽고 판단해 주세요', { id: newer.id, saidAt: newer.saidAt })
      const { quote, ...evidence } = clean.evidence
      if (directive) {
        evidence.directive = { ...directive }
        const until = directive.until ?? prior?.provenance.directive.until
        if (!withdrawn && until) evidence.directive.until = until
      }
      const page = {
        id: direct ? target.id : `${corrects ? 'fix' : 'note'}/${sha256(`${this.agentId}\n${requestId}`).slice(0, 12)}`,
        kind: clean.kind, area: clean.area, readWhen: clean.readWhen, title: clean.title, summary: clip(clean.note.replace(/\s+/g, ' '), 400), body: composeBody({ ...clean, evidence }, direct ? null : target),
        aliases: direct ? target.aliases : [], fileGlobs: clean.fileGlobs ?? prior?.fileGlobs ?? target?.fileGlobs ?? [], pairedTests: target?.pairedTests ?? [], sources: [],
        authoredBy: 'ai', decidedBy, saidAt, corrects, correctionState: corrects ? 'pending' : null, rankTier: 3, pinned: false, provenance: evidence,
      }
      const wiki = toAgentWikiPage(page)
      if (withdrawn) Object.assign(wiki, { state: 'archived', status: 'done', time: { slice: 'past', at: saidAt } })
      const saved = this.#upsertMain(wiki, AGENT_BY, at, undefined, { expiresAt: evidence.directive?.until })
      // 정본의 기존 교체 열을 써서 본체와 보조 색인 재구성에서도 앞 쪽은 닫혀 있게 한다.
      if (prior) this.#main.prepare(`UPDATE agent_wiki_pages SET state = 'archived', status = 'superseded', time_slice = 'past',
        superseded_by = ?, superseded_at = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?`)
        .run(page.id, saidAt, at, this.agentId, prior.id)
      // 본체에서 쪽을 잊어도 사건은 남는다. 그래서 사건에는 글(제목, 본문, 인용, 까닭)을 넣지 않는다.
      this.#insertEvent(requestId, `${status}: ${page.kind}, ${page.area}`, {
        v: 1, pageId: page.id, rev: saved.revision, status, payloadHash, devKind: page.kind, area: page.area, fileGlobs: page.fileGlobs, corrects, decidedBy, saidAt: page.saidAt, evidence,
      }, page.id, at)
      return { result: { status, id: page.id, rev: saved.revision, ...(corrects ? { corrects } : {}), ...(prior ? { supersedes: prior.id } : {}) },
        meta: page, row: saved, previous: prior && [prior, this.#row(prior.id)] }
    })
    if (meta) {
      transaction(this.#index, () => {
        if (previous) this.#putMeta(...previous)
        this.#putMeta(meta, row)
        this.#putRequest(requestId, payloadHash, result, at)
      })
    }
    return result
  }

  /** 앱에서 사건을 지워도 같은 요청을 알아보게 보조 장부에도 적는다. */
  #putRequest(requestId, payloadHash, { id, rev, status }, at) {
    this.#index.prepare('INSERT OR REPLACE INTO dev_wiki_requests (request_id, payload_hash, page_id, rev, status, at) VALUES (?, ?, ?, ?, ?, ?)').run(requestId, payloadHash, id, rev, status, at)
  }

  /**
   * 둘째 걸음: 사람의 말로 확인된 대기 정정을 쪽의 새 판으로 옮기고 닫는다. 쪽의 id는 그대로라 다른 쪽과 기록의 연결이 끊기지 않는다.
   * 열려 있는 정정은 하나도 빠짐없이 applies(이번에 옮김)나 keep(열어 둠)에 적어야 한다. 모르고 덮는 일을 막는다.
   */
  applyCorrections(input) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 고칠 수 없어요')
    assertNoSecrets(input)
    const clean = normalizeApply(input)
    const requestId = clean.requestId ?? `auto-${sha256(JSON.stringify(clean)).slice(0, 40)}`
    const payloadHash = sha256(`${requestId}\n${JSON.stringify(clean)}`)
    const at = this.#iso()
    const { result, metas = [] } = transaction(this.#main, () => {
      const repeated = this.#repeated(requestId, payloadHash)
      if (repeated) return { result: repeated }
      const target = this.#correctionTarget(clean)
      const open = this.pendingFor(target.id)
      const pick = ids => ids.map(id => open.find(page => page.id === id) ?? fail('NOT_FOUND', '그 쪽에 열려 있는 대기 정정이 아니에요', { id }))
      const applied = pick(clean.applies)
      const kept = pick(clean.keep)
      if (applied.some(page => page.provenance.directive)) bad('범위와 기한이 있는 지시는 일반 본문에 옮기지 않고 keep에 남겨 주세요')
      const left = open.filter(page => !applied.includes(page) && !kept.includes(page))
      if (left.length) fail('CONFLICT', '이 쪽에 열려 있는 정정이 더 있어요. 읽어 보고 applies나 keep에 넣어 주세요', { open: left.map(page => page.id) })
      const weak = applied.filter(page => !page.provenance.verified)
      if (weak.length) fail('EVIDENCE_REQUIRED', '사람의 말로 확인되지 않은 정정으로는 이 쪽을 바꿀 수 없어요. 원문 문서를 고친 뒤 사람이 닫아 주세요', { ids: weak.map(page => page.id) })
      if (omits(target.body, clean.body)) refuseEvidence('UNEXPLAINED_OMISSION')
      const written = [clean.title, clean.note, clean.body, clean.why].filter(Boolean)
      if (applied.some(page => page.provenance.verified === 'said' && written.some(text => hasHashedQuote(text, page.provenance)))) refuseEvidence('QUOTE_COPIED_TO_TEXT')

      const row = this.#row(target.id)
      const before = Number.isInteger(seedVersionOf(row)) ? { version: seedVersionOf(row), hash: contentHash(row) } : this.#appliedOver(row)
      const evidence = { kind: 'said', verified: 'applied', from: applied.map(page => page.id) }
      const saidAt = [target, ...applied].filter(page => page.decidedBy === 'user' && page.saidAt).map(page => page.saidAt).sort().at(-1)
      const page = { ...target, title: clean.title ?? target.title, summary: clip(clean.note.replace(/\s+/g, ' '), 400), body: clean.body, authoredBy: 'user', decidedBy: 'user', saidAt, provenance: evidence, appEdited: true }
      const wiki = { ...toAgentWikiPage(page), provenance: { kind: 'own_record', by: APPLIED_BY, basis: 'attributed_report' } }
      const saved = this.#upsertMain(wiki, APPLIED_BY, at, undefined, { reason: clean.why })
      this.#insertEvent(requestId, `applied: ${page.kind}, ${page.area}`, {
        v: 1, pageId: page.id, rev: saved.revision, status: 'applied', payloadHash, devKind: page.kind, area: page.area, fileGlobs: page.fileGlobs, corrects: null, decidedBy: 'user', saidAt, evidence, applies: clean.applies, kept: clean.keep, seed: before,
      }, page.id, at)
      for (const done of applied) this.#archive(done.id, at)
      return { result: { status: 'applied', id: page.id, rev: saved.revision, closed: clean.applies, ...(clean.keep.length ? { kept: clean.keep } : {}) }, metas: [[page, saved], ...applied.map(done => [{ ...done, correctionState: 'applied' }, this.#row(done.id)])] }
    })
    if (metas.length) {
      transaction(this.#index, () => {
        for (const [meta, row] of metas) this.#putMeta(meta, row)
        this.#putRequest(requestId, payloadHash, result, at)
      })
    }
    return result
  }

  #archive(id, at) {
    this.#main.prepare("UPDATE agent_wiki_pages SET state = 'archived', status = 'done', revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?").run(at, this.agentId, id)
  }

  /** 같은 requestId가 이미 기록돼 있으면 그 결과. 정본의 사건이 먼저이고, 앱에서 사건을 지웠으면 보조 장부를 본다. */
  #repeated(requestId, payloadHash) {
    const event = this.#main.prepare('SELECT payload_json FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key = ?').get(this.agentId, EVENT_PREFIX + requestId)
    const ledger = this.#index.prepare('SELECT payload_hash AS payloadHash, page_id AS pageId, rev, status FROM dev_wiki_requests WHERE request_id = ?').get(requestId)
    const before = event ? parse(event.payload_json, {}) : ledger
    if (!before) return null
    if (before.payloadHash !== payloadHash) fail('REQUEST_ID_REUSED', '같은 requestId로 다른 글이 이미 기록돼 있어요. 새 requestId를 써 주세요')
    const row = this.#row(before.pageId)
    return row ? { status: before.status, id: before.pageId, rev: before.rev, currentRev: row.revision, duplicate: true } : { status: 'forgotten', id: before.pageId, duplicate: true }
  }

  #correctionTarget({ targetId, baseRev, directive }) {
    if (!targetId) return null
    const target = this.getPage(targetId)
    if (!target) {
      const row = this.#row(targetId)
      const next = row?.superseded_by
      // 폐기된 씨앗의 본문을 다시 열지 않고, 남은 지시의 철회에만 대상 id를 쓴다.
      if (directive?.action === 'withdraw' && row?.state === 'archived' && !next && Number.isInteger(seedVersionOf(row))) {
        if (baseRev !== undefined && baseRev !== row.revision) fail('CONFLICT', '폐기된 대상 쪽의 판이 달라졌어요')
        return { id: targetId, rev: row.revision, provenance: {} }
      }
      fail('NOT_FOUND', next ? `그 쪽은 ${next}(으)로 바뀌었어요` : '그런 쪽이 없어요. wiki_catalog에서 id를 확인해 주세요')
    }
    if (baseRev !== undefined && baseRev !== target.rev) {
      fail('CONFLICT', `그 사이 ${target.rev}판이 됐어요. 새 판을 읽고 다시 보내 주세요`, { id: target.id, currentRev: target.rev, currentBody: clip(target.body, 4000) })
    }
    return target
  }

  #insertEvent(requestId, summary, payload, pageId, at) {
    this.#main.prepare(`INSERT INTO agent_wiki_events
      (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, board_id, payload_json, page_links_json, occurred_at, registered_at, expires_at, scope, ownership, provenance_json)
      VALUES (?, ?, ?, 'note', '개발 위키 기록', ?, '개발 위키 도구로 남긴 기록', NULL, NULL, ?, ?, ?, ?, NULL, ?, 'personal', ?)`).run(
      this.agentId, `dev-wiki/${sha256(requestId).slice(0, 24)}`, EVENT_PREFIX + requestId, summary, JSON.stringify(payload), JSON.stringify([{ type: 'refers_to', to: pageId }]),
      at, at, `agent:${this.agentId}`, JSON.stringify({ kind: 'agent_note', by: AGENT_BY, basis: 'record_based' }))
  }

  /** 대기 정정을 닫는다. applied: 원문에 반영됨, rejected: 받아들이지 않음. 글은 정본에 보관 상태로 남는다. */
  resolveCorrection(id, outcome) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 닫을 수 없어요')
    if (!['applied', 'rejected'].includes(outcome)) fail('INVALID_INPUT', 'applied나 rejected 가운데 하나여야 해요')
    const page = this.getPage(id)
    if (page?.correctionState !== 'pending') fail('NOT_FOUND', '열려 있는 대기 정정이 아니에요')
    if (page.provenance.directive) bad('지시를 닫으려면 명시적인 교체나 철회를 기록해 주세요')
    const at = this.#iso()
    transaction(this.#main, () => {
      this.#archive(id, at)
      this.#insertEvent(`resolve:${id}:${page.rev}`, `${outcome}: ${page.kind}, ${page.area}`, { v: 1, resolves: id, outcome }, id, at)
    })
    transaction(this.#index, () => this.#putMeta({ ...page, correctionState: outcome }, this.#row(id)))
    return { id, corrects: page.corrects, outcome }
  }

  // ---- 원문 관찰 (worktree마다 따로) ----

  sourceStates() { return this.#index.prepare('SELECT * FROM dev_wiki_sources WHERE root_key = ?').all(this.rootKey).map(row => ({ ...row })) }

  putSourceStates(rows) {
    if (!rows.length) return
    const at = this.#iso()
    transaction(this.#index, () => {
      const put = this.#index.prepare('INSERT OR REPLACE INTO dev_wiki_sources (root_key, page_id, path, source_sha256, base_sha256, lines_json, missing, stale, mtime_ms, size, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      for (const row of rows) put.run(this.rootKey, row.pageId, row.path, row.sha256 ?? null, row.baseSha256 ?? null, JSON.stringify(row.lines ?? []), row.missing ? 1 : 0, row.stale ? 1 : 0, row.mtimeMs ?? null, row.size ?? null, at)
    })
  }

  // ---- 세션 전달 기록 ----

  #sessionRuleKey(sessionId, channel) {
    if (this.readOnly || !validHookSession(sessionId) || !this.rootKey || !['common', 'antigravity'].includes(channel)) return null
    return sha256(JSON.stringify([this.rootKey, channel, sessionId]))
  }

  // 옵트인은 이 사본의 한 대화에만 속한다. 정본, 전달 목록, 다른 기기에 복제하지 않는다.
  #codexPromptKey(sessionId) {
    if (typeof this.rootKey !== 'string' || !this.rootKey.trim()) return null
    return this.#sessionRuleKey(sessionId, 'common')
  }

  codexPromptOptIn(sessionId) {
    const key = this.#codexPromptKey(sessionId)
    if (!key) return false
    return this.#index.prepare('SELECT value FROM dev_wiki_meta WHERE key = ?').get('codex-prompt:' + key)?.value === 'on'
  }

  #promptSince(key, now) {
    return promptSince(this.#index.prepare(PROMPT_CONSENT).get(...promptConsentKeys(key)), now)
  }

  codexPromptSince(sessionId) {
    try {
      const key = this.#codexPromptKey(sessionId)
      return key ? this.#promptSince(key, this.#now()) : null
    } catch { return null }
  }

  // 새 요청이나 직접 지시를 기록한 거래 안에서만 부른다. 초기화와 동의 철회는
  // 복구 근거도 지운다. 이때는 시계가 잘못돼도 철회가 되도록 SQLite 시각을 쓴다.
  #fenceConditions(key, channel, at, forget = false) {
    if (channel !== 'common') return
    const saved = this.#index.prepare(`INSERT INTO session_condition_fences (context_key, at)
      VALUES (?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))
      ON CONFLICT(context_key) DO UPDATE SET at = excluded.at${forget ? ', scope_hash = NULL, proof_hash = NULL' : ''}`)
      .run(key, at)
    if (saved.changes !== 1) fail('WIKI_WRITE_FAILED', '대화 조건의 변경 시점을 저장할 수 없어요')
  }

  setCodexPromptOptIn(sessionId, enabled) {
    const key = this.#codexPromptKey(sessionId)
    if (!key || typeof enabled !== 'boolean') fail('INVALID_INPUT', '저장할 수 있는 Codex 대화가 필요해요')
    const [sinceKey, optKey] = promptConsentKeys(key)
    transaction(this.#index, () => {
      if (enabled) {
        if (this.codexPromptOptIn(sessionId)) return
        const now = this.#now()
        const since = Number.isSafeInteger(now) ? new Date(now).toJSON() : null
        if (!validTraceTime(since)) fail('INVALID_INPUT', '동의 시작 시각을 확인할 수 없어요')
        // 동의 철회와 재허용 사이에 같은 요청이 끝나도 이전 동의로 준비한 기록은 복원하지 않는다.
        this.#index.prepare(`INSERT OR IGNORE INTO session_prompt_exclusions (serial)
          SELECT serial FROM session_prompt_heads WHERE context_key = ?`).run(key)
        this.#index.prepare("INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES (?, 'on'), (?, ?)").run(optKey, sinceKey, since)
      } else {
        this.#conditionProofs.delete(key)
        this.#fenceConditions(key, 'common', new Date(this.#now()).toJSON(), true)
        this.#index.prepare('DELETE FROM dev_wiki_meta WHERE key IN (?, ?)').run(optKey, sinceKey)
        this.#index.prepare('DELETE FROM session_prompt_traces WHERE context_key = ?').run(key)
        this.#index.prepare(`DELETE FROM session_prompt_exclusions WHERE serial IN (
          SELECT serial FROM session_prompt_heads WHERE context_key = ?)`).run(key)
      }
    })
  }

  // 같은 시각에 같은 지시를 반복해도 직접 요청마다 새 번호를 받는다.
  beginPrompt(sessionId, channel, input) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    this.#conditionProofs.delete(key)
    const standalone = !this.#index.isTransaction && channel === 'common'
    const proof = standalone && input && this.#codexPromptKey(sessionId) === key && promptProof(sessionId, input)
    const begin = () => {
      const now = this.#now()
      const at = this.#iso(now)
      const { serial } = this.#index.prepare(`INSERT OR REPLACE INTO session_prompt_heads (context_key, at)
        VALUES (?, ?) RETURNING serial`).get(key, at)
      this.#fenceConditions(key, channel, at)
      if (proof) {
        const since = this.#promptSince(key, now)
        if (since !== null) Object.assign(proof, { since, serial, at })
      }
      return serial
    }
    const serial = standalone ? transaction(this.#index, begin) : begin()
    if (proof?.serial === serial) {
      if (this.#conditionProofs.size >= PROMPT_TRACE_LIMIT) this.#conditionProofs.delete(this.#conditionProofs.keys().next().value)
      this.#conditionProofs.set(key, proof)
    }
    return serial
  }

  // 한 요청의 근거는 독립된 한 번의 저장에만 쓴다. 거래가 끝나기 전에는
  // 준비 기록에서 볼 수 없다. 같은 요청의 여러 저장을 나중에 합치지 않는다.
  #saveForPrompt(key, serial, write) {
    const proof = this.#conditionProofs.get(key)
    if (!proof || proof.serial !== serial) return write()
    if (proof.started || this.#index.isTransaction) {
      this.#conditionProofs.delete(key)
      return write()
    }
    proof.started = true
    const pending = {}
    const result = write((now, fields) => {
      if (!pending.at && this.#promptSince(key, now) !== proof.since) return
      Object.assign(pending, { at: this.#iso(now) }, fields)
    })
    if (pending.at) proof.saved = pending
    return result
  }

  #promptHead(key, now = this.#now()) {
    const row = this.#index.prepare('SELECT serial, at FROM session_prompt_heads WHERE context_key = ?').get(key)
    if (!row || !Number.isSafeInteger(row.serial) || row.serial < 1 || !validTraceTime(row.at)) return null
    const age = now - Date.parse(row.at)
    return age >= 0 && age <= FEEDBACK_CUE_TTL ? row : null
  }

  // 호출자가 고정 프로필에서 구한 범위만 받는다. 공용 설정으로 켠 모델은 대화별 동의가 아니다.
  #promptTraceKey(sessionId, scope) {
    return observationScope(scope) ? this.#codexPromptKey(sessionId) : null
  }

  // 현재 조건에서 과거 지시를 추정하지 않는다. 직접 저장한 판이 그 사이 교체된 경우만 걸러낸다.
  #linkSavedConditions(key, proof, trace) {
    const { scope, since, at, promptHash, turnHash, saved } = proof
    if (!saved || scope !== trace.scope || since !== trace.since || at !== trace.at
      || promptHash !== trace.promptHash || turnHash !== trace.turnHash) return
    const { deadline = null, tier = null } = saved
    if (!savedConditions(trace, saved.at, deadline, tier)) return
    if (deadline) {
      const row = this.#index.prepare(`SELECT serial, at, until FROM session_deadline_rules
        WHERE context_key = ? ORDER BY serial DESC LIMIT 1`).get(key)
      if (row?.serial !== saved.deadlineSerial || row.at !== at || (row.until ?? 'withdraw') !== deadline) return
    }
    if (tier) {
      const row = this.#index.prepare('SELECT serial, mode, at FROM session_codex_tiers WHERE context_key = ?').get(key)
      if (tier === 'withdraw' ? !!row : !row || row.serial !== saved.tierSerial || row.mode !== tier || row.at !== saved.at) return
    }
    const linked = this.#index.prepare(`INSERT INTO session_prompt_conditions
      (context_key, serial, scope_hash, saved_at, deadline, tier)
      SELECT t.context_key, t.serial, t.scope_hash, ?, ?, ?
      FROM session_prompt_traces AS t JOIN session_prompt_cursors AS c USING (context_key, serial, scope_hash)
      WHERE t.context_key = ? AND t.serial = ? AND t.scope_hash = ? AND t.at = ? AND t.prepared_at = ?
        AND t.turn_hash = ? AND t.prompt_hash = ? AND t.text_hash = ? AND c.cursor = ?`)
      .run(saved.at, deadline, tier, key, proof.serial, scope, at, trace.preparedAt, turnHash, promptHash, trace.textHash, trace.cursor)
    if (linked.changes !== 1) fail('WIKI_WRITE_FAILED', '준비 기록과 저장한 조건을 함께 기록할 수 없어요')
  }

  recordPromptTrace(sessionId, scope, input) {
    try {
      if (this.readOnly || !input || typeof input !== 'object' || Array.isArray(input)) return false
      const key = this.#codexPromptKey(sessionId)
      if (!key) return false
      const candidate = this.#conditionProofs.get(key)
      const proof = candidate && candidate.serial === Object.getOwnPropertyDescriptor(input, 'serial')?.value ? candidate : null
      if (proof) this.#conditionProofs.delete(key)
      if (this.#index.isTransaction || !observationScope(scope)) return false
      // 위치는 직접 받은 값만 허용한다. 상속된 값이나 접근자를 읽지 않는다.
      const hint = Object.getOwnPropertyDescriptor(input, 'cursor')
      if (!hint && 'cursor' in input) return false
      if (hint && (!Object.hasOwn(hint, 'value') || !Number.isSafeInteger(hint.value) || hint.value < 1)) return false
      if (Reflect.ownKeys(input).length !== traceInputKeys.length + (hint ? 1 : 0)
        || !traceInputKeys.every(field => Object.hasOwn(input, field))) return false
      const { turnId, ...fields } = conditionFields(input, [...traceInputKeys, 'cursor'])
      if (!validTraceTurn(turnId) || (hint && turnId === null) || !validTraceFields(fields)) return false
      const { serial, promptHash, textHash, route, pick_s1, pick_s2, classify_turn, selected, included } = fields
      const turnHash = turnId === null ? null : traceTurnHash(scope, sessionId, turnId)
      return transaction(this.#index, () => {
        const now = this.#now()
        const since = this.#promptSince(key, now)
        if (since === null) return false
        const head = this.#promptHead(key, now)
        if (head?.serial !== serial || (since !== 'legacy' && head.at < since)) return false
        if (this.#index.prepare('SELECT 1 FROM session_prompt_exclusions WHERE serial = ?').get(serial)) return false
        const firstTrace = proof?.saved && !this.#index.prepare(
          'SELECT 1 FROM session_prompt_traces WHERE context_key = ? AND serial = ?').get(key, serial)
        const preparedAt = new Date(now).toISOString()
        const { changes } = this.#index.prepare(`INSERT INTO session_prompt_traces
          (scope_hash, context_key, serial, at, prepared_at, turn_hash, prompt_hash, text_hash,
           route, pick_s1, pick_s2, classify_turn, selected, included)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(context_key, serial, scope_hash) DO NOTHING`)
          .run(scope, key, serial, head.at, preparedAt, turnHash, promptHash, textHash,
            route, pick_s1, pick_s2, classify_turn, selected, included)
        if (changes !== 1) return false
        if (hint) {
          const saved = this.#index.prepare(`INSERT INTO session_prompt_cursors (context_key, serial, scope_hash, cursor)
            VALUES (?, ?, ?, ?)`).run(key, serial, scope, hint.value)
          if (saved.changes !== 1) fail('WIKI_WRITE_FAILED', '준비 기록과 위치를 함께 저장할 수 없어요')
          if (firstTrace && proof.serial === serial) this.#linkSavedConditions(key, proof, {
            scope, since, at: head.at, preparedAt, promptHash, turnHash, textHash, cursor: hint.value,
          })
        }
        // 프로필을 바꾸어도 한 대화의 보관 한도는 늘어나지 않는다.
        this.#index.prepare(`DELETE FROM session_prompt_traces WHERE context_key = ? AND (at <= ? OR rowid IN (
          SELECT rowid FROM session_prompt_traces WHERE context_key = ? ORDER BY serial DESC, rowid DESC LIMIT -1 OFFSET ?
        ))`).run(key, promptTraceCutoff(now), key, PROMPT_TRACE_LIMIT)
        return true
      })
    } catch { return false }
  }

  // 동의만 있고 준비 기록이 없는 경우도 한 행으로 읽는다. 보관 한도는 모든 프로필이 공유한다.
  promptTraceBoundary(sessionId, scope) {
    try {
      const key = this.#promptTraceKey(sessionId, scope)
      if (!key || this.#index.prepare("PRAGMA main.table_list('session_prompt_traces')").get()?.type !== 'table') return null
      const now = this.#now()
      if (!Number.isSafeInteger(now)) return null
      const cutoff = promptTraceCutoff(now)
      const row = this.#index.prepare(`SELECT consent.legacy, consent.since, COUNT(t.context_key) AS retained,
          COUNT(*) FILTER (WHERE t.at > ? AND t.scope_hash COLLATE BINARY = ?
            AND (consent.legacy = 1 OR t.at >= consent.since)) AS currentCount,
          COUNT(*) FILTER (WHERE t.at > ? AND t.scope_hash COLLATE BINARY <> ?) AS otherCount
        FROM (${PROMPT_CONSENT}) AS consent
        LEFT JOIN main.session_prompt_traces AS t ON t.context_key COLLATE BINARY = ?
        GROUP BY consent.legacy, consent.since`).get(cutoff, scope, cutoff, scope, ...promptConsentKeys(key), key)
      if (promptSince(row, now) === null || row.retained > PROMPT_TRACE_LIMIT) return null
      return { count: row.currentCount, hasOtherScope: row.otherCount > 0, atLimit: row.retained === PROMPT_TRACE_LIMIT }
    } catch { return null }
  }

  promptTraces(sessionId, scope, options) {
    try {
      const key = this.#promptTraceKey(sessionId, scope)
      if (!key) return []
      const now = this.#now()
      if (!Number.isSafeInteger(now) || this.#index.prepare("PRAGMA main.table_list('session_prompt_traces')").get()?.type !== 'table') return []
      // 구버전 색인은 그대로 읽는다. 손상된 큰 정수도 JS로 변환하기 전에 제외한다.
      const hints = this.#index.prepare("PRAGMA main.table_list('session_prompt_cursors')").get()?.type === 'table'
      const position = hints ? `CASE WHEN typeof(c.cursor) = 'integer' AND c.cursor BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
        THEN c.cursor END` : 'NULL'
      // 동의와 해당 범위의 준비 기록을 한 번에 읽는다. 조회 결과에 대화 키나 범위 지문을 섞지 않는다.
      const read = conditions => this.#index.prepare(`SELECT legacy, since, ${PREPARED_TRACE_COLUMNS}, ${position} AS cursor
        ${conditions ? SAVED_COLUMNS : ''}
        FROM (${PROMPT_CONSENT}) AS consent CROSS JOIN main.session_prompt_traces
        ${hints ? 'LEFT JOIN main.session_prompt_cursors AS c USING (context_key, serial, scope_hash)' : ''}
        ${conditions ? 'LEFT JOIN main.session_prompt_conditions AS s USING (context_key, serial, scope_hash)' : ''}
        WHERE context_key COLLATE BINARY = ? AND scope_hash COLLATE BINARY = ? AND at > ?
        ORDER BY serial DESC LIMIT ?`).all(...promptConsentKeys(key), key, scope, promptTraceCutoff(now), PROMPT_TRACE_LIMIT)
      let rows
      if (hints && options && typeof options === 'object' && !Array.isArray(options)
        && Object.getOwnPropertyDescriptor(options, 'includeConditions')?.value === true) {
        try {
          if (this.#index.prepare("PRAGMA main.table_list('session_prompt_conditions')").get()?.type === 'table') {
            const primary = this.#index.prepare("PRAGMA main.table_info('session_prompt_conditions')").all()
              .filter(column => column.pk).sort((a, b) => a.pk - b.pk).map(column => column.name)
            if (primary.join(',') === 'context_key,serial,scope_hash') rows = read(true)
          }
        } catch { /* 구버전 또는 손상된 부가 표는 쓰지 않는다. */ }
      }
      rows ??= read(false)
      const start = promptSince(rows[0], now)
      if (start === null) return []
      let previous = Infinity
      const traces = []
      for (const { legacy, since, cursor, saved_at, deadline, tier, ...row } of rows) {
        if (!validPreparedTrace(row, now) || row.serial >= previous) return []
        previous = row.serial
        if (row.turnHash !== null && cursor !== null) row.cursor = cursor
        if (saved_at) {
          const saved = savedConditions(row, saved_at, deadline, tier)
          if (saved) row.saved = saved
        }
        if (start === 'legacy' || row.at >= start) traces.push(row)
      }
      return traces
    } catch { return [] }
  }

  #feedbackScope(sessionId, channel, turnId) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    if (turnId === null) return { key, turnHash: null }
    if (!(typeof turnId === 'string' && turnId.trim()) && !(Number.isSafeInteger(turnId) && turnId >= 0)) return null
    return { key, turnHash: sha256(JSON.stringify([key, turnId])) }
  }

  // 새 직접 발언에 교정이 없거나 세션을 초기화하면 직전 턴의 신호도 지운다.
  setFeedbackCue(sessionId, channel, cue, turnId = null) {
    if (cue === null) {
      const key = this.#sessionRuleKey(sessionId, channel)
      if (key) this.#index.prepare('DELETE FROM session_feedback_cues WHERE context_key = ?').run(key)
      return null
    }
    const scope = this.#feedbackScope(sessionId, channel, turnId)
    if (!scope || !FEEDBACK_CUES.includes(cue)) return null
    const { serial } = this.#index.prepare(`INSERT OR REPLACE INTO session_feedback_cues (context_key, turn_hash, cue, at)
      VALUES (?, ?, ?, ?) RETURNING serial`).get(scope.key, scope.turnHash, cue, this.#iso())
    return { cue, serial }
  }

  feedbackCue(sessionId, channel, turnId = null) {
    const scope = this.#feedbackScope(sessionId, channel, turnId)
    if (!scope) return null
    const row = this.#index.prepare(`SELECT cue, serial, at FROM session_feedback_cues
      WHERE context_key = ? AND turn_hash IS ?`).get(scope.key, scope.turnHash)
    if (!row || !FEEDBACK_CUES.includes(row.cue)) return null
    const age = this.#now() - Date.parse(row.at)
    return age >= 0 && age <= FEEDBACK_CUE_TTL ? { cue: row.cue, serial: row.serial } : null
  }

  // 늦게 온 종료가 다음 요청을 지우지 않도록 번호가 없는 경우도 정확히 대조한다.
  clearFeedbackCue(sessionId, channel, turnId = null) {
    const scope = this.#feedbackScope(sessionId, channel, turnId)
    if (scope) this.#index.prepare('DELETE FROM session_feedback_cues WHERE context_key = ? AND turn_hash IS ?')
      .run(scope.key, scope.turnHash)
  }

  #ruleIsCurrent(at, now = this.#now()) {
    const age = now - Date.parse(at)
    return age >= 0 && age < SESSION_RULE_TTL
  }

  // 조건을 바꾸는 거래 안에서만 부른다. 같은 시각의 변동도 기록 순서가 있다.
  #recordRuleChanges(key, at, kinds) {
    if (!kinds.length) return
    const add = this.#index.prepare('INSERT INTO session_rule_changes (context_key, at, kind) VALUES (?, ?, ?)')
    for (const kind of kinds) requireRuleWrite(add.run(key, at, kind))
    this.#index.prepare(`DELETE FROM session_rule_changes WHERE serial IN (
      SELECT serial FROM session_rule_changes WHERE context_key = ? ORDER BY serial DESC LIMIT -1 OFFSET ?
    )`).run(key, RULE_CHANGE_LIMIT)
  }

  ruleChanges(sessionId, channel, limit = 8) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key || !Number.isSafeInteger(limit) || limit < 1) return []
    const now = this.#now()
    return this.#index.prepare(`SELECT kind, at, serial FROM session_rule_changes
      WHERE context_key = ? AND at > ? AND at <= ? ORDER BY serial DESC LIMIT ?`)
      .all(key, new Date(now - SESSION_RULE_TTL).toISOString(), new Date(now).toISOString(), Math.min(limit, RULE_CHANGE_LIMIT))
      .filter(row => RULE_CHANGE_KINDS.includes(row.kind)).reverse().map(row => ({ ...row }))
  }

  // 명시적인 초기화는 철회와 달리 해당 종류의 변동까지 지운다.
  #clearSessionRule(sessionId, channel, family) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return
    const clear = () => {
      const worker = family === 'worker'
      if (worker) this.#index.prepare('DELETE FROM session_worker_rules WHERE context_key = ?').run(key)
      else {
        this.#conditionProofs.delete(key)
        this.#fenceConditions(key, channel, new Date(this.#now()).toJSON(), true)
        this.#index.prepare('DELETE FROM session_action_rules WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_resource_rules WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_credit_holds WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_codex_tiers WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_deadline_rules WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_prompt_heads WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_prompt_traces WHERE context_key = ?').run(key)
        this.#index.prepare('DELETE FROM session_handoffs WHERE session_id = ? AND taken_by IS NULL').run(key)
      }
      this.#index.prepare("DELETE FROM session_rule_changes WHERE context_key = ? AND (kind GLOB 'worker*') = ?").run(key, Number(worker))
    }
    if (this.#index.isTransaction) clear()
    else transaction(this.#index, clear)
  }

  // 질문 훅끼리 경합해도 직전 판 읽기와 새 판 반영은 같은 순서로 이뤄진다.
  // 사용자 문장이나 작업 지시문을 받지 않고, 판정의 정해진 필드만 저장한다.
  workerRule(sessionId, channel, update = null) {
    const key = this.#sessionRuleKey(sessionId, channel)
    return key ? this.#workerRule(key, channel, update) : null
  }

  #workerRule(key, channel, update, batch) {
    const lookup = () => {
      const row = this.#index.prepare(`SELECT serial, scope, mode, minimum AS min, maximum AS max, at, lifetime
        FROM session_worker_rules WHERE context_key = ? AND lifetime <> 'ended' ORDER BY serial DESC LIMIT 1`).get(key)
      if (!row || !this.#ruleIsCurrent(row.at, batch?.now)) return null
      const { lifetime, ...state } = row
      return lifetime === 'request' ? { ...state, temporary: true } : state
    }
    if (!update) return lookup()
    const apply = () => {
      // update는 사람이 직접 새 요청을 보낸 경우에만 받는다. 다음 조건은 한시
      // 제한이 섞이지 않은 세션 기준에 맞춰 해석하고, 종료와 교체를 함께 확정한다.
      const active = lookup()
      let before = active
      const ended = active?.temporary === true
      if (ended) {
        requireRuleWrite(this.#index.prepare("UPDATE session_worker_rules SET lifetime = 'ended' WHERE serial = ?").run(before.serial))
        before = lookup()
      }
      const result = update(before && { scope: before.scope, mode: before.mode, min: before.min, max: before.max })
      if (!result?.next) {
        if (!ended) return null
        const kinds = ['workerRequestEnded']
        if (before && before.mode !== 'withdrawn') kinds.push('workerSessionRestored')
        const at = this.#iso(batch?.now)
        this.#fenceConditions(key, channel, at)
        this.#recordRuleChanges(key, at, kinds)
        return { ...before, ended: true }
      }
      const { scope, mode, min, max } = result.next
      const count = n => n === null || (Number.isSafeInteger(n) && n >= 0 && n <= 9999)
      if (!count(min) || !count(max) || (min !== null && max !== null && min > max)
        || !['agents', 'codex'].includes(scope) || !['min', 'max', 'range', 'withdrawn', 'clarify'].includes(mode)
        || (mode === 'min' && (min === null || max !== null)) || (mode === 'max' && (max === null || min !== null))
        || (mode === 'range' && (min === null || max === null))
        || (mode === 'withdrawn' && (min !== null || max !== null))) bad('작업자 수 조건을 확인해 주세요')
      const temporary = result.temporary === true
      const repeated = active && ended === temporary && active.scope === scope && active.mode === mode && active.min === min && active.max === max
      // 같은 한시 조건을 다시 주면 적용 요청은 갱신하되 새 변동으로 세지 않는다.
      if (!repeated || temporary) {
        const at = this.#iso(batch?.now)
        this.#fenceConditions(key, channel, at)
        const saved = this.#index.prepare('INSERT INTO session_worker_rules (context_key, scope, mode, minimum, maximum, at, lifetime) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(key, scope, mode, min, max, at, temporary ? 'request' : 'session')
        requireRuleWrite(saved)
        if (!repeated) {
          const kinds = []
          if (ended) kinds.push('workerRequestEnded')
          if (temporary) kinds.push('workerRequestStarted')
          kinds.push(WORKER_CHANGE[mode])
          this.#recordRuleChanges(key, at, kinds)
        }
      }
      return { ...lookup(), notice: result.notice }
    }
    return batch ? apply() : transaction(this.#index, apply)
  }

  clearWorkerRule(sessionId, channel) {
    this.#clearSessionRule(sessionId, channel, 'worker')
  }

  // 이번 요청의 종료도 호출자가 판단한다. null이면 판 번호와 기록 시각을 그대로 둔다.
  actionRule(sessionId, channel, update = null) {
    const key = this.#sessionRuleKey(sessionId, channel)
    return key ? this.#actionRule(key, channel, update) : null
  }

  #actionRule(key, channel, update, batch) {
    const lookup = () => {
      const row = this.#index.prepare('SELECT serial, paused, read_only, at FROM session_action_rules WHERE context_key = ?').get(key)
      if (!row || !this.#ruleIsCurrent(row.at, batch?.now)) return null
      return { paused: row.paused === 1, readOnly: row.read_only === 1, serial: row.serial }
    }
    if (update === null) return lookup()
    if (typeof update !== 'function') bad('행동 조건 변경 함수를 확인해 주세요')
    const apply = () => {
      const before = lookup()
      const next = update(before && { paused: before.paused, readOnly: before.readOnly })
      if (next === null) return before
      const { paused, readOnly } = next ?? {}
      if (typeof paused !== 'boolean' || typeof readOnly !== 'boolean') bad('중단과 읽기 전용 조건을 확인해 주세요')
      const at = this.#iso(batch?.now)
      const kinds = []
      if (before?.paused && !paused) kinds.push('resumed')
      if (before?.readOnly && !readOnly) kinds.push('readOnlyEnded')
      if (!before?.paused && paused) kinds.push('paused')
      if (!before?.readOnly && readOnly) kinds.push('readOnlyStarted')
      this.#fenceConditions(key, channel, at)
      this.#recordRuleChanges(key, at, kinds)
      if (paused) this.#index.prepare('DELETE FROM session_handoffs WHERE session_id = ? AND taken_by IS NULL').run(key)
      if (!paused && !readOnly) {
        this.#index.prepare('DELETE FROM session_action_rules WHERE context_key = ?').run(key)
        return null
      }
      const saved = this.#index.prepare(`INSERT OR REPLACE INTO session_action_rules (context_key, paused, read_only, at)
        VALUES (?, ?, ?, ?) RETURNING serial`).get(key, Number(paused), Number(readOnly), at)
      if (!saved) fail('WIKI_WRITE_FAILED', '행동 조건을 저장할 수 없어요')
      return { paused, readOnly, serial: saved.serial }
    }
    return batch ? apply() : transaction(this.#index, apply)
  }

  clearActionRule(sessionId, channel) {
    this.#clearSessionRule(sessionId, channel, 'action')
  }

  // 한 요청의 판과 시각을 고정한다. 인원과 행동의 공개 함수는 독립 거래를 유지한다.
  applyWorkingRules(sessionId, channel, input) {
    if (typeof this.rootKey !== 'string' || !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(this.rootKey) || /\p{Cc}/u.test(this.rootKey)) return null
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    const serial = input && Object.getOwnPropertyDescriptor(input, 'promptSerial')?.value
    return this.#saveForPrompt(key, serial, stage => transaction(this.#index, () => {
      const patch = workingInput(input)
      const { promptSerial, restriction, worker: resolveWorker } = patch
      const now = this.#now()
      if (!Number.isSafeInteger(now) || !validTraceTime(new Date(now).toJSON())) return null
      const head = this.#promptHead(key, now)
      if (head?.serial !== promptSerial) return null
      if (patch.deadline && (Date.parse(patch.deadline.until) <= now || !deadlineInRange(head.at, patch.deadline.until))) {
        bad('마감은 지금보다 늦고 요청 시각에서 30일 이내여야 해요')
      }
      const batch = { now, head, stage: promptSerial === serial ? stage : undefined }
      const worker = resolveWorker ? this.#workerRule(key, channel, previous => {
        // 콜백은 직전 인원으로 새 범위만 계산한다. 그 사이 다른 변경이 끼면 전부 되돌린다.
        const writes = this.#index.prepare('SELECT total_changes() AS n')
        const before = writes.get().n
        const result = workerBounds(resolveWorker(previous))
        if (writes.get().n !== before) bad('인원을 정하는 중에는 다른 조건을 바꿀 수 없어요')
        return result
      }, batch) : null
      const action = this.#actionRule(key, channel, restriction ? prior => ({
        paused: restriction.paused || !!prior?.paused,
        readOnly: restriction.readOnly || !!prior?.readOnly,
      }) : null, batch)
      const deadline = this.#deadlineRules(key, channel, patch.deadline && { ...patch.deadline, promptSerial }, batch)
      const resources = this.#resourceRules(key, channel, patch.resources ?? null, batch)
      this.#checkWorkingDeletes(key, patch, action, now)
      return { worker, action, deadline, resources }
    }))
  }

  // 지울 행이 원래 없을 수도 있다. 삭제 건수만으로는 RAISE(IGNORE)를 구별할 수 없다.
  #checkWorkingDeletes(key, patch, action, now) {
    const check = (sql, ...values) => {
      if (this.#index.prepare(sql).get(key, ...values)) fail('WIKI_WRITE_FAILED', '이전 조건을 정리할 수 없어요')
    }
    if (patch.restriction && action.paused) check('SELECT 1 FROM session_handoffs WHERE session_id = ? AND taken_by IS NULL')
    if (patch.worker || patch.restriction) check('SELECT 1 FROM session_rule_changes WHERE context_key = ? LIMIT 1 OFFSET ?', RULE_CHANGE_LIMIT)
    if (patch.deadline) check(`SELECT count(*) FROM session_deadline_rules WHERE context_key = ?
      HAVING count(*) NOT BETWEEN 1 AND ? OR min(at) <= ?`, RULE_CHANGE_LIMIT, this.#iso(now - SESSION_RULE_TTL))
  }

  // 원문 대조는 호출자가 마친다. 여기서는 현재 동의와 마지막 준비 기록을 다시
  // 대조하고, 새 요청이나 조건이 하나라도 있으면 복구 전체를 건너뛴다.
  recoverSessionConditions(sessionId, input) {
    const key = this.#codexPromptKey(sessionId)
    if (!key || !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(this.rootKey) || /\p{Cc}/u.test(this.rootKey)) return null
    const { scope, proof, deadline, tier } = recoveryInput(input)
    try {
      if (this.#index.isTransaction) return null
      return transaction(this.#index, () => {
        const now = this.#now()
        const stamp = Number.isSafeInteger(now) ? new Date(now).toJSON() : null
        if (!validTraceTime(stamp)) return null
        const since = this.#promptSince(key, now)
        if (since === null || (deadline && deadline.until <= stamp) || this.#promptHead(key, now)) return null
        for (const condition of [deadline, tier]) {
          if (condition && (condition.at > stamp || Date.parse(condition.at) <= now - SESSION_RULE_TTL
            || (since !== 'legacy' && condition.at < since))) return null
        }
        const blocked = this.#index.prepare(`SELECT 1 WHERE
          EXISTS (SELECT 1 FROM session_condition_fences WHERE context_key = :key) OR
          EXISTS (SELECT 1 FROM session_deadline_rules WHERE context_key = :key) OR
          EXISTS (SELECT 1 FROM session_codex_tiers WHERE context_key = :key) OR
          EXISTS (SELECT 1 FROM session_resource_rules WHERE context_key = :key AND kind = 'entitlement') OR
          EXISTS (SELECT 1 FROM session_action_rules WHERE context_key = :key)`).get({ ':key': key })
        if (blocked || this.#index.prepare("PRAGMA main.table_list('session_prompt_traces')").get()?.type !== 'table') return null
        const latest = this.#index.prepare(`SELECT ${PREPARED_TRACE_COLUMNS}
          FROM main.session_prompt_traces WHERE context_key = ? AND scope_hash = ?
            AND serial = (SELECT MAX(serial) FROM main.session_prompt_traces WHERE context_key = ?)`).get(key, scope, key)
        if (!latest || !validPreparedTrace(latest, now) || latest.at <= promptTraceCutoff(now)
          || (since !== 'legacy' && latest.at < since)) return null
        // A pre-upgrade request may have reached the hook but failed to record
        // its preparation. Even after its short lease, never skip that gap.
        const head = this.#index.prepare('SELECT serial, at FROM session_prompt_heads WHERE context_key = ?').get(key)
        if (head && (head.serial !== latest.serial || head.at !== latest.at)) return null

        // RAISE(IGNORE)도 실패로 다뤄 앞서 넣은 행까지 함께 되돌린다.
        const insert = (sql, ...values) => {
          if (this.#index.prepare(sql).run(key, ...values).changes !== 1) fail('WIKI_WRITE_FAILED', '대화 조건을 복구할 수 없어요')
        }
        if (deadline) insert(`INSERT INTO session_deadline_rules (context_key, at, until, remaining)
          VALUES (?, ?, ?, ?)`, deadline.at, deadline.until, deadline.remaining)
        if (tier) insert('INSERT INTO session_codex_tiers (context_key, at, mode) VALUES (?, ?, ?)', tier.at, tier.mode)
        insert(`INSERT INTO session_condition_fences (context_key, at, scope_hash, proof_hash)
          VALUES (?, ?, ?, ?)`, stamp, scope, proof)
        return { deadline: !!deadline, tier: !!tier }
      })
    } catch { return null }
  }

  // 마감이 지나도 지시 자체는 30일간 이력이다. 최신 판을 먼저 고른 뒤 검증해
  // 잘못된 시각이나 만료된 판 때문에 그 전 지시가 현재 조건으로 돌아오지 않게 한다.
  deadlineRules(sessionId, channel, patch) {
    if (typeof this.rootKey !== 'string' || !/[^\s\p{Default_Ignorable_Code_Point}]/u.test(this.rootKey)) return null
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    if (patch === undefined) return this.#deadlineRules(key, channel, null)
    const change = deadlineInput(patch)
    return this.#saveForPrompt(key, change.promptSerial, stage => this.#deadlineRules(key, channel, change, { stage }))
  }

  #deadlineRules(key, channel, change, batch) {
    const apply = () => {
      const now = batch?.now ?? this.#now()
      const stamp = Number.isSafeInteger(now) ? new Date(now).toJSON() : null
      if (!validTraceTime(stamp)) return null
      if (change) {
        const head = batch?.head ?? this.#promptHead(key, now)
        if (head?.serial !== change.promptSerial) return null
        const { until, remaining } = change
        if (!deadlineInRange(head.at, until)) bad('마감은 요청 시각보다 늦고 그로부터 30일 이내여야 해요')
        this.#fenceConditions(key, channel, stamp)
        const saved = this.#index.prepare(`INSERT INTO session_deadline_rules (context_key, at, until, remaining)
          VALUES (?, ?, ?, ?)`).run(key, head.at, until, remaining)
        if (saved.changes !== 1) fail('WIKI_WRITE_FAILED', '마감 조건을 저장할 수 없어요')
        if (until === null || until > stamp) batch?.stage?.(now, { deadline: until ?? 'withdraw', deadlineSerial: saved.lastInsertRowid })
        this.#index.prepare(`DELETE FROM session_deadline_rules WHERE context_key = ? AND (at <= ? OR serial IN (
          SELECT serial FROM session_deadline_rules WHERE context_key = ? ORDER BY serial DESC LIMIT -1 OFFSET ?
        ))`).run(key, new Date(now - SESSION_RULE_TTL).toISOString(), key, RULE_CHANGE_LIMIT)
      }
      const result = { now: stamp, current: null, previous: null }
      const rows = this.#index.prepare(`SELECT
          CASE WHEN d.serial BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER} THEN d.serial END AS serial, at, until,
          CASE WHEN remaining IS NULL OR (typeof(remaining) = 'integer' AND remaining BETWEEN 0 AND 100)
            THEN remaining ELSE -1 END AS remaining
        FROM session_deadline_rules AS d WHERE context_key = ? ORDER BY d.serial DESC LIMIT ?`).all(key, RULE_CHANGE_LIMIT)
      for (const [i, row] of rows.entries()) {
        const { serial, at, until, remaining } = row
        if (!Number.isSafeInteger(serial) || !validTraceTime(at) || at > stamp || Date.parse(at) <= now - SESSION_RULE_TTL ||
            !validDeadline(until, remaining) || !deadlineInRange(at, until)) {
          if (i === 0) break
          continue
        }
        if (i === 0) result.current = { ...row }
        else if (until !== null) {
          result.previous = { ...row }
          break
        }
      }
      return result
    }
    return this.#index.isTransaction ? apply() : transaction(this.#index, apply)
  }

  // 크레딧 사용 금지와 전환 조건은 서로 교체한다. 한쪽을 거두어도 앞선 조건은 복원하지 않는다.
  resourceRules(sessionId, channel, patch = null, promptSerial) {
    if (typeof this.rootKey !== 'string' || !this.rootKey.trim()) return null
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    if (promptSerial === undefined) return this.#resourceRules(key, channel, patch)
    if (!Number.isSafeInteger(promptSerial) || promptSerial < 1) return null
    if (patch === null) return this.#resourceRules(key, channel, patch, { promptSerial })
    return this.#saveForPrompt(key, promptSerial, stage => this.#resourceRules(key, channel, patch, { promptSerial, stage }))
  }

  #resourceRules(key, channel, patch, batch) {
    const active = { serialHeavy: null, entitlement: null }
    const changes = new Map()
    if (patch !== null) {
      if (typeof patch !== 'object' || Array.isArray(patch) || ![Object.prototype, null].includes(Object.getPrototypeOf(patch))) {
        bad('자원 조건을 확인해 주세요')
      }
      for (const kind of Reflect.ownKeys(patch)) {
        const value = Object.getOwnPropertyDescriptor(patch, kind)?.value
        if (kind === 'codexTier') {
          if (![null, 'standard', 'fast'].includes(value)) bad('Codex 속도 지시를 확인해 주세요')
        } else if (!['serialHeavy', 'entitlement', 'creditHold'].includes(kind) || typeof value !== 'boolean') {
          bad('자원 조건의 종류와 적용 여부를 확인해 주세요')
        }
        changes.set(kind, value)
      }
      if (changes.get('creditHold') && changes.get('entitlement')) bad('크레딧 사용 금지와 전환 조건을 함께 설정할 수 없어요')
      if (changes.get('creditHold')) changes.set('entitlement', false)
      // 속도만 바꿔도 기존 소진 조건은 남는다. 새 전환 지시는 속도까지 다시 정한다.
      if (changes.get('entitlement')) {
        if (changes.get('codexTier')) bad('Codex 속도와 구독 전환 조건을 함께 지정할 수 없어요')
        changes.set('creditHold', false)
        changes.set('codexTier', null)
      }
    }
    const apply = () => {
      const now = batch?.now ?? this.#now()
      if (batch?.promptSerial !== undefined && this.#promptHead(key, now)?.serial !== batch.promptSerial) return null
      const at = new Date(now).toISOString()
      const cutoff = new Date(now - SESSION_RULE_TTL).toISOString()
      if (changes.size) this.#fenceConditions(key, channel, at)
      for (const [kind, value] of changes) {
        if (kind === 'codexTier') {
          const saved = value === null
            ? this.#index.prepare('DELETE FROM session_codex_tiers WHERE context_key = ?').run(key)
            : this.#index.prepare('INSERT OR REPLACE INTO session_codex_tiers (context_key, mode, at) VALUES (?, ?, ?)').run(key, value, at)
          if (value !== null) requireRuleWrite(saved)
          // 구독 전환에 따른 자동 삭제와 지울 대상이 없던 경우는 직접 철회 근거가 아니다.
          if (!changes.get('entitlement') && saved.changes === 1) {
            batch?.stage?.(now, { tier: value ?? 'withdraw', tierSerial: value === null ? null : saved.lastInsertRowid })
          }
        } else if (kind === 'creditHold') {
          if (value) requireRuleWrite(this.#index.prepare('INSERT OR REPLACE INTO session_credit_holds (context_key, at) VALUES (?, ?)').run(key, at))
          else this.#index.prepare('DELETE FROM session_credit_holds WHERE context_key = ?').run(key)
        } else if (value) {
          requireRuleWrite(this.#index.prepare('INSERT OR REPLACE INTO session_resource_rules (context_key, kind, at) VALUES (?, ?, ?)').run(key, kind, at))
        } else this.#index.prepare('DELETE FROM session_resource_rules WHERE context_key = ? AND kind = ?').run(key, kind)
      }
      // 금지나 만료로 조회에서 가려진 행도 철회·교체 뒤에는 남아 있으면 안 된다.
      for (const [kind, value] of changes) {
        if (value !== false && value !== null) continue
        const remaining = kind === 'codexTier' ? this.#index.prepare('SELECT 1 FROM session_codex_tiers WHERE context_key = ?').get(key)
          : kind === 'creditHold' ? this.#index.prepare('SELECT 1 FROM session_credit_holds WHERE context_key = ?').get(key)
          : this.#index.prepare('SELECT 1 FROM session_resource_rules WHERE context_key = ? AND kind = ?').get(key, kind)
        if (remaining) fail('WIKI_WRITE_FAILED', '이전 자원 조건을 해제할 수 없어요')
      }
      const rows = this.#index.prepare(`SELECT kind, serial FROM session_resource_rules
        WHERE context_key = ? AND at > ? AND at <= ?`).all(key, cutoff, at)
      for (const { kind, serial } of rows) {
        if (Object.hasOwn(active, kind) && Number.isSafeInteger(serial) && serial > 0) active[kind] = serial
      }
      const hold = this.#index.prepare(`SELECT serial FROM session_credit_holds
        WHERE context_key = ? AND at > ? AND at <= ?`).get(key, cutoff, at)
      if (hold) {
        active.entitlement = null
        active.creditHold = hold.serial
      }
      const tier = this.#index.prepare(`SELECT mode, serial FROM session_codex_tiers
        WHERE context_key = ? AND at > ? AND at <= ? AND strftime('%Y-%m-%dT%H:%M:%fZ', at, '+0 days') IS at
          AND mode IN ('standard','fast') AND serial BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}`).get(key, cutoff, at)
      if (tier) active.codexTier = { ...tier }
      return active.serialHeavy || active.entitlement || hold || tier ? active : null
    }
    return this.#index.isTransaction ? apply() : transaction(this.#index, apply)
  }

  // 복귀한 세션 조건보다 나중에 끝난 한시 조건도 이력이다. 현재 판을 포함해
  // 최근 32판까지만 살피고, 같은 시각의 지시도 저장 순서로 구별한다.
  #previousWorkerBound(key, currentSerial, bound, scope) {
    const now = this.#now()
    const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 9999
    const rows = this.#index.prepare(`SELECT serial, scope, mode, minimum AS min, maximum AS max, at, lifetime
      FROM session_worker_rules WHERE context_key = ? ORDER BY serial DESC LIMIT ?`).iterate(key, RULE_CHANGE_LIMIT)
    for (const row of rows) {
      if (row.serial === currentSerial || !Number.isSafeInteger(row.serial) || row.serial < 1) continue
      if (!['agents', 'codex'].includes(row.scope) || (scope !== undefined && row.scope !== scope)) continue
      if (!['session', 'request', 'ended'].includes(row.lifetime)) continue
      const time = typeof row.at === 'string' ? Date.parse(row.at) : NaN
      if (!(time > now - SESSION_RULE_TTL && time <= now) || new Date(time).toISOString() !== row.at) continue
      if (row.mode === 'range') {
        if (!count(row.min) || !count(row.max) || row.min > row.max) continue
      } else if (row.mode !== bound || !count(row[bound]) || row[bound === 'max' ? 'min' : 'max'] !== null) continue
      return { scope: row.scope, value: row[bound], at: row.at, temporary: row.lifetime !== 'session' }
    }
    return null
  }

  // 현재 조건과 최근 변경을 같은 판에서 읽는다. 대화 원문이나 조회용 키는 반환하지 않는다.
  sessionRules(sessionId, channel, options = {}) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return null
    const read = () => {
      const snapshot = {
        worker: this.workerRule(sessionId, channel),
        action: this.actionRule(sessionId, channel),
        changes: this.ruleChanges(sessionId, channel),
      }
      if (!options || typeof options !== 'object' || Array.isArray(options)) return snapshot
      if (Object.hasOwn(options, 'includePrompt') && options.includePrompt === true) snapshot.promptSerial = this.#promptHead(key)?.serial ?? null
      if (Object.hasOwn(options, 'includeResources') && options.includeResources === true) snapshot.resources = this.resourceRules(sessionId, channel)
      if (Object.getOwnPropertyDescriptor(options, 'includeDeadline')?.value === true) snapshot.deadline = this.deadlineRules(sessionId, channel)
      if (Object.hasOwn(options, 'previousBound')) {
        const { previousBound, scope } = options
        if (['max', 'min'].includes(previousBound) && (scope === undefined || ['agents', 'codex'].includes(scope))) {
          snapshot.previousBound = this.#previousWorkerBound(key, snapshot.worker?.serial, previousBound, scope)
        }
      }
      return snapshot
    }
    return this.#index.isTransaction ? read() : transaction(this.#index, read)
  }

  #testActivityKey(sessionId, channel) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || typeof this.rootKey !== 'string' || !this.rootKey.trim()) return null
    return this.#sessionRuleKey(sessionId, channel)
  }

  // 시험 요청은 그때까지의 편집 판만 가리킨다. 구간이 달라져도 같은 범위에서
  // 이어 가되 예전 #edits의 파일명 기록이나 실제 쪽 전달과 섞지 않는다.
  testActivity(sessionId, channel, event = null) {
    const key = this.#testActivityKey(sessionId, channel)
    if (!key) return emptyTestActivity()
    const read = () => {
      const activity = emptyTestActivity()
      const rows = this.#index.prepare(`SELECT agent_key, item_key AS file, rev FROM session_deliveries
        WHERE ${TEST_ACTIVITY_SCOPE} ORDER BY rowid`).all(key)
      for (const { agent_key, file, rev } of rows) {
        if (!Number.isSafeInteger(rev) || rev < 0) continue
        if (agent_key === '#test-requested' && file === '') activity.unspecified = rev
        else if (isActivityPath(file)) {
          const list = agent_key === '#test-edit' ? activity.edits : activity.requests
          list.push({ file, rev })
        }
      }
      return activity
    }
    const { kind, files } = event ?? {}
    if (!['edit', 'requested'].includes(kind) || !Array.isArray(files)) return read()
    const targets = new Set(files.filter(isActivityPath).map(file => file.normalize('NFC')))
    if (kind === 'requested' && files.length === 0) targets.add('')
    if (!targets.size) return read()

    return transaction(this.#index, () => {
      // 만료 뒤 요청만 남았어도 그 판을 다시 쓰지 않는다. 같은 시각이나 시계
      // 역행에도 갱신 순서를 유지하도록 기존 행을 지우고 마지막에 넣는다.
      const { current } = this.#index.prepare(`SELECT COALESCE(MAX(rev), 0) AS current FROM session_deliveries
        WHERE ${TEST_ACTIVITY_SCOPE}`).get(key)
      const rev = kind === 'edit' ? current + 1 : current
      const agent = kind === 'edit' ? '#test-edit' : '#test-requested'
      const at = this.#iso()
      const remove = this.#index.prepare(`DELETE FROM session_deliveries WHERE ${TEST_ACTIVITY_SCOPE} AND agent_key = ? AND item_key = ?`)
      const put = this.#index.prepare(`INSERT INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at)
        VALUES (?, ?, 1, ?, ?, 'test-activity', ?)`)
      for (const file of targets) {
        remove.run(key, agent, file)
        put.run(key, agent, file, rev, at)
      }
      return read()
    })
  }

  clearTestActivity(sessionId, channel) {
    const key = this.#testActivityKey(sessionId, channel)
    if (key) this.#index.prepare(`DELETE FROM session_deliveries WHERE ${TEST_ACTIVITY_SCOPE}`).run(key)
    return emptyTestActivity()
  }

  #epoch(sessionId, agentKey) {
    return this.#index.prepare('SELECT epoch FROM session_state WHERE session_id = ? AND agent_key = ?').get(sessionId, agentKey)?.epoch ?? 1
  }

  // 제목 한 줄, 위임 후보, 세션의 작업자 수 조건은 쪽을 받은 기록이 아니다.
  // 기존 훅이 남긴 쪽 번호와 판만으로도 대조할 수 있다.
  #directiveReceipts(sessionId, agentKey) {
    return this.#index.prepare(`SELECT d.item_key AS id, d.channel FROM session_deliveries d
      JOIN dev_wiki_pages p ON p.id = d.item_key
      WHERE d.session_id = ? AND d.agent_key = ? AND d.epoch = ? AND d.rev = 1
        AND (d.item_key GLOB 'fix/*' OR d.item_key GLOB 'note/*')
        AND d.channel IN ('hook','directive-compact','directive-expired','directive-uncertain')
        AND json_extract(p.provenance_json, '$.directive.source') = 'user'
        AND json_extract(p.provenance_json, '$.verified') = 'said' ORDER BY d.at, d.rowid`)
      .all(sessionId, agentKey, this.#epoch(sessionId, agentKey))
  }

  // 평소에는 받은 지시의 상태만 기본 키로 읽는다. 본문과 접근 권한은 변경 후보에만 필요하다.
  #changedReceipts(sessionId, agentKey) {
    const receipts = this.#directiveReceipts(sessionId, agentKey)
    if (!receipts.length) return []
    const get = this.#main.prepare('SELECT revision, state, status, superseded_by, expires_at FROM agent_wiki_pages WHERE agent_id = ? AND id = ?')
    return receipts.filter(({ id, channel }) => {
      const row = get.get(this.agentId, id)
      return row && (channel === 'directive-compact' || row.superseded_by
        || (channel === 'hook' && (row.revision !== 1 || !isLive(row, this.#now()))))
    })
  }

  // 폐기된 본문을 다시 해석하지 않는다. 양쪽의 교체 기록과 같은 제약임을 확인한
  // 연결만 따라간다. 누락이나 권한 변경은 철회 근거가 아니며 안내에도 싣지 않는다.
  #latestDirective(id, revoked) {
    let prior
    const seen = new Set()
    while (!seen.has(id)) {
      seen.add(id)
      const row = this.#row(id)
      const meta = this.#meta(id)
      const directive = meta?.provenance.directive
      if (!row || !directive || directive.source !== 'user' || meta.provenance.verified !== 'said'
        || revoked(this.#sourceRefs(row, meta, meta.corrects && this.#meta(meta.corrects)))) return null
      if (prior && (directive.previousId !== prior.id || !sameDirective(directive, prior.provenance.directive)
        || meta.area !== prior.area || meta.corrects !== prior.corrects || prior.at !== meta.saidAt
        || JSON.stringify(meta.fileGlobs.toSorted()) !== JSON.stringify(prior.fileGlobs.toSorted())
        || !['replace','withdraw'].includes(directive.action))) return null
      if (row.superseded_by && row.status === 'superseded') {
        prior = { ...meta, at: row.superseded_at }
        id = row.superseded_by
        continue
      }
      const now = this.#now()
      if (!verifiedDirective(row, meta) || contentHash(row) !== meta.contentHash || !(Date.parse(meta.saidAt) <= now)
        || (meta.correctionState && meta.correctionState !== 'pending')) return { id, kind: 'uncertain' }
      if (directive.action === 'withdraw' && row.state === 'archived') return { id, kind: 'withdraw' }
      if (row.expires_at && Date.parse(row.expires_at) <= now) return { id, kind: 'expired' }
      if (!isLive(row, now) || directive.action === 'withdraw' || !row.summary) return { id, kind: 'uncertain' }
      return { id, kind: prior ? 'replace' : 'current', summary: row.summary, until: row.expires_at }
    }
    return null
  }

  // 선별 전후에 후보를 볼 때는 전달 기록을 남기지 않는다.
  pendingDirectiveIds(sessionId, agentKey) {
    const candidates = this.#changedReceipts(sessionId, agentKey)
    if (!candidates.length) return []
    this.#sync()
    const revoked = this.#revoked()
    return candidates.flatMap(({ id, channel }) => {
      const change = this.#latestDirective(id, revoked)
      return change && channel !== 'directive-' + change.kind ? [change.id] : []
    })
  }

  // 같은 작업자에 대한 동시 호출에서 한 번만 안내한다. 예산 밖의 항목은 다음
  // 기회에 남기며, 새 지시의 요지가 실제로 들어가야 그 판을 받은 것으로 센다.
  deliverDirectiveChanges(sessionId, agentKey, include) {
    if (this.readOnly) return
    this.#sync()
    transaction(this.#index, () => {
      const revoked = this.#revoked()
      const epoch = this.#epoch(sessionId, agentKey)
      const mark = this.#index.prepare('UPDATE session_deliveries SET channel = ? WHERE session_id = ? AND agent_key = ? AND epoch = ? AND item_key = ? AND rev = 1')
      const put = this.#index.prepare("INSERT OR IGNORE INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at) VALUES (?, ?, ?, ?, 1, 'hook', ?)")
      const sent = new Set()
      for (const { id, channel } of this.#changedReceipts(sessionId, agentKey)) {
        const change = this.#latestDirective(id, revoked)
        if (!change || (change.kind === 'current' && channel !== 'directive-compact') || channel === 'directive-' + change.kind) continue
        if (!sent.has(change.id) && !include(change)) continue
        sent.add(change.id)
        const next = change.kind === 'current' ? 'hook' : change.kind === 'replace' ? 'directive-closed' : 'directive-' + change.kind
        mark.run(next, sessionId, agentKey, epoch, id)
        if (change.kind === 'replace') put.run(sessionId, agentKey, epoch, change.id, this.#iso())
      }
    })
  }

  /** 새 구간을 연다. 요약(compact) 뒤에는 앞서 붙인 글이 문맥에서 사라졌으므로 처음부터 다시 붙일 수 있어야 한다. */
  newEpoch(sessionId, agentKey = 'main', { compact = false } = {}) {
    return transaction(this.#index, () => {
      const known = this.#index.prepare('SELECT 1 FROM session_state WHERE session_id = ? AND agent_key = ? UNION ALL SELECT 1 FROM session_deliveries WHERE session_id = ? AND agent_key = ? LIMIT 1')
        .get(sessionId, agentKey, sessionId, agentKey)
      const epoch = known ? this.#epoch(sessionId, agentKey) + 1 : 1
      if (compact && known) {
        const carry = this.#index.prepare(`UPDATE session_deliveries SET epoch = ?, channel = CASE WHEN channel = 'hook' THEN 'directive-compact' ELSE channel END
          WHERE session_id = ? AND agent_key = ? AND epoch = ? AND item_key = ? AND rev = 1`)
        for (const row of this.#directiveReceipts(sessionId, agentKey)) {
          carry.run(epoch, sessionId, agentKey, epoch - 1, row.id)
        }
      }
      this.#index.prepare('INSERT OR REPLACE INTO session_state (session_id, agent_key, epoch, updated_at) VALUES (?, ?, ?, ?)').run(sessionId, agentKey, epoch, this.#iso())
      this.#index.prepare('DELETE FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch < ?').run(sessionId, agentKey, epoch)
      return epoch
    })
  }

  /**
   * 이 세션의 이 작업자가 이 구간에 아직 받지 않은 것만 고르고, 실제로 내보낸 것을 기록한다.
   * 고르기와 기록이 한 거래라서, 파일 여러 개를 동시에 열어 훅이 겹쳐 돌아도 같은 판은 한 번만 나간다.
   */
  deliver({ sessionId, agentKey = 'main', items, channel = 'hook', choose = list => list }) {
    const current = this.currentSelection(items, item => item.page)
    return transaction(this.#index, () => {
      const epoch = this.#epoch(sessionId, agentKey)
      const seen = this.#index.prepare('SELECT 1 FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch = ? AND item_key = ? AND rev = ?')
      const chosen = choose(current.filter(item => !seen.get(sessionId, agentKey, epoch, item.key, item.rev)))
      const at = this.#iso()
      const put = this.#index.prepare('INSERT OR IGNORE INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      for (const item of chosen) put.run(sessionId, agentKey, epoch, item.key, item.rev, channel, at)
      return chosen
    })
  }

  deliveries(sessionId, agentKey = 'main') {
    return this.#index.prepare("SELECT item_key AS key, rev, channel FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch = ? AND channel NOT IN ('question-topic','context-cursor','startup-cursor') ORDER BY at, rowid")
      .all(sessionId, agentKey, this.#epoch(sessionId, agentKey)).map(row => ({ ...row }))
  }

  // 시작 구성과 개별 근거의 직전 공개 상태만 범위별로 교환한다. 둘 다 사라지면
  // 이전 상태를 지워, 다시 보이는 첫 재개에서 같은 구성도 전달할 수 있게 한다.
  exchangeStartupContext(sessionId, agentKey, scope, timeline, evidence) {
    const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
    if (this.readOnly || !sessionId || !agentKey || !digest(scope) ||
        ![timeline, evidence].every(value => value === '' || digest(value))) return null
    return transaction(this.#index, () => {
      const epoch = this.#epoch(sessionId, agentKey)
      const prefix = 'startup:' + scope + ':'
      const previous = this.#index.prepare(`DELETE FROM session_deliveries
        WHERE session_id = ? AND agent_key = ? AND epoch = ? AND channel = 'startup-cursor' AND item_key GLOB ?
        RETURNING item_key`).get(sessionId, agentKey, epoch, prefix + '*')
      if (timeline || evidence) {
        this.#index.prepare(`INSERT INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at)
          VALUES (?, ?, ?, ?, 1, 'startup-cursor', ?)`).run(sessionId, agentKey, epoch, prefix + timeline + ':' + evidence, this.#iso())
      }
      if (!previous) return null
      const [priorTimeline, priorEvidence] = previous.item_key.slice(prefix.length).split(':')
      return { timeline: priorTimeline, evidence: priorEvidence }
    })
  }

  // Only suppress a block prepared on the immediately preceding question.
  // Cursors have no prompt text and stay separate from the actual receipts.
  deliverQuestionContext(sessionId,agentKey,keys) {
    if (this.readOnly || !sessionId || !agentKey) return keys
    if (keys.length>3 || keys.some(k=>!/^(?:capability:question|timeline|choice):[a-f0-9]{64}$/.test(k))) return []
    return transaction(this.#index,()=>{
      const epoch=this.#epoch(sessionId,agentKey), now=this.#now(), at=new Date(now).toISOString()
      const previous=this.#index.prepare("DELETE FROM session_deliveries WHERE session_id=? AND agent_key=? AND channel='context-cursor' RETURNING epoch,item_key,at").all(sessionId,agentKey)
      const seen=new Set(previous.filter(r=>r.epoch===epoch && now>=Date.parse(r.at) && now-Date.parse(r.at)<=600000).map(r=>r.item_key))
      if (!keys.length) return []
      const next=this.#index.prepare('SELECT COALESCE(MAX(rev),0)+1 AS rev FROM session_deliveries WHERE session_id=? AND agent_key=? AND epoch=? AND item_key=?')
      const put=this.#index.prepare('INSERT INTO session_deliveries (session_id,agent_key,epoch,item_key,rev,channel,at) VALUES (?,?,?,?,?,?,?)')
      return keys.filter(key=>{
        const cursor='context:'+key
        if (seen.has(cursor)) return false
        put.run(sessionId,agentKey,epoch,cursor,1,'context-cursor',at)
        put.run(sessionId,agentKey,epoch,key,next.get(sessionId,agentKey,epoch,key).rev,'hook',at)
        return true
      })
    })
  }

  // 직전 질문의 범위별 주제 지문 하나만 교환한다. 질문·답변 또는 전달 실적으로 기록하지 않는다.
  exchangeQuestionTopic(sessionId, agentKey, next) {
    if (this.readOnly || !sessionId || !agentKey || (next !== null && !/^[a-f0-9]{64}$/.test(next))) return null
    return transaction(this.#index, () => {
      const epoch = this.#epoch(sessionId, agentKey)
      const prev = this.#index.prepare("DELETE FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND channel = 'question-topic' RETURNING epoch, item_key, at")
        .get(sessionId, agentKey)
      const now = this.#now()
      if (next) this.#index.prepare("INSERT INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at) VALUES (?, ?, ?, ?, 1, 'question-topic', ?)")
        .run(sessionId, agentKey, epoch, 'topic:' + next, new Date(now).toISOString())
      const age = now - Date.parse(prev?.at)
      return prev?.epoch === epoch && age >= 0 && age <= 10 * 60_000 ? prev.item_key.slice(6) : null
    })
  }

  /** 예약 묶음을 한 거래에서 꺼낸다. 그 뒤 다른 도구가 넣은 예약은 다음 호출에 남는다. */
  takeDeliveries(sessionId, agentKey) {
    return transaction(this.#index, () => this.#index.prepare(
      'DELETE FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch = ? RETURNING item_key AS key, rev'
    ).all(sessionId, agentKey, this.#epoch(sessionId, agentKey)))
  }

  /** 하위 작업자에게 넘길 쪽 id를 잠시 맡긴다. 지시문 자체는 적지 않는다. */
  leaveHandoff(sessionId, agentType, ids, channel = 'common', owner = sessionId) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return false
    return transaction(this.#index, () => {
      if (this.actionRule(owner, channel)?.paused || (owner !== sessionId && this.actionRule(sessionId, channel)?.paused)) return false
      this.#index.prepare('INSERT INTO session_handoffs (session_id, agent_type, items_json, at) VALUES (?, ?, ?, ?)').run(key, agentType, JSON.stringify(ids), this.#iso())
      return true
    })
  }

  takeHandoff(sessionId, agentType, agentKey, channel = 'common') {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return []
    return transaction(this.#index, () => {
      if (this.actionRule(sessionId, channel)?.paused) return []
      const since = new Date(this.#now() - 10 * 60_000).toISOString()
      const row = this.#index.prepare('SELECT id, items_json FROM session_handoffs WHERE session_id = ? AND agent_type = ? AND taken_by IS NULL AND at >= ? ORDER BY id LIMIT 1').get(key, agentType, since)
      if (!row) return []
      this.#index.prepare('UPDATE session_handoffs SET taken_by = ? WHERE id = ?').run(agentKey, row.id)
      return parse(row.items_json, [])
    })
  }

  // Count only the section decisions made while preparing a question hook.
  // A prepared block is not evidence that a provider accepted or used it.
  recordHookCoverage(scope, channel, sections) {
    if (this.readOnly || !/^[a-f0-9]{64}$/.test(scope) || !['common','antigravity'].includes(channel)) return
    const entries = Object.entries(sections)
    if (!entries.length || entries.some(([name,state]) => !['hookEvidence','composition','design'].includes(name)
      || !['prepared','repeated','missing'].includes(state))) return
    const day = this.#iso().slice(0,10)
    transaction(this.#index, () => {
      const add = this.#index.prepare(`INSERT INTO hook_context_daily
        (scope_hash, utc_day, channel, section, prepared, repeated, missing) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(scope_hash, utc_day, channel, section) DO UPDATE SET
        prepared=prepared+excluded.prepared, repeated=repeated+excluded.repeated, missing=missing+excluded.missing`)
      for (const [name,state] of entries) add.run(scope, day, channel, name,
        Number(state==='prepared'), Number(state==='repeated'), Number(state==='missing'))
    })
  }

  hookCoverage(scope, days = 14) {
    if (this.readOnly || !/^[a-f0-9]{64}$/.test(scope) || !Number.isInteger(days) || days < 1) return null
    const now = this.#now()
    const firstDay = new Date(now - (Math.min(days,30)-1) * 86_400_000).toISOString().slice(0,10)
    const lastDay = new Date(now).toISOString().slice(0,10)
    const channels = {}
    const rows = this.#index.prepare(`SELECT channel, section, SUM(prepared) AS prepared, SUM(repeated) AS repeated, SUM(missing) AS missing
      FROM hook_context_daily WHERE scope_hash = ? AND utc_day BETWEEN ? AND ? GROUP BY channel, section`).all(scope, firstDay, lastDay)
    for (const {channel,section,prepared,repeated,missing} of rows) {
      if (!['common','antigravity'].includes(channel) || !['hookEvidence','composition','design'].includes(section)) continue
      channels[channel] ??= {}
      channels[channel][section] = {prepared,repeated,missing}
    }
    return {firstDay, lastDay, timezone:'UTC', stage:'prompt_preparation', channels}
  }

  static #localDecisionEvents = new Set([
    'guidancePrepared', 'guidanceRepeated', 'rulePrepared', 'ruleUncertain', 'ruleEnded', 'ruleUnrecorded',
    'delegationChecked', 'delegationConflict', 'directiveReplaced', 'directiveExpired', 'directiveWithdrawn', 'directiveUncertain',
  ])

  // 한 번의 준비에서 나온 분류를 모두 검증한 뒤 한 거래에서 함께 더한다.
  recordLocalDecision(scope, channel, events) {
    if (this.readOnly || typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)
      || !['common', 'antigravity'].includes(channel) || !Array.isArray(events)
      || !events.length || events.length > DevWikiStore.#localDecisionEvents.size) return null
    const batch = new Set()
    for (const event of events) {
      if (!DevWikiStore.#localDecisionEvents.has(event) || batch.has(event)) return null
      batch.add(event)
    }
    const day = this.#iso().slice(0, 10)
    return transaction(this.#index, () => {
      const add = this.#index.prepare(`INSERT INTO local_decision_daily
        (scope_hash, utc_day, channel, event, count) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(scope_hash, utc_day, channel, event) DO UPDATE SET count = count + 1`)
      for (const event of batch) {
        if (add.run(scope, day, channel, event).changes !== 1) fail('LOCAL_DECISION_WRITE', '로컬 준비 횟수를 기록하지 못했어요')
      }
      return true
    })
  }

  localDecisionSummary(scope, days = 14) {
    if (this.readOnly || typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)
      || !Number.isInteger(days) || days < 1) return null
    const now = this.#now()
    const firstDay = new Date(now - (Math.min(days, 30) - 1) * 86_400_000).toISOString().slice(0, 10)
    const lastDay = new Date(now).toISOString().slice(0, 10)
    const channels = {}
    const rows = this.#index.prepare(`SELECT channel, event, SUM(count) AS total FROM local_decision_daily
      WHERE scope_hash = ? AND utc_day BETWEEN ? AND ? GROUP BY channel, event`).all(scope, firstDay, lastDay)
    for (const { channel, event, total } of rows) {
      if (!['common', 'antigravity'].includes(channel) || !DevWikiStore.#localDecisionEvents.has(event)) continue
      channels[channel] ??= {}
      channels[channel][event] = total
    }
    return { firstDay, lastDay, timezone: 'UTC', stage: 'local_preparation', channels }
  }

  recordDecisionRoute(scope, channel, purpose, events) {
    if (this.readOnly || !observationScope(scope) || !Array.isArray(events) || events.length < 2 || events.length > DECISION_ROUTE_EVENTS.length + 1) return null
    const observed = new Set(events)
    if (observed.size !== events.length) return null
    const invalidReply = observed.delete('invalidReply')
    if (invalidReply && !observed.has('attempted')) return null
    const rows = Array.from(observed, event => ({ event, count: 1, invalid: Number(invalidReply && event === 'attempted') }))
    const batch = decisionRouteCounts(channel, purpose, rows)
    if (!batch || (batch.switchOn && batch.switchOff)) return null
    const day = this.#iso().slice(0, 10)
    return transaction(this.#index, () => {
      const add = this.#index.prepare(`INSERT INTO decision_route_daily
        (scope_hash, utc_day, channel, purpose, event, count, invalid_reply_count) VALUES (?, ?, ?, ?, ?, 1, ?)
        ON CONFLICT(scope_hash, utc_day, channel, purpose, event) DO UPDATE SET
          count = count + 1, invalid_reply_count = invalid_reply_count + excluded.invalid_reply_count`)
      for (const { event, invalid } of rows) {
        if (add.run(scope, day, channel, purpose, event, invalid).changes !== 1) fail('DECISION_ROUTE_WRITE', '선별 경로 횟수를 기록하지 못했어요')
      }
      return true
    })
  }

  decisionRouteSummary(scope, days = OBSERVATION_DAYS) {
    if (this.readOnly || !observationScope(scope) || !Number.isSafeInteger(days) || days < 1) return null
    const now = this.#now()
    const firstDay = observationFirstDay(now, days)
    const lastDay = new Date(now).toISOString().slice(0, 10)
    const channels = {}
    let rows
    try {
      if (this.#index.prepare("PRAGMA main.table_list('decision_route_daily')").get()?.type !== 'table') return null
      rows = this.#index.prepare(`SELECT utc_day, channel, purpose, event,
        CASE WHEN length(utc_day) = 10 AND instr(utc_day, char(0)) = 0 AND date(utc_day) IS utc_day COLLATE BINARY
          AND typeof(count) = 'integer' THEN count END AS count,
        CASE WHEN typeof(invalid_reply_count) = 'integer' THEN invalid_reply_count END AS invalid
        FROM main.decision_route_daily WHERE scope_hash COLLATE BINARY = ?
          AND utc_day COLLATE BINARY BETWEEN ? AND ?`).all(scope, firstDay, lastDay)
    } catch { return null }
    // 합산 전에 하루씩 검증한다. 다른 날의 초과분이 빠진 건을 가릴 수 있다.
    const groups = Map.groupBy(rows, row => JSON.stringify([row.utc_day, row.channel, row.purpose]))
    for (const group of groups.values()) {
      const { channel, purpose } = group[0]
      const counts = decisionRouteCounts(channel, purpose, group)
      if (!counts) return null
      channels[channel] ??= {}
      const totals = channels[channel][purpose] ??= {}
      for (const [event, count] of Object.entries(counts)) totals[event] = (totals[event] ?? 0) + count
      if (!validRouteTotals(purpose, totals)) return null
    }
    return { firstDay, lastDay, timezone: 'UTC', stage: 'decision_route', channels }
  }

  // 훅의 진입 한 건만 센다. 도구 실행과 모델 수신 여부는 여기서 알 수 없다.
  recordPreToolEntry(scope, channel, kind) {
    if (this.readOnly || !observationScope(scope) || !preToolKind(channel, kind)) return null
    try {
      if (!hasPreToolTable(this.#index)) return null
      const add = this.#index.prepare(`INSERT INTO main.pre_tool_entry_daily
        (scope_hash, utc_day, channel, kind, count) VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(scope_hash, utc_day, channel, kind) DO UPDATE SET count = count + 1
        WHERE typeof(count) = 'integer' AND count > 0 AND count < ?`)
      const { changes } = add.run(scope, this.#iso().slice(0, 10), channel, kind, Number.MAX_SAFE_INTEGER)
      return changes === 1 ? true : null
    } catch { return null }
  }

  preToolEntrySummary(scope, days = OBSERVATION_DAYS) {
    if (this.readOnly || !observationScope(scope) || !Number.isSafeInteger(days) || days < 1) return null
    try {
      if (!hasPreToolTable(this.#index)) return null
      const now = this.#now()
      const firstDay = observationFirstDay(now, days)
      const lastDay = new Date(now).toISOString().slice(0, 10)
      // 잘못된 행을 걸러서 부분 합계를 만들지 않는다. 날짜별로 유효한 한 행씩만 허용한다.
      const rows = this.#index.prepare(`SELECT channel, kind,
        CASE WHEN COUNT(*) = COUNT(DISTINCT CASE
          WHEN length(utc_day) = 10 AND instr(utc_day, char(0)) = 0 AND date(utc_day) IS utc_day COLLATE BINARY
            AND typeof(count) = 'integer' AND count > 0 THEN utc_day END COLLATE BINARY)
          THEN SUM(count) END AS total
        FROM main.pre_tool_entry_daily
        WHERE scope_hash COLLATE BINARY = ? AND utc_day COLLATE BINARY BETWEEN ? AND ?
        GROUP BY channel COLLATE BINARY, kind COLLATE BINARY`)
      const channels = {}
      for (const { channel, kind, total } of rows.iterate(scope, firstDay, lastDay)) {
        if (!preToolKind(channel, kind) || !Number.isSafeInteger(total) || total < 1) return null
        channels[channel] ??= {}
        channels[channel][kind] = total
      }
      return { firstDay, lastDay, timezone: 'UTC', stage: 'pre_tool_entry', channels }
    } catch { return null }
  }

  pruneSessions(days = 30) {
    const now = this.#now()
    const before = new Date(now - days * 86_400_000).toISOString()
    const observationDay = observationFirstDay(now, days)
    try {
      if (!this.readOnly && hasPreToolTable(this.#index)) {
        this.#index.prepare('DELETE FROM main.pre_tool_entry_daily WHERE utc_day < ?').run(observationDay)
      }
    } catch { /* 진입 횟수 정리에 실패해도 다른 세션 기록은 제때 정리한다. */ }
    transaction(this.#index, () => {
      this.#index.prepare('DELETE FROM session_deliveries WHERE at < ?').run(before)
      // 전달 이력을 일찍 정리해도 진행 중인 요청과 그 뒤에 돌아갈 기준은 보존한다.
      const ruleCutoff = new Date(now - SESSION_RULE_TTL).toISOString()
      this.#index.prepare('DELETE FROM session_worker_rules WHERE at <= ?').run(ruleCutoff)
      this.#index.prepare('DELETE FROM session_action_rules WHERE at <= ?').run(ruleCutoff)
      this.#index.prepare('DELETE FROM session_resource_rules WHERE at <= ?').run(ruleCutoff)
      this.#index.prepare('DELETE FROM session_credit_holds WHERE at <= ?').run(ruleCutoff)
      this.#index.prepare('DELETE FROM session_codex_tiers WHERE at <= ?').run(ruleCutoff)
      this.#index.prepare('DELETE FROM session_condition_fences WHERE at <= ?').run(ruleCutoff)
      // 시계가 뒤로 간 뒤 마지막 지시가 먼저 만료돼도 이전 지시가 되살아나지 않는다.
      this.#index.prepare(`DELETE FROM session_deadline_rules WHERE serial IN (
        SELECT serial FROM (
          SELECT serial, at, first_value(at) OVER (PARTITION BY context_key ORDER BY serial DESC) AS latest
          FROM session_deadline_rules
        ) WHERE at <= ? OR latest <= ?
      )`).run(ruleCutoff, ruleCutoff)
      this.#index.prepare('DELETE FROM session_rule_changes WHERE at <= ?').run(ruleCutoff)
      const promptCutoff = new Date(now - FEEDBACK_CUE_TTL).toISOString()
      this.#index.prepare('DELETE FROM session_feedback_cues WHERE at < ?').run(promptCutoff)
      this.#index.prepare('DELETE FROM session_prompt_heads WHERE at < ?').run(promptCutoff)
      this.#index.prepare('DELETE FROM session_prompt_traces WHERE at <= ?').run(promptTraceCutoff(now, days))
      this.#index.prepare('DELETE FROM session_state WHERE updated_at < ? AND NOT EXISTS (SELECT 1 FROM session_deliveries d WHERE d.session_id = session_state.session_id AND d.agent_key = session_state.agent_key)').run(before)
      this.#index.prepare('DELETE FROM session_handoffs WHERE at < ?').run(before)
      const firstDay = new Date(now - (Math.min(days, 30) - 1) * 86_400_000).toISOString().slice(0, 10)
      this.#index.prepare('DELETE FROM hook_context_daily WHERE utc_day < ?').run(firstDay)
      this.#index.prepare('DELETE FROM local_decision_daily WHERE utc_day < ?').run(firstDay)
      this.#index.prepare('DELETE FROM decision_route_daily WHERE utc_day < ?').run(observationDay)
      this.ledger.prune()
      this.feedback.prune()
    })
  }

  /** 점검용: 두 파일의 무결성과 쪽 수. */
  health() {
    const check = db => db.prepare('PRAGMA quick_check').get().quick_check
    const pages = this.listPages()
    return {
      agentId: this.agentId, schemaVersion: MAIN_SCHEMA_VERSION, main: check(this.#main), index: check(this.#index), pages: pages.length,
      pending: pages.filter(page => page.correctionState === 'pending').length, forgottenSeeds: this.#index.prepare('SELECT count(*) AS n FROM dev_wiki_forgotten').get().n,
    }
  }
}

function toMeta(row, fileGlobs) {
  return {
    id: row.id, kind: row.kind, area: row.area, readWhen: row.read_when, aliases: parse(row.aliases_json, []), pairedTests: parse(row.paired_tests_json, []),
    sources: parse(row.sources_json, []), provenance: parse(row.provenance_json, {}), authoredBy: row.authored_by, decidedBy: row.decided_by, saidAt: row.said_at,
    corrects: row.corrects, correctionState: row.correction_state, replacedBy: row.replaced_by, docStatus: row.doc_status, rankTier: row.rank_tier,
    pinned: row.pinned === 1, rev: row.rev, contentHash: row.content_hash, appEdited: row.app_edited === 1, fileGlobs,
  }
}

const bad = message => fail('INVALID_INPUT', message)
const line = { singleLine: true }
const required = (input, name, max, options) => cleanText(input[name], max, options) || bad(`${name}을(를) 적어 주세요`)
const refuseEvidence = (code, detail = evidenceDetail(code)) => fail(code, detail)

/** 인용을 대조하고, 근거 칸을 해시와 위치로 바꾼다. 남길 글은 실제로 저장될 글(clean)로, 인용은 사람의 말에서 자리를 찾아야 하므로 받은 그대로 견준다. */
function verified({ userMessage, previousAnswer, input, clean }) {
  if (typeof userMessage !== 'string' || (previousAnswer !== undefined && typeof previousAnswer !== 'string')) bad('userMessage와 previousAnswer는 글자여야 해요')
  if (clean.evidence.kind !== 'said') bad('userMessage는 사람이 한 말이 근거일 때(evidence.kind가 said) 함께 보내요')
  const { title, note, body, why, readWhen } = clean
  const fieldsToWrite = { title, note, body, why, readWhen }
  if (input.directive) {
    // 사건에도 남는 이름과 파일 칸으로 발언이 옮겨 가지 않게 한다.
    const { kind, quote, ...refs } = clean.evidence
    fieldsToWrite.metadata = [clean.area, clean.requestId, ...(clean.fileGlobs ?? []), ...Object.values(refs), ...Object.values(input.directive)].join('\n')
  }
  const done = verifyCorrectionEvidence({ rawMessage: userMessage, previousAnswer, quote: input.evidence.quote, fieldsToWrite })
  if (!done.ok) refuseEvidence(done.code, done.detail)
  const { quote, ...rest } = clean.evidence
  return { ...rest, verified: done.mode, quoteHash: done.quoteHash, start: done.start, words: done.words, ...(done.approvedLineHash ? { approvedLineHash: done.approvedLineHash } : {}) }
}

function checkIds({ targetId, baseRev, requestId }) {
  if (targetId !== undefined && (typeof targetId !== 'string' || !SAFE_ID.test(targetId))) bad('targetId 모양이 맞지 않아요')
  if (baseRev !== undefined && (!Number.isInteger(baseRev) || baseRev < 1)) bad('baseRev는 1 이상의 정수여야 해요')
  if (requestId !== undefined && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) bad('requestId는 영문, 숫자, 점, 붙임표, 쌍점, 밑줄로 120자까지예요')
}

function normalizeApply(input) {
  checkIds(input)
  if (!input.targetId || !input.baseRev) bad('targetId와 읽은 판 번호 baseRev가 필요해요')
  const ids = name => {
    const list = input[name] ?? []
    if (!Array.isArray(list) || list.length > 50 || list.some(id => typeof id !== 'string' || !SAFE_ID.test(id)) || new Set(list).size !== list.length) bad(`${name}는 대기 정정 id의 목록이어야 해요`)
    return list
  }
  const applies = ids('applies')
  const keep = ids('keep')
  if (!applies.length) bad('applies에 이번에 옮길 대기 정정을 적어 주세요')
  if (applies.some(id => keep.includes(id))) bad('같은 정정을 applies와 keep에 함께 적을 수 없어요')
  const title = cleanText(input.title, 160, line)
  return {
    targetId: input.targetId, baseRev: input.baseRev, applies, keep, ...(title ? { title } : {}), note: required(input, 'note', 2000), body: required(input, 'body', 16_000), why: required(input, 'why', 1000, line),
    ...(input.requestId ? { requestId: input.requestId } : {}),
  }
}

function normalizeCorrection(input) {
  const text = (name, max, options) => required(input, name, max, options)
  const kind = WRITABLE_KINDS.includes(input.kind) ? input.kind : bad(`kind는 ${WRITABLE_KINDS.join(', ')} 가운데 하나여야 해요`)
  const area = text('area', 40, line)
  if (!AREA.test(area)) bad('area는 글자, 숫자, 빈칸, 점, 붙임표만 쓸 수 있어요')
  const raw = input.evidence
  if (raw === null || typeof raw !== 'object' || !EVIDENCE_KINDS.includes(raw.kind)) bad(`evidence.kind는 ${EVIDENCE_KINDS.join(', ')} 가운데 하나여야 해요`)
  const evidence = { kind: raw.kind }
  for (const [name, max] of [['quote', 500], ['path', 240], ['lines', 40], ['commit', 64], ['pr', 200]]) {
    const value = cleanText(typeof raw[name] === 'number' ? String(raw[name]) : raw[name], max, line)
    if (value) evidence[name] = value
  }
  if (evidence.kind === 'said' && !evidence.quote) bad('사람이 한 말이 근거면 evidence.quote에 그 말을 옮겨 적어 주세요')
  if (['repo_doc', 'code'].includes(evidence.kind) && !evidence.path) bad('문서나 코드가 근거면 evidence.path를 적어 주세요')
  if (evidence.kind === 'merge' && !evidence.commit && !evidence.pr) bad('병합이 근거면 evidence.commit이나 evidence.pr을 적어 주세요')
  let fileGlobs
  if (input.fileGlobs !== undefined) {
    if (!Array.isArray(input.fileGlobs) || input.fileGlobs.length > 20) bad('fileGlobs는 20개까지의 목록이어야 해요')
    fileGlobs = input.fileGlobs.map(value => {
      const pattern = typeof value === 'string' ? value.normalize('NFC').trim().replace(/^\.\//, '') : ''
      if (!FILE_PATTERN.test(pattern) || pattern.startsWith('/') || /^[A-Za-z]:/.test(pattern) || pattern.split('/').includes('..')) bad('fileGlobs는 저장소 안의 상대 경로여야 해요')
      return pattern
    })
  }
  checkIds(input)
  if (input.saidAt !== undefined && (typeof input.saidAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(input.saidAt) || Number.isNaN(Date.parse(input.saidAt)))) bad('saidAt은 2026-01-02T03:04:05Z 같은 시각이어야 해요')
  const body = cleanText(input.body, 16_000)
  return {
    ...(input.targetId ? { targetId: input.targetId } : {}), ...(input.baseRev ? { baseRev: input.baseRev } : {}),
    area, kind, title: text('title', 160, line), readWhen: text('readWhen', 300, line), note: text('note', 2000), ...(body ? { body } : {}),
    ...(fileGlobs ? { fileGlobs } : {}), evidence, why: text('why', 1000, line), ...(input.saidAt ? { saidAt: new Date(input.saidAt).toISOString() } : {}), ...(input.requestId ? { requestId: input.requestId } : {}),
  }
}

function composeBody({ note, body, why, readWhen, evidence }, corrected) {
  const label = { said: '사람이 한 말', repo_doc: '저장소 문서', code: '코드', merge: '병합' }[evidence.kind]
  const where = [evidence.path && (evidence.lines ? `${evidence.path}:${evidence.lines}` : evidence.path), evidence.commit && `커밋 ${evidence.commit}`, evidence.pr && `PR ${evidence.pr}`].filter(Boolean).join(', ')
  return [
    ...(evidence.directive ? [`지시 범위: ${evidence.directive.scope} (${evidence.directive.purpose})${evidence.directive.until ? `, 기한: ${evidence.directive.until}` : ''}`] : []),
    note, ...(body ? ['', body] : []), '',
    `까닭: ${why}`, `근거: ${label}${where ? ` ${where}` : ''}${evidence.verified ? ' (원문과 대조함)' : ''}`, `읽을 때: ${readWhen}`,
    ...(corrected ? [`바로잡는 쪽: ${corrected.id} (${corrected.rev}판을 읽고 씀)`] : []),
  ].join('\n')
}
