// 쪽을 읽고 쓰는 한 곳. 글(제목, 요약, 본문, 판 번호)의 정본은 본체 위키 데이터베이스이고, 나머지 칸은 보조 파일에 있다.
// 읽을 때마다 정본과 보조를 맞춘다: 본체에서 고친 쪽은 고친 대로, 잊은 쪽은 검색 색인과 판 이력까지 지운다.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { isProxy } from 'node:util/types'
import {
  ASSIGNMENT_ROUTE_EVENTS, DECISION_ROUTE_CHANNELS, DECISION_ROUTE_EVENTS, DECISION_ROUTE_PURPOSES, PRE_TOOL_ENTRY_KINDS, PROMPT_ROUTES, PROMPT_STAGES,
  EVIDENCE_KINDS, FEEDBACK_CUES, MAIN_SCHEMA_VERSION, RULE_CHANGE_KINDS, SAFE_ID, WIKI_TO_KIND, WRITABLE_KINDS, WikiError,
  PROMPT_EDITION_BYTES, PROMPT_EDITION_LIMIT,
  assertPlainAncestors, memoryMainDatabase, moveOldIndex, openIndexDatabase, openMainDatabase, openReadOnlyDatabase, storagePaths, toAgentWikiPage, transaction,
} from './schema.mjs'
import { createEditorQueue } from './wiki-editor.mjs'
import { editionAbout, saidBreak, saidChange } from './page-editions.mjs'
import { HIDDEN_KEY, confirmOf, printOf, printsOf, readHidden } from './page-hiding.mjs'
import { lifetimeFromSpeech, lifetimeGiven, lifetimeState, wikiUntil } from './wiki-lifetime.mjs'
import { documentCorrection, documentWorkActive, summaryKey } from './wiki-editor-work.mjs'
import { editableReference, editorUpdate, protectedPage, samePageForMerge, sameSource, saidByPerson } from './wiki-upkeep.mjs'
import { aliasesIn, commitReference, withoutCovered } from './wiki-page-work.mjs'
import { directiveInstant, evidenceDetail, hasHashedQuote, normalizeDirective, omits, quoteAt, sameDirective, verifyCorrectionEvidence } from './corrections.mjs'
import { createDecisionLedger } from './decision-ledger.mjs'
import { createFeedbackTracker } from './feedback-tracker.mjs'
import { decidedByUser, hearsay, sayOnce } from './formatter.mjs'
import { assertNoSecrets, cleanText, clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { similarDecisions } from './selector.mjs'

const fail = (code, message, details) => { throw new WikiError(code, message, details) }
const sha256 = text => createHash('sha256').update(text).digest('hex')
// 없는 번호를 공용 세션으로 만들지 않는다. 유효한 번호 자체는 바꾸지 않는다.
export const validHookSession = id => typeof id === 'string' && id.length <= 200
  && !/\p{Cc}/u.test(id) && /[^\s\p{Default_Ignorable_Code_Point}]/u.test(id)
const parse = (json, fallback) => { try { return JSON.parse(json) ?? fallback } catch { return fallback } }
const lists = (...values) => values.every(Array.isArray)
/** 이 대화가 다루던 주제로 적어 둔 것의 모양이 온전한지. */
const soundTopic = ({ history, selected, pending, topics }) => lists(history, selected, pending ?? [], topics ?? []) &&
  history.every(Array.isArray) && (topics ?? []).every(entry => lists(entry?.pages, entry?.pending, entry?.active))
const SEED_BY = /^dev-wiki seed (\d+)$/
const AGENT_BY = 'dev-wiki agent'
/** 사람이 확인한 정정을 반영한 쪽. 글은 AI가 옮겼지만 정한 것은 사람이다. */
const APPLIED_BY = 'dev-wiki applied'
const EVENT_PREFIX = 'dev-wiki:'
const SETTINGS = ['decision-routing', 'editor-program', 'team-share']
/** 한 번만 켜 보라고 알릴 것과, 켜 본 컴퓨터라면 줄이 남아 있는 표. */
const OFFERED = { editor: 'editor_calls', decision: 'decision_ledger' }
const TOLD = 'line:directive:'
const SHARED_KEY = 'dev-wiki:team-shared'
const SESSION_RULE_TTL = 30 * 86_400_000
const FEEDBACK_CUE_TTL = 10 * 60_000
const SOON_SECONDS = 30 * 60 // 말한 차례에 적은 것으로 본다. 그 뒤는 놓쳤다가 나중에 옮긴 것이다.
const TEST_ACTIVITY_SCOPE = "session_id = ? AND agent_key IN ('#test-edit', '#test-shell', '#test-requested') AND epoch = 1 AND channel = 'test-activity'"
const RULE_CHANGE_LIMIT = 32
const WORKER_CHANGE = { min: 'workerMin', max: 'workerMax', range: 'workerRange', withdrawn: 'workerWithdrawn', clarify: 'workerClarify' }
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/
const AREA = /^[\p{L}\p{N}][\p{L}\p{N} ._/-]{0,39}$/u
const FILE_PATTERN = /^[^\u0000-\u001f\\]{1,240}$/
const READ_WHEN_LINE = /^읽을 때: (.+)$/m
const PAGE_TABLES = [['dev_wiki_pages', 'id'], ['dev_wiki_revisions', 'page_id'], ['dev_wiki_file_rules', 'page_id'], ['dev_wiki_sources', 'page_id'], ['dev_wiki_fts', 'id'], ['editor_page_work', 'page_id']]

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
const promptChannels = ['common', 'antigravity', 'claude']
const promptConsentKeys = (key, channel = 'common') => {
  const prefix = (channel === 'common' ? 'codex' : channel) + '-prompt'
  return [prefix + '-since:' + key, prefix + ':' + key]
}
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

const EDITION_COLUMNS = `, CASE WHEN typeof(e.editions_json) = 'text'
    AND length(CAST(e.editions_json AS BLOB)) BETWEEN 1 AND ${PROMPT_EDITION_BYTES} AND instr(e.editions_json, char(0)) = 0
    THEN e.editions_json END AS editions_json,
  CASE WHEN typeof(e.binding_hash) = 'text' AND length(CAST(e.binding_hash AS BLOB)) = 64 AND instr(e.binding_hash, char(0)) = 0
    THEN e.binding_hash END AS binding_hash`

// 배열과 각 항목에서 직접 받은 자료만 복사한다. 호출자의 반복자나 직렬화 함수를 실행하지 않는다.
function traceEditions(input, included) {
  if (included < 1 || included > PROMPT_EDITION_LIMIT || isProxy(input) || !Array.isArray(input)
    || Object.getPrototypeOf(input) !== Array.prototype || input.length !== included
    || Reflect.ownKeys(input).length !== included + 1) return null
  const seen = new Set(), editions = []
  for (let i = 0; i < included; i++) {
    const item = Object.getOwnPropertyDescriptor(input, i)
    if (!item || !Object.hasOwn(item, 'value') || isProxy(item.value)) return null
    const { pageHash, rev, editionHash, stale } = conditionFields(item.value, ['pageHash', 'rev', 'editionHash', 'stale'])
    if (!observationScope(pageHash) || seen.has(pageHash) || !observationScope(editionHash)
      || !Number.isSafeInteger(rev) || rev < 1 || typeof stale !== 'boolean') return null
    seen.add(pageHash)
    editions.push({ pageHash, rev, editionHash, stale })
  }
  return editions
}

// key에는 작업 폴더와 대화가 들어간다. 같은 문구를 다시 물어도 다른 준비 행의 판 목록을 쓰지 않는다.
function editionBinding(key, scope, row, json) {
  return sha256(JSON.stringify(['prompt-editions-v1', key, scope, row.serial, row.at, row.preparedAt,
    row.turnHash, row.promptHash, row.textHash, row.route, row.pick_s1, row.pick_s2, row.classify_turn,
    row.selected, row.included, json]))
}

function readEditions(key, scope, row, json, binding) {
  if (!row.turnHash || !row.textHash || !json || !observationScope(binding) || editionBinding(key, scope, row, json) !== binding) return
  try {
    const editions = traceEditions(JSON.parse(json), row.included)
    if (editions && JSON.stringify(editions) === json) return editions
  } catch { /* 손상된 목록은 이 준비 행에서만 뺀다. */ }
}

function hasTraceChild(db, table) {
  try {
    if (db.prepare(`PRAGMA main.table_list('${table}')`).get()?.type !== 'table') return false
    const primary = db.prepare(`PRAGMA main.table_info('${table}')`).all()
      .filter(column => column.pk).sort((a, b) => a.pk - b.pk)
    return primary.map(column => column.name).join(',') === 'context_key,serial,scope_hash'
      && primary.map(column => column.type).join(',') === 'TEXT,INTEGER,TEXT'
  } catch { return false }
}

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
const editorLifetime = (row, entry) => {
  const value = parse(entry?.data_json, null)
  return value?.baseRev === row.revision ? value : null
}
const pageUntil = (row, page, local) => {
  const declared = local ? local.until : page.provenance.until ?? (row.expires_at ? { kind: 'date', at: row.expires_at } : null)
  return declared ? wikiUntil(declared) ?? { kind: 'uncertain' } : null
}
const refsOf = meta => [...(meta?.sources ?? []).map(source => source.path), ...(meta?.provenance?.path ? [meta.provenance.path] : []),
  ...(meta?.provenance?.files ?? []).map(file => file.path)].map(path => `repo:${path}`)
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
const indexOpenErrors = new WeakSet()
/** schema.mjs의 openWal이 열 때 전체를 점검하는 크기와 같은 값. */
const CHECK_BYTES = 2 * 1024 * 1024

const sizeOf = file => fs.lstatSync(file, { throwIfNoEntry: false })?.size ?? 0
// -shm 없이 -wal에만 내용이 있으면 읽기 전용으로 여는 것만으로도 -shm이 새로 생긴다.
const walStranded = file => sizeOf(`${file}-wal`) > 0 && !sizeOf(`${file}-shm`)

/** 폴더나 파일이 링크가 아니고 본인만 읽을 수 있는지 열기 전에 본다. 없거나 막 지워지는 중이면 null이다. */
function ownEntry(file, unsafe, directory = false) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!info || info.nlink === 0) return null
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) unsafe()
  if (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) unsafe()
  return info
}

// 빠진 칸 가운데 쓰기용 열기가 채울 수 없는 것이 있는지 본다. 견줄 모양은 새로 만든 빈 색인에서 얻는다.
// 키, UNIQUE, 색인에 든 칸은 빈 표에도 제약까지 되살려 더할 수 없으므로 하나라도 없으면 손상이다.
// 옛 모양의 전달 기록은 쓰기용 열기가 표를 새로 만들어 옮기므로 보지 않는다.
function lacksRequiredColumn(db) {
  const columns = (source, table) => source.prepare('SELECT name, pk, "notnull" AS required, dflt_value AS fallback FROM pragma_table_info(?)').all(table)
  const model = openIndexDatabase(':memory:')
  const indexed = model.prepare('SELECT 1 FROM pragma_index_list(?) AS list, pragma_index_info(list.name) AS part WHERE part.name = ?')
  try {
    return model.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB 'dev_wiki_fts*' AND name != 'session_deliveries'").all().some(({ name }) => {
      const have = new Set(columns(db, name).map(column => column.name))
      const missing = have.size ? columns(model, name).filter(column => !have.has(column.name)) : []
      // 동의 표는 처음부터 두 칸이었으므로 비어 있어도 하나라도 없으면 예전 판이 아니라 손상이다.
      return missing.some(column => column.pk || name === 'dev_wiki_meta' || indexed.get(name, column.name)
        || (column.required && column.fallback === null && db.prepare(`SELECT 1 FROM ${name} LIMIT 1`).get()))
    })
  } finally { model.close() }
}

// 쓰기용 열기는 깨진 색인을 지우고 새로 만들거나 빠진 칸을 채운다. 그럴 색인인지 같은 기준으로 미리 살핀다.
// 위치와 권한이 안전하지 않으면 읽지 않고 거절한다. 살피는 일로 옆 파일을 만들지도 않는다.
function indexDamaged({ rootDir, indexPath, oldIndexPath }) {
  const unsafe = () => fail('UNSAFE_PATH', '위키 폴더와 파일은 심볼릭 링크가 아닌, 본인만 읽을 수 있는 실제 폴더와 파일이어야 해요')
  assertPlainAncestors(rootDir)
  if (!ownEntry(rootDir, unsafe, true)) return false
  const file = fs.lstatSync(indexPath, { throwIfNoEntry: false }) ? indexPath : oldIndexPath
  // 옛 이름의 색인이 안전하지 않으면 쓰기용 열기도 그 파일을 읽지 않고 새로 만든다.
  try { if (!ownEntry(file, unsafe)) return false } catch (error) { if (file === indexPath) throw error; return false }
  for (const suffix of ['-wal', '-shm', '-journal']) ownEntry(file + suffix, unsafe)
  // 다른 프로세스가 막 닫는 중이면 -shm이 먼저 지워져 잠깐 이런 모양이 된다. 그대로 남아 있을 때만 열지 않는다.
  for (let tries = 0; walStranded(file) || sizeOf(`${file}-journal`) > 0; tries += 1) {
    if (tries === 5) return true
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  }
  const stamp = () => {
    const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
    return info?.size ? [info.ino, info.size, info.mtimeNs].join(' ') : null
  }
  const before = stamp()
  if (!before) return false
  let db, damaged = false
  try {
    db = openReadOnlyDatabase(file)
    // 큰 색인은 여는 쪽처럼 전체를 점검하지 않는다. 그래도 동의 표와 그 자동 색인은 모두 읽어 본다.
    const whole = sizeOf(file) + sizeOf(`${file}-wal`) <= CHECK_BYTES
    const consents = db.prepare("PRAGMA main.table_list('dev_wiki_meta')").get()?.type === 'table'
    damaged = ((whole || consents) && db.prepare(`PRAGMA quick_check(${whole ? 1 : 'dev_wiki_meta'})`).get().quick_check !== 'ok')
      || lacksRequiredColumn(db)
    if (!damaged) db.prepare('SELECT count(*) FROM dev_wiki_pages').get()
  } catch (error) {
    damaged = [11, 26].includes(error?.errcode & 0xff)
  } finally { db?.close() }
  // 살피는 사이 다른 프로세스가 고쳐 썼으면 섞여 읽은 것일 수 있다. 그때는 전처럼 연다.
  return damaged && stamp() === before
}

/** 조회 명령용. 색인을 열 수 없으면 고치거나 갈아 끼우지 않고 null을 준다. 그 밖에는 openDevWikiStore와 같다. */
export function openIntactStore({ env = process.env } = {}) {
  if (indexDamaged(storagePaths(env))) return null
  try { return new DevWikiStore({ env }) } catch (error) {
    if (indexOpenErrors.has(error) && !(error instanceof WikiError)) return null
    throw error
  }
}

// 쓰기용 열기 함수는 폴더와 파일을 만들거나 손상된 색인을 교체할 수 있다.
// 여기서는 같은 소유권과 권한을 확인하되 이미 있는 로컬 색인만 읽는다.
function openExistingReadOnlyIndex({ rootDir, indexPath }, requiredTable) {
  const unsafe = () => fail('UNSAFE_PATH', '보조 색인의 위치와 접근 권한을 확인할 수 없어요')
  const unavailable = () => fail('WIKI_OPEN_FAILED', '기존 보조 색인을 읽기 전용으로 열 수 없어요')
  const check = (file, directory) => ownEntry(file, unsafe, directory)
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
        !db.prepare('PRAGMA main.table_list').all().some(row => row.name === requiredTable && row.type === 'table')) unavailable()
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
    readPromptConsent: store.readPromptConsent.bind(store),
    codexPromptSince: store.codexPromptSince.bind(store),
    antigravityPromptSince: store.antigravityPromptSince.bind(store),
    claudePromptSince: store.claudePromptSince.bind(store),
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
      this.#index = openExistingReadOnlyIndex(this.#paths, 'dev_wiki_meta')
      return
    }
    if (readOnly) {
      this.#index = openIndexDatabase(':memory:')
      this.#main = this.#readOnlyCopy()
    } else {
      this.#main = openMainDatabase(this.#paths.mainPath)
      moveOldIndex(this.#paths.oldIndexPath, this.#paths.indexPath)
      try { this.#index = openIndexDatabase(this.#paths.indexPath) } catch (error) {
        this.#main.close()
        indexOpenErrors.add(error)
        throw error
      }
    }
    try { this.#keepSettings() } catch { /* 앱이 정본을 쓰는 중이면 다음에 열 때 맞춘다. */ }
    this.ledger = createDecisionLedger(this.#index, now)
    this.feedback = createFeedbackTracker(this.#index, now)
    this.editorQueue = createEditorQueue(this.#index, now, readOnly)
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
      copy(this.#paths.mainPath, [['agent_wiki_pages', 'WHERE agent_id = ?', this.agentId], ['agent_wiki_events', 'WHERE agent_id = ? AND idempotency_key LIKE ?', this.agentId, `${EVENT_PREFIX}%`], ['agent_wiki_meta', 'WHERE key LIKE ?', 'dev-wiki:%']], memory)
    } catch (error) {
      memory.close()
      if (/malformed|not a database|no such table/i.test(error.message)) fail('WIKI_CORRUPT', '위키 데이터베이스를 읽을 수 없어요. 고치거나 지우지 않았어요')
      throw error
    }
    const { indexPath, oldIndexPath } = this.#paths
    const index = fs.existsSync(indexPath) ? indexPath : oldIndexPath
    const spoken = JSON.stringify(this.#spokenEditions(memory).map(event => event.pageId))
    try { if (!walStranded(index)) copy(index, [['dev_wiki_forgotten', ''], ['decision_ledger', ''], ['turn_feedback', ''], ['dev_wiki_meta', 'WHERE key IN (?, ?, ?, ?, ?, ?, ?)', ...SETTINGS, 'settings-kept', 'rebuilt-at', 'stuck:claude', 'stuck:t3'], ['editor_page_work', ''], ['editor_calls', ''], ['editor_upkeep', ''], ['editor_tries', ''], ['editor_commits', ''],
      ['dev_wiki_revisions', 'WHERE page_id IN (SELECT value FROM json_each(?))', spoken]], this.#index) } catch { /* 보조 파일은 없어도 된다 */ }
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
    // 정본이 먼저 확정된 판은 보조 쓰기가 중간에 끊겨도 바로 그 판의 사건으로 복원한다.
    const written = have?.rev !== row.revision && this.#metaFromEvent(row, { exactRevision: true })
    if (have?.contentHash === hash && !written) {
      this.#index.prepare('UPDATE dev_wiki_pages SET rev = ?, replaced_by = ? WHERE id = ?').run(row.revision, row.superseded_by || null, id)
      return
    }
    const provenance = parse(row.provenance_json, {})
    const meta = (written && { ...have, ...written }) || have || this.#metaFromEvent(row) || this.#metaFromPredecessor(row, visited) || {
      kind: WIKI_TO_KIND[row.kind] ?? 'ref', rankTier: row.kind === 'decision' ? 3 : 4, authoredBy: SEED_BY.test(provenance.by ?? '') ? 'repo_doc' : 'ai', readWhen: row.summary ?? row.title,
    }
    if (!SEED_BY.test(provenance.by ?? '') && provenance.by !== AGENT_BY) {
      meta.appEdited = true
      meta.authoredBy = row.corrected_by === 'user' || provenance.kind === 'utterance' ? 'user' : 'ai'
    }
    this.#putMeta({ ...meta, id }, row)
  }

  #metaFromEvent(row, { exactRevision = false } = {}) {
    const event = this.#main.prepare(`SELECT payload_json FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ?
      AND json_extract(payload_json, '$.pageId') = ? AND (? = 0 OR json_extract(payload_json, '$.rev') = ?)
      ORDER BY json_extract(payload_json, '$.rev') DESC LIMIT 1`).get(this.agentId, `${EVENT_PREFIX}%`, row.id, exactRevision ? 1 : 0, row.revision)
    const payload = event && parse(event.payload_json, null)
    if (!payload) return null
    return {
      kind: payload.devKind, area: payload.area, fileGlobs: payload.fileGlobs, corrects: payload.corrects, correctionState: payload.corrects ? 'pending' : null,
      authoredBy: payload.authoredBy ?? (payload.status === 'applied' ? 'user' : 'ai'), decidedBy: payload.decidedBy, saidAt: payload.saidAt && row.time_at > payload.saidAt ? row.time_at : payload.saidAt, provenance: payload.evidence,
      rankTier: commitReference({ provenance: payload.evidence }) ? 4 : 3, ...(aliasesIn(row.body).length && { aliases: aliasesIn(row.body) }),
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
    this.#index.prepare('INSERT OR IGNORE INTO dev_wiki_revisions (page_id, rev, title, body, written_by, at, about_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(meta.id, row.revision, row.title, row.body, meta.authoredBy ?? 'ai', row.updated_at, JSON.stringify(editionAbout(meta, row.correction_reason)))
    for (const { kind, data_json } of this.#index.prepare("SELECT kind, data_json FROM editor_page_work WHERE page_id = ? AND kind IN ('document', 'commit', 'moved', 'notice')").all(meta.id)) {
      const work = parse(data_json, null)
      if ((!['document', 'moved'].includes(kind) || meta.authoredBy === 'repo_doc') && work && !documentWorkActive({ sources: [], ...meta, summary: row.summary ?? '', body: row.body }, { ...work, kind })) {
        this.#index.prepare('DELETE FROM editor_page_work WHERE page_id = ? AND kind = ?').run(meta.id, kind)
      }
    }
  }

  // ---- 읽기 ----

  /** 평소에는 현재 쪽만. 명시한 과거 시각으로는 지시만 살피며, 읽기 권한은 언제나 지금 것으로 확인한다. */
  listPages({ directiveAsOf, forUpkeep = false } = {}) {
    this.#sync()
    const revoked = this.#revoked()
    const now = this.#now()
    const asOf = directiveAsOf === undefined ? null : Date.parse(directiveInstant(directiveAsOf))
    if (asOf !== null && asOf > now) bad('아직 오지 않은 시각의 지시는 조회할 수 없어요')
    const rules = Map.groupBy(this.#index.prepare('SELECT page_id, pattern FROM dev_wiki_file_rules ORDER BY position, pattern').all(), rule => rule.page_id)
    const metas = new Map(this.#index.prepare('SELECT * FROM dev_wiki_pages').all().map(row => [row.id, toMeta(row, (rules.get(row.id) ?? []).map(rule => rule.pattern))]))
    const states = Map.groupBy(this.sourceStates(), row => row.page_id)
    const work = Map.groupBy(this.#index.prepare('SELECT * FROM editor_page_work').all(), row => row.page_id)
    const pages = []
    const over = new Set() // 기한으로 끝난 쪽
    const conditions = new Map()
    let carried
    for (const row of this.#main.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? ORDER BY id').all(this.agentId)) {
      const meta = metas.get(row.id)
      if (!meta || (meta.correctionState && meta.correctionState !== 'pending')) continue
      const directive = meta.provenance.directive
      if (directive && !carried) {
        carried = new Set(this.#main.prepare(`SELECT item.value AS id FROM agent_wiki_events event,
          json_each(event.payload_json, '$.carries') item
          JOIN agent_wiki_pages target ON target.agent_id = event.agent_id
            AND target.id = json_extract(event.payload_json, '$.pageId')
          WHERE event.agent_id = ? AND event.idempotency_key LIKE ? AND target.state = 'active'`)
          .all(this.agentId, `${EVENT_PREFIX}%`).map(item => item.id))
      }
      if (directive && (!verifiedDirective(row, meta) || directive.action === 'withdraw' || Date.parse(meta.saidAt) > (asOf ?? now))) continue
      if (asOf === null) {
        if (!isLive(row, forUpkeep && !directive ? -Infinity : now)) {
          if (row.expires_at && Date.parse(row.expires_at) <= now) over.add(row.id)
          continue
        }
      } else {
        if (!directive) continue
        // [발언 시각, 교체·철회 시각 또는 기한). 만료된 후속 지시가 앞 지시를 되살리지 않는다.
        if (row.expires_at && Date.parse(row.expires_at) <= asOf) continue
        if (!isLive(row, asOf) && !(row.status === 'superseded' && Date.parse(row.superseded_at) > asOf)) continue
      }
      if (revoked(this.#sourceRefs(row, meta, metas.get(meta.corrects)))) continue
      const seen = states.get(row.id) ?? []
      const page = {
        ...meta, ...(directive && carried.has(meta.id) ? { correctionState: null, reflected: true } : {}),
        title: row.title, summary: row.summary ?? '', body: row.body, rev: row.revision, updatedAt: row.updated_at,
        links: parse(row.links_json, []).map(link => link.to).filter(to => to !== meta.corrects),
        sources: meta.sources.map(source => {
          const state = seen.find(item => item.path === source.path)
          return state ? { ...source, lines: parse(state.lines_json, []), missing: state.missing === 1, stale: state.stale === 1 } : source
        }),
        stale: seen.some(item => item.stale === 1 || item.missing === 1),
      }
      const jobs = work.get(row.id) ?? []
      const local = editorLifetime(row, jobs.find(item => item.kind === 'lifetime'))
      if (local?.retired) page.lifetimeRetired = true
      if (local?.endedAt) page.lifetimeReviewedAt = local.endedAt
      const hints = parse(jobs.find(item => item.kind === 'routing')?.data_json, null)
      if (hints?.baseRev === page.rev) {
        page.aliases = [...new Set([...page.aliases, ...hints.aliases])]
        page.readWhen = [page.readWhen, ...hints.readWhen].filter(Boolean).join(' · ')
      }
      const until = !directive && pageUntil(row, page, local)
      if (until) {
        page.until = until
        page.lifetimeState = lifetimeState(until, this.repoRoot, now, conditions)
      }
      if (!forUpkeep && (local?.retired || until && page.lifetimeState !== 'current')) { over.add(row.id); continue }
      const shelf = jobs.find(item => item.kind === 'shelf')
      if (!forUpkeep && !protectedPage(page) && !page.appEdited) {
        if (shelf && documentWorkActive(page, parse(shelf.data_json, {}))) continue
        for (const item of jobs) {
          const saved = ['document', 'commit'].includes(item.kind) && parse(item.data_json, null)
          const correction = saved && documentWorkActive(page, saved) && documentCorrection(page, saved)
          if (correction && !revoked(refsOf(correction))) pages.push(correction)
        }
      }
      const moves = parse(jobs.find(item => item.kind === 'moved')?.data_json, null)?.places
        .filter(({ from }) => page.sources.some(source => sameSource(source, from) && source.sha256 === from.sha256)) ?? []
      if (moves.length && forUpkeep) page.sourceMoves = moves
      else if (moves.length) {
        page.sources = page.sources.flatMap(source => this.#movedPlaces(source, moves, revoked))
        page.stale = page.sources.some(source => source.stale || source.missing)
      }
      pages.push(page)
    }
    // 대기 정정은 본문보다 새 결정으로 읽힌다. 그 뒤에 한 말로 본문이 이미 고쳐졌으면 그때를 함께 보인다.
    const owners = new Map(pages.map(page => [page.id, page]))
    for (const page of pages) {
      const owner = page.correctionState === 'pending' && !page.provenance.directive && owners.get(page.corrects)
      if (owner && owner.decidedBy === 'user' && owner.saidAt > page.saidAt) page.laterSaidAt = owner.saidAt
    }
    // 정정은 원래 쪽이 보일 때만 함께 보인다. 원래 쪽이 끝난 것이 아니라 씨앗에서 빠졌으면, 사람의 말로 단 정정은 홀로 선 결정으로 남는다.
    const kept = page => {
      if (!page.corrects || page.provenance.directive || owners.has(page.corrects)) return [page]
      return decidedByUser(page) && !over.has(page.corrects) ? [{ ...page, corrects: null, correctionState: null }] : []
    }
    return (forUpkeep ? pages : withoutCovered(pages.flatMap(kept))).sort((a, b) => a.rankTier - b.rankTier || (a.id < b.id ? -1 : 1))
  }

  /** 이 작업 폴더에 없는 원문을 정리 담당이 찾아 둔 새 자리로 보인다. 새 자리의 문서도 없는 폴더에서는 원래 자리 그대로다. */
  #movedPlaces(source, moves, revoked) {
    const move = source.missing && moves.find(({ from }) => sameSource(from, source))
    if (!move || revoked(refsOf({ sources: move.to })) || this.repoRoot && !move.to.every(place => fs.existsSync(`${this.repoRoot}/${place.path}`))) return [source]
    return move.to.map(place => ({ ...place, missing: false, stale: !move.same, movedFrom: source.path, ...(move.lost.length && { lost: move.lost }) }))
  }

  getPage(id) { return this.listPages().find(page => page.id === id) ?? null }
  getTimedOwnerPage(id) {
    return this.listPages({ forUpkeep: true }).find(page => page.id === id && page.until && !page.corrects && decidedByUser(page)) ?? null
  }
  pendingFor(id) { return this.listPages().filter(page => page.corrects === id && page.correctionState === 'pending' && !editorUpdate(page)) }

  /**
   * 이전 구간에서 받은 지시의 후속 쪽도 재개 후보에 넣는다. 전달 기록 자체는 바꾸지 않는다.
   * 부른 쪽이 준 차례를 지킨다. 자리가 모자라면 앞의 쪽부터 전문이 실리므로, 결정 모델이 가장 맞다고 한 쪽이 밀리지 않는다.
   */
  resumedPages(pages, before) {
    const byId = new Map(pages.map(page => [page.id, page]))
    const found = new Set()
    let revoked
    for (const id of before) {
      let page = byId.get(id)
      if (!page && /^(fix|note)\//.test(id)) {
        const change = this.#latestDirective(id, revoked ??= this.#revoked())
        if (change?.kind === 'replace') page = byId.get(change.id)
      }
      if (page) found.add(page)
    }
    return [...found]
  }

  /**
   * 선별이나 브리지 응답을 기다리는 사이 철회, 교체, 기한 만료, 권한 회수가 있을 수 있다. 거둬진 쪽은 빼고, 판이 바뀐 쪽은 지금 판으로 바꾼다.
   * 지시와 기한이 있는 쪽은 바뀌었으면 뺀다. 지시가 바뀐 것은 따로 알린다.
   */
  currentSelection(items, pageOf = page => page) {
    const pages = items.map(pageOf).filter(Boolean), moved = this.#moved(pages)
    const strict = page => page.until || editorUpdate(page) || page.provenance?.directive
    if (!moved.size && !pages.some(strict)) return items
    const byId = new Map(this.listPages().map(page => [page.id, page]))
    const live = this.readOnly && pages.some(page => page.provenance?.directive) ? this.#liveReadOnlyDirectives(pages) : null
    const current = items.flatMap(item => {
      const page = pageOf(item)
      if (!page) return [item]
      if (strict(page)) return (live && page.provenance?.directive ? live.get(page.id) : byId.get(page.id)?.rev) === page.rev ? [item] : []
      if (!moved.has(page.id)) return [item]
      const now = this.readOnly ? null : byId.get(page.id) ?? byId.get(this.#row(page.id).superseded_by)
      if (!now) return []
      return [item === page ? now : Object.assign(item, { key: item.key.replace(page.id, now.id), page: now, rev: now.rev })]
    })
    // 새로 이어진 쪽이 이미 함께 골라져 있으면 하나만 남긴다.
    return moved.size ? [...new Map(current.map(item => [item === pageOf(item) ? item.id : item.key, item])).values()] : current
  }

  /** 고른 뒤 정본에서 판이 바뀌었거나 거둬진 쪽의 id. 읽기 전용은 열 때의 사본을 쓰므로 정본을 잠깐 열어 거둬진 것만 본다. */
  #moved(pages) {
    const moved = new Set()
    if (!pages.length || (this.readOnly && !fs.existsSync(this.#paths.mainPath))) return moved
    const db = this.readOnly ? openReadOnlyDatabase(this.#paths.mainPath) : this.#main
    try {
      const get = db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND id = ?')
      for (const page of pages) {
        const row = get.get(this.agentId, page.id)
        if (row && (!isLive(row, this.#now()) || (!this.readOnly && row.revision !== page.rev))) moved.add(page.id)
      }
      return moved
    } finally { if (this.readOnly) db.close() }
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
    return this.#index.prepare('SELECT rev, title, body, written_by AS writtenBy, at, about_json AS about FROM dev_wiki_revisions WHERE page_id = ? ORDER BY rev').all(id)
      .map(row => ({ ...row, about: parse(row.about, {}) }))
  }

  /** 사람의 말로 단 정정을 옮긴 기록. 옮긴 판이 작은 것부터다. */
  #spokenEditions(db = this.#main) {
    return db.prepare(`SELECT payload_json, occurred_at AS at FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ?
      AND json_extract(payload_json, '$.status') = 'applied' ORDER BY json_extract(payload_json, '$.rev')`).all(this.agentId, `${EVENT_PREFIX}%`)
      .map(row => ({ ...parse(row.payload_json, {}), at: row.at })).filter(({ decidedBy, evidence, saidAt }) => saidAt && decidedByUser({ decidedBy, provenance: evidence }))
  }

  /** 사람의 말을 옮긴 쪽마다, 그 말로 바뀐 줄과 누가 언제 정했는지. */
  #saidPages() {
    return new Map([...Map.groupBy(this.#spokenEditions(), event => event.pageId)].flatMap(([id, events]) => {
      const change = saidChange(this.revisions(id), events)
      const { rev, decidedBy, saidAt, evidence } = events.at(-1)
      return change ? [[id, { change, rev, mark: { decidedBy, saidAt, provenance: evidence } }]] : []
    }))
  }

  /** 저장소의 새 글에서 사람이 정한 줄이 빠졌거나, 사람이 뺀 줄이 되돌아온 쪽. */
  saidBreaks(pages) {
    const said = this.#saidPages()
    return pages.flatMap(page => {
      const spoken = page.authoredBy === 'repo_doc' && !page.corrects && said.get(page.id)
      const broken = spoken && saidBreak(spoken.change, page)
      return broken ? [{ page, spokenRev: spoken.rev, saidAt: spoken.mark.saidAt, ...broken }] : []
    })
  }

  /** 쪽 하나의 남아 있는 판 모두. 치웠거나 다른 쪽으로 바뀐 쪽도 준다. 지시는 directiveAsOf로만 살피고, 읽기 권한은 지금 것으로 확인한다. */
  editions(id) {
    this.#sync()
    const row = this.#row(id), meta = row && this.#meta(id)
    if (!meta || meta.provenance.directive) return null
    const revoked = this.#revoked()
    if (revoked(this.#sourceRefs(row, meta, meta.corrects && this.#meta(meta.corrects)))) return null
    return { all: this.revisions(id).filter(({ about }) => !revoked(refsOf(about))), rev: row.revision, live: isLive(row, this.#now()), replacedBy: row.superseded_by || null }
  }

  /** FTS5 trigram 점수(클수록 관련). 세 글자가 안 되는 낱말은 여기서 못 찾으므로 선별기가 따로 센다. */
  searchText(terms, options) {
    const phrases = [...new Set(terms)].filter(term => [...term].length >= 3).slice(0, 160).map(term => `"${term.replaceAll('"', '""')}"`)
    if (!phrases.length) return new Map()
    // 한도를 채우기 전에 지난 지시와 읽을 수 없는 쪽을 제외한다.
    const ids = this.listPages(options).map(page => page.id)
    return new Map(this.#index.prepare('SELECT id, -bm25(dev_wiki_fts, 0, 6, 5, 4, 1) AS score FROM dev_wiki_fts WHERE dev_wiki_fts MATCH ? AND id IN (SELECT value FROM json_each(?)) ORDER BY score DESC LIMIT 400')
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

  #upsertMain(wiki, by, at, next, { reason = null, expiresAt = null, editedBy = 'user' } = {}) {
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
      reason && clip(reason, 400), reason && at, reason && editedBy)
    if (!Number(done.changes)) fail('CONFLICT', '그 쪽은 이미 다른 쪽으로 바뀌었어요. 새 쪽을 확인해 주세요')
    return this.#row(wiki.id)
  }

  /**
   * 씨앗 목록을 반영한다. 정본은 글이 실제로 달라졌고 씨앗 판이 더 새것일 때만 고친다.
   * 여러 worktree가 서로 다른 판의 씨앗을 들고 있어도 옛 씨앗이 새 글을 되돌리지 않는다. 사람이 앱에서 고치거나 잊은 쪽은 건드리지 않는다.
   */
  putSeedPages(pages, { catalogVersion = 1, force = false } = {}) {
    this.#sync()
    const seed = sha256(JSON.stringify([catalogVersion, pages]))
    const seen = force ? null : this.#seedSeen(seed)
    if (seen) return seen
    assertNoSecrets(pages.map(page => [page.title, page.summary, page.body, page.readWhen]))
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
    // 한 쪽씩 흔적 없이 지우면 쪽마다 30ms쯤 든다. 색인을 통째로 새로 만드는 훅은 그것만으로 10초를 넘겨 끊기고, 적던 것도 사라져 다음 훅이 되풀이한다.
    // 많을 때는 그냥 지우고, 같은 거래 끝에 한 번 합쳐 지운 글의 조각을 없앤다.
    const many = different.length > 50
    const setSecure = on => this.#index.exec(`INSERT INTO dev_wiki_fts(dev_wiki_fts, rank) VALUES ('secure-delete', ${on})`)
    if (different.length) transaction(this.#index, () => {
      if (many) setSecure(0)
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
      if (many) {
        this.#index.exec("INSERT INTO dev_wiki_fts(dev_wiki_fts) VALUES ('optimize')")
        setSecure(1)
      }
    })
    this.#rememberSeed(seed, plan)
    return plan.report
  }

  // 훅은 도구를 부를 때마다 뜬다. 씨앗과 정본이 마지막으로 견준 그대로면 수백 쪽을 다시 견주지 않는다.
  // 정본은 본체 앱도 고치므로 쪽 수, 판, 고친 때, 글과 연결의 길이, 물러난 쪽과 잊은 쪽의 수가 모두 같을 때만 그대로라고 본다.
  #seedMark() {
    const main = this.#main.prepare(`SELECT count(*) AS n, total(revision) AS revisions, max(updated_at) AS at, count(nullif(superseded_by, '')) AS replaced,
      count(nullif(state, 'active')) AS inactive, total(length(title) + length(coalesce(summary, '')) + length(body) + length(coalesce(links_json, '')) + length(coalesce(provenance_json, ''))) AS size FROM agent_wiki_pages WHERE agent_id = ?`).get(this.agentId)
    return JSON.stringify([...Object.values(main), this.#index.prepare('SELECT count(*) AS n FROM dev_wiki_forgotten').get().n])
  }

  #seedSeen(seed) {
    const seen = parse(this.#index.prepare("SELECT value FROM dev_wiki_meta WHERE key = 'seed-seen'").get()?.value, null)
    return seen?.seed === seed && seen.mark === this.#seedMark() ? seen.report : null
  }

  /** 새로 넣거나 고친 것이 없는 반영만 적어 둔다. 고친 바로 뒤에는 한 번 더 견주어 자리를 확인한다. */
  #rememberSeed(seed, { steps, report }) {
    if (this.readOnly || steps.length) return
    this.#index.prepare("INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES ('seed-seen', ?)").run(JSON.stringify({ seed, mark: this.#seedMark(), report }))
  }

  #seedPlan(pages, catalogVersion, force) {
    const forgotten = new Set(this.#index.prepare('SELECT id FROM dev_wiki_forgotten').all().map(row => row.id))
    // 지금 있는 쪽과 이번에 새로 들어갈 쪽만 연결할 수 있다.
    const ahead = new Map(pages.filter(page => !forgotten.has(page.id)).map(page => [page.id, null]))
    for (const row of this.#main.prepare('SELECT id, superseded_by FROM agent_wiki_pages WHERE agent_id = ?').all(this.agentId)) ahead.set(row.id, row.superseded_by || null)
    const next = id => ahead.get(id)
    const said = this.#saidPages()
    const metas = []
    const steps = []
    const report = { added: 0, updated: 0, kept: 0, skipped: 0, retired: 0 }
    for (const page of pages) {
      if (forgotten.has(page.id)) { report.skipped += 1; continue }
      const meta = { ...page, authoredBy: 'repo_doc', provenance: { kind: 'repo_doc', ...(page.until && { until: wikiUntil(page.until) ?? { kind: 'uncertain' } }) }, corrects: null, correctionState: null, appEdited: false }
      const wiki = toAgentWikiPage(meta)
      // 사람의 말로 바뀐 줄이 새 글에도 그대로면 누가 언제 정했는지를 잇는다. 어긋나면 잇지 않고 사람이 볼 손질에 드러낸다(saidBreaks).
      const spoken = said.get(page.id)
      if (spoken && !saidBreak(spoken.change, columnsOf(wiki))) Object.assign(meta, spoken.mark)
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
      const gone = seedVersionOf(row) < catalogVersion && !wanted.has(row.id) && this.#meta(row.id)
      // 사람이 정한 쪽은 목록에서 빠져도 그대로 둔다. 정정을 옮긴 쪽과 같다.
      if (gone && !decidedByUser(gone)) steps.push(['retired', { ...gone, docStatus: 'Retired' }, row])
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
    const pick = page => JSON.stringify([page.kind, page.area, page.readWhen, page.aliases ?? [], page.pairedTests ?? [], page.sources ?? [], page.provenance?.until ?? null, page.fileGlobs ?? [], page.docStatus ?? null, page.rankTier ?? 4, Boolean(page.pinned), page.authoredBy, page.decidedBy ?? null, page.saidAt ?? null, Boolean(page.appEdited)])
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

  /** 거두려는 쪽이 식별자 없이 말로 정한 결정이면 그 쪽의 정보. 이미 닫힌 쪽도 알려 준다. */
  #decisionIn({ action, previousId }) {
    this.#sync()
    const page = action === 'withdraw' && typeof previousId === 'string' ? this.#meta(previousId) : null
    return page && decidedByUser(page) && !page.provenance.directive ? page : null
  }

  /** 이 쪽들 가운데 사람이 거둔 결정. 식별자가 있는 지시는 지시 알림이 따로 다룬다. */
  withdrawnDecisions(ids) {
    return ids.flatMap(id => {
      const row = this.#row(id)
      const by = row?.superseded_by && this.#meta(row.superseded_by)
      return by?.provenance.directive?.action === 'withdraw' && !this.#meta(id)?.provenance.directive ? [{ id, title: row.title }] : []
    })
  }

  /** 거둘 수 있는 결정인지 본다. 그 뒤에 한 말이 있으면 그 말이 먼저다. */
  #withdrawable({ id }, saidAt) {
    const page = this.getPage(id) ?? fail('CONFLICT', '그 결정은 이미 거두었거나 바뀌었어요. wiki_search로 지금 있는 글을 확인해 주세요', { id })
    const later = page.saidAt > saidAt ? page : this.pendingFor(id)[0]
    if (later) fail('CONFLICT', '그 결정에는 뒤에 한 말이 있어요. 그 글을 읽고 판단해 주세요', { id: later.id, saidAt: later.saidAt })
    return page
  }

  /**
   * 일하다 알게 된 바로잡음이나 결정을 남긴다. 적용 기준, 비전, 저장소 문서, 사람이 쓴 쪽은 그대로 두고 대기 정정으로 붙인다.
   * heard는 그 말을 대화 기록에서 찾은 결과(saidByPerson)다. 찾았으면 말한 때를 기록에 맞추고, 볼 기록이 있는데 없으면 사람이 정한 것으로 적지 않는다.
   */
  recordCorrection({ userMessage, previousAnswer, sameAs, separate = false, until: given, ...input }, { fromT3 = false, staged = false, heard = null } = {}) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 기록할 수 없어요')
    assertNoSecrets(input)
    let clean = normalizeCorrection(input)
    // 사람의 말을 함께 받았으면 인용을 대조하고, 말 대신 해시와 위치만 남긴다.
    const unchecked = clean.evidence
    if (userMessage !== undefined) clean = { ...clean, evidence: verified({ userMessage, previousAnswer, input, clean }) }
    const record = clean.evidence.verified && (heard?.file ? 'file' : fromT3 || heard?.at ? 't3' : heard?.hook || (!heard?.handed && this.#heardByHook(userMessage)) ? 'hook' : null)
    const unconfirmed = Boolean(clean.evidence.verified && !record && heard?.missing)
    if (unconfirmed) {
      if (sameAs !== undefined || input.directive !== undefined || given !== undefined) fail('EVIDENCE_REQUIRED', '대화 기록에서 그 말을 찾지 못했어요. 사람이 한 말이면 받은 글 전체를 그대로 userMessage에 넣어 다시 보내 주세요')
      clean = { ...clean, evidence: { ...unchecked, record: 'missing' } }
    }
    if (record) clean.evidence.record = record
    if (record && heard?.at) clean.saidAt = heard.at
    if (fromT3) {
      if (!clean.evidence.verified || !clean.saidAt || (staged && (!clean.targetId || !clean.baseRev))) {
        fail('EVIDENCE_REQUIRED', 'T3에서 확인한 발언과 읽은 판이 필요해요')
      }
      clean.evidence.sourceHash = sha256(userMessage)
    }
    if (input.directive !== undefined) {
      clean.directive = normalizeDirective(input.directive, { userMessage, quote: input.evidence.quote, verified: clean.evidence.verified, saidAt: (record && heard?.at) || input.saidAt, decision: Boolean(this.#decisionIn(input.directive ?? {})) })
    }
    if (clean.evidence.verified === 'said' && !clean.directive) {
      const heard = [userMessage, clean.saidAt ?? this.#iso(), input.evidence.quote]
      const until = lifetimeFromSpeech(...heard) ?? lifetimeGiven(given, ...heard, { unread: fromT3 })
      if (until) clean.until = until
    } else if (given !== undefined) bad('until은 사람의 말을 userMessage에 함께 보낼 때만 써요. 지시의 기한은 directive.until에 적어 주세요')
    if (clean.saidAt && Date.parse(clean.saidAt) > this.#now()) fail('INVALID_INPUT', 'saidAt이 지금보다 나중이에요')
    this.#refuseHidden(clean.note, clean.body)
    // 이미 있는 뜻을 다시 들은 것이면 쪽을 늘리거나 고치지 않고, 말한 때를 새로 하고 다시 들었다는 것만 센다.
    if (sameAs !== undefined) {
      const page = clean.evidence.verified && !clean.directive && this.getPage(sameAs)
      if (!page || !decidedByUser(page) || page.provenance.directive) bad('sameAs에는 사람이 말로 정한 쪽의 id를 userMessage와 함께 넣어 주세요')
      const unheard = clean.until?.by === 'ai'
      if (clean.until && !unheard && JSON.stringify(clean.until) !== JSON.stringify(page.until ?? { kind: 'permanent' })) {
        fail('CONFLICT', '같은 결정이지만 이번 말에서 기한이 달라졌어요. targetId와 baseRev로 그 쪽을 고쳐 주세요', { id: page.id })
      }
      this.#saidAgain(page.id, clean.saidAt ?? this.#iso())
      this.#noteKept(clean, userMessage, { again: true })
      return { status: 'confirmed', id: page.id, rev: page.rev, ...(unheard && { unheard }) }
    }
    const requestId = clean.requestId ?? `auto-${sha256(JSON.stringify(clean)).slice(0, 40)}`
    const payloadHash = sha256(`${requestId}\n${JSON.stringify(clean)}`)
    const at = this.#iso()
    const { result, meta, row, closed } = transaction(this.#main, () => {
      const repeated = this.#repeated(requestId, payloadHash)
      if (repeated) return { result: repeated }
      if (fromT3) this.#limitEditorWrites(1)
      const { directive } = clean
      const decision = directive && this.#decisionIn(directive)
      const target = decision ? null : this.#correctionTarget(clean, Boolean(clean.until))
      if (target?.provenance.directive || (directive && target?.correctionState)) bad('지시를 바꿀 때는 원래 대상 쪽과 directive.previousId를 적어 주세요')
      // 사람이 정한 것은 사람의 말로 확인된 글만 바로 고친다. 확인되지 않은 글은 원래 결정 옆에 대기 정정으로 남는다.
      const settled = target !== null && decidedByUser(target) && !clean.evidence.verified
      // 기한 없는 쪽을 기한 있는 말로 바로 고치면 그날 쪽 전체가 사라진다. 대기 정정으로 붙여, 기한이 지나면 본래 글이 남게 한다.
      const brief = clean.until && clean.until.kind !== 'permanent' && !target?.until
      // AI가 전하기만 한 말은 지킬 본래 글이 아니다. 그 말을 확인하면 규칙이든 기한이 있든 그 자리에서 바꾼다.
      // 사람이 말로 정한 규칙도 사람이 바꾸면 그 자리에서 바꾼다. 옆에 달면 모든 대화의 시작에 옛 규칙과 새 말이 함께 붙는다.
      const ruled = target?.kind === 'rule' && decidedByUser(target)
      const editable = hearsay(target) || ((ruled || !['rule', 'vision'].includes(target?.kind)) && !brief)
      const direct = !staged && !directive && !settled && target !== null && (target.correctionState === 'pending' || (target.authoredBy === 'ai' && editable))
      if (direct && clean.baseRev === undefined) fail('BASE_REV_REQUIRED', '이 쪽은 바로 고쳐지므로 읽은 판 번호(baseRev)가 필요해요', { id: target.id, currentRev: target.rev })
      const corrects = decision ? decision.corrects : direct || (settled && target.corrects) ? target.corrects : target?.id ?? null
      const prior = decision ? this.#withdrawable(decision, clean.saidAt ?? at) : directive && this.#directivePredecessor(clean, corrects)
      const withdrawn = directive?.action === 'withdraw'
      const status = withdrawn ? 'withdrawn' : direct ? 'updated' : corrects ? 'pending' : 'saved'
      // 사람의 말과 대조한 것만 사람이 정한 것이다. 말이라고 전하기만 한 글에는 사람의 이름도 날짜도 적지 않는다.
      const decidedBy = clean.evidence.verified ? 'user' : null
      const saidAt = decidedBy && (clean.saidAt ?? at)
      if (clean.evidence.verified && direct && clean.body && omits(target.body, clean.body)) refuseEvidence('UNEXPLAINED_OMISSION')
      // 요지만 새로 보내면 함께 정해 둔 나머지 줄이 말없이 사라진다. 지금 글을 보여 주고 그대로인 것까지 받는다.
      if (direct && !clean.body && detailOf(target)) {
        fail('UNEXPLAINED_OMISSION', '그 쪽에는 요지 말고도 적힌 것이 있어 note만 보내면 사라져요. 그대로인 것은 body에 함께 적고, 남길 것이 없으면 body에 note와 같은 글을 넣어 다시 보내 주세요', { id: target.id, currentRev: target.rev, currentBody: clip(target.body, 4000) })
      }
      const newer = !directive && decidedBy && target && [target, direct && corrects ? this.getPage(corrects) : null, ...this.pendingFor(corrects ?? target.id)].find(page => page?.decidedBy === 'user' && !page.provenance.directive && page.saidAt > saidAt)
      if (newer) fail('CONFLICT', '그 쪽에는 사람이 더 나중에 한 말이 이미 있어요. 그 글을 읽고 판단해 주세요', { id: newer.id, saidAt: newer.saidAt })
      if (clean.evidence.verified && !directive && !direct && !staged && !separate) {
        const pages = this.listPages()
        const known = pages.filter(page => page.id !== target?.id && !page.provenance.directive && decidedByUser(page))
        const similar = similarDecisions(known, clean, pages, 3).map(page => ({ id: page.id, rev: page.rev, title: page.title, summary: page.summary, ...(detailOf(page) && { body: clip(detailOf(page), 1500) }) }))
        if (similar.length) fail('SIMILAR_EXISTS', '아직 남지 않았어요. 다른 이야기면 같은 입력에 separate를 true로 더해 다시 보내 주세요. 함께 보낸 비슷한 결정과 같은 뜻이면 sameAs로 그 id를 더해 확인만 하고, 내용이 달라졌으면 targetId와 baseRev로 그 쪽을 고쳐 주세요(그대로인 것은 body에 함께 적어요)', { similar })
      }
      // 전하기만 한 말을 확인해 다시 보냈으면 옆에 달아 둔 그 메모는 닫는다. 열어 두면 대기 정정이라 새 글보다 나중 결정처럼 붙는다.
      const memos = decidedBy && target && !directive ? this.pendingFor(corrects ?? target.id).filter(memo => memo.id !== target.id && hearsay(memo) && memo.title === clean.title) : []
      const { quote, ...evidence } = clean.evidence
      if (directive) {
        evidence.directive = { ...directive }
        const until = directive.until ?? prior?.provenance.directive?.until
        if (!withdrawn && until) evidence.directive.until = until
      }
      // 기한이 있던 결정의 내용만 고친 말은 그 기한을 잇는다. AI가 적었던 때는 none으로 빼고, 사람이 말한 때는 AI가 적은 때로 바꾸지 않는다.
      const before = direct && !(given === 'none' && target.until?.by === 'ai') ? target.until : null
      const until = clean.until?.by === 'ai' && before && before.by !== 'ai' ? before : clean.until ?? before
      if (until) {
        if (until.kind !== 'permanent') evidence.until = until
        else evidence.lifetimeCleared = true
      }
      const page = {
        id: direct ? target.id : `${corrects ? 'fix' : 'note'}/${sha256(`${this.agentId}\n${requestId}`).slice(0, 12)}`,
        kind: direct && ruled ? 'rule' : clean.kind, area: decision?.area ?? clean.area, readWhen: clean.readWhen, title: clean.title, summary: clip(clean.note.replace(/\s+/g, ' '), 400), body: composeBody({ ...clean, evidence }, direct ? null : target),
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
      for (const memo of memos) this.#archive(memo.id, at)
      // 본체에서 쪽을 잊어도 사건은 남는다. 그래서 사건에는 글(제목, 본문, 인용, 까닭)을 넣지 않는다.
      this.#insertEvent(requestId, `${status}: ${page.kind}, ${page.area}`, {
        v: 1, pageId: page.id, rev: saved.revision, status, payloadHash, devKind: page.kind, area: page.area, fileGlobs: page.fileGlobs, corrects, decidedBy, saidAt: page.saidAt, ...(clean.saidAt && { saidAtSource: record === 't3' ? 't3' : 'provided' }), evidence,
      }, page.id, at)
      return { result: { status, id: page.id, rev: saved.revision, ...(corrects ? { corrects } : {}), ...(prior ? { supersedes: prior.id } : {}), ...(evidence.until && { until: evidence.until }) },
        meta: page, row: saved, closed: [...(prior ? [prior] : []), ...memos.map(memo => ({ ...memo, correctionState: 'applied' }))].map(item => [item, this.#row(item.id)]) }
    })
    if (meta) {
      this.#dropEditorUpdate(clean.targetId)
      transaction(this.#index, () => {
        for (const pair of closed) this.#putMeta(...pair)
        this.#putMeta(meta, row)
        this.#putRequest(requestId, payloadHash, result, at)
      })
    }
    // 대기 정정의 근거와 발언은 판에 옮기는 일까지 이어진다.
    if (!fromT3 || result.status !== 'pending') this.#noteKept(clean, userMessage)
    return unconfirmed ? { ...result, unconfirmed } : result
  }

  /** 다시 한 말도 그때의 말이다. 시작에 붙는 차례와 어느 말이 나중인지는 말한 때로 정한다. 뒤늦게 옮긴 앞의 말은 때를 되돌리지 않는다. */
  #saidAgain(id, at) {
    this.#main.prepare("UPDATE agent_wiki_pages SET time_at = ? WHERE agent_id = ? AND id = ? AND coalesce(time_at, '') < ?").run(at, this.agentId, id, at)
    this.#index.prepare('UPDATE dev_wiki_pages SET said_at = ? WHERE id = ? AND said_at < ?').run(at, id, at)
  }

  /** 훅이 이 말을 사람에게서 직접 받아 보았는지. T3 밖의 대화에서는 이것이 대조할 기록이다. */
  /** 하루 안에 훅이 연 대화가 있는지. 훅이 말을 듣고 있는 위키에서는 받은 적 없는 말을 사람의 말로 적지 않는다. */
  hooksListening() {
    return this.#index.prepare('SELECT 1 FROM session_state WHERE updated_at >= ? LIMIT 1').get(new Date(this.#now() - 86_400_000).toISOString()) !== undefined
  }

  #heardByHook(userMessage) { try { return this.feedback.heard(userMessage) } catch { return false } }

  /** 바로잡은 말이 위키에 남았다고 적는다. 한 낱말 동의는 바로잡은 말이 아니다. 세지 못해도 이미 남긴 것은 그대로다. */
  #noteKept({ evidence }, userMessage, options) {
    if (evidence.verified !== 'said') return
    try { this.feedback.keep(userMessage, options) } catch { /* 다음 말에서 한 번 더 알릴 뿐이다. */ }
  }

  /** 앱에서 사건을 지워도 같은 요청을 알아보게 보조 장부에도 적는다. */
  #putRequest(requestId, payloadHash, { id, rev, status }, at) {
    this.#index.prepare('INSERT OR REPLACE INTO dev_wiki_requests (request_id, payload_hash, page_id, rev, status, at) VALUES (?, ?, ?, ?, ?, ?)').run(requestId, payloadHash, id, rev, status, at)
  }

  /**
   * 둘째 걸음: 사람의 말로 확인된 대기 정정을 쪽의 새 판으로 옮기고 닫는다. 쪽의 id는 그대로라 다른 쪽과 기록의 연결이 끊기지 않는다.
   * 열려 있는 정정은 하나도 빠짐없이 applies(이번에 옮김)나 keep(열어 둠)에 적어야 한다. 모르고 덮는 일을 막는다.
   */
  applyCorrections(input, { fromT3 = false } = {}) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 고칠 수 없어요')
    assertNoSecrets(input)
    const clean = normalizeApply(input)
    this.#refuseHidden(clean.note, clean.body)
    const requestId = clean.requestId ?? `auto-${sha256(JSON.stringify(clean)).slice(0, 40)}`
    const payloadHash = sha256(`${requestId}\n${JSON.stringify(clean)}`)
    const at = this.#iso()
    const { result, metas = [] } = transaction(this.#main, () => {
      const repeated = this.#repeated(requestId, payloadHash)
      if (repeated) return { result: repeated }
      const candidates = this.pendingFor(clean.targetId)
      const timedOwner = candidates.some(page => clean.applies.includes(page.id) && decidedByUser(page)
        && (page.provenance.until || page.provenance.lifetimeCleared))
      const target = this.#correctionTarget(clean, timedOwner)
      if (fromT3) this.#limitEditorWrites(1 + clean.applies.length)
      const open = candidates
      const pick = ids => ids.map(id => open.find(page => page.id === id) ?? fail('NOT_FOUND', '그 쪽에 열려 있는 대기 정정이 아니에요', { id }))
      const applied = pick(clean.applies)
      const kept = pick(clean.keep)
      const carried = pick(clean.carry ?? [])
      if (carried.some(page => page.provenance.verified !== 'said' || !page.provenance.directive
        || page.provenance.directive.until || page.provenance.directive.action === 'withdraw')) {
        fail('EVIDENCE_REQUIRED', '효력이 있는 기간 제한 없는 정정 지시만 별도 지시로 보존할 수 있어요')
      }
      if (fromT3 && applied.some(page => target.saidAt && page.saidAt < target.saidAt)) {
        fail('CONFLICT', '그 쪽은 사람이 더 나중에 한 말로 이미 고쳐졌어요')
      }
      if (applied.some(page => page.provenance.directive)) bad('범위와 기한이 있는 지시는 일반 본문에 옮기지 않고 keep에 남겨 주세요')
      // 기한 있는 정정을 기한 없는 쪽에 옮기면 그날 쪽 전체가 사라진다. 옆에 붙여 두면 기한이 지난 뒤 본래 글만 남는다.
      const brief = !target.until && applied.find(page => page.until)
      if (brief) {
        if (!fromT3) bad('기한이 있는 정정은 본문에 옮기지 않고 keep에 남겨 주세요. 기한까지 쪽 옆에 함께 보여요')
        return { result: { status: 'pending', id: brief.id, rev: brief.rev, corrects: target.id } }
      }
      const left = open.filter(page => !applied.includes(page) && !kept.includes(page) && !carried.includes(page))
      if (left.length) fail('CONFLICT', '이 쪽에 열려 있는 정정이 더 있어요. 읽어 보고 applies나 keep에 넣어 주세요', { open: left.map(page => page.id) })
      const weak = applied.filter(page => !page.provenance.verified)
      if (weak.length) fail('EVIDENCE_REQUIRED', '사람의 말로 확인되지 않은 정정으로는 이 쪽을 바꿀 수 없어요. 원문 문서를 고친 뒤 사람이 닫아 주세요', { ids: weak.map(page => page.id) })
      if (omits(target.body, clean.body)) refuseEvidence('UNEXPLAINED_OMISSION')
      const written = [clean.title, clean.note, clean.body, clean.why].filter(Boolean)
      if ([...applied, ...carried].some(page => page.provenance.verified === 'said' && written.some(text => hasHashedQuote(text, page.provenance)))) refuseEvidence('QUOTE_COPIED_TO_TEXT')

      const row = this.#row(target.id)
      const before = Number.isInteger(seedVersionOf(row)) ? { version: seedVersionOf(row), hash: contentHash(row) } : this.#appliedOver(row)
      const evidence = { kind: 'said', verified: 'applied', from: applied.map(page => page.id) }
      const timed = applied.filter(page => page.provenance.until || page.provenance.lifetimeCleared)
        .sort((a, b) => b.saidAt.localeCompare(a.saidAt))[0]
      const inherited = timed?.provenance.lifetimeCleared ? null : timed?.provenance.until ?? target.provenance.until
      if (inherited) evidence.until = inherited
      const saidAt = [target, ...applied].filter(page => page.decidedBy === 'user' && page.saidAt).map(page => page.saidAt).sort().at(-1)
      // 말로 남긴 결정은 옮긴 뒤에도 말로 남긴 결정이다. 쓴 이를 바꾸면 "사람이 정한 것"에서 빠져 새 대화의 시작에 오지 않는다.
      const authoredBy = fromT3 || target.authoredBy === 'ai' ? 'ai' : 'user'
      const page = { ...target, title: clean.title ?? target.title, summary: clip(clean.note.replace(/\s+/g, ' '), 400), body: clean.body, authoredBy, decidedBy: 'user', saidAt, provenance: evidence, appEdited: true }
      const wiki = { ...toAgentWikiPage(page), provenance: { kind: 'own_record', by: APPLIED_BY, basis: 'attributed_report' } }
      const saved = this.#upsertMain(wiki, APPLIED_BY, at, undefined, { reason: clean.why, editedBy: fromT3 ? 'ai' : 'user' })
      this.#insertEvent(requestId, `applied: ${page.kind}, ${page.area}`, {
        v: 1, pageId: page.id, rev: saved.revision, status: 'applied', authoredBy: page.authoredBy, payloadHash, devKind: page.kind, area: page.area, fileGlobs: page.fileGlobs, corrects: null, decidedBy: 'user', saidAt, evidence, applies: clean.applies, kept: clean.keep, ...(clean.carry?.length ? { carries: clean.carry } : {}), seed: before,
      }, page.id, at)
      for (const done of applied) this.#archive(done.id, at)
      return { result: { status: 'applied', id: page.id, rev: saved.revision, closed: clean.applies, ...(clean.carry?.length ? { carried: clean.carry } : {}), ...(clean.keep.length ? { kept: clean.keep } : {}) }, metas: [[page, saved], ...applied.map(done => [{ ...done, correctionState: 'applied' }, this.#row(done.id)])] }
    })
    if (metas.length) {
      transaction(this.#index, () => {
        for (const [meta, row] of metas) this.#putMeta(meta, row)
        this.#putRequest(requestId, payloadHash, result, at)
      })
    }
    return result
  }

  /** 지난 한 시간에 대화의 AI들이 직접 적은 횟수. 정리 담당이 적은 것, 사람이 명령으로 닫은 것, 다른 컴퓨터에서 온 것은 세지 않는다. */
  writtenLastHour() {
    return this.#main.prepare(`SELECT count(*) AS times FROM agent_wiki_events WHERE agent_id = ? AND occurred_at >= ? AND idempotency_key LIKE 'dev-wiki:%'
      AND idempotency_key NOT LIKE 'dev-wiki:editor-%' AND idempotency_key NOT LIKE 'dev-wiki:upkeep:%' AND idempotency_key NOT LIKE 'dev-wiki:resolve:%'
      AND idempotency_key NOT LIKE 'dev-wiki:shared%'`)
      .get(this.agentId, this.#iso(this.#now() - 3_600_000)).times
  }

  #limitEditorWrites(editions) {
    const at = this.#now()
    const window = this.#main.prepare(`SELECT count(*) AS writes,
      coalesce(sum(1 + coalesce(json_array_length(payload_json, '$.applies'), 0)), 0) AS editions
      FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE 'dev-wiki:editor-%' AND occurred_at >= ?`)
    if (window.get(this.agentId, this.#iso(at - 60_000)).writes >= 60
        || window.get(this.agentId, this.#iso(at - 3_600_000)).editions + editions > 150) {
      fail('LIMITED', '위키 정리의 시간당 쓰기 한도에 닿았어요. 다음 차례에 다시 시도해요')
    }
  }

  /**
   * 그 말의 구절을 근거로 이미 남긴 쪽이 있는지. 고쳐졌거나 닫힌 쪽도 이미 다룬 말이다. 전에 한 같은 말의 쪽은 세지 않는다.
   * 짧은 구절("쓰지 마")은 다른 말에도 흔하므로 네 낱말부터 근거로 본다. 같은 구절이 든 더 나중 말(later)이 있으면 그 쪽은 나중 말에서 온 것이다.
   */
  hasEvidenceFrom(text, at, later = []) {
    this.#sync()
    const said = Date.parse(at)
    return this.#index.prepare("SELECT said_at, provenance_json FROM dev_wiki_pages WHERE json_extract(provenance_json, '$.verified') = 'said' AND said_at IS NOT NULL").all()
      .concat(this.#hidden().said)
      .some(row => {
        const recorded = Date.parse(row.said_at)
        const proof = parse(row.provenance_json, {})
        const holds = words => quoteAt(words, proof) !== null || hasHashedQuote(words, proof)
        return recorded - said >= -5 * 60_000 && recorded - said <= 86_400_000 && proof.words >= 4 && holds(text)
          && !later.some(other => Date.parse(other.at) <= recorded + 5 * 60_000 && holds(other.text))
      })
  }

  editorReceipt({ save, apply }) {
    const get = this.#main.prepare('SELECT payload_json FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key = ?')
    const received = request => parse(get.get(this.agentId, EVENT_PREFIX + request)?.payload_json, null)
    const first = received(save)
    if (!first) return { done: false }
    if (received(apply)) return { done: true, applied: true, confirmed: true }
    if (first.status !== 'pending') return { done: true, confirmed: true }
    const page = this.getPage(first.pageId)
    // 앱에서 잊었거나 사람이 이미 닫은 쪽을 다시 만들지 않는다.
    return page?.correctionState === 'pending' ? { done: false, staged: page } : { done: true }
  }

  /** 그 말을 근거로 정리 담당이 이미 적은 쪽. 여러 결정이 든 말을 적다가 끊기면 남은 것만 이어 적는다. */
  editorSaves(digest, saidAt) {
    return this.#main.prepare(`SELECT DISTINCT coalesce(json_extract(payload_json, '$.corrects'), json_extract(payload_json, '$.pageId')) AS id
      FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ?
      AND json_extract(payload_json, '$.evidence.sourceHash') = ? AND json_extract(payload_json, '$.saidAt') = ?`)
      .all(this.agentId, `${EVENT_PREFIX}editor-save:%`, digest, saidAt).map(({ id }) => id)
  }

  correctionTimings(days = 14) {
    const rows = this.#main.prepare(`SELECT occurred_at AS at, payload_json AS payload
      FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key LIKE ? AND occurred_at >= ?
      ORDER BY occurred_at LIMIT 10000`).all(this.agentId, `${EVENT_PREFIX}%`, this.#iso(this.#now() - days * 86_400_000))
    const pending = new Map()
    const measured = []
    const add = (kind, start, at) => {
      const seconds = (Date.parse(at) - Date.parse(start)) / 1000
      if (Number.isFinite(seconds) && seconds >= 0) measured.push({ kind, seconds })
    }
    for (const row of rows) {
      const event = parse(row.payload, {})
      const timed = event.saidAtSource || (event.saidAt && event.saidAt !== row.at)
      if (timed && event.status === 'pending' && event.evidence?.verified) {
        pending.set(event.pageId, event.saidAt)
        add('pending', event.saidAt, row.at)
      }
      if (timed && event.status === 'saved' && event.evidence?.verified) add('saved', event.saidAt, row.at)
      if (event.status === 'applied') for (const id of event.applies ?? []) {
        let saidAt = pending.get(id)
        if (!saidAt) {
          const previous = this.#main.prepare(`SELECT occurred_at AS at, payload_json AS payload FROM agent_wiki_events
            WHERE agent_id = ? AND idempotency_key LIKE ? AND json_extract(payload_json, '$.pageId') = ?
            ORDER BY occurred_at DESC LIMIT 1`).get(this.agentId, `${EVENT_PREFIX}%`, id)
          const proof = parse(previous?.payload, {})
          if (proof.evidence?.verified && (proof.saidAtSource || proof.saidAt !== previous?.at)) saidAt = proof.saidAt
        }
        add('applied', saidAt, row.at)
      }
    }
    const spread = all => ({ count: all.length, maxSeconds: all.at(-1) ?? null,
      medianSeconds: all.length ? (all[Math.floor((all.length - 1) / 2)] + all[Math.floor(all.length / 2)]) / 2 : null })
    return Object.fromEntries(['pending', 'saved', 'applied'].map(kind => {
      const all = measured.filter(row => row.kind === kind).map(row => row.seconds).sort((a, b) => a - b)
      // 며칠 전 말을 나중에 옮긴 것이 섞이면, 지금 한 말이 얼마 만에 글이 되는지가 묻힌다.
      return [kind, { ...spread(all), soon: spread(all.filter(seconds => seconds <= SOON_SECONDS)), later: spread(all.filter(seconds => seconds > SOON_SECONDS)) }]
    }))
  }

  applyEditorReaction(record, hints) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용에서는 위키를 손질할 수 없어요')
    const apply = hints && (() => {
      const page = this.#row(hints.page.id)
      if (!page || page.revision !== hints.page.rev || !isLive(page, this.#now())) fail('CONFLICT', '쪽이 바뀌었어요')
      const before = parse(this.#index.prepare("SELECT data_json FROM editor_page_work WHERE page_id = ? AND kind = 'routing'").get(page.id)?.data_json, null)
      const same = before?.baseRev === page.revision ? before : null
      this.#putEditorPageWork(page.id, { kind: 'routing', baseRev: page.revision,
        aliases: [...new Set([...(same?.aliases ?? []), ...hints.aliases])].slice(-12),
        readWhen: [...new Set([...(same?.readWhen ?? []), hints.readWhen])].slice(-5) })
    })
    return this.feedback.recordCause(record, { automatic: true, apply })
  }

  saveEditorLifetime(before, { until, retired }) {
    const current = this.listPages({ forUpkeep: true }).find(page => page.id === before.id)
    if (!current || current.lifetimeRetired || current.lifetimeState !== 'expired' || JSON.stringify(current.until) !== JSON.stringify(before.until)) {
      fail('CONFLICT', '쪽의 기한이 바뀌었어요')
    }
    this.saveEditorPageWork(before, { kind: 'lifetime', baseRev: before.rev, until, retired, endedAt: this.#iso() })
  }

  saveEditorPageWork(before, work) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용에서는 위키를 손질할 수 없어요')
    this.#sync()
    const page = this.listPages({ forUpkeep: true }).find(candidate => candidate.id === before.id)
    // AI가 남긴 정정은 함께 보이므로 정정을 하나 더 달 수 있다. 쪽을 감추거나 기한을 바꾸는 일은 열린 정정이 없을 때만 한다.
    const open = page ? this.pendingFor(page.id) : []
    if (!page || protectedPage(page) || page.appEdited || page.rev !== before.rev || summaryKey(page) !== summaryKey(before)
        || JSON.stringify(page.sources) !== JSON.stringify(before.sources)
        || (['document', 'commit', 'moved'].includes(work.kind) ? open.some(saidByPerson) : open.length)) {
      fail('CONFLICT', '쪽이나 원문이 바뀌었어요. 지금 판으로 다시 대조해요')
    }
    this.#putEditorPageWork(page.id, work)
  }

  /** 정리 담당이 쪽에 붙여 둔 것 가운데 한 갈래. */
  editorPageWork(kind) {
    return this.#index.prepare('SELECT page_id, data_json FROM editor_page_work WHERE kind = ?').all(kind).flatMap(row => {
      const work = parse(row.data_json, null)
      return work ? [{ pageId: row.page_id, ...work }] : []
    })
  }

  dropEditorPageWork(id, kind) {
    return !this.readOnly && Boolean(this.#index.prepare('DELETE FROM editor_page_work WHERE page_id = ? AND kind = ?').run(id, kind).changes)
  }

  /** 정리 담당이 쪽에 달아 둔 정정 하나를 뗀다. 이미 견준 문서와 커밋으로는 다시 달지 않는다. */
  #dropEditorUpdate(id) {
    const page = id && this.getPage(id)
    return editorUpdate(page) && this.dropEditorPageWork(page.corrects, page.provenance.kind === 'commit_update' ? 'commit' : 'document')
  }

  #putEditorPageWork(id, work) {
    assertNoSecrets(work)
    this.#index.prepare('INSERT OR REPLACE INTO editor_page_work VALUES (?, ?, ?)').run(id, work.kind, JSON.stringify(work))
  }

  /** 정한 쪽이 새 코드와 다르게 보일 때 남기는 알림. 쪽은 고치지 않고, 그 글이 바뀌면 알림도 사라진다. */
  noteEditorDifference(before, { note, revision, files }) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용에서는 위키를 손질할 수 없어요')
    const page = this.getPage(before.id)
    if (!page || summaryKey(page) !== summaryKey(before)) fail('CONFLICT', '쪽이 바뀌었어요. 지금 판으로 다시 대조해요')
    this.#putEditorPageWork(page.id, { kind: 'notice', summaryKey: summaryKey(page), note, revision, files })
  }

  editorNotices() {
    const saved = new Map(this.editorPageWork('notice').map(work => [work.pageId, work]))
    return saved.size ? this.listPages().filter(page => saved.get(page.id)?.summaryKey === summaryKey(page)).map(page => ({ page, ...saved.get(page.id) })) : []
  }

  /** 정리 담당의 요청이 이미 적혔으면 그때 남긴 사건. */
  editorRequest(requestId) {
    return parse(this.#main.prepare('SELECT payload_json FROM agent_wiki_events WHERE agent_id = ? AND idempotency_key = ?').get(this.agentId, EVENT_PREFIX + requestId)?.payload_json, null)
  }

  /**
   * 정리 담당이 이 컴퓨터의 AI 참고 쪽을 새로 쓰거나(baseRev 없음), 새 판으로 고치거나, 다른 쪽에 넘기거나(replacedBy), 없어진 기능의 쪽을 거둔다(retired).
   * 한 묶음은 모두 적히거나 하나도 적히지 않고, 같은 requestId로는 한 번만 적힌다. detail은 첫 사건에 함께 남긴다.
   */
  saveEditorPages(requestId, entries, detail = {}) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용에서는 위키를 손질할 수 없어요')
    assertNoSecrets(entries)
    this.#refuseHidden(...entries.flatMap(({ summary, body }) => [summary, body]))
    const at = this.#iso()
    const saved = transaction(this.#main, () => {
      if (this.#repeated(requestId, requestId)) return null
      this.#limitEditorWrites(entries.length)
      return entries.map(({ baseRev, replacedBy, retired, ...page }, i) => {
        const before = baseRev ? this.#correctionTarget({ targetId: page.id, baseRev }) : null
        if (before ? !editableReference(before) || this.pendingFor(before.id).length : this.#row(page.id)) fail('CONFLICT', '정리 담당이 고칠 수 없는 쪽이에요')
        const meta = { kind: 'ref', ...before, ...page, authoredBy: 'ai', decidedBy: null, saidAt: null, corrects: null, correctionState: null, sources: [] }
        if (replacedBy) this.#main.prepare(`UPDATE agent_wiki_pages SET state = 'archived', status = 'superseded', time_slice = 'past',
          superseded_by = ?, superseded_at = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?`).run(replacedBy, at, at, this.agentId, page.id)
        else if (retired) this.#archive(page.id, at)
        else this.#upsertMain(toAgentWikiPage(meta), AGENT_BY, at)
        const row = this.#row(page.id)
        const status = replacedBy ? 'replaced' : retired ? 'retired' : before ? 'updated' : 'saved'
        this.#insertEvent(i ? `${requestId}:${i}` : requestId, '개발 위키 정리', { v: 1, pageId: page.id, rev: row.revision, status, payloadHash: requestId,
          devKind: meta.kind, area: meta.area, authoredBy: 'ai', evidence: meta.provenance, fileGlobs: meta.fileGlobs, ...(replacedBy && { replacementId: replacedBy }), ...(!i && detail) }, page.id, at)
        return [meta, row, status]
      })
    })
    if (!saved) return []
    transaction(this.#index, () => { for (const [meta, row] of saved) this.#putMeta(meta, row) })
    return saved.map(([, row, status]) => ({ id: row.id, rev: row.revision, status }))
  }

  restoreEditorShelf(id) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용에서는 위키를 손질할 수 없어요')
    return Boolean(this.#index.prepare("DELETE FROM editor_page_work WHERE page_id = ? AND kind = 'shelf'").run(id).changes)
  }

  expiryNoticeCandidates(sessionId, agentKey) {
    const entries = this.#index.prepare(`SELECT d.item_key AS id, min(d.at) AS deliveredAt FROM session_deliveries d
      JOIN dev_wiki_pages p ON p.id = d.item_key
      LEFT JOIN editor_page_work work ON work.page_id = p.id AND work.kind = 'lifetime'
      WHERE d.session_id = ? AND d.agent_key = ? AND d.epoch = ? AND d.channel = 'hook'
        AND (work.page_id IS NOT NULL OR json_extract(p.provenance_json, '$.until') IS NOT NULL)
        AND json_extract(p.provenance_json, '$.directive') IS NULL GROUP BY d.item_key`)
      .all(sessionId, agentKey, this.#epoch(sessionId, agentKey))
    if (!entries.length) return []
    const current = new Map(this.listPages({ forUpkeep: true }).map(page => [page.id, page]))
    return entries.flatMap(({ id, deliveredAt }) => {
      const page = current.get(id)
      const reviewed = page?.lifetimeReviewedAt && deliveredAt <= page.lifetimeReviewedAt
      const state = page?.lifetimeRetired ? 'expired' : reviewed ? 'reviewed' : page?.lifetimeState
      return page && ['expired', 'uncertain', 'reviewed'].includes(state) ? [{ id, rev: page.rev, title: page.title, state, back: page.corrects && this.getPage(page.corrects) }] : []
    })
  }

  upkeepExpired() {
    return this.#main.prepare(`SELECT id, revision AS rev, expires_at AS expiredAt FROM agent_wiki_pages
      WHERE agent_id = ? AND state = 'active' AND julianday(expires_at) <= julianday(?) ORDER BY expires_at, id LIMIT 100`)
      .all(this.agentId, this.#iso()).find(({ id }) => !protectedPage(this.#meta(id))) ?? null
  }

  upkeepLinkReplacements(id) {
    const links = parse(this.#row(id)?.links_json, [])
    const pairs = []
    for (const { to } of links) {
      let row = this.#row(to)
      for (let hop = 0; row?.superseded_by && hop < 64; hop += 1) row = this.#row(row.superseded_by)
      if (row && row.id !== to && row.id !== id && this.getPage(row.id)) pairs.push({ from: to, to: row.id })
    }
    return pairs
  }

  applyWikiUpkeep(job) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 손질할 수 없어요')
    if (!['mergeDuplicate', 'replaceLinks'].includes(job?.action)) {
      fail('EVIDENCE_REQUIRED', '이 손질은 근거를 읽고 새 요지를 써야 해요')
    }
    const at = this.#iso()
    const requestId = 'upkeep:' + sha256(JSON.stringify(job)).slice(0, 40)
    const saved = transaction(this.#main, () => {
      const repeated = this.#repeated(requestId, requestId)
      if (repeated) return repeated
      const page = this.#correctionTarget({ targetId: job.pageId, baseRev: job.baseRev })
      if (protectedPage(page) || this.pendingFor(page.id).length) fail('CONFLICT', '사람이 정했거나 대기 정정이 있는 쪽이에요')
      const row = this.#row(page.id)
      let next
      if (job.action === 'mergeDuplicate') {
        const target = this.#correctionTarget({ targetId: job.replacementId, baseRev: job.replacementRev })
        const targetRow = this.#row(target.id)
        const sameScope = ['scope', 'board_id', 'ownership', 'source_ref', 'expires_at', 'time_slice']
          .every(key => row[key] === targetRow[key])
        if (target.id === page.id || !sameScope || !samePageForMerge(page, target) || this.pendingFor(target.id).length) {
          fail('CONFLICT', '두 쪽이 달라졌어요. 지금 판을 읽어 주세요')
        }
        next = target.id
        this.#main.prepare(`UPDATE agent_wiki_pages SET state = 'archived', status = 'superseded', time_slice = 'past',
          superseded_by = ?, superseded_at = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?`)
          .run(next, at, at, this.agentId, page.id)
      } else {
        const replacements = this.upkeepLinkReplacements(page.id)
        if (!replacements.length || JSON.stringify(replacements) !== JSON.stringify(job.replacements)) {
          fail('CONFLICT', '가리키는 쪽이 바뀌었어요. 지금 판을 확인해 주세요')
        }
        const links = this.#linksOf({ id: page.id, links: parse(row.links_json, []) })
        this.#main.prepare('UPDATE agent_wiki_pages SET links_json = ?, revision = revision + 1, updated_at = ? WHERE agent_id = ? AND id = ?')
          .run(links, at, this.agentId, page.id)
      }
      const rev = row.revision + 1
      this.#insertEvent(requestId, '개발 위키 손질', { v: 1, pageId: page.id, rev, status: job.action, payloadHash: requestId,
        devKind: page.kind, area: page.area, authoredBy: page.authoredBy, evidence: page.provenance, fileGlobs: page.fileGlobs,
        ...(next && { replacementId: next }) }, page.id, at)
      return { status: job.action, id: page.id, rev, ...(next && { replacementId: next }) }
    })
    const row = this.#row(saved.id)
    const meta = row && this.#meta(row.id)
    if (meta && !saved.duplicate) transaction(this.#index, () => this.#putMeta(meta, row))
    return saved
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

  #correctionTarget({ targetId, baseRev, directive }, timedOwner = false) {
    if (!targetId) return null
    const target = this.getPage(targetId) ?? (timedOwner ? this.getTimedOwnerPage(targetId) : null)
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
    if (!editorUpdate(target)) return target
    // 정리 담당이 단 정정은 쪽에 붙여 둔 글이라 따로 고칠 판이 없다. 그 정정이 걸린 쪽을 바로잡는다.
    const page = this.getPage(target.corrects)
    if (page.authoredBy === 'ai') fail('CONFLICT', '이 정정이 걸린 쪽은 AI가 적은 쪽이라 바로 고칠 수 있어요. 그 쪽을 targetId로 적고 정정까지 담은 새 글을 보내 주세요', { id: page.id, currentRev: page.rev, currentBody: clip(page.body, 4000) })
    return page
  }

  #insertEvent(requestId, summary, payload, pageId, at) {
    this.#main.prepare(`INSERT INTO agent_wiki_events
      (agent_id, event_id, idempotency_key, kind, title, summary, body, source_ref, board_id, payload_json, page_links_json, occurred_at, registered_at, expires_at, scope, ownership, provenance_json)
      VALUES (?, ?, ?, 'note', '개발 위키 기록', ?, '개발 위키 도구로 남긴 기록', NULL, NULL, ?, ?, ?, ?, NULL, ?, 'personal', ?)`).run(
      this.agentId, `dev-wiki/${sha256(requestId).slice(0, 24)}`, EVENT_PREFIX + requestId, summary, JSON.stringify(payload), JSON.stringify([{ type: 'refers_to', to: pageId }]),
      at, at, `agent:${this.agentId}`, JSON.stringify({ kind: 'agent_note', by: AGENT_BY, basis: 'record_based' }))
  }

  // ---- 잘못 적힌 글 가리기 ----

  #hidden() { return readHidden(this.#main.prepare('SELECT value FROM agent_wiki_meta WHERE key = ?').get(HIDDEN_KEY)?.value) }

  #refuseHidden(...texts) {
    const { prints } = this.#hidden()
    if (prints.length && texts.some(text => prints.includes(printOf(text)))) {
      fail('HIDDEN_TEXT', '사람이 잘못 적혔다고 위키에서 가린 글과 같아요. 다시 적지 말고, 맞는 내용이 따로 있으면 그것만 새로 적어 주세요')
    }
  }

  /** 정본에서 쪽을 지운다. 없어진 쪽을 가리키는 연결을 남기지 않는다. 사건에는 글이 없지만 근거와 파일은 지운다. 같은 요청이 다시 와도 새로 적지 않게 사건은 둔다. */
  #erase(ids) {
    for (const id of ids) {
      this.#main.prepare('DELETE FROM agent_wiki_pages WHERE agent_id = ? AND id = ?').run(this.agentId, id)
      this.#main.prepare("DELETE FROM agent_wiki_org_shares WHERE owner_agent_id = ? AND item_type = 'page' AND item_id = ?").run(this.agentId, id)
    }
    const rest = json => { const links = parse(json, []), kept = links.filter(link => !ids.has(link?.to)); return kept.length === links.length ? null : JSON.stringify(kept) }
    for (const row of this.#main.prepare('SELECT id, links_json FROM agent_wiki_pages WHERE agent_id = ?').all(this.agentId)) {
      const kept = rest(row.links_json)
      if (kept) this.#main.prepare('UPDATE agent_wiki_pages SET links_json = ? WHERE agent_id = ? AND id = ?').run(kept, this.agentId, row.id)
    }
    for (const row of this.#main.prepare('SELECT event_id, page_links_json FROM agent_wiki_events WHERE agent_id = ?').all(this.agentId)) {
      const kept = rest(row.page_links_json)
      if (kept) this.#main.prepare("UPDATE agent_wiki_events SET page_links_json = ?, payload_json = json_remove(payload_json, '$.evidence', '$.fileGlobs', '$.seed') WHERE agent_id = ? AND event_id = ?").run(kept, this.agentId, row.event_id)
    }
  }

  /** 정본에서 지운 쪽을 보조에서도 지우고 글의 조각을 비운다. 다른 프로세스가 읽는 중이면 임시 기록에 글이 잠깐 더 남고(false), 누가 다시 열고 닫을 때 비워진다. */
  #wipe(ids) {
    transaction(this.#index, () => {
      for (const id of ids) {
        this.#purge(id, false)
        // 다른 대화가 그 사이 먼저 맞췄으면 저장소의 쪽까지 잊은 것으로 적었을 수 있다.
        this.#index.prepare('DELETE FROM dev_wiki_forgotten WHERE id = ?').run(id)
      }
      // 찾기 색인은 지운 글의 조각을 합칠 때까지 들고 있다.
      this.#index.prepare("INSERT INTO dev_wiki_fts(dev_wiki_fts) VALUES ('optimize')").run()
    })
    return [this.#main, this.#index].map(db => db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get().busy === 0).every(Boolean)
  }

  /** 함께 가려야 글이 남지 않는 쪽: 그 쪽, 그 쪽으로 바뀐 앞 쪽, 그것들에 달린 정정. */
  #hidingWith(id) {
    const rows = new Map()
    const add = id => {
      const row = !rows.has(id) && this.#row(id)
      if (!row) return
      rows.set(id, row)
      for (const before of this.#main.prepare('SELECT id FROM agent_wiki_pages WHERE agent_id = ? AND superseded_by = ? ORDER BY id').all(this.agentId, id)) add(before.id)
      for (const fix of this.#index.prepare('SELECT id FROM dev_wiki_pages WHERE corrects = ? ORDER BY id').all(id)) add(fix.id)
    }
    add(id)
    return [...rows.values()]
  }

  /**
   * 잘못 적힌 쪽을 모든 판에서 지운다. confirm 없이 부르면 무엇이 지워지는지만 준다. 되돌릴 수 없으므로 그때 본 그대로일 때만 지운다.
   * 저장소에서 온 쪽은 이 컴퓨터에서 고친 판만 지워지고, 다음에 색인할 때 저장소의 글로 돌아온다.
   */
  hidePage(id, confirm) {
    this.#sync()
    const own = row => this.revisions(row.id).filter(edition => edition.writtenBy !== 'repo_doc')
    const plan = () => {
      const rows = this.#hidingWith(id)
      // 정리 담당이 단 정정은 정본에 쪽이 없다. 떼면 그 글도 지워진다.
      if (!rows.length && editorUpdate(this.getPage(id))) fail('NOT_FOUND', `정리 담당이 단 정정이라 판이 따로 없어요. resolve ${id} rejected로 떼면 그 글이 지워지고, 이미 견준 문서와 커밋으로는 다시 달리지 않아요`)
      if (!rows.length) fail('NOT_FOUND', this.#hidden().ids[id] ? '이미 가린 쪽이에요' : '그런 쪽이 없어요. wiki_catalog에서 id를 확인해 주세요')
      // 앱에서 바꾼 저장소의 쪽을 지우면 저장소의 글이 바꾼 글 옆에 다시 살아난다.
      if (own(rows[0]).length < this.revisions(id).length && rows[0].superseded_by) fail('SUPERSEDED', '이미 다른 쪽으로 바뀐 글이에요. 지금 쪽의 id를 주세요', { currentId: rows[0].superseded_by })
      if (Number.isInteger(seedVersionOf(rows[0])) && !own(rows[0]).length) {
        fail('REPO_PAGE', '저장소에서 온 쪽이고 이 컴퓨터에서 고친 판이 없어요. 저장소의 원문과 씨앗을 고쳐 주세요. 달린 정정을 가리려면 그 정정의 id를 주세요', { fixes: rows.slice(1).map(row => row.id) })
      }
      return rows
    }
    const show = rows => ({
      pages: rows.map(row => ({ id: row.id, title: row.title, editions: Math.max(own(row).length, Number.isInteger(seedVersionOf(row)) ? 0 : 1), fromRepo: this.revisions(row.id).some(edition => edition.writtenBy === 'repo_doc') })),
      confirm: confirmOf(rows),
    })
    if (confirm === undefined) return { hidden: false, ...show(plan()) }
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 가릴 수 없어요')
    const at = this.#iso()
    const done = transaction(this.#main, () => {
      const rows = plan(), before = show(rows), ids = new Set(rows.map(row => row.id))
      if (confirm !== before.confirm) fail('CONFLICT', '보여 준 뒤에 그 쪽이 바뀌었어요. 다시 확인해 주세요')
      const { ids: seen, prints, said } = this.#hidden()
      const metas = rows.map(row => this.#meta(row.id)).filter(meta => meta?.saidAt && meta.provenance.verified === 'said')
      this.#main.prepare('INSERT OR REPLACE INTO agent_wiki_meta (key, value) VALUES (?, ?)').run(HIDDEN_KEY, JSON.stringify({
        ids: { ...seen, ...Object.fromEntries([...ids].map(id => [id, at])) },
        prints: [...new Set([...prints, ...rows.flatMap(row => [...own(row).flatMap(printsOf), ...(Number.isInteger(seedVersionOf(row)) ? [] : printsOf(row))])])],
        said: [...said, ...metas.map(({ saidAt, provenance: { start, words, quoteHash } }) => ({ said_at: saidAt, provenance_json: JSON.stringify({ start, words, quoteHash }) }))],
      }))
      this.#erase(ids)
      return before
    })
    return { hidden: true, ...done, emptied: this.#wipe(done.pages.map(page => page.id)) }
  }

  /** 이 대화가 받은 뒤에 사람이 가린 쪽의 id. */
  hiddenAfterDelivery(sessionId, agentKey = 'main') { return this.#deliveredBefore(Object.entries(this.#hidden().ids), sessionId, agentKey) }

  #deliveredBefore(closed, sessionId, agentKey) {
    const seen = this.#index.prepare("SELECT 1 FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch = ? AND item_key IN (?, ?) AND at < ? LIMIT 1")
    return closed.filter(([id, at]) => seen.get(sessionId, agentKey, this.#epoch(sessionId, agentKey), id, `line:${id}`, at)).map(([id]) => id)
  }

  // ---- 다른 컴퓨터와 나누는 글 (무엇을 언제 옮길지는 team-share.mjs가 정한다) ----

  /** 이 컴퓨터에서 정한 것을 저절로 올릴지. 이 위키 데이터 폴더를 쓰는 모든 대화에 적용한다. */
  teamSharing(update) {
    const change = update === 'on' || update === 'off'
    if (change && this.readOnly) fail('READ_ONLY', '읽기 전용이라 나누기 설정을 바꿀 수 없어요')
    return this.#setting('team-share', change ? update : undefined)
  }

  /** 공동 판과 어디까지 맞췄는지. 정본에 두어, 정본을 앞 사본으로 되돌리면 이 기록도 함께 되돌아간다. change는 앞 기록을 받아 새 기록을 준다. */
  sharedMemo(change) {
    const read = () => parse(this.#main.prepare('SELECT value FROM agent_wiki_meta WHERE key = ?').get(SHARED_KEY)?.value, null)
    if (!change) return read()
    return transaction(this.#main, () => {
      const next = change(read())
      this.#main.prepare('INSERT OR REPLACE INTO agent_wiki_meta (key, value) VALUES (?, ?)').run(SHARED_KEY, JSON.stringify(next))
      return next
    })
  }

  /** 다른 컴퓨터에서 정한 글을 같은 번호의 새 판으로 들인다. rev는 보낸 컴퓨터의 판이고, seen은 견줄 때 여기 있던 쪽({id, rev})이다. */
  putElsewhere(page, { rev, seen }) {
    const at = this.#iso()
    const { row, closed } = transaction(this.#main, () => {
      if ((this.#row(seen?.id ?? page.id)?.revision ?? 0) !== (seen?.rev ?? 0)) fail('CONFLICT', '견주는 사이 이 컴퓨터의 글이 바뀌었어요', { id: page.id })
      // 앱에서 고친 글은 새 번호로 이어져 있다. 그 글도 이 판으로 바뀐 것이므로 함께 닫는다.
      const edited = seen && seen.id !== page.id ? seen.id : null
      if (edited) this.#archive(edited, at)
      this.#main.prepare("UPDATE agent_wiki_pages SET status = 'done', superseded_by = NULL, superseded_at = NULL WHERE agent_id = ? AND id = ?").run(this.agentId, page.id)
      this.#upsertMain(toAgentWikiPage(page), AGENT_BY, at)
      this.#main.prepare('UPDATE agent_wiki_pages SET revision = max(revision, ?) WHERE agent_id = ? AND id = ?').run(rev, this.agentId, page.id)
      const row = this.#row(page.id)
      this.#insertEvent(`shared:${page.id}:${row.revision}:${at}`, `shared: ${page.kind}, ${page.area}`, { v: 1, pageId: page.id, rev: row.revision, status: 'shared',
        devKind: page.kind, area: page.area, fileGlobs: page.fileGlobs, corrects: page.corrects, decidedBy: page.decidedBy, saidAt: page.saidAt, evidence: page.provenance }, page.id, at)
      return { row, closed: edited && this.#row(edited) }
    })
    transaction(this.#index, () => {
      if (closed) this.#putMeta(this.#meta(closed.id), closed)
      this.#putMeta(page, row)
    })
    return row.revision
  }

  /** 다른 컴퓨터에서 닫힌 쪽을 여기서도 닫는다. 받아 둔 글이면 지우고(remove), 여기서 적은 글이면 보관한다. */
  closeElsewhere(id, { remove }) {
    const at = this.#iso()
    transaction(this.#main, () => {
      this.#insertEvent(`shared-closed:${id}:${at}`, '다른 컴퓨터에서 닫힘', { v: 1, closes: id, rev: this.#row(id).revision, status: 'closed' }, id, at)
      if (remove) this.#erase(new Set([id]))
      else this.#archive(id, at)
    })
    if (remove) this.#wipe([id])
    else transaction(this.#index, () => this.#putMeta(this.#meta(id), this.#row(id)))
  }

  /** 이 대화가 받은 뒤에 다른 컴퓨터에서 닫힌 쪽의 id. */
  closedElsewhere(sessionId, agentKey = 'main') {
    return this.#deliveredBefore(this.#main.prepare(`SELECT json_extract(payload_json, '$.closes') AS id, max(occurred_at) AS at FROM agent_wiki_events
      WHERE agent_id = ? AND idempotency_key GLOB 'dev-wiki:shared-closed:*' GROUP BY 1`).all(this.agentId).map(({ id, at }) => [id, at]), sessionId, agentKey)
  }

  /**
   * 지금 보이지 않는 쪽이 여기서 어떻게 닫혔는지: hidden(가림), withdrawn(거둠), forgotten(앱에서 잊음), applied(다른 글에 합침), rejected, archived.
   * missing은 이 정본에 있던 적이 없는 것이고 open은 닫힌 것이 아니다. 앱에서 고치면 새 번호의 쪽이 이으므로 마지막 쪽까지 따라간다.
   */
  closedHere(id) {
    this.#sync()
    const hidden = this.#hidden().ids[id], first = this.#row(id), rev = first?.revision ?? 0
    if (hidden) return { how: 'hidden', at: hidden, rev }
    let row = first
    for (let hop = 0; row?.superseded_by && hop < 64; hop += 1) {
      if (this.#meta(row.superseded_by)?.provenance.directive?.action === 'withdraw') return { how: 'withdrawn', at: row.superseded_at, rev }
      row = this.#row(row.superseded_by)
    }
    if (!row) return { how: this.#metaFromEvent({ id, body: '', revision: 0 }) ? 'forgotten' : 'missing', rev }
    const { correctionState, corrects } = this.#meta(row.id) ?? {}
    const how = ['applied', 'rejected'].includes(correctionState) ? correctionState : row.status === 'superseded' ? 'forgotten' : row.state === 'active' ? 'open' : 'archived'
    return { how, at: row.updated_at, rev, corrects }
  }

  /** 대기 정정을 닫는다. applied: 원문에 반영됨, rejected: 받아들이지 않음. 글은 정본에 보관 상태로 남는다. */
  resolveCorrection(id, outcome) {
    if (this.readOnly) fail('READ_ONLY', '읽기 전용으로 켜져 있어 닫을 수 없어요')
    if (!['applied', 'rejected'].includes(outcome)) fail('INVALID_INPUT', 'applied나 rejected 가운데 하나여야 해요')
    const page = this.getPage(id)
    if (page?.correctionState !== 'pending') fail('NOT_FOUND', '열려 있는 대기 정정이 아니에요')
    if (page.provenance.directive) bad('지시를 닫으려면 명시적인 교체나 철회를 기록해 주세요')
    const at = this.#iso()
    // 정본에 쪽이 따로 없는 정정은 떼면 끝난다.
    if (this.#dropEditorUpdate(id)) return { id, corrects: page.corrects, outcome }
    transaction(this.#main, () => {
      this.#archive(id, at)
      this.#insertEvent(`resolve:${id}:${page.rev}`, `${outcome}: ${page.kind}, ${page.area}`, { v: 1, resolves: id, outcome }, id, at)
    })
    transaction(this.#index, () => this.#putMeta({ ...page, correctionState: outcome }, this.#row(id)))
    return { id, corrects: page.corrects, outcome }
  }

  #setting(key, update) {
    if (update !== undefined) for (const [db, table, name] of [[this.#main, 'agent_wiki_meta', `dev-wiki:${key}`], [this.#index, 'dev_wiki_meta', key]]) {
      if (update === null) db.prepare(`DELETE FROM ${table} WHERE key = ?`).run(name)
      else db.prepare(`INSERT OR REPLACE INTO ${table} (key, value) VALUES (?, ?)`).run(name, update)
    }
    return this.#index.prepare('SELECT value FROM dev_wiki_meta WHERE key = ?').get(key)?.value ?? null
  }

  /** 사람이 켜고 끈 설정은 정본에도 적어 둔다. 보조 기록이 깨져 새로 만들어졌을 때만 거기서 되살린다. */
  #keepSettings() {
    if (this.#setting('settings-kept')) return
    for (const key of SETTINGS) {
      const value = this.#setting(key) ?? this.#main.prepare('SELECT value FROM agent_wiki_meta WHERE key = ?').get(`dev-wiki:${key}`)?.value
      if (value) this.#setting(key, value)
    }
    this.#index.prepare('INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES (?, ?)').run('settings-kept', this.#iso())
  }

  /** 이 위키 데이터 폴더를 쓰는 개발 저장소와 worktree의 공용 설정. */
  decisionRouting(update) {
    const change = update === 'on' || update === 'off'
    if (change && this.readOnly) fail('READ_ONLY', '읽기 전용이라 공용 결정 설정을 바꿀 수 없어요')
    return this.#setting('decision-routing', change ? update : undefined)
  }

  /** 본문을 다시 쓰는 정리 담당의 실행 파일. 훅 명령을 바꾸지 않고 이 위키 데이터 폴더를 쓰는 모든 대화에 적용한다. null이면 끈다. */
  editorProgram(update) {
    if (update !== undefined && this.readOnly) fail('READ_ONLY', '읽기 전용이라 정리 담당 설정을 바꿀 수 없어요')
    // 새로 켰으면 앞서 막힌 것은 지난 일이다. 켜거나 끈 사람에게는 켜 보라고 알리지 않는다.
    if (update !== undefined) {
      this.editorQueue.unblock('claude')
      this.offerOnce('editor')
    }
    return this.#setting('editor-program', update)
  }

  /** 아직 알린 적도 켜 본 적도 없으면 알렸다고 적고 참을 돌려준다. 정본에 적으므로 보조 색인을 새로 만들어도 되풀이하지 않는다. */
  offerOnce(what) {
    const key = `dev-wiki:offered:${what}`
    if (this.readOnly || this.#main.prepare('SELECT 1 FROM agent_wiki_meta WHERE key = ?').get(key)) return false
    const first = this.#main.prepare('INSERT OR IGNORE INTO agent_wiki_meta (key, value) VALUES (?, ?)').run(key, this.#iso()).changes === 1
    return first && !this.#index.prepare(`SELECT 1 FROM ${OFFERED[what]}`).get()
  }

  #routingScope(sessionId, agentKey, channel) {
    const key = this.readOnly ? null : this.#sessionRuleKey(sessionId, channel)
    return key && sha256(JSON.stringify([key, agentKey, this.#epoch(sessionId, agentKey)]))
  }

  routingState(sessionId, agentKey, channel, slot, update) {
    const scope = this.#routingScope(sessionId, agentKey, channel)
    if (!scope) return null
    if (update !== undefined) {
      if (update === null) this.#index.prepare('DELETE FROM wiki_routing_state WHERE scope_key = ? AND slot = ?').run(scope, slot)
      else this.#index.prepare('INSERT OR REPLACE INTO wiki_routing_state VALUES (?, ?, ?, ?)').run(scope, slot, JSON.stringify(update), this.#iso())
      return update
    }
    const saved = parse(this.#index.prepare('SELECT value_json FROM wiki_routing_state WHERE scope_key = ? AND slot = ?').get(scope, slot)?.value_json, null)
    // 어긋난 주제를 이으면 그 대화의 훅이 말마다 멈춘다. 없는 것으로 보고 이번 말에 새로 적게 한다.
    return saved && slot === 'prompt' && !soundTopic(saved) ? null : saved
  }

  /** 같은 앞머리로 적은 최근 칸 100개. 새것부터 온다. */
  routingStates(sessionId, agentKey, channel, prefix) {
    const scope = this.#routingScope(sessionId, agentKey, channel)
    if (!scope) return []
    return this.#index.prepare('SELECT value_json FROM wiki_routing_state WHERE scope_key = ? AND substr(slot, 1, ?) = ? ORDER BY at DESC, rowid DESC LIMIT 100')
      .all(scope, prefix.length, prefix).map(row => parse(row.value_json, null)).filter(Boolean)
  }

  closePromptReceipt(sessionId, agentKey, channel, receipt, missing) {
    return transaction(this.#index, () => {
      const current = this.routingState(sessionId, agentKey, channel, 'receipt')
      if (!current || current.digest !== receipt.digest || current.at !== receipt.at || current.identity !== receipt.identity) return
      this.routingState(sessionId, agentKey, channel, 'receipt', null)
      if (!missing) return
      const remove = this.#index.prepare(`DELETE FROM session_deliveries
        WHERE session_id = ? AND agent_key = ? AND epoch = ? AND item_key = ? AND rev = ? AND channel = 'hook'`)
      const epoch = this.#epoch(sessionId, agentKey)
      for (const [id, rev] of current.pages) remove.run(sessionId, agentKey, epoch, id, rev)
    })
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
    if (this.readOnly || !validHookSession(sessionId) || !this.rootKey || !promptChannels.includes(channel)) return null
    return sha256(JSON.stringify([this.rootKey, channel, sessionId]))
  }

  // 옵트인은 이 사본의 한 대화에만 속한다. 정본, 전달 목록, 다른 기기에 복제하지 않는다.
  #promptKey(sessionId, channel = 'common') {
    if (typeof this.rootKey !== 'string' || !this.rootKey.trim()) return null
    return this.#sessionRuleKey(sessionId, channel)
  }

  codexPromptOptIn(sessionId) {
    const key = this.#promptKey(sessionId)
    if (!key) return false
    return this.#index.prepare('SELECT value FROM dev_wiki_meta WHERE key = ?').get('codex-prompt:' + key)?.value === 'on'
  }

  /** 조회 명령용. 동의가 없는 것과 읽지 못한 것을 구분하도록 오류를 그대로 던진다. 훅은 읽지 못하면 동의가 없다고 보는 *PromptSince를 쓴다. */
  readPromptConsent(sessionId, channel) {
    if (channel === 'common') return this.codexPromptOptIn(sessionId)
    const key = this.#promptKey(sessionId, channel)
    return key !== null && this.#promptSince(key, this.#now(), channel) !== null
  }

  #promptSince(key, now, channel = 'common') {
    const since = promptSince(this.#index.prepare(PROMPT_CONSENT).get(...promptConsentKeys(key, channel)), now)
    return channel !== 'common' && since === 'legacy' ? null : since
  }

  codexPromptSince(sessionId) {
    try {
      const key = this.#promptKey(sessionId)
      return key ? this.#promptSince(key, this.#now()) : null
    } catch { return null }
  }

  antigravityPromptSince(sessionId) { return this.#localPromptSince(sessionId, 'antigravity') }
  claudePromptSince(sessionId) { return this.#localPromptSince(sessionId, 'claude') }

  #localPromptSince(sessionId, channel) {
    try {
      const key = this.#promptKey(sessionId, channel)
      return key ? this.#promptSince(key, this.#now(), channel) : null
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
    this.#setPromptOptIn(sessionId, enabled, 'common')
  }

  // 로컬 대조만 허용한다. 결정 모델을 켜거나 Codex의 동의를 빌리지 않는다.
  setAntigravityPromptOptIn(sessionId, enabled) {
    this.#setPromptOptIn(sessionId, enabled, 'antigravity')
  }

  setClaudePromptOptIn(sessionId, enabled) {
    this.#setPromptOptIn(sessionId, enabled, 'claude')
  }

  #setPromptOptIn(sessionId, enabled, channel) {
    const key = this.#promptKey(sessionId, channel)
    const name = { common: 'Codex', antigravity: 'Antigravity', claude: 'Claude Code' }[channel]
    if (!key || typeof enabled !== 'boolean') fail('INVALID_INPUT', '저장할 수 있는 ' + name + ' 대화가 필요해요')
    const [sinceKey, optKey] = promptConsentKeys(key, channel)
    transaction(this.#index, () => {
      if (enabled) {
        if (channel === 'common' ? this.codexPromptOptIn(sessionId) : this.#localPromptSince(sessionId, channel)) return
        const now = this.#now()
        const since = Number.isSafeInteger(now) ? new Date(now).toJSON() : null
        if (!validTraceTime(since)) fail('INVALID_INPUT', '동의 시작 시각을 확인할 수 없어요')
        // 동의 철회와 재허용 사이에 같은 요청이 끝나도 이전 동의로 준비한 기록은 복원하지 않는다.
        this.#index.prepare(`INSERT OR IGNORE INTO session_prompt_exclusions (serial)
          SELECT serial FROM session_prompt_heads WHERE context_key = ?`).run(key)
        this.#index.prepare("INSERT OR REPLACE INTO dev_wiki_meta (key, value) VALUES (?, 'on'), (?, ?)").run(optKey, sinceKey, since)
      } else {
        this.#conditionProofs.delete(key)
        this.#fenceConditions(key, channel, new Date(this.#now()).toJSON(), true)
        this.#index.prepare('DELETE FROM dev_wiki_meta WHERE key IN (?, ?)').run(optKey, sinceKey)
        this.#index.prepare('DELETE FROM session_prompt_traces WHERE context_key = ?').run(key)
        this.#index.prepare(`DELETE FROM session_prompt_exclusions WHERE serial IN (
          SELECT serial FROM session_prompt_heads WHERE context_key = ?)`).run(key)
      }
    })
  }

  // 같은 시각에 같은 지시를 반복해도 직접 요청마다 새 번호를 받는다.
  beginPrompt(sessionId, channel, input) {
    return this.beginDirectPrompt(sessionId, channel, input).serial
  }

  beginDirectPrompt(sessionId, channel, input, previousAnswer) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return { serial: null, confirmed: false }
    this.#conditionProofs.delete(key)
    const standalone = !this.#index.isTransaction && channel === 'common'
    const proof = standalone && input && this.#promptKey(sessionId) === key && promptProof(sessionId, input)
    let confirmed = false
    const begin = () => {
      const now = this.#now()
      const at = this.#iso(now)
      if (previousAnswer) {
        const head = this.#promptHead(key, now)
        confirmed = !!head && !!this.#index.prepare('SELECT 1 FROM session_wiki_confirmations WHERE serial = ? AND answer_hash = ?')
          .get(head.serial, sha256(previousAnswer.trim()))
      }
      const { serial } = this.#index.prepare(`INSERT OR REPLACE INTO session_prompt_heads (context_key, at)
        VALUES (?, ?) RETURNING serial`).get(key, at)
      this.#fenceConditions(key, channel, at)
      if (proof) {
        const since = this.#promptSince(key, now)
        if (since !== null) Object.assign(proof, { since, serial, at })
      }
      return serial
    }
    const serial = standalone || (previousAnswer && !this.#index.isTransaction) ? transaction(this.#index, begin) : begin()
    if (proof?.serial === serial) {
      if (this.#conditionProofs.size >= PROMPT_TRACE_LIMIT) this.#conditionProofs.delete(this.#conditionProofs.keys().next().value)
      this.#conditionProofs.set(key, proof)
    }
    return { serial, confirmed }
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

  #promptHead(key, now = this.#now(), maxAge = FEEDBACK_CUE_TTL) {
    const row = this.#index.prepare('SELECT serial, at FROM session_prompt_heads WHERE context_key = ?').get(key)
    if (!row || !Number.isSafeInteger(row.serial) || row.serial < 1 || !validTraceTime(row.at)) return null
    const age = now - Date.parse(row.at)
    return age >= 0 && age <= maxAge ? row : null
  }

  // 호출자가 고정 프로필에서 구한 범위만 받는다. 공용 설정으로 켠 모델은 대화별 동의가 아니다.
  #promptTraceKey(sessionId, scope, channel) {
    return observationScope(scope) ? this.#promptKey(sessionId, channel) : null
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

  recordPromptTrace(sessionId, scope, input, channel = 'common') {
    try {
      if (this.readOnly || !input || typeof input !== 'object' || isProxy(input) || Array.isArray(input)) return false
      const key = this.#promptKey(sessionId, channel)
      if (!key) return false
      const candidate = this.#conditionProofs.get(key)
      const proof = candidate && candidate.serial === Object.getOwnPropertyDescriptor(input, 'serial')?.value ? candidate : null
      if (proof) this.#conditionProofs.delete(key)
      if (this.#index.isTransaction || !observationScope(scope)) return false
      const fields = conditionFields(input, [...traceInputKeys, 'cursor', 'editions'])
      if (!traceInputKeys.every(field => Object.hasOwn(fields, field)) || !validTraceTurn(fields.turnId)
        || !validTraceFields(fields)) return false
      const { turnId, cursor, serial, promptHash, textHash, route, pick_s1, pick_s2, classify_turn, selected, included } = fields
      if ('cursor' in input && (!Number.isSafeInteger(cursor) || cursor < 1 || turnId === null)) return false
      const turnHash = turnId === null ? null : traceTurnHash(scope, sessionId, turnId)
      let editionJson
      if ('editions' in input) {
        const editions = traceEditions(fields.editions, included)
        if (!turnHash || !textHash || !editions) return false
        editionJson = JSON.stringify(editions)
        if (Buffer.byteLength(editionJson) > PROMPT_EDITION_BYTES) return false
      }
      return transaction(this.#index, () => {
        const now = this.#now()
        const since = this.#promptSince(key, now, channel)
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
        if (cursor !== undefined) {
          const saved = this.#index.prepare(`INSERT INTO session_prompt_cursors (context_key, serial, scope_hash, cursor)
            VALUES (?, ?, ?, ?)`).run(key, serial, scope, cursor)
          if (saved.changes !== 1) fail('WIKI_WRITE_FAILED', '준비 기록과 위치를 함께 저장할 수 없어요')
          if (firstTrace && proof.serial === serial) this.#linkSavedConditions(key, proof, {
            scope, since, at: head.at, preparedAt, promptHash, turnHash, textHash, cursor,
          })
        }
        if (editionJson) {
          const binding = editionBinding(key, scope, { ...fields, at: head.at, preparedAt, turnHash }, editionJson)
          const saved = this.#index.prepare(`INSERT INTO session_prompt_editions
            (context_key, serial, scope_hash, editions_json, binding_hash) VALUES (?, ?, ?, ?, ?)`)
            .run(key, serial, scope, editionJson, binding)
          if (saved.changes !== 1) fail('WIKI_WRITE_FAILED', '준비 기록과 위키 판 목록을 함께 저장할 수 없어요')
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
      const fields = options && typeof options === 'object' && !isProxy(options) && !Array.isArray(options)
      const channel = fields && Object.hasOwn(options, 'channel')
        ? Object.getOwnPropertyDescriptor(options, 'channel')?.value : 'common'
      if (!promptChannels.includes(channel)) return []
      const key = this.#promptTraceKey(sessionId, scope, channel)
      if (!key) return []
      const now = this.#now()
      if (!Number.isSafeInteger(now) || this.#index.prepare("PRAGMA main.table_list('session_prompt_traces')").get()?.type !== 'table') return []
      // 구버전 색인은 그대로 읽는다. 손상된 큰 정수도 JS로 변환하기 전에 제외한다.
      const hints = this.#index.prepare("PRAGMA main.table_list('session_prompt_cursors')").get()?.type === 'table'
      const position = hints ? `CASE WHEN typeof(c.cursor) = 'integer' AND c.cursor BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER}
        THEN c.cursor END` : 'NULL'
      const requested = name => fields && Object.getOwnPropertyDescriptor(options, name)?.value === true
      const conditions = channel === 'common' && hints && requested('includeConditions') && hasTraceChild(this.#index, 'session_prompt_conditions')
      const editions = requested('includeEditions') && hasTraceChild(this.#index, 'session_prompt_editions')
      // 동의와 해당 범위의 준비 기록을 한 번에 읽는다. 조회 결과에 대화 키나 범위 지문을 섞지 않는다.
      const read = (withConditions, withEditions) => {
        try {
          return this.#index.prepare(`SELECT legacy, since, ${PREPARED_TRACE_COLUMNS}, ${position} AS cursor
            ${withConditions ? SAVED_COLUMNS : ''} ${withEditions ? EDITION_COLUMNS : ''}
            FROM (${PROMPT_CONSENT}) AS consent CROSS JOIN main.session_prompt_traces
            ${hints ? 'LEFT JOIN main.session_prompt_cursors AS c USING (context_key, serial, scope_hash)' : ''}
            ${withConditions ? 'LEFT JOIN main.session_prompt_conditions AS s USING (context_key, serial, scope_hash)' : ''}
            ${withEditions ? 'LEFT JOIN main.session_prompt_editions AS e USING (context_key, serial, scope_hash)' : ''}
            WHERE context_key COLLATE BINARY = ? AND scope_hash COLLATE BINARY = ? AND at > ?
            ORDER BY serial DESC LIMIT ?`).all(...promptConsentKeys(key, channel), key, scope, promptTraceCutoff(now), PROMPT_TRACE_LIMIT)
        } catch { return null }
      }
      // 한 부가 표가 손상돼도 다른 쪽과 준비 행을 살린다.
      let rows = read(conditions, editions)
      if (!rows && conditions && editions) rows = read(true, false) ?? read(false, true)
      if (!rows && (conditions || editions)) rows = read(false, false)
      if (!rows) return []
      const start = promptSince(rows[0], now)
      if (start === null || (channel !== 'common' && start === 'legacy')) return []
      let previous = Infinity
      const traces = []
      for (const { legacy, since, cursor, saved_at, deadline, tier, editions_json, binding_hash, ...row } of rows) {
        if (!validPreparedTrace(row, now) || row.serial >= previous) return []
        previous = row.serial
        if (row.turnHash !== null && cursor !== null) row.cursor = cursor
        if (saved_at) {
          const saved = savedConditions(row, saved_at, deadline, tier)
          if (saved) row.saved = saved
        }
        if (editions_json) {
          const list = readEditions(key, scope, row, editions_json, binding_hash)
          if (list) row.editions = list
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

  // Antigravity Stop에는 요청 번호와 본문이 없을 수 있어 그 대화의 실제 요청과 묶는다.
  #answerScope(sessionId, channel, turnId, prompt) {
    if (channel !== 'antigravity') return this.#feedbackScope(sessionId, channel, turnId)
    if (typeof prompt !== 'string' || !prompt.trim()) return null
    return this.#feedbackScope(sessionId, channel, JSON.stringify([turnId, prompt.trim()]))
  }

  prepareAnswerCheck(sessionId, channel, turnId, serial, candidate, prompt) {
    const scope = this.#answerScope(sessionId, channel, turnId, prompt)
    if (!scope || !Number.isSafeInteger(serial)) return
    const number = candidate?.split(':')[1]
    this.#index.prepare('INSERT OR IGNORE INTO session_answer_checks (serial, turn_hash, candidate_no) SELECT serial, ?, ? FROM session_prompt_heads WHERE context_key = ? AND serial = ?')
      .run(scope.turnHash, number ? Number(number) : null, scope.key, serial)
    this.#index.prepare('INSERT OR IGNORE INTO session_answer_review_state (serial, prompt_hash) SELECT serial, ? FROM session_answer_checks WHERE serial = ?')
      .run(typeof prompt === 'string' ? sha256(prompt.trim()) : null, serial)
  }

  clearAnswerCheck(sessionId, channel, unnumberedOnly) {
    const key = this.#sessionRuleKey(sessionId, channel)
    if (!key) return
    this.#index.prepare('DELETE FROM session_wiki_confirmations WHERE serial = (SELECT serial FROM session_prompt_heads WHERE context_key = ?)').run(key)
    this.#index.prepare('DELETE FROM session_answer_checks WHERE serial = (SELECT serial FROM session_prompt_heads WHERE context_key = ?) AND (? = 0 OR turn_hash IS NULL)')
      .run(key, Number(unnumberedOnly))
  }

  #answerHead(sessionId, channel, turnId, latest) {
    const scope = this.#answerScope(sessionId, channel, turnId, latest?.prompt)
    if (!scope) return null
    // 번호나 Antigravity의 입력이 일치하는 긴 작업은 만료되기 전까지 점검한다.
    const head = this.#promptHead(scope.key, this.#now(), scope.turnHash ? OBSERVATION_DAYS * 86_400_000 : FEEDBACK_CUE_TTL)
    if (!head || (latest?.answered !== undefined && latest.answered < Date.parse(head.at))) return null
    return this.#index.prepare(`SELECT a.serial, a.candidate_no, s.prompt_hash, s.answer_hash,
      s.continued, s.revised, s.tool_used, s.reasons_json
      FROM session_answer_checks a LEFT JOIN session_answer_review_state s USING (serial)
      WHERE a.serial = ? AND a.turn_hash IS ?`).get(head.serial, scope.turnHash) ?? null
  }

  answerReviewState(sessionId, channel, turnId, latest, prompt) {
    const row = this.#answerHead(sessionId, channel, turnId, latest)
    if (!row) return null
    const verifiedPrompt = typeof prompt === 'string' && !!row.prompt_hash && sha256(prompt.trim()) === row.prompt_hash
    return { serial: row.serial, answerHash: row.answer_hash, verifiedPrompt,
      continued: row.continued ?? 0, revised: !!row.revised, toolUsed: !!row.tool_used, reasons: JSON.parse(row.reasons_json ?? '[]') }
  }

  markAnswerReviewTool(sessionId, channel, turnId, prompt) {
    const row = this.#answerHead(sessionId, channel, turnId, { prompt })
    if (row?.answer_hash && !row.tool_used) {
      this.#index.prepare('UPDATE session_answer_review_state SET tool_used = 1 WHERE serial = ? AND answer_hash = ?')
        .run(row.serial, row.answer_hash)
    }
  }

  t3AnswerReviewState({ scope, anchor }) {
    const row = this.#index.prepare('SELECT * FROM t3_answer_review_state WHERE scope_hash = ?').get(scope)
    const current = row?.anchor_hash === anchor ? row : null
    return { prior: row, answerHash: current?.answer_hash, runHash: current?.run_hash,
      continued: current?.continued ?? 0, revised: !!current?.revised, toolUsed: !!current?.tool_used,
      reasons: JSON.parse(current?.reasons_json ?? '[]') }
  }

  markT3AnswerReviewTool({ scope, anchor }) {
    this.#index.prepare('UPDATE t3_answer_review_state SET tool_used = 1 WHERE scope_hash = ? AND anchor_hash = ? AND tool_used = 0')
      .run(scope, anchor)
  }

  takeT3AnswerReview({ scope, anchor, run }, state, answerHash, result) {
    return transaction(this.#index, () => {
      const current = this.t3AnswerReviewState({ scope, anchor })
      if (JSON.stringify(current.prior) !== JSON.stringify(state.prior)) return false
      const now = this.#now()
      this.#index.prepare('DELETE FROM t3_answer_review_state WHERE at < ?').run(now - OBSERVATION_DAYS * 86_400_000)
      const reasons = result.reason ? [...current.reasons, result.reason] : current.reasons
      this.#index.prepare(`INSERT OR REPLACE INTO t3_answer_review_state
        (scope_hash, anchor_hash, run_hash, answer_hash, at, continued, revised, tool_used, reasons_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(scope, anchor, run, answerHash, now,
        current.continued + Number(!!result.reason), Number(current.revised || !!result.revise),
        Number(current.toolUsed && !result.reason && !result.revise), JSON.stringify(reasons))
      return true
    })
  }

  // 모델을 기다리는 동안 새 요청이나 다른 종료가 들어오면 앞선 판정은 버린다.
  takeAnswerCheck(sessionId, channel, turnId, latest, remind, confirmation, review) {
    return transaction(this.#index, () => {
      const row = this.#answerHead(sessionId, channel, turnId, latest)
      if (!row || (review && (review.serial !== row.serial || review.previousHash !== row.answer_hash))) return null
      const unrecorded = !row.revised && !!row.candidate_no && this.feedback.unrecorded(sessionId, row.candidate_no, remind)
      if (review && (review.reason || review.revise || (remind && unrecorded))) {
        const reasons = JSON.parse(row.reasons_json ?? '[]')
        if (review.reason) reasons.push(review.reason)
        this.#index.prepare(`INSERT INTO session_answer_review_state
          (serial, answer_hash, continued, revised, tool_used, reasons_json) VALUES (?, ?, ?, ?, 0, ?)
          ON CONFLICT(serial) DO UPDATE SET answer_hash = excluded.answer_hash, continued = excluded.continued,
            revised = excluded.revised, tool_used = 0, reasons_json = excluded.reasons_json`)
          .run(row.serial, review.answerHash, (row.continued ?? 0) + Number(!!review.reason),
            Number(!!(row.revised || review.revise || (remind && unrecorded))), JSON.stringify(reasons))
      } else {
        this.#index.prepare('DELETE FROM session_answer_checks WHERE serial = ?').run(row.serial)
      }
      if (confirmation && !unrecorded) {
        this.#index.prepare('INSERT OR REPLACE INTO session_wiki_confirmations (serial, answer_hash) VALUES (?, ?)').run(row.serial, sha256(confirmation.trim()))
      }
      return { unrecorded }
    })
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
    const key = this.#promptKey(sessionId)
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
          if (agent_key === '#test-requested') activity.requests.push({ file, rev })
          else activity.edits.push({ file, rev, ...(agent_key === '#test-shell' && { shell: true }) })
        }
      }
      return activity
    }
    const { kind, files } = event ?? {}
    if (!['edit', 'shell', 'requested'].includes(kind) || !Array.isArray(files)) return read()
    const targets = new Set(files.filter(isActivityPath).map(file => file.normalize('NFC')))
    if (kind === 'requested' && files.length === 0) targets.add('')
    if (!targets.size) return read()

    return transaction(this.#index, () => {
      // 만료 뒤 요청만 남았어도 그 판을 다시 쓰지 않는다. 같은 시각이나 시계
      // 역행에도 갱신 순서를 유지하도록 기존 행을 지우고 마지막에 넣는다.
      const { current } = this.#index.prepare(`SELECT COALESCE(MAX(rev), 0) AS current FROM session_deliveries
        WHERE ${TEST_ACTIVITY_SCOPE}`).get(key)
      const rev = kind === 'requested' ? current : current + 1
      const agent = '#test-' + kind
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
      return { id, kind: prior ? 'replace' : 'current', summary: row.summary, until: row.expires_at, saidAt: meta.saidAt }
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
      const told = this.#index.prepare('INSERT OR REPLACE INTO session_deliveries (session_id, agent_key, epoch, item_key, rev, channel, at) VALUES (?, ?, ?, ?, 1, ?, ?)')
      const sent = new Set()
      for (const { id, channel } of this.#changedReceipts(sessionId, agentKey)) {
        const change = this.#latestDirective(id, revoked)
        if (!change || (change.kind === 'current' && channel !== 'directive-compact') || channel === 'directive-' + change.kind) continue
        if (!sent.has(change.id) && !include(change)) continue
        sent.add(change.id)
        const next = change.kind === 'current' ? 'hook' : change.kind === 'replace' ? 'directive-closed' : 'directive-' + change.kind
        mark.run(next, sessionId, agentKey, epoch, id)
        told.run(sessionId, agentKey, epoch, TOLD + id, channel, this.#iso()) // 이 알림까지 되감으면 앞의 상태로 되돌린다.
        if (change.kind === 'replace') put.run(sessionId, agentKey, epoch, change.id, this.#iso())
      }
    })
  }

  /** 이 작업자의 지금 구간이 열린 때(밀리초). 여는 훅 없이 받은 것만 있으면 처음 받은 때, 아무것도 받지 않았으면 0. */
  epochStart(sessionId, agentKey) {
    const { at } = this.#index.prepare(`SELECT COALESCE((SELECT updated_at FROM session_state WHERE session_id = ?1 AND agent_key = ?2),
      (SELECT MIN(at) FROM session_deliveries WHERE session_id = ?1 AND agent_key = ?2)) AS at`).get(sessionId, agentKey)
    return at ? Date.parse(at) : 0
  }

  /**
   * 새 구간을 연다. 요약(compact) 뒤에는 앞서 붙인 글이 문맥에서 사라졌으므로 처음부터 다시 붙일 수 있어야 한다.
   * 요약의 때(after)를 주면 그 뒤에 이미 연 구간은 그대로 두고 null을 돌려준다. 요약 뒤에 받은 글은 새 구간에도 남는다.
   */
  newEpoch(sessionId, agentKey = 'main', { compact = false, after } = {}) {
    return transaction(this.#index, () => {
      if (after && this.epochStart(sessionId, agentKey) >= after) return null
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
      if (after) this.#index.prepare('UPDATE OR IGNORE session_deliveries SET epoch = ? WHERE session_id = ? AND agent_key = ? AND epoch = ? AND at > ?')
        .run(epoch, sessionId, agentKey, epoch - 1, new Date(after).toISOString())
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

  /** 사람이 되감아 사라진 구간에 본 대화가 받은 것을 장부에서 빼고, 뺀 것의 이름을 돌려준다. */
  forgetRewound(sessionId, spans) {
    return transaction(this.#index, () => {
      const remove = this.#index.prepare("DELETE FROM session_deliveries WHERE session_id = ? AND agent_key = 'main' AND at > ? AND at <= ? RETURNING item_key AS key, channel")
      const restore = this.#index.prepare("UPDATE session_deliveries SET channel = ? WHERE session_id = ? AND agent_key = 'main' AND item_key = ? AND rev = 1")
      const gone = spans.flatMap(({ from, until }) => remove.all(sessionId, new Date(from).toISOString(), new Date(until).toISOString()))
      for (const { key, channel } of gone) if (key.startsWith(TOLD)) restore.run(channel, sessionId, key.slice(TOLD.length))
      return gone.map(({ key }) => key)
    })
  }

  /** 이 대화에 그때 붙어 있던 쪽의 id. 요약되기 전에 붙은 것은 세지 않는다. */
  attachedBefore(sessionId, at) {
    return this.#index.prepare(`SELECT DISTINCT p.id FROM session_deliveries d JOIN dev_wiki_pages p ON p.id = d.item_key
      WHERE d.session_id = ?1 AND d.agent_key = 'main' AND d.at < ?2
        AND d.epoch = (SELECT max(epoch) FROM session_deliveries WHERE session_id = ?1 AND agent_key = 'main' AND at < ?2)`).all(sessionId, at).map(({ id }) => id)
  }

  deliveries(sessionId, agentKey = 'main') {
    return this.#index.prepare("SELECT item_key AS key, rev, channel FROM session_deliveries WHERE session_id = ? AND agent_key = ? AND epoch = ? AND channel NOT IN ('question-topic','context-cursor','startup-cursor') ORDER BY at, rowid")
      .all(sessionId, agentKey, this.#epoch(sessionId, agentKey)).map(row => ({ ...row }))
  }

  /** 이 기기의 모든 대화에서 엔진별 상태를 확인한 최근 기록. 출력이나 수신을 보장하지 않는다. */
  engineReceipts() {
    // 읽기 전용 사본은 대화 기록을 복사하지 않는다. 기존 색인에서 시각만 집계한다.
    let reader
    try {
      if (this.readOnly) {
        const { rootDir, indexPath, oldIndexPath } = this.#paths
        reader = openExistingReadOnlyIndex({ rootDir, indexPath: fs.existsSync(indexPath) ? indexPath : oldIndexPath }, 'session_deliveries')
      }
      const rows = (reader ?? this.#index).prepare(`SELECT item_key AS key, MAX(at) AS at FROM session_deliveries
        WHERE item_key IN ('now:engine:codex', 'now:engine:claude', 'now:engine:antigravity') GROUP BY item_key`).all()
      // 손상된 시각은 해당 엔진만 미확인으로 둔다. 원문을 출력하거나 시각으로 변환하지 않는다.
      return new Map(rows.map(({ key, at }) => [key.slice(11), validTraceTime(at) ? at : null]))
    } catch (error) {
      if (!this.readOnly) throw error
      return null // 색인을 확인하지 못한 경우와 조회 결과가 비어 있는 경우를 구별한다.
    } finally { reader?.close() }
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
      this.#index.prepare('DELETE FROM wiki_routing_state WHERE at < ?').run(before)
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
      this.#index.prepare('DELETE FROM session_prompt_heads WHERE at < ? AND (at <= ? OR NOT EXISTS (SELECT 1 FROM session_answer_checks a WHERE a.serial = session_prompt_heads.serial AND a.turn_hash IS NOT NULL))')
        .run(promptCutoff, promptTraceCutoff(now))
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
    const rebuilt = this.#setting('rebuilt-at')
    return {
      ...(rebuilt && { indexRebuiltAt: rebuilt }), agentId: this.agentId, schemaVersion: MAIN_SCHEMA_VERSION, main: check(this.#main), index: check(this.#index), pages: pages.length,
      pending: pages.filter(page => page.correctionState === 'pending').length, forgottenSeeds: this.#index.prepare('SELECT count(*) AS n FROM dev_wiki_forgotten').get().n,
    }
  }
}

function toMeta(row, fileGlobs) {
  const meta = {
    id: row.id, kind: row.kind, area: row.area, readWhen: row.read_when, aliases: parse(row.aliases_json, []), pairedTests: parse(row.paired_tests_json, []),
    sources: parse(row.sources_json, []), provenance: parse(row.provenance_json, {}), authoredBy: row.authored_by, decidedBy: row.decided_by, saidAt: row.said_at,
    corrects: row.corrects, correctionState: row.correction_state, replacedBy: row.replaced_by, docStatus: row.doc_status, rankTier: row.rank_tier,
    pinned: row.pinned === 1, rev: row.rev, contentHash: row.content_hash, appEdited: row.app_edited === 1, fileGlobs,
  }
  // 앞 판은 전하기만 한 말도 사람이 정했다고 적었다. 그때 적힌 쪽도 같게 읽는다.
  return hearsay(meta) ? { ...meta, decidedBy: null, saidAt: null } : meta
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
  const carry = ids('carry')
  if (!applies.length) bad('applies에 이번에 옮길 대기 정정을 적어 주세요')
  if (new Set([...applies, ...keep, ...carry]).size !== applies.length + keep.length + carry.length) bad('같은 정정을 applies, keep, carry에 중복해 적을 수 없어요')
  const title = cleanText(input.title, 160, line)
  return {
    targetId: input.targetId, baseRev: input.baseRev, applies, keep, ...(carry.length ? { carry } : {}), ...(title ? { title } : {}), note: required(input, 'note', 2000), body: required(input, 'body', 16_000), why: required(input, 'why', 1000, line),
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

/** 그 자리에서 고쳐지는 쪽에 요지 말고 더 적힌 것. 끝의 까닭, 근거, 읽을 때는 고칠 때마다 새로 적으므로 뺀다. 정리 담당이 고친 쪽은 요지와 본문을 따로 써서 본문 전체가 그것이다. */
function detailOf({ authoredBy, summary, body }) {
  if (authoredBy !== 'ai') return ''
  const end = body.lastIndexOf('\n까닭: '), text = (end < 0 ? body : body.slice(0, end)).trim()
  const letters = part => part.replace(/[^\p{L}\p{N}]+/gu, ''), same = part => letters(part) === letters(summary)
  const first = text.search(/\n\n|$/)
  return same(text) ? '' : same(text.slice(0, first)) ? text.slice(first).trim() : text
}

function composeBody({ note, body, why, readWhen, evidence }, corrected) {
  const relayed = evidence.kind === 'said' && !evidence.verified
  const label = relayed ? 'AI가 전한 말' : { said: '사람이 한 말', repo_doc: '저장소 문서', code: '코드', merge: '병합' }[evidence.kind]
  const rest = body && sayOnce(note, body)
  const where = [evidence.path && (evidence.lines ? `${evidence.path}:${evidence.lines}` : evidence.path), evidence.commit && `커밋 ${evidence.commit}`, evidence.pr && `PR ${evidence.pr}`].filter(Boolean).join(', ')
  return [
    ...(evidence.directive ? [`지시 범위: ${evidence.directive.scope} (${evidence.directive.purpose})${evidence.directive.until ? `, 기한: ${evidence.directive.until}` : ''}`] : []),
    note, ...(rest ? ['', rest] : []), '',
    `까닭: ${why}`, `근거: ${label}${where ? ` ${where}` : ''}${evidence.record === 'missing' ? ' (대화 기록에서 찾지 못함)' : relayed ? ' (사람의 말과 대조하지 않음)' : !evidence.verified ? '' : evidence.record ? ' (원문과 대조함)' : ' (대화 기록과는 대조하지 못함)'}`, `읽을 때: ${readWhen}`,
    ...(corrected ? [`바로잡는 쪽: ${corrected.id} (${corrected.rev}판을 읽고 씀)`] : []),
  ].join('\n')
}
