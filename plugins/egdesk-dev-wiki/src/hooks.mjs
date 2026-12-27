// 여섯 시점에 필요한 글을 붙인다. 기본은 로컬이며 공용 스위치는 질문과 위임, 대화별 동의는 직접 질문에서만 앱의 중계를 쓴다.
// 어떤 고장에도 빈 글을 돌려주고(명령줄은 종료 코드 0), 도구를 막거나 바꾸는 답은 하지 않는다. 사람이 한 말과 작업 지시문은 저장하지 않는다.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { openDevWikiStore, validHookSession } from './store.mjs'
import { storagePaths } from './schema.mjs'
import { indexRepo, rootKeyOf } from './indexer.mjs'
import { capabilityDeliveryScope, findRepo, locateFile } from './readers.mjs'
import { capabilityContext, capabilityTopics } from './capability-evidence.mjs'
import { questionContext, startupContext } from './ontology-context.mjs'
import { assignedTopic, isNoise, isT3Schedule, matchFiles, selectAssignmentPages, selectPages, spoken, withPending } from './selector.mjs'
import { renderAssignment, renderContext, staleNotes, testCommands } from './formatter.mjs'
import { testRequest } from './test-outcome.mjs'
import { cleanText, clip, containsSecret } from './sanitizer.mjs'
import { hasAssistantCitation, hasIndirectNotice, indirectAuthor, readConversation, relayedMessage, scheduledOrQuoted } from './conversation.mjs'
import { citationFeedback, splitSpeechPieces } from './speech-pieces.mjs'
import { approvedBy, approvedLineIn } from './corrections.mjs'
import { evaluateTurn, noteFor } from './feedback-tracker.mjs'
import { actionGuidance, beforeActionGuidance, directFeedbackGuidance, feedbackCue, questionGuidance, resourceInstruction, workingPrinciple } from './resource-guidance.mjs'
import { resolveActionDirective, resolveDeadlineDirective, resolveWorkerDirective, splitWorkingInstructions, workerDelegationCheck, workerNotice } from './directive-context.mjs'
import { BROKEN, codexPromptMode, createDecider } from './selector-decision.mjs'
import { promptDigest, tracePreparation } from './prompt-trace.mjs'

const LIMIT = { SessionStart: 4500, UserPromptSubmit: 8000, file: 4000, Bash: 2000, SubagentStart: 6000, short: 1000 }
const NOTE_LIMIT = 900
const MORE_CHANGES = '아직 전달하지 못한 지시 변경이 있습니다. 이전 조건을 적용하기 전에 변경 내용을 확인하세요.'
const OUTSIDE_CHANGE = '위키 지시가 변경됐습니다. 이전 조건을 적용하기 전에 원래 작업 폴더에서 최신 지시를 확인하세요.'
/** Stop 안내는 작업자끼리 공유하되 실제 편집 판과 작업 폴더를 구별한다. */
const stopLedger = (store, channel) => '#edits:' + (channel ?? 'common') + ':' + store.rootKey
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']
const SHELL_TOOLS = ['Bash', 'shell', 'local_shell', 'exec_command']
const SEPARATE_ASSIGNMENTS = ['mcp__t3_code_direct__delegate_task', 'followup_task', 'mcp__t3_code__t3_thread_send']
const DIRECT_TOOL_ALIASES = new Map([
  ['mcp__t3_code_direct.delegate_task', 'mcp__t3_code_direct__delegate_task'],
  ['mcp__t3_code.t3_thread_send', 'mcp__t3_code__t3_thread_send'],
])
const AGENT_TOOLS = ['Agent', 'Task', 'spawn_agent', ...SEPARATE_ASSIGNMENTS]

// 큰 행동. 줄 처음이나 이어 붙인 명령의 처음에 있을 때만 본다(따옴표 안의 글이나 검색어에는 걸리지 않게).
const START = String.raw`(?:^|[;&|(\n])\s*(?:(?:sudo|env|time|command|nohup)\s+)*(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)*`
const GIT = String.raw`git(?:\s+-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|\s+--?[\w-]+(?:=\S+)?)*\s+`
const ACTIONS = [
  ['commit', '커밋', `${GIT}commit\\b`], ['push', '올리기(push)', `${GIT}push\\b`], ['pr', 'PR', String.raw`gh\s+pr\s+(?:create|merge|edit|ready)\b`],
  ['install', '설치', String.raw`(?:(?:ba|z|da)?sh\s+)?\S*(?:un)?install\.sh\b`],
  ['test', '시험', String.raw`(?:(?:\S*\/)?node|"?\$\{?\w*NODE\w*\}?"?)\s[^;&|\n]*--test\b|(?:npm|pnpm|yarn)\s+(?:run\s+)?test\b|cargo\s+test\b`],
  ['build', '빌드', String.raw`cargo\s+build\b|(?:npm|pnpm|yarn)\s+run\s+build\b`],
].map(([kind, label, pattern]) => ({ kind, label, pattern: new RegExp(`${START}(?:${pattern})`) }))

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

/** 이 도구가 만지는 파일. */
function filesOf(tool, input) {
  if (tool === 'apply_patch') return [...String(input.command ?? input.input ?? input.patch ?? '').matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+?)\s*$/gm)].map(match => match[1])
  return [input.file_path ?? input.notebook_path ?? input.path].filter(value => typeof value === 'string' && value)
}
const commandOf = input => (Array.isArray(input.command) ? input.command.join('\n') : typeof input.command === 'string' ? input.command : typeof input.cmd === 'string' ? input.cmd : '')

// 도구가 따로 지정한 실행 폴더가 있으면 그 폴더에서 상대 경로를 푼다.
// 불명확한 폴더를 세션 시작 폴더로 추정하면 다른 사본의 실측이 붙을 수 있다.
function shellDirectory(input, cwd) {
  const dirs = ['workdir', 'cwd', 'Cwd', 'WorkingDirectory'].filter(key => input[key] != null)
  if (!dirs.length) return cwd
  let actual
  for (const key of dirs) {
    const value = input[key]
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null
    // POSIX resolves "link/.." against the link target before taking its parent.
    const dir = realpathSync.native(path.isAbsolute(value) ? value : cwd + path.sep + value)
    if (!statSync(dir).isDirectory() || (actual && actual !== dir)) return null
    actual = dir
  }
  return actual
}
/** 셸 명령에 적힌 파일 이름. Codex는 파일을 여는 도구가 따로 없어 셸로 읽는다. */
const filesInCommand = command => [...command.slice(0, 20_000).matchAll(/"([^"\n]+)"|'([^'\n]+)'|([^\s"';|&<>()]+)/g)].map(match => match[1] ?? match[2] ?? match[3])
  .filter(word => /[./]/.test(word) && /[^./]/.test(word) && !word.startsWith('-') && !word.includes('://') && word.length < 500).slice(0, 40)

// 정정 화면의 검증된 요지만 쓴다. 발언, 이전 본문, 내부 식별자와 근거 칸은 옮기지 않는다.
function directiveNotice({ kind, summary, until }) {
  if (kind === 'withdraw') return '앞서 받은 위키 지시는 철회되어 효력이 끝났습니다. 같은 범위에 이전 조건을 다시 적용하지 마세요.'
  if (kind === 'expired') return '앞서 받은 위키 지시는 기한이 만료되어 효력이 끝났습니다. 이전 조건으로 돌아가지 마세요.'
  if (kind === 'uncertain' || !summary || containsSecret(summary)) return '앞서 받은 위키 지시의 현재 효력이 불분명합니다. 이전 값을 추정하지 말고 실행 전에 변경 내용을 먼저 확인하세요.'
  const note = cleanText(summary, 400, { singleLine: true }).replace(/\b(?:fix|note)\/[a-f0-9]{12}\b/gi, '[위키 쪽]')
  const end = kind === 'replace' ? '앞서 받은 위키 지시는 교체되어 효력이 끝났습니다. 같은 범위에 적용할 ' : ''
  const deadline = Number.isFinite(Date.parse(until)) ? ` (기한 ${new Date(until).toISOString()})` : ''
  return `${end}최신 직접 지시${deadline}\n${note}`
}

/**
 * 세션 하나, 작업자 하나의 전달을 다룬다. 세션 번호가 없으면 기록 없이 붙인다.
 * 쪽은 id 그대로, 쪽이 아닌 것은 머리글(line:, action:, tests:, post:, stop:)을 붙여 적는다.
 */
class Delivery {
  #updates = new Set()
  #prepared = new Set()
  includedPages = 0

  // 훅 한 번에 같은 종류는 한 번만 센다. 수신, 인용, 실제 실행 통계와 섞지 않는다.
  mark(event) { this.#prepared.add(event) }

  count({ env, root, channel = 'common' }) {
    if (!this.#prepared.size || this.store.readOnly) return
    try {
      const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
      if (scope) this.store.recordLocalDecision(scope, channel, [...this.#prepared])
    } catch { /* 보조 집계 오류가 이미 준비한 지시나 경고를 지우면 안 된다. */ }
  }

  constructor(store, payload) {
    this.store = store
    this.sessionId = validHookSession(payload.session_id) ? payload.session_id : null
    this.agentKey = typeof payload.agent_id === 'string' && payload.agent_id ? payload.agent_id.slice(0, 200) : 'main'
    this.recording = this.sessionId !== null && !store.readOnly
  }

  #deliver(items, choose, agentKey = this.agentKey) {
    return this.recording ? this.store.deliver({ sessionId: this.sessionId, agentKey, items, choose })
      : choose(this.store.currentSelection(items, item => item.page))
  }

  hasChanges() {
    return this.recording && this.store.pendingDirectiveIds(this.sessionId, this.agentKey).length > 0
  }

  // 일반 글과 중복되지 않게 자리만 비워 둔다. 실제 지시와 권한은 응답 직전에 다시 읽는다.
  reserveChanges(standby = false) {
    if (this.recording) this.#updates = new Set(this.store.pendingDirectiveIds(this.sessionId, this.agentKey))
    return this.#updates.size ? NOTE_LIMIT + 2 : standby && this.recording ? MORE_CHANGES.length + 2 : 0
  }

  finish(body, beforeLimit = 0) {
    // 선별 때 변경이 없었어도 도구 실행 직전에는 다시 읽는다. 뒤늦게
    // 도착한 요지가 들어가지 않으면 수신 처리하지 않고 확인을 요청한다.
    if (!this.#updates.size && !(beforeLimit && this.hasChanges())) return body
    const room = beforeLimit ? Math.min(NOTE_LIMIT, beforeLimit - (body ? body.length + 2 : 0)) : NOTE_LIMIT
    let text = '', pending = false
    this.store.deliverDirectiveChanges(this.sessionId, this.agentKey, change => {
      const next = [text, directiveNotice(change)].filter(Boolean).join('\n\n')
      if (next.length + MORE_CHANGES.length + 2 > room) {
        pending = true
        return false
      }
      text = next
      const event = { replace: 'directiveReplaced', withdraw: 'directiveWithdrawn', expired: 'directiveExpired', uncertain: 'directiveUncertain' }[change.kind]
      if (event) this.mark(event)
      return true
    })
    return [text, pending && MORE_CHANGES, body].filter(Boolean).join('\n\n')
  }

  /** 아직 이 작업자에게 붙이지 않은 판만 골라 글로 만든다. */
  pages(pages, { max, header, limit = Infinity }) {
    if (max <= 0) return ''
    let text = ''
    const items = [...new Map(pages.filter(page => !this.#updates.has(page.id)).map(page => [page.id, { key: page.id, rev: page.rev, page }])).values()]
    this.#deliver(items, fresh => {
      const selected = fresh.slice(0, limit)
      const included = []
      // 위임을 처음 받은 자식도 지시의 내부 키, 부가 설명과 인용 근거를 받지 않는다.
      for (const item of selected) {
        const directive = item.page.provenance.directive
        if (!directive) continue
        const note = directiveNotice({ kind: 'current', summary: item.page.summary, until: directive.until })
        const next = [text, note].filter(Boolean).join('\n\n')
        if (next.length > max) continue
        text = next
        included.push(item)
      }
      const regular = selected.filter(item => !item.page.provenance.directive)
      const left = max - (text ? text.length + 2 : 0)
      if (regular.length && left > 0) {
        const rendered = renderContext(regular.map(item => item.page), { max: left, header, noteLimit: NOTE_LIMIT })
        text = [text, rendered.text].filter(Boolean).join('\n\n')
        included.push(...regular.filter(item => rendered.included.includes(item.page)))
      }
      this.includedPages = included.length
      return included
    })
    return text
  }

  assignment(pages, { max, header }) {
    if (!pages.length || max <= header.length) return ''
    let text = ''
    const items = pages.flatMap(page => [page.id, 'brief:' + page.id].map(key => ({ key, rev: page.rev, page })))
    this.#deliver(items, fresh => {
      const available = new Map(fresh.map(item => [item.key, item]))
      const unseen = pages.filter(page => available.has(page.id) && available.has('brief:' + page.id))
      const rendered = renderAssignment(unseen, { max, header })
      text = rendered.text
      return rendered.included.map(({ page, brief }) => available.get((brief ? 'brief:' : '') + page.id))
    })
    return text
  }

  once(key, { rev = 1, agentKey } = {}) { return this.#deliver([{ key, rev }], items => items, agentKey).length > 0 }

  /** 이 작업자에게 이미 붙은 쪽의 id. */
  pageIds() { return [...new Set(this.store.deliveries(this.sessionId, this.agentKey).map(row => row.key))].filter(key => !/^(?:brief|line|action|edit|ran|tests|post|stop|capability|timeline|choice|directive):/.test(key)) }

}

// 한 파일에 여러 원문이 걸리면 가장 나중에 편집한 원문부터 다시 대조한다.
// 시험 요청은 도구가 거절될 수도 있다. 실행·성공의 근거로 승격하지 않는다.
function pairedStatus({ store, delivery, channel = 'common' }, pages) {
  if (!delivery.recording) return null
  const { edits, requests, unspecified } = store.testActivity(delivery.sessionId, channel)
  if (!edits.length) return null
  const revisions = new Map(edits.map(({ file, rev }) => [file, rev]))
  const asked = new Map(requests.map(({ file, rev }) => [file, rev]))
  const latest = new Map()
  const groups = matchFiles(pages, [...revisions.keys()]).map(match => {
    const pairs = match.pages.flatMap(page => page.pairedTests ?? [])
    for (const file of pairs) latest.set(file, Math.max(latest.get(file) ?? 0, revisions.get(match.path)))
    return pairs
  })
  if (!latest.size) return null
  const ordered = new Set()
  for (let i = 0; groups.some(group => i < group.length); i++) {
    for (const group of groups) if (group[i]) ordered.add(group[i])
  }
  const missing = [], requested = [], unclear = []
  for (const file of ordered) {
    const rev = latest.get(file)
    if (asked.get(file) >= rev) requested.push(file)
    else if (unspecified != null && unspecified >= rev) unclear.push(file)
    else missing.push(file)
  }
  return { missing, requested, unclear, latest }
}

function testNoteOnce(context, action, pages, max) {
  if (!['commit', 'push', 'pr'].includes(action)) return ''
  const status = pairedStatus(context, pages)
  if (!status) return ''
  const { store, delivery, channel = 'common' } = context
  const key = createHash('sha256').update(JSON.stringify([store.rootKey, channel, action, [...status.latest],
    status.requested, status.unclear])).digest('hex')
  return delivery.once('tests:' + key) ? pairedNote(status, max) : ''
}

function noteTestRequest({ store, delivery, channel = 'common', cwd, root }, command) {
  if (!delivery.recording) return
  const { requested, files } = testRequest(command, cwd, root)
  if (requested) store.testActivity(delivery.sessionId, channel, { kind: 'requested', files })
}

function pairedNote(status, max) {
  if (!status || max <= 0) return ''
  const { missing, requested, unclear } = status
  const parts = []
  if (requested.length) parts.push('시험 요청됨 · 실행과 결과 미확인 (' + requested.length + '개)')
  if (unclear.length) parts.push('시험 요청은 있으나 개별 파일 미확인 (' + unclear.length + '개)')
  const left = max - parts.join('\n').length - 1
  const pending = pendingTestNote(missing, left)
  if (pending) parts.push(pending)
  else if (requested.length && requested.join(', ').length < left) parts.push(requested.join(', '))
  return parts.join('\n')
}

// ---- 시점마다 하는 일 ----

// 예약, 위임, 인용은 새 지시를 만들지도 직전 요청의 한시 조건을 끝내지도 않는다.
function mainActor({ delivery, payload, origin = payload }) {
  return delivery.agentKey === 'main' && !indirectAuthor(origin, delivery.sessionId)
}

function directRequest(context, prompt) {
  if (!mainActor(context) || hasAssistantCitation(prompt)) return false
  const raw = prompt.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim()
  if (isNoise(raw) || hasIndirectNotice(raw) || /^\s*\[T3 Code\b/im.test(raw)) return false
  const { classification, ownText } = splitSpeechPieces(raw)
  return classification === 'human_own' && !/^(?:(?:인용|quote)\s*:\s*)?[\p{Quotation_Mark}\x60][\s\S]*[\p{Quotation_Mark}\x60][.!?。]*$/iu.test(ownText)
}

// 세션 안에서도 요청을 구분한다. 번호를 쓰지 않는 호스트만 번호 없이
// 대조하며, 서로 다른 두 표기가 들어오면 그 요청의 교정 신호는 쓰지 않는다.
function cueTurn({ payload, origin = payload }) {
  const { turnId, turn_id: id } = origin
  if (turnId != null && id != null && turnId !== id) return undefined
  const value = turnId ?? id ?? null
  return value === null || (typeof value === 'string' && value.trim() && value.length <= 200)
    || (Number.isSafeInteger(value) && value >= 0) ? value : undefined
}

function rememberCue(context, direct, blocked, prompt = context.payload.prompt) {
  const { store, delivery, channel = 'common' } = context
  if (!delivery.recording || !direct) return
  const turn = cueTurn(context)
  const cue = !blocked && turn !== undefined ? feedbackCue(prompt) : null
  try { store.setFeedbackCue(delivery.sessionId, channel, cue, turn) }
  catch { /* 이 보조 신호가 최신 중단 안내를 가릴 수 없다. */ }
}

function endCue(context) {
  const { store, delivery, channel = 'common' } = context
  const turn = cueTurn(context)
  if (delivery.recording && mainActor(context) && turn !== undefined) {
    try { store.clearFeedbackCue(delivery.sessionId, channel, turn) } catch { /* 만료 시각은 연장하지 않는다. */ }
  }
  return ''
}

function activeCue(context, kind) {
  const { store, delivery, channel = 'common' } = context
  if (!kind || !delivery.recording || !mainActor(context)) return null
  const turn = cueTurn(context)
  if (turn === undefined) return null
  try {
    const row = store.feedbackCue(delivery.sessionId, channel, turn)
    const message = row && beforeActionGuidance(row.cue, kind)
    return message ? { ...row, message, kind, turn } : null
  } catch { return null }
}

// 도구별로 같은 교정을 반복하지 않는다. 중간에 요청이 바뀌었으면
// 이전 신호를 내보내거나 새 신호를 이미 전달했다고 표시하지 않는다.
function deliverCue(context, signal) {
  const { store, delivery, channel = 'common' } = context
  if (!signal || context.warning) return ''
  const { serial, kind, turn, message } = signal
  const sessionId = delivery.sessionId
  try {
    const result = store.deliver({
      sessionId, agentKey: delivery.agentKey, items: [{ key: 'choice:feedback:' + kind, rev: serial }],
      choose: items => store.feedbackCue(sessionId, channel, turn)?.serial === serial
        && !store.actionRule(sessionId, channel) ? items : [],
    })
    if (!result.length) return ''
    delivery.mark('guidancePrepared')
    return message
  } catch { return '' }
}

function toolKind(tool, command) {
  if (AGENT_TOOLS.includes(tool)) return 'delegate'
  if (tool === 'functions.exec') return 'command'
  if (EDIT_TOOLS.includes(tool)) return 'edit'
  if (tool === 'Read') return 'read'
  if (!SHELL_TOOLS.includes(tool)) return null
  const action = ACTIONS.find(item => item.pattern.test(command))?.kind
  return ['build', 'test', 'commit', 'push'].includes(action) ? action : 'command'
}

// 이 작업 사본의 훅까지 도착한 요청만 센다. 감싼 명령의 본문을 분석해서
// 다른 도구를 추정하거나, 안내 전달·도구 수락·실행으로 승격하지 않는다.
function preToolKind({ payload, origin, channel, cwd, root, files, pauseOnly }) {
  const text = value => typeof value === 'string' && value.trim() !== ''
  if (channel === 'antigravity') {
    const { name, args } = origin.toolCall
    if (name === 'run_command' && text(args.CommandLine)) return 'command'
    if (!text(args.Path)) return
    if (name === 'read_file') return 'read'
    if (name === 'edit_file' || name === 'write_file') return 'edit'
    return
  }
  const { tool_name: name, tool_input: input } = payload
  if (pauseOnly || !isObject(input)) return
  if (name === 'functions.exec') return [input.input, input.code, input.source].some(text) ? 'functionsWrapper' : null
  if (SHELL_TOOLS.includes(name)) return 'command'
  if (name === 'Read' || EDIT_TOOLS.includes(name)) {
    if (!files?.length || !files.every(path => {
      if (!text(path)) return false
      const file = locateFile(path, cwd)
      return file.known && file.root === root && !containsSecret(file.path)
    })) return
    return name === 'Read' ? 'read' : 'edit'
  }
  if (name === 'mcp__t3_code_direct__delegate_task') return text(input.task) ? 't3Delegate' : null
  if (name === 'mcp__t3_code__t3_thread_send') return text(input.message) ? 't3Followup' : null
  if (AGENT_TOOLS.includes(name) && text(input.prompt ?? input.message ?? input.task)) return 'delegate'
}

function recordPreToolEntry(context) {
  const { env, root, channel = 'common', delivery, store } = context
  if (!delivery.recording || !delivery.sessionId.trim() || context.crossRoot) return
  try {
    const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
    if (!scope) return
    const kind = preToolKind(context)
    if (kind) store.recordPreToolEntry(scope, channel, kind)
  } catch { /* 관측 실패로 실행 전 안내를 잃지 않는다. */ }
}

// A failed write has no serial of its own. Keep only the revision visible
// at failure, so a later instruction can retire even an unsaved suggestion.
function revisionAtFailure(read) {
  try { return read()?.serial ?? null } catch { return undefined }
}

function workerState(context, { prompt, parent } = {}) {
  const { store, delivery, channel = 'common' } = context
  const session = parent ?? delivery.sessionId
  if (prompt !== undefined && !directRequest(context, prompt)) return null
  const resolve = prompt === undefined ? null : previous => resolveWorkerDirective(prompt, previous)
  const canRecord = delivery.recording && Boolean(session)
  if (canRecord) {
    try { return store.workerRule(session, channel, resolve) }
    catch {
      // 재조회 실패는 판 번호가 없는 한시 조건 종료와도 구별한다.
      if (!resolve) return { recordIssue: 'read', serial: null }
    }
  }
  // 이번 발언만으로 읽은 요청을 저장된 조건이나 철회 결과로 전달하지 않는다.
  const request = resolve?.(null)
  if (!canRecord && !request) return null
  return { recordIssue: canRecord ? 'write' : 'unrecorded', request: request?.next,
    baseline: canRecord ? revisionAtFailure(() => store.workerRule(session, channel)) : undefined }
}

// 확인 경고는 최종 전달할 조건에서만 만든다. 선별 전 조회에는 부수 효과가 없다.
function ruleText(context, state, once = false) {
  context.warning = undefined
  if (!state) return ''
  if (state.recordIssue) {
    const issue = {
      read: '세션에 기록된 작업자 수 조건을 읽지 못했습니다.',
      write: '작업자 수 조건을 세션에 저장하지 못했습니다. 위임하거나 대화를 재개할 때 이전 조건이 남아 있을 수 있습니다.',
      unrecorded: '세션 번호가 없어 작업자 수 조건을 기록하지 않았습니다. 위임하거나 대화를 재개할 때 이 지시가 전달되지 않을 수 있습니다.',
    }[state.recordIssue]
    const notice = ['min', 'max'].includes(state.request?.mode) ? workerNotice(state.request) : ''
    const text = [issue, notice && `이번 발언에서 읽은 조건입니다. ${notice}`, '실행 전에 가장 최근의 직접 지시를 확인하세요.'].filter(Boolean).join(' ')
    context.warning = text
    context.delivery.mark('ruleUnrecorded')
    return text
  }
  const notice = workerNotice(state)
  const text = state.ended
    ? `직전 요청의 한시 조건이 끝났습니다. ${notice ? '세션 기준으로 돌아갑니다. ' + notice : '이 대화에 남은 작업자 수 조건은 없습니다.'}`
    : state.temporary && notice ? `이번 요청에만 적용합니다. ${notice}` : notice
  if (!text || (once && state.serial && !context.delivery.once('directive:worker', { rev: state.serial }))) return ''
  if (state.ended || state.mode === 'withdrawn') context.delivery.mark('ruleEnded')
  if (state.mode === 'clarify') context.delivery.mark('ruleUncertain')
  else if (['min', 'max', 'range'].includes(state.mode)) context.delivery.mark('rulePrepared')
  if (state.mode === 'clarify') context.warning = text
  return text
}

function localRule(context, { once, parent } = {}) {
  return ruleText(context, workerState(context, { parent }), once)
}

// 발화 처리와 도구 호출은 별개다. 도구를 쓰기 직전에는 그 사이 바뀐
// 조건을 새로 읽고, 경고를 만들었다는 사실만 센다. 실행 여부는 알 수 없다.
function actionState(context, { prompt, parent, restrictOnly = false } = {}) {
  const { store, delivery, channel = 'common' } = context
  const root = channel === 'antigravity' ? context.origin?.rootConversationId : null
  const session = parent ?? (validHookSession(root) ? root : delivery.sessionId)
  const direct = prompt !== undefined && directRequest(context, prompt)
  const resolve = direct ? previous => {
    if (!restrictOnly) return resolveActionDirective(prompt, previous)
    // 이후 호출의 입력은 같은 말이 재전달된 것일 수 있다. 명시적인 제한만
    // 더하고 기존 제한의 기한을 갱신하거나 작업 재개로 해석하지 않는다.
    const next = resolveActionDirective(prompt)
    if (!next || ((!next.paused || previous?.paused) && (!next.readOnly || previous?.readOnly))) return null
    return { paused: !!(next.paused || previous?.paused), readOnly: !!(next.readOnly || previous?.readOnly) }
  } : null
  if (!delivery.recording || !session) {
    const current = resolve?.(null)
    return current ? { ...current, issue: 'missing' } : null
  }
  let changed = null, previous = null
  try {
    const state = store.actionRule(session, channel, resolve && (prior => {
      previous = prior
      changed = resolve(prior)
      return changed
    }))
    if (state || !changed) return state
    return previous ? { ended: previous.paused ? 'pause' : 'readOnly' } : null
  } catch {
    const current = changed ?? resolve?.(null)
    return { ...current, issue: resolve ? 'write' : 'read',
      baseline: resolve ? revisionAtFailure(() => store.actionRule(session, channel)) : undefined }
  }
}

function actionNote(context, state, { before = false } = {}) {
  if (!state) return ''
  const { delivery, payload } = context
  const notes = []
  if (state.issue && state.issue !== 'combined') {
    delivery.mark('ruleUnrecorded')
    notes.push(state.issue === 'read' ? '중단·읽기 전용 조건을 읽지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.'
      : '중단·읽기 전용 조건을 기록하지 못했습니다. 다음 행동 전에 최근 직접 지시를 다시 확인하세요.')
  }
  if (state.ended) {
    delivery.mark('ruleEnded')
    notes.push(state.ended === 'pause' ? '작업 중단이 해제됐습니다. 재개로 기존 권한이 넓어지지는 않습니다.'
      : '직전 요청의 읽기 전용 조건이 끝났습니다. 이번 요청의 범위와 권한을 따르세요.')
  }
  if (state.paused) {
    notes.push('사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 도구 실행과 위임을 멈추세요.')
  } else if (state.readOnly && (!before || payload.tool_name !== 'Read')) {
    notes.push('이번 요청은 읽기 전용입니다. 파일이나 설정을 변경하지 마세요. 위임할 때도 읽기 전용 범위를 지키세요.')
  }
  if (!notes.length) return ''
  if (state.paused || state.readOnly) delivery.mark('rulePrepared')
  const text = notes.join(' ')
  if (state.issue || before || state.paused) context.warning = [text, context.warning].filter(Boolean).join('\n')
  return text
}

// Only the first direct user submission may move the deadline. A later
// invocation can reread it, but must never resolve "tomorrow" a second time.
function deadlineSnapshot(context) {
  const { store, delivery, channel = 'common', origin } = context
  if (!delivery.recording) return null
  const root = channel === 'antigravity' && origin?.rootConversationId
  try { return store.deadlineRules(validHookSession(root) ? root : delivery.sessionId, channel) }
  catch { return null }
}

// A change in a different sentence must not turn an ambiguous request into
// permission to resume or expire a one-turn restriction. Keep recognized
// single orders (including a deadline with "인원 그대로") on their usual path.
function workingMix(context, prompt) {
  // The single-order parsers already isolate replies below quoted text.
  // Do not use a date or provider in that quote to classify the reply.
  if (prompt.length > 1024 || /^[ \t]*>/m.test(prompt)) return null
  const raw = prompt.normalize('NFC').trim().replace(/[.!。！]+$/, '')
  if (!/(?:[!。！\n]|\.(?!\d)|(?<=[해춰마줘봐요단용])[,，])/u.test(raw)) return null
  const compact = raw.replace(/[ \t]+/g, '')
  if (!/(?:마감|기한|종료시각|(?:시|분|반|\d|정오|자정)까지|(?:코덱스|codex)[^.!。！\n]*(?:standard|스탠다드|fast|패스트|속도))/iu.test(compact)) return null
  const basis = deadlineSnapshot(context) ?? { now: new Date().toISOString() }
  const parts = splitWorkingInstructions(prompt, basis)
  if (!parts && resolveDeadlineDirective(prompt, basis)) return null
  return { parts, basis }
}

function submitWorkingMix(context, mix, serial) {
  const { store, delivery, channel = 'common' } = context
  const { parts, basis } = mix
  if (!parts) {
    return { submitted: workerState(context), action: actionState(context), unclear: true }
  }
  const change = parts.resources
  if (change) context.resourceChange = true
  const restriction = parts.action && resolveActionDirective(parts.action)
  const deadline = parts.deadline && resolveDeadlineDirective(parts.deadline, basis)
  if (serial != null && delivery.recording) {
    try {
      const saved = store.applyWorkingRules(delivery.sessionId, channel, {
        promptSerial: serial,
        ...(deadline && { deadline: { until: deadline.until, remaining: deadline.remaining } }),
        ...(change && { resources: change }),
        ...(restriction && { restriction }),
        ...(parts.worker && { worker: prior => resolveWorkerDirective(parts.worker, prior) }),
      })
      if (saved) return {
        submitted: saved.worker ?? workerState(context), action: saved.action, change,
        timing: deadline && { kind: 'set', serial: saved.deadline.current.serial },
      }
    } catch { /* An unsuccessful transaction cannot confirm any part of this order. */ }
  }
  const prior = actionState(context)
  return {
    submitted: workerState(context), change,
    action: restriction ? { ...restriction, issue: 'combined', baseline: prior?.serial ?? null } : prior,
    resourceFailure: '작업 조건을 함께 저장하지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.',
  }
}

function submitDeadline(context, prompt, promptSerial) {
  if (!/(?:마감|기한|까지)/u.test(prompt)) return null
  const { store, delivery, channel = 'common' } = context
  const basis = deadlineSnapshot(context)
  const request = resolveDeadlineDirective(prompt, basis || { now: new Date().toISOString() })
  if (!request || request.kind === 'clarify') return request
  if (basis && promptSerial != null) {
    try {
      const { until, remaining } = request
      const saved = store.deadlineRules(delivery.sessionId, channel, { until, remaining, promptSerial })
      if (saved?.current) return { kind: request.kind, serial: saved.current.serial }
    } catch { /* Never imply a new deadline took effect if storage failed. */ }
  }
  return { kind: 'unrecorded' }
}

const deadlineClock = until => new Date(Date.parse(until) + 9 * 3600_000).toISOString().slice(0, 16).replace('T', ' ') + ' KST'
const deadlinePassed = snapshot => !!snapshot?.current?.until && snapshot.now >= snapshot.current.until

function deadlineNote(snapshot, { request, prior = false, asked = false } = {}) {
  const current = snapshot?.current
  const previous = snapshot?.previous
  const notes = []
  if (request?.kind === 'unrecorded') notes.push('작업 마감 변경을 기록하지 못했습니다. 실행 전 최신 직접 지시를 확인하세요.')
  if (request?.kind === 'clarify') notes.push('마감 시각 확인 필요. 날짜와 오전·오후가 분명해질 때까지 임의로 기한을 바꾸지 마세요.')
  if (current?.until) {
    notes.push('작업 마감 · ' + deadlineClock(current.until) + (deadlinePassed(snapshot)
      ? ' · 이 작업의 마감이 지났습니다. 새 작업이나 위임을 시작하지 마세요. 진행분을 정리하세요.'
      : current.remaining != null ? ' · 지시 당시 잔량 ' + current.remaining + '%. 현재 잔량과 초기화 시각은 별도로 확인하세요.' : ''))
  } else if (current && (asked || (request?.kind === 'withdraw' && request.serial === current.serial))) {
    notes.push('작업 마감은 철회됐습니다. 이전 기한을 다시 적용하지 마세요.')
  } else if (asked) notes.push('이 대화에 기록된 작업 마감을 확인하지 못했습니다.')
  if (prior) notes.push(previous ? '이전 마감 · ' + deadlineClock(previous.until) + ' · 현재 적용되지 않습니다.'
    : '최근 30일의 마감 변경 32건에서 이전 마감을 확인하지 못했습니다.')
  return notes.join('\n')
}

function speedNote(rules) {
  if (!rules?.codexTier) return ''
  const mode = rules.codexTier.mode === 'standard' ? 'Standard' : 'Fast'
  return 'Codex 속도 · ' + mode + '. 새 요청과 위임의 실제 설정을 확인하세요. 속도 지시로 지출 권한은 달라지지 않습니다.'
}

// These are user-selected working conditions. A stored flag never authorizes
// a charge, establishes an account balance or changes a provider setting.
function resourceText(rules, kind) {
  if (!rules) return ''
  const assignment = kind === 'delegate' || kind === 'start' || kind === 'prompt'
  return [
    assignment && speedNote(rules),
    rules.serialHeavy && (assignment || kind === 'heavy') &&
      '독립 작업은 여력과 시간 절약 효과를 보고 병렬로 진행하되, 무거운 작업과 시험은 한 번에 하나만 실행하세요. 다음 시험 전에 앞선 실행이 끝났는지 확인하세요.',
    rules.creditHold && assignment &&
      '이 대화에서는 구독이 소진돼도 크레딧을 쓰지 마세요.',
    !rules.creditHold && rules.entitlement && assignment && rules.codexTier &&
      '구독 소진을 확인한 뒤에는 보유 크레딧 범위에서만 Standard를 쓰세요. 신규 결제나 충전은 허용되지 않습니다.',
    !rules.creditHold && rules.entitlement && assignment && !rules.codexTier &&
      '구독 잔량을 실측하세요. 구독분이 남으면 Fast, 소진이 확인된 뒤에만 보유 크레딧 범위에서 Standard를 쓰세요. 실제 적용 모드와 잔액을 확인하세요. 신규 결제나 충전은 허용되지 않습니다.',
  ].filter(Boolean).join('\n')
}

function resourceNotice(context, kind, { reserve = false } = {}) {
  const { delivery, store, channel = 'common' } = context
  if (!delivery.recording) return ''
  try {
    const root = channel === 'antigravity' && context.origin?.rootConversationId
    const current = store.resourceRules(validHookSession(root) ? root : delivery.sessionId, channel)
    const text = resourceText(current, kind)
    if (text && !reserve) delivery.mark('guidancePrepared')
    return text
  } catch {
    return '세션의 작업·비용 조건을 확인하지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.'
  }
}

function sessionStart(context) {
  const { store, payload, delivery } = context
  const resumed = payload.source === 'resume'
  if (delivery.recording && delivery.agentKey === 'main') {
    // 재개·요약에 턴 번호가 없으면 직전 무번호 요청과의 연속성을 확인할 수 없다.
    try {
      if (!resumed && payload.source !== 'compact') store.setFeedbackCue(delivery.sessionId, context.channel ?? 'common', null)
      else if (cueTurn(context) == null) store.clearFeedbackCue(delivery.sessionId, context.channel ?? 'common', null)
    } catch { /* optional */ }
  }
  if (delivery.recording && payload.source === 'clear' && delivery.agentKey === 'main') {
    if (!context.channel) store.setCodexPromptOptIn(delivery.sessionId, false)
    store.clearWorkerRule(delivery.sessionId, context.channel ?? 'common')
    store.clearActionRule(delivery.sessionId, context.channel ?? 'common')
    store.clearTestActivity(delivery.sessionId, context.channel ?? 'common')
    store.newEpoch(delivery.sessionId, stopLedger(store, context.channel))
  }
  if (!resumed && delivery.recording) {
    store.newEpoch(delivery.sessionId, delivery.agentKey, { compact: payload.source === 'compact' })
    store.pruneSessions()
  }
  const pages = store.listPages()
  const pinned = pages.filter(page => page.pinned)
  const before = new Set(resumed && delivery.recording ? store.deliveries(delivery.sessionId, delivery.agentKey).map(row => row.key) : [])
  const near = withPending(pinned, pages).filter(page => !page.pinned)
  // 다른 쪽에 걸린 대기 정정은 있다는 것만 한 줄로 알리고, 글은 그 쪽이 쓰일 때 함께 붙인다.
  const others = pages.filter(page => page.correctionState === 'pending' && !page.provenance.directive && !near.includes(page) && delivery.once(`line:${page.id}`, { rev: page.rev }))
  const lines = others.slice(0, 6).map(page => `- ${page.corrects}: ${clip(page.title, 90)} [${page.id}]`)
  const list = lines.length ? `열려 있는 대기 정정 (글은 그 쪽이 쓰일 때 붙음)\n${lines.join('\n')}${others.length > lines.length ? `\n- 그 밖에 ${others.length - lines.length}건` : ''}` : ''
  const active = actionState(context)
  const deadline = deadlineSnapshot(context)
  const stopped = active?.paused || deadlinePassed(deadline)
  const worker = stopped ? '' : localRule(context, { once: true })
  const root = context.channel === 'antigravity' && context.origin?.rootConversationId
  const returning = resumed || payload.source === 'compact' || (validHookSession(root) && root !== delivery.sessionId)
  const guide = [actionNote(context, active), deadlineNote(deadline), worker, !active && !stopped && returning && resourceNotice(context, 'start'),
    !stopped && delivery.once('choice:start') && workingPrinciple].filter(Boolean).join('\n')
  const reserved = resumed || payload.source === 'compact' ? delivery.reserveChanges() : 0
  const previous = pages.filter(page => before.has(page.id))
  const text = delivery.pages([...pinned, ...near, ...previous], {
    max: LIMIT.SessionStart - (list ? list.length + 2 : 0) - (guide ? guide.length + 2 : 0) - reserved,
    header: resumed ? 'EG-Desk 개발 위키에서 이 세션에 붙었던 글 가운데 그 사이 바뀐 것이에요.' : 'EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글이에요. 질문이나 파일에 걸린 글은 그때 이어서 붙어요. 직접 찾는 도구는 wiki_search와 wiki_get이에요.',
  })
  const common = [text, list, guide].filter(Boolean).join('\n\n')
  const evidence = startupContext(context, Math.min(1140,LIMIT.SessionStart-reserved-common.length-2))
  return [common, evidence].filter(Boolean).join('\n\n')
}

// 같은 질문 안에서 목차·본문·반응을 따로 물을 수 있다. 분류 답만 왔어도
// 'answered'는 맞지만, 쪽 선택까지 모델이 했다는 뜻은 아니다.
function decisionRoute(context, purpose, { priority = false, count = true } = {}) {
  const { store, env, root, channel = 'common' } = context
  const on = env.EGDESK_DEV_WIKI_DECISION === 'on'
  const events = new Set([on ? 'switchOn' : 'switchOff'])
  const stages = { pick_s1: 'none', pick_s2: 'none', classify_turn: 'none' }
  let selected = false
  const observe = (event, kind) => {
    events.add(event)
    if (Object.hasOwn(stages, kind)) stages[kind] = event
    if (event === 'answered' && (kind === 'pick_s2' || kind === 'delegate')) selected = true
  }
  if (priority && on) events.add('priority')
  const decider = priority || purpose === 'assignment' ? null : createDecider({ env, store, observe })
  return {
    decider,
    finish(by) {
      if (!count || store.readOnly || context.crossRoot) return
      const route = by === 'fallback' ? 'fallback' : by === 'decide' && selected ? 'model' : 'local'
      events.add(route)
      try {
        const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
        if (scope) store.recordDecisionRoute(scope, channel, purpose, [...events])
        return { scope, route, stages }
      } catch { /* 경로 집계가 없어도 이미 고른 쪽은 돌려준다. */ }
    },
  }
}

// 새 대화로 분리된 작업에는 부모 세션의 전달 키가 없다. 작업 주제에 맞는
// 공개 자료만 읽고 발화·승인·조건·피드백·질문 커서에는 관여하지 않는다.
function assignedContext(context) {
  const { store, root, env, topic, delivery } = context
  const available = store.listPages()
  const corrected = new Set(available.map(page => page.corrects).filter(Boolean))
  const publicPages = available.filter(page => page.authoredBy === 'repo_doc' && !page.appEdited &&
    !page.provenance?.directive && !page.correctionState && !corrected.has(page.id))
  const pages = selectAssignmentPages(publicPages, topic, 3)
  decisionRoute(context, 'assignment').finish('local')
  const { timeline, evidence } = questionContext({ store, root, env }, topic, 1100)
  const basis = [timeline, evidence].filter(Boolean).join('\n\n')
  const heading = 'EG-Desk 개발 위키에서 맡은 일과 이어지는 공개 자료예요.'
  // 같은 작업자에게 같은 판을 또 붙이지 않고 재개 때 개정판을 찾을 수 있게 한다.
  const refs = delivery.assignment(pages, { header: heading, max: LIMIT.file - basis.length - (basis ? 2 : 0) })
  return [basis, refs].filter(Boolean).join('\n\n')
}

// 일반 이력에는 과거 값이나 원문을 붙이지 않는다. 직전 상·하한을 직접
// 물은 경우에만 그 값 하나를 현재 지시와 구분해 같은 시점에 읽는다.
const changeLabels = Object.freeze({
  workerMin: '하한 지정', workerMax: '상한 지정', workerRange: '상한과 하한 지정',
  workerWithdrawn: '수 제한 철회', workerClarify: '조건 확인 필요',
  workerRequestStarted: '한시 조건 시작', workerRequestEnded: '한시 조건 종료',
  workerSessionRestored: '대화 조건 복원', paused: '작업 중단', resumed: '작업 재개',
  readOnlyStarted: '읽기 전용 시작', readOnlyEnded: '읽기 전용 종료',
})

function sessionRuleQuestion(context, prompt) {
  if (!directRequest(context, prompt)) return false
  const q = prompt.normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\s]/gu, '').replace(/[.?!。]+$/u, '')
  const deadline = q.match(/^(?:이(?:대화|세션)(?:의|에서)?)?(이전|직전|현재|지금)?(?:작업)?(?:마감|기한)(?:시각|시간)?(?:이|은|는|을)?(?:언제|몇시|어떻게되|뭐|알려)(?:야|지|였지|였어|였는데|예요|인가요|까지야|는데|줘|주세요)?$/u)
  if (deadline) return { deadlineQuery: true, previousDeadline: /^(?:이전|직전)$/.test(deadline[1]) }
  const previous = q.match(/^(?:이(?:대화|세션)(?:의|에서)?)?(?:(이전|직전)(?:의)?)?(전체|코덱스|codex)?(?:동시)?(?:(?:에이전트|작업자)수?)?(이전|직전)?(상한|하한)(?:선)?(?:이|은|을)?(?:뭐였(?:는데|어|지|나요)|얼마였(?:는데|어|지|나요)|몇(?:개|명)(?:였|이었)(?:는데|어|지|나요)|알려(?:줘|주세요))$/iu)
  if (previous && !!previous[1] !== !!previous[3]) {
    const scope = previous[2] && (previous[2] === '전체' ? 'agents' : 'codex')
    return { previousBound: previous[4] === '상한' ? 'max' : 'min', scope }
  }
  return /^(?:(?:이|지금|현재)(?:대화|세션)(?:의|에서|에)?|지금|현재)?(?:적용(?:중인|되는)|유효한|살아있는)?(?:(?:동시)?(?:코덱스|Codex)?(?:에이전트|작업자)수|중단(?:과재개)?|읽기전용)?(?:지시|지침|조건)(?:의|는|가|를|이)?(?:변경(?:이력|내역)|변동내역|이력|히스토리|어떻게(?:바뀌었|바뀌|변했|달라졌)어|뭐야|뭔가요|어떤게있어)(?:을|를)?(?:보여줘|알려줘|정리해줘|보여주세요|알려주세요)?$/iu.test(q) ? {} : null
}

function sessionRuleSummary(context, submitted, action, question) {
  const { delivery, store, channel = 'common' } = context
  delivery.reserveChanges()
  let snapshot
  if (delivery.recording && !submitted?.recordIssue && !action?.issue) {
    try {
      snapshot = store.sessionRules(delivery.sessionId, channel, { ...question, includeResources: !question.previousBound,
        includeDeadline: !question.previousBound })
    } catch { /* 미확인과 빈 목록을 구별한다. */ }
  }
  if (!snapshot) {
    delivery.mark('ruleUnrecorded')
    context.warning = '이 대화의 지시 이력을 확인하지 못했습니다. 실행 전에 최근 직접 지시를 확인하세요.'
    const warning = context.warning
    return [warning, actionNote(context, action)].filter(Boolean).join('\n')
  }
  const { worker, action: current, resources, changes } = snapshot
  // 종료 처리 뒤에 다른 판이 들어오거나 세션 기준이 만료될 수 있다.
  // 한 번에 다시 읽은 현재 판만 사용하며 이전 반환값으로 채우지 않는다.
  const rule = ruleText(context, worker)
  const active = actionNote(context, current)
  const deadline = deadlineNote(snapshot.deadline, { asked: question.deadlineQuery, prior: question.previousDeadline })
  if (question.deadlineQuery) return [active, deadline].filter(Boolean).join('\n')
  let previous = ''
  if (question.previousBound) {
    const label = question.previousBound === 'max' ? '이전 상한' : '이전 하한'
    const prior = snapshot.previousBound
    if (prior) {
      const when = new Date(Date.parse(prior.at) + 9 * 3600_000).toISOString().slice(0, 19).replace('T', ' ')
      const target = prior.scope === 'codex' ? 'Codex 에이전트' : '전체 에이전트'
      previous = label + ' 기록 · ' + target + ' ' + prior.value + '개 (' + when + ' KST' +
        (prior.temporary ? ', 한시 조건' : '') + '). 이 기록을 현재 조건으로 적용하지 마세요.'
    } else previous = label + '은 최근 30일의 작업자 수 조건 32건 안에서 확인하지 못했습니다.'
  }
  const rows = changes.map(({ at, kind }) => {
    const kst = new Date(Date.parse(at) + 9 * 3600_000)
    if (!Number.isFinite(kst.valueOf()) || !Object.hasOwn(changeLabels, kind)) return ''
    return kst.toISOString().slice(5, 19).replace('T', ' ') + ' ' + changeLabels[kind]
  }).filter(Boolean)
  return [
    resources ? '이 대화와 작업 폴더에 남은 조건입니다. 변경 이력은 작업자 수·작업 중단·읽기 전용만 다룹니다.'
      : '이 대화의 지시 중 이 작업 폴더에서 기록한 작업자 수·작업 중단·읽기 전용 조건만 다룹니다.',
    active, deadline, rule, speedNote(resources),
    resources?.serialHeavy && '독립 작업은 여력에 따라 병렬로, 무거운 작업과 시험은 한 번에 하나씩 진행하는 조건입니다.',
    resources?.creditHold && '구독 소진 후에도 크레딧 사용 금지 조건이 적용 중입니다.',
    !resources?.creditHold && resources?.entitlement && !resources.codexTier && '구독 잔량이 있으면 Fast, 소진 확인 뒤 보유 크레딧 범위에서만 Standard를 쓰는 조건입니다. 실제 잔액과 모드 전환 여부는 별도 확인이 필요합니다.',
    !resources?.creditHold && resources?.entitlement && resources.codexTier && '구독 소진 확인 뒤 보유 크레딧 범위에서만 Standard를 쓰는 조건입니다.',
    !worker && !current && !resources && !deadline && '현재 적용 중인 조건은 기록되어 있지 않습니다.',
    previous,
    rows.length ? '최근 변경 순서(KST, 최대 8건)\n' + rows.join('\n') : '확인할 수 있는 최근 변경 기록이 없습니다.',
  ].filter(Boolean).join('\n')
}

// Selection can yield to a later request. Resolve both rules before preparing
// advice or consuming its delivery key. An Antigravity child follows the
// parent's action restrictions but keeps its own worker scope.
function promptRules(context, submitted, action, serial) {
  const { delivery, store, channel = 'common' } = context
  if (!delivery.recording) return { worker: submitted, active: action }
  const root = channel === 'antigravity' && context.origin?.rootConversationId
  let snapshot
  try {
    snapshot = validHookSession(root) && root !== delivery.sessionId
      ? { worker: submitted ? workerState(context) : null, action: actionState(context), deadline: deadlineSnapshot(context) }
      : store.sessionRules(delivery.sessionId, channel, { includePrompt: serial != null, includeResources: !!context.resourceChange,
        includeDeadline: true })
  } catch { /* Failures cannot establish that a restriction was lifted. */ }
  if (!snapshot) return {
    worker: submitted?.recordIssue ? { recordIssue: submitted.recordIssue } : null,
    active: { ...action, issue: action?.issue || 'read' },
  }
  // A repeated withdrawal and a resume with nothing to resume do not create
  // a rule revision. Only the request order can distinguish them from silence.
  const superseded = serial != null && snapshot.promptSerial !== serial
  const current = snapshot.worker
  let worker = submitted
  if (submitted?.recordIssue) {
    if (superseded || submitted.baseline !== (current?.serial ?? null)) worker = { recordIssue: submitted.recordIssue }
  } else if (superseded && current?.mode === 'clarify') {
    worker = current
  } else if (submitted && submitted.serial !== current?.serial) worker = current
  let active = snapshot.action
  if (action?.issue) {
    active = superseded || action.baseline !== (active?.serial ?? null) ? { ...active, issue: action.issue }
      : { paused: !!(active?.paused || action.paused), readOnly: !!(active?.readOnly || action.readOnly), issue: action.issue }
  } else if (!active && action?.ended && !superseded) active = action
  return { worker, active, superseded, resources: snapshot.resources, deadline: snapshot.deadline }
}

// 한 대화에만 허용했을 때 다른 대화의 기록 파일이 끼면 이번 질문만 쓴다.
function codexTranscript(file, sessionId, env) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return undefined
  try {
    const root = realpathSync(path.join(env.CODEX_HOME || path.join(env.HOME || env.USERPROFILE, '.codex'), 'sessions'))
    const actual = realpathSync(file)
    const name = path.basename(actual)
    if (actual.startsWith(root + path.sep) && name.startsWith('rollout-') && name.endsWith('-' + sessionId + '.jsonl')) return actual
  } catch { /* 기록이 없으면 앞 대화는 보내지 않는다. */ }
}

// A byte position only narrows a subsequent local read of this conversation.
// Never use a prompt-supplied offset as evidence, or as a path to reopen.
function transcriptCursor(file, turn) {
  if (!file || turn == null) return
  try {
    const info = statSync(file)
    if (info.isFile() && Number.isSafeInteger(info.size) && info.size > 0) return info.size
  } catch { /* a missing hint cannot cancel an otherwise valid preparation */ }
}

async function promptSubmit(context) {
  const { store, payload, delivery } = context
  // 인용 자체는 지시·권한·검색어가 아니다. 발신자가 확인된 짧은 댓글로
  // 한정된 행동 안내만 고른다. 원문과 식별자는 모델이나 저장소에 넘기지 않는다.
  if (hasAssistantCitation(payload.prompt) || Object.hasOwn(payload, 'assistant_citations') || Object.hasOwn(payload, 'assistantCitations')) {
    const comment = citationFeedback(payload.prompt)
    const state = actionState(context)
    if (!comment || !mainActor(context) || state) return actionNote(context, state)
    const current = workerState(context)
    if (current?.recordIssue || current?.mode === 'clarify') return ruleText(context, current)
    const cue = feedbackCue(comment)
    rememberCue(context, true, false, comment)
    if (!cue) return ''
    const note = directFeedbackGuidance(comment)
    if (note) delivery.mark('guidancePrepared')
    return note
  }
  // 예약과 전달은 승인 판단·문맥 선별·한시 조건 종료의 계기가 아니다.
  const origin = context.origin ?? payload
  if (relayedMessage(origin) || hasIndirectNotice(payload.prompt)) {
    return actionNote(context, actionState(context))
  }
  const human = directRequest(context, payload.prompt)
  const scoped = human && !context.channel && delivery.recording &&
    codexPromptMode(context.env, store, delivery.sessionId) === 'session'
  if (scoped) context.env = { ...context.env, EGDESK_DEV_WIKI_DECISION: 'on' }
  const { env } = context
  const turnId = scoped ? cueTurn(context) : undefined
  let proof
  if (turnId != null && !context.crossRoot) {
    // Bind a later save to this input. A profile change during the hook
    // invalidates the link, even if the text and conversation match.
    try {
      const scope = capabilityDeliveryScope(env, context.root, { pinnedOnly: true })
      if (scope) proof = { scope, turnId, promptHash: promptDigest(scope, delivery.sessionId, 'prompt', payload.prompt) }
    } catch { /* Optional evidence must not suppress the owner's instructions. */ }
  }
  let serial
  if (human && delivery.recording) {
    try { serial = store.beginPrompt(delivery.sessionId, context.channel ?? 'common', proof) }
    catch { /* Rule writes and warnings still work when the prompt marker is unavailable. */ }
  }
  const question = sessionRuleQuestion(context, payload.prompt)
  const mix = human && !question && workingMix(context, payload.prompt)
  const combined = mix && submitWorkingMix(context, mix, serial)
  const timing = combined ? combined.timing : human && !question && submitDeadline(context, payload.prompt, serial)
  const change = combined ? combined.change : human && resourceInstruction(payload.prompt, { includeCreditHold: true, includeCodexTier: true })
  // A question or a change to just the deadline or service tier does not
  // end a read-only turn, resume work, or consume a temporary worker rule.
  const separate = timing || question?.deadlineQuery || (change && Object.hasOwn(change, 'codexTier'))
  const update = separate ? {} : { prompt: payload.prompt }
  const action = combined ? combined.action : actionState(context, update)
  const submitted = combined ? combined.submitted : workerState(context, update)
  let resourceFailure = combined?.resourceFailure || ''
  if (change && !combined) {
    context.resourceChange = true
    try {
      // The legacy three-argument API does not check request order. Never
      // fall back to it if creating the marker failed for a direct prompt.
      if (!delivery.recording) resourceFailure = '세션을 확인할 수 없어 작업·비용 조건을 기록하지 않았습니다.'
      else if (!Number.isSafeInteger(serial) || serial < 1) {
        resourceFailure = '지시 순서를 확인할 수 없어 작업·비용 조건을 저장하지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.'
      } else store.resourceRules(delivery.sessionId, context.channel ?? 'common', change, serial)
    } catch { resourceFailure = '작업·비용 조건을 저장하지 못했습니다. 이전 조건이 남아 있을 수 있습니다. 실행 전 최근 직접 지시를 확인하세요.' }
  }
  const restricted = action?.paused || action?.readOnly || action?.issue
  rememberCue(context, human, restricted || submitted?.recordIssue || submitted?.mode === 'clarify')
  if (question) return sessionRuleSummary(context, submitted, action, question)
  // 사람이 방금 지적한 문제는 같은 지적이 반복돼도 다시 짚는다. 다음 요청의
  // 조건이나 중복 방지 지문으로 저장하지 않는다.
  // A request to stop can follow a critique in the same message, or still
  // be in effect from an earlier turn. Keep the facts, omit action prompts.
  const direct = human && !restricted ? directFeedbackGuidance(payload.prompt) : ''
  const directive = submitted && !submitted.ended
  const priority = !!combined || timing || direct || action || directive || change || (env.EGDESK_DEV_WIKI_DECISION === 'on' && delivery.hasChanges())
  // 하위 작업자는 이 사본의 공개 자료를 조회할 수 있지만, 원문을 중계하지 않는다.
  const route = decisionRoute(context, 'prompt', { priority: !human || priority, count: human })
  const transcriptPath = scoped ? codexTranscript(payload.transcript_path, delivery.sessionId, env) : payload.transcript_path
  const cursor = scoped ? transcriptCursor(transcriptPath, turnId) : undefined
  const talk = route.decider && readConversation({ prompt: payload.prompt, transcriptPath })
  // 인용을 뺀 답글만 보면 반응을 놓친다. 원문 전체가 독립된 인사일 때만 로컬에서 처리한다.
  const greeting = talk && !talk.previousAnswer && !talk.replyingTo &&
    /^(?:안녕|안녕하세요|고마워요?|고맙습니다|감사해요?|감사합니다|감사드립니다|hi|hello|thanks|thank you)[.!~。！]*$/iu.test(payload.prompt.trim().normalize('NFC'))
  const decider = greeting ? null : route.decider
  const attached = decider && delivery.recording ? delivery.pageIds() : []
  const [{ pages, reason, by }, turn] = await Promise.all([
    selectPages({ pages: store.listPages(), query: payload.prompt, searchText: terms => store.searchText(terms), decide: decider && (({ pages, signal }) => decider.pick({ pages, talk, signal })) }),
    decider?.readTurn({ talk }),
  ])
  const observed = route.finish(by)
  const { worker, active, superseded, resources, deadline } = promptRules(context, submitted, action, serial)
  const elapsed = deadlinePassed(deadline)
  if (scoped && !superseded && observed?.scope) {
    context.trace = tracePreparation({ ...observed, sessionId: delivery.sessionId, serial,
      turnId, cursor, prompt: payload.prompt, selected: pages.length })
  }
  const canAdvise = human && !superseded && !elapsed && !restricted && !active?.paused && !active?.readOnly && !active?.issue
    && !worker?.recordIssue && worker?.mode !== 'clarify'
  if (canAdvise && direct) delivery.mark('guidancePrepared')
  let note = ''
  let feedback
  const broken = BROKEN.includes(reason)
  if (decider && delivery.recording && (turn || broken)) {
    feedback = turn && evaluateTurn(turn, { approvedLine: approvedBy(payload.prompt, talk.previousAnswer), asked: approvedLineIn(talk.previousAnswer) !== null })
    const id = store.feedback.recordTurn({ sessionId: delivery.sessionId, result: feedback, attached, cause: broken ? 'machinery' : null })
    note = canAdvise && feedback ? noteFor(feedback.action, id) : ''
  }
  const {timeline,evidence:records,linked,coverage}=questionContext(context,spoken(payload.prompt))
  const blocks = [['capability:question',records],['timeline',timeline]]
  // A measured path carries its own limits. Keep that path intact and
  // ahead of any independent statements or general decision guidance.
  if (linked) blocks.reverse()
  // A live constraint is repeated on its next relevant action. Do not give
  // a previous delivery fingerprint the power to hide a fresh instruction.
  let resourceGuide = ''
  if (change && canAdvise && !resourceFailure) {
    resourceGuide = [
      change.serialHeavy === false && '무거운 작업의 직렬 실행 조건을 해제했습니다.',
      change.entitlement === false && '구독 소진 시 모드를 바꾸는 기존 조건을 해제했습니다. 새 지출 권한은 생기지 않습니다.',
      change.creditHold === false && '크레딧 사용 금지를 해제했습니다. 이전 전환 조건은 복원하지 않습니다. 지출 승인은 별도로 확인하세요.',
      change.codexTier === null && 'Codex 속도 지시는 철회됐습니다. 새 사용 권한은 생기지 않습니다.',
      resourceText(resources, 'prompt'),
    ].filter(Boolean).join('\n')
    if (resourceGuide) delivery.mark('guidancePrepared')
  }
  const guidance=canAdvise && !change ? questionGuidance(payload.prompt,feedback,{skipWorkerLimit:!!(directive || worker)}) : ''
  if (guidance) blocks.push(['choice',guidance])
  const prepared=blocks.filter(([,body])=>body)
  let evidence
  const sections = {}
  if (delivery.recording) {
    const scope=prepared.length ? capabilityDeliveryScope(env,context.root) : ''
    const bodies=new Map(prepared.map(([type,body])=>[type+':'+createHash('sha256').update(scope+body).digest('hex'),body]))
    const fresh=store.deliverQuestionContext(delivery.sessionId,delivery.agentKey,[...bodies.keys()])
    evidence=fresh.map(key=>bodies.get(key)).join('\n\n')
    const outcome = (...types) => fresh.some(key=>types.some(type=>key.startsWith(type+':'))) ? 'prepared'
      : prepared.some(([kind])=>types.includes(kind)) ? 'repeated' : 'missing'
    if (guidance) delivery.mark(outcome('choice') === 'prepared' ? 'guidancePrepared' : 'guidanceRepeated')
    if (coverage.hookEvidence) {
      const proofs=[]
      if (linked) proofs.push('timeline')
      if (coverage.hasHookProof) proofs.push('capability:question')
      sections.hookEvidence=outcome(...proofs)
    }
    if (coverage.structure) {
      sections.composition = outcome('timeline')
      sections.design = coverage.design ? sections.composition : 'missing'
    }
  } else {
    evidence=prepared.map(([,body])=>body).join('\n\n')
    if (guidance) delivery.mark('guidancePrepared')
  }
  const currentRule = elapsed ? '' : ruleText(context, worker)
  const timingText = deadlineNote(deadline, { request: superseded ? null : timing })
  if (!superseded && timing?.kind === 'unrecorded') delivery.mark('ruleUnrecorded')
  if (!superseded && timing?.kind === 'clarify') delivery.mark('ruleUncertain')
  if (timingText && (elapsed || (!superseded && ['unrecorded', 'clarify'].includes(timing?.kind)))) {
    context.warning = [context.warning, timingText].filter(Boolean).join('\n')
  }
  if (combined?.unclear && !superseded) {
    delivery.mark('ruleUncertain')
    resourceFailure = '여러 작업 조건을 함께 해석하지 못했습니다. 기존 제한을 유지하고 실행 전 바뀐 조건을 확인하세요.'
  }
  // A newer prompt may have arrived before the transaction or during
  // selection. Neither case proves whether the previous write committed.
  const staleResource = change && superseded && !resourceFailure
  if (staleResource) {
    delivery.mark('ruleUncertain')
    resourceFailure = '작업·비용 조건을 확인하는 사이 새 요청이 들어왔습니다. 실행 전 최신 직접 지시를 확인하세요.'
  }
  if (resourceFailure && change?.creditHold === true && !superseded) {
    resourceFailure += ' 크레딧을 쓰지 마세요.'
  }
  if (resourceFailure) {
    if (!combined?.unclear && !staleResource) delivery.mark('ruleUnrecorded')
    context.warning = [context.warning, resourceFailure].filter(Boolean).join('\n')
  }
  const front = [actionNote(context, active), timingText, currentRule, resourceFailure, resourceGuide,
    canAdvise && direct, note, evidence].filter(Boolean).join('\n\n')
  const left = LIMIT.UserPromptSubmit - (front ? front.length + 2 : 0) - delivery.reserveChanges()
  const text = [front, delivery.pages(pages, { max:left, header: 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.' })].filter(Boolean).join('\n\n')
  if (Object.keys(sections).length) {
    try {
      const scope = capabilityDeliveryScope(env, context.root, { pinnedOnly:true })
      if (scope) store.recordHookCoverage(scope, context.channel ?? 'common', sections)
    } catch { /* A missing counter must not suppress the prepared context. */ }
  }
  return text
}

function beforeFiles(context) {
  const { store, delivery, files, cwd, max, root } = context
  const pages = context.pages ?? store.listPages()
  const located = files.map(file => locateFile(file, cwd))
  const matched = matchFiles(pages, located).flatMap(match => match.pages)
  const query = located.filter(f=>f.known && f.root===root && !containsSecret(f.path)).map(f=>f.path).join(' ')
  const evidence = query && capabilityContext(context, { phase:'file', query, max:Math.min(900,Math.floor(max/2)) })
  const reserved = context.command ? 0 : delivery.reserveChanges(true)
  const rules = delivery.pages(withPending(matched, pages), { max:max-(evidence?evidence.length+2:0)-reserved, limit:6, header:'EG-Desk 개발 위키에서 이 파일에 걸린 글이에요.' })
  return [evidence,rules].filter(Boolean).join('\n\n')
}

function pendingTestNote(files, max) {
  if (!files.length) return ''
  const prefix = '최근 편집 이후 짝 시험 요청 기록 없음 · '
  const all = testCommands(files).join(' / ')
  if (prefix.length + all.length <= max) return prefix + all
  // Keep a complete command. A cut-off last path cannot be run as printed.
  let note = prefix + files.length + '개'
  for (let n = 1; n < files.length; n++) {
    const next = prefix + testCommands(files.slice(0,n)).join(' / ') + '\n그 밖에 시험 ' + (files.length-n) + '개'
    if (next.length > max) break
    note = next
  }
  return note
}

function beforeCommand(context) {
  const { store, delivery, command } = context
  const pages = store.listPages()
  const files = filesInCommand(command)
  const action = ACTIONS.find(item => item.pattern.test(command))
  if (!context.caution) noteTestRequest(context, command)
  const max = LIMIT.Bash - delivery.reserveChanges(true) - (context.caution || 0) - (context.cueSpace || 0)
  let text = ''
  const fresh = action && delivery.once(`action:${action.kind}`)
  const pending = !context.caution && action ? testNoteOnce(context, action.kind, pages, Math.min(580, max - 250)) : ''
  if (fresh || pending) {
    const guide = fresh ? actionGuidance(action.kind) : ''
    const related = withPending(pages.filter(page => page.id === 'rule/hygiene-tests'), pages)
    const header = `EG-Desk 개발 위키에서 ${action.label} 직전에 걸리는 글이에요.`
    const available = Math.min(1400, max - guide.length - pending.length - 4)
    const directives = related.filter(page => page.provenance.directive)
    const updates = directives.length ? delivery.pages(directives, { max: available, header }) : ''
    text = [
      updates,
      renderContext(related.filter(page => !page.provenance.directive), { max: Math.max(0, available - (updates ? updates.length + 2 : 0)), noteLimit: 300, header }).text,
      guide, pending,
    ].filter(Boolean).join('\n\n')
  }
  const room = max - text.length - 2
  const rules = files.length && room > 600 ? beforeFiles({ ...context, files, pages, max: room }) : ''
  return [text, rules].filter(Boolean).join('\n\n')
}

async function workPages(context, prompt, priority) {
  const { store } = context
  if (isNoise(prompt)) return []
  const route = decisionRoute(context, 'delegation', { priority })
  const { decider } = route
  const { pages, by } = await selectPages({
    pages: store.listPages(), query: prompt, limit: 4, searchText: terms => store.searchText(terms), decide: decider && (({ query, pages, signal }) => decider.pickForWork({ pages, work: query, signal })),
  })
  route.finish(by)
  return pages
}

/** 부모에게는 현재 제약을, 자식에게는 그 시점에 살아 있는 쪽만 안내한다. */
async function beforeAgent(context) {
  const { store, delivery, input, env } = context
  const act = actionState(context)
  if (act?.paused || deadlinePassed(deadlineSnapshot(context))) return ''
  const task = input.prompt ?? input.message ?? input.task
  // 설명이 앞에 붙으면 예약·인계 머리말이 가려진다. 각 부분을 먼저 거른다.
  const parts = [input.description, task].filter(value => typeof value === 'string' && value.trim())
  const indirect = [context.origin, context.payload, input].some(relayedMessage) ||
    parts.some(part => isNoise(part) || hasIndirectNotice(part) || hasAssistantCitation(part))
  const prompt = indirect ? '' : parts.join('\n')
  const rule = workerState(context)
  // 후속 요청과 독립 대화는 다음 세션 내 SubagentStart의 자료로 넘기지 않는다.
  if (!SEPARATE_ASSIGNMENTS.includes(context.payload?.tool_name)) {
    const local = act || context.caution || context.cueSpace || rule || (env.EGDESK_DEV_WIKI_DECISION === 'on' && delivery.hasChanges())
    const pages = await workPages(context, prompt, local)
    if (delivery.recording) store.leaveHandoff(delivery.sessionId, String(input.subagent_type ?? input.agent_type ?? ''),
      pages.map(page => page.id), context.channel ?? 'common', context.origin?.rootConversationId || delivery.sessionId)
  }
  if (context.channel !== 'antigravity') delivery.reserveChanges()
  // 대상 선별 중 부모가 중단된 경우 하한을 다시 권하지 않는다.
  if (actionState(context)?.paused || deadlinePassed(deadlineSnapshot(context))) return ''
  const latest = workerState(context)
  const text = ruleText(context, latest)
  if (!text || context.warning || indirect) return text
  const { notice, conflict, capReminder } = workerDelegationCheck(latest, task)
  if (notice) delivery.mark('delegationChecked')
  if (conflict) delivery.mark('delegationConflict')
  if (capReminder) {
    context.warning = notice.replace(workerNotice(latest), () => text)
    return context.warning
  }
  if (conflict) context.warning = notice
  return [text, notice].filter(Boolean).join('\n')
}

function subagentStart(context) {
  const { store, payload, delivery } = context
  const pages = store.listPages()
  const take = type => (delivery.recording ? store.takeHandoff(delivery.sessionId, type, delivery.agentKey) : [])
  const type = String(payload.agent_type ?? '')
  const handed = take(type)
  const ids = handed.length || !type ? handed : take('')
  const active = actionState(context)
  const deadline = deadlineSnapshot(context)
  const stopped = active?.paused || deadlinePassed(deadline)
  const worker = stopped ? '' : localRule(context, { once: true })
  const guide = [actionNote(context, active), deadlineNote(deadline), worker, !active && !stopped && resourceNotice(context, 'start'),
    !stopped && delivery.once('choice:start') && workingPrinciple].filter(Boolean).join('\n')
  const reserved = payload.agent_id ? delivery.reserveChanges() : 0
  const work = ids.length ? store.resumedPages(pages, new Set(ids)) : []
  const pinned = pages.filter(page => page.pinned)
  const text = delivery.pages([...pinned, ...withPending([...pinned, ...work], pages)], {
    max: LIMIT.SubagentStart - (guide ? guide.length + 2 : 0) - reserved, header: 'EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글과, 맡은 일과 이어지는 글이에요.',
  })
  return [text, guide].filter(Boolean).join('\n\n')
}

function afterEdit({ store, delivery, files, cwd, root, channel = 'common', replay = false }) {
  const pages = store.listPages()
  const locatedFiles = files.map(file => locateFile(file, cwd))
  if (!replay && delivery.recording) {
    const byRoot = new Map()
    for (const file of locatedFiles) {
      if (!file.known || containsSecret(file.path)) continue
      if (!byRoot.has(file.root)) byRoot.set(file.root, [])
      byRoot.get(file.root).push(file.path)
    }
    // 한 패치에 두 사본의 편집이 섞여 있어도 각 판은 해당 사본에서만 진행한다.
    const prior = store.rootKey
    try {
      for (const [target, changed] of byRoot) {
        store.rootKey = rootKeyOf(target)
        store.testActivity(delivery.sessionId, channel, { kind: 'edit', files: changed })
      }
    } finally { store.rootKey = prior }
  }
  const queued = delivery.agentKey === agyQueue(root)
  const notes = locatedFiles.flatMap(located => {
    if (!located.known || located.root !== root || containsSecret(located.path)) return []
    const tests = matchFiles(pages, [located]).flatMap(match => match.pages.flatMap(page => page.pairedTests))
    const stale = located.known ? pages.filter(page => page.sources.some(source => source.path === located.path && (source.stale || source.missing))) : []
    if ((!tests.length && !stale.length) || !delivery.once(queued ? `post:${located.path}` : `post:${rootKeyOf(root)}:${located.path}`, { rev: stale.length ? 2 : 1 })) return []
    return [[
      `${located.path}에 짝지은 시험: ${testCommands(tests).join(' / ') || '없음'}`,
      ...stale.map(page => `위키 쪽 ${page.id}: ${staleNotes({ sources: page.sources.filter(source => source.path === located.path) }).join(', ')}`),
    ].join('\n')]
  })
  return clip(notes.join('\n'), LIMIT.short)
}

function beforeStop(context) {
  // 중단·읽기 전용이거나 조건을 확인할 수 없을 때는 재실행을 권하지 않는다.
  if (actionState(context)) return ''
  const { store, delivery, channel = 'common' } = context
  const status = pairedStatus(context, store.listPages())
  if (!status?.missing.length) return ''
  const key = createHash('sha256').update(JSON.stringify([store.rootKey, channel,
    status.missing.map(file => [file, status.latest.get(file)])])).digest('hex')
  if (!delivery.once('stop:' + key, { agentKey: stopLedger(store, channel) })) return ''
  return pendingTestNote(status.missing, LIMIT.short)
}

// ---- 들머리 ----

function beforePlainCommand({ delivery }) {
  delivery.reserveChanges()
  return ''
}

/** 위키를 열기 전에 할 일이 있는지 본다. 없으면 null. */
function plan(event, payload, cwd, env) {
  const input = isObject(payload.tool_input) ? payload.tool_input : {}
  const tool = payload.tool_name
  if (event === 'SessionStart') return { run: sessionStart, at: cwd }
  if (event === 'SubagentStart') return { run: subagentStart, at: cwd }
  if (env.EGDESK_DEV_WIKI_READONLY === 'on') return null // 붙인 기록을 남길 수 없어 같은 글이 되풀이된다
  if (event === 'UserPromptSubmit') {
    if (typeof payload.prompt !== 'string') return null
    // A scheduled wake-up may say "resume". Only repeat a prior pause in
    // this session. Never read the scheduled body as a question or a rule.
    if (isT3Schedule(payload.prompt)) return { run: beforePlainCommand, at: cwd, pauseOnly: true }
    if (!isNoise(payload.prompt)) return { run: promptSubmit, at: cwd }
    const topic = scheduledOrQuoted(payload) ? '' : assignedTopic(payload.prompt)
    return topic && !hasIndirectNotice(topic) && !hasAssistantCitation(topic) ? { run:assignedContext, topic, at:cwd } : null
  }
  if (event === 'Stop') {
    if (payload.stop_hook_active === true) return null
    return { run: env.EGDESK_DEV_WIKI_STOP_CHECK === 'on' ? beforeStop : endCue, at: cwd }
  }
  if (event === 'PreToolUse' && AGENT_TOOLS.includes(tool)) {
    if (tool === 'mcp__t3_code__t3_thread_send' && !(typeof input.threadId === 'string' && /^thread:delegated-task:\S+$/.test(input.threadId))) {
      return { run: beforePlainCommand, at: cwd, pauseOnly: true }
    }
    return { run: beforeAgent, at: cwd, input }
  }
  // 감싼 JS의 문자열로 안쪽 도구나 작업 폴더를 추정하지 않는다.
  // 현재 대화에 걸린 중단·읽기 전용 등의 조건은 실행 전에 알린다.
  if (event === 'PreToolUse' && tool === 'functions.exec') return { run: beforePlainCommand, at: cwd }
  if (event === 'PreToolUse' && SHELL_TOOLS.includes(tool)) {
    const command = commandOf(input)
    if (!command.trim()) return null
    const plain = !ACTIONS.some(action => action.pattern.test(command)) && !filesInCommand(command).length
    if (plain && !validHookSession(payload.session_id)) return null
    let at
    try { at = shellDirectory(input, cwd) } catch { /* 유효하지 않은 실행 위치로 글을 조회하지 않는다. */ }
    return { run: plain || !at ? beforePlainCommand : beforeCommand, at, command }
  }
  if ((event === 'PreToolUse' && tool === 'Read') || (['PreToolUse', 'PostToolUse'].includes(event) && EDIT_TOOLS.includes(tool))) {
    const files = filesOf(tool, input)
    // 다른 폴더에서 시작한 세션이라도 이 저장소의 파일을 만지면 그 파일이 있는 저장소를 본다.
    const at = files.map(file => locateFile(file, cwd)).find(located => located.known)?.root ?? cwd
    return files.length ? { run: event === 'PreToolUse' ? beforeFiles : afterEdit, at, files, max: LIMIT.file } : null
  }
  return null
}

/** 훅 하나를 처리해 표준 출력에 쓸 글을 돌려준다. 붙일 것이 없거나 무언가 고장 났으면 빈 글이다. */
export async function runHook(event, raw, { env = process.env } = {}) {
  let store
  try {
    if (env.EGDESK_DEV_WIKI_HOOKS === 'off') return ''
    const payload = JSON.parse(raw)
    if (!isObject(payload)) return ''
    if (event === 'PreToolUse' && DIRECT_TOOL_ALIASES.has(payload.tool_name)) payload.tool_name = DIRECT_TOOL_ALIASES.get(payload.tool_name)
    const cwd = typeof payload.cwd === 'string' && path.isAbsolute(payload.cwd) ? payload.cwd : env.CLAUDE_PROJECT_DIR || process.cwd()
    const job = plan(event, payload, cwd, env)
    // 파일과 무관한 명령에는 기존 전달 기록만 대조한다. 빈 저장소를 만들거나 씨앗을 다시 읽지 않는다.
    if (job?.run === beforePlainCommand || job?.run === endCue) {
      const paths = storagePaths(env)
      if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
    }
    if (!job) return ''
    const repo = job.at && findRepo(job.at)
    const origin = event === 'PreToolUse' && job.at !== cwd ? findRepo(cwd) : repo
    if (!repo?.known && !origin?.known) return ''
    if (!repo?.known) {
      const paths = storagePaths(env)
      if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
    }
    store = openDevWikiStore({ env, readOnly: env.EGDESK_DEV_WIKI_READONLY === 'on' })
    const context = { ...job, store, payload, cwd: job.run === beforeCommand ? job.at : cwd,
      root: repo?.known ? repo.root : origin.root, env, delivery: new Delivery(store, payload) }
    // 도구가 가리킨 폴더는 자료 선택에 쓰고, 실행 조건은 요청을 받은
    // 세션 쪽에서만 읽는다. 외부 폴더에는 위키 글과 경로를 붙이지 않는다.
    if (origin?.known) store.rootKey = rootKeyOf(origin.root)
    if (event === 'Stop') {
      endCue(context)
      if (job.run === endCue) return ''
    }
    const before = event === 'PreToolUse' && origin?.known
    if (before && repo?.known && origin.root === repo.root) recordPreToolEntry(context)
    const prior = before || job.pauseOnly ? actionState(context) : null
    // 예약과 일반 스레드 전달에는 위임 자료나 질문 선별 결과를 붙이지 않는다.
    if (job.pauseOnly) {
      if (!prior?.paused && !prior?.issue) return ''
      const message = actionNote(context, prior, { before: true })
      context.delivery.count(context)
      return JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: event, additionalContext: message } })
    }
    const applicable = before && !prior && repo?.root === origin.root
    const kind = applicable && toolKind(payload.tool_name, job.command)
    // The first generic action may be a commit, even if the same direct
    // command also runs a test. Never unpack a JavaScript wrapper here.
    const heavy = applicable && job.run === beforeCommand &&
      ACTIONS.some(action => ['test', 'build'].includes(action.kind) && action.pattern.test(job.command))
    const resourceKind = kind === 'delegate' ? 'delegate' : heavy ? 'heavy' : null
    const checkTime = before && repo?.root === origin.root && payload.tool_name !== 'Read'
    const limitBefore = checkTime && deadlineSnapshot(context)
    if (deadlinePassed(limitBefore)) {
      // Advisory only. Do not record a handoff or test request here.
      const message = [actionNote(context, prior, { before: true }), deadlineNote(limitBefore)].filter(Boolean).join('\n')
      return JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: event, additionalContext: message } })
    }
    const signal = event === 'PreToolUse' && !prior && origin?.known && repo?.root === origin.root
      ? activeCue(context, toolKind(payload.tool_name, job.command)) : null
    if (signal) {
      context.cueSpace = signal.message.length + 2
      if (context.max) context.max -= context.cueSpace
    }
    if (resourceKind === 'heavy') {
      const reservation = resourceNotice(context, 'heavy', { reserve: true })
      if (reservation) context.cueSpace = (context.cueSpace || 0) + reservation.length + 2
    }
    if (repo?.known && job.run !== beforePlainCommand && !prior?.paused) {
      try { indexRepo(store, repo.root) }
      catch (error) {
        // 대상 사본을 색인할 수 없어도 대화의 기존 제한은 실행 전에 알려야 한다.
        const current = before ? actionState(context) : prior
        if (!current && !checkTime) throw error
        // Reread the active session after a slow index failure. Do not
        // prepare pages, register an assignment or infer tool permission.
        const deadline = checkTime && deadlineSnapshot(context)
        const message = [
          actionNote(context, current, { before: true }),
          deadlineNote(deadline),
          resourceKind && !current && !deadlinePassed(deadline) && resourceNotice(context, resourceKind),
        ].filter(Boolean).join('\n')
        return message ? JSON.stringify({ systemMessage: message,
          hookSpecificOutput: { hookEventName: event, additionalContext: message } }) : ''
      }
    }
    if (prior) {
      context.caution = 300
      if (context.max) context.max -= context.caution
    }
    // 중단 중에는 새 작업 인계나 시험 이력을 만들지 않는다. 권한 허용·거부는 호출자가 결정한다.
    if (prior?.paused && repo?.known) context.delivery.reserveChanges()
    const body = !repo?.known || prior?.paused ? '' : await job.run(context)
    const outsideChange = before && !repo?.known && context.delivery.hasChanges()
    const current = before ? actionState(context) : prior
    if (current?.paused) context.warning = undefined
    if (outsideChange) context.warning = OUTSIDE_CHANGE
    const caution = actionNote(context, current, { before: true })
    const deadline = checkTime && deadlineSnapshot(context)
    const elapsed = deadlinePassed(deadline)
    const timing = deadlineNote(deadline)
    if (elapsed) context.warning = [caution, timing].filter(Boolean).join('\n')
    const guide = current || elapsed ? '' : deliverCue(context, signal)
    const resources = resourceKind && !current && !elapsed && resourceNotice(context, resourceKind)
    const prepared = [caution, timing, outsideChange && OUTSIDE_CHANGE, guide, resources, current?.paused || elapsed ? '' : body].filter(Boolean).join('\n\n')
    const limit = SHELL_TOOLS.includes(payload.tool_name) ? LIMIT.Bash : LIMIT.file
    const text = context.delivery.finish(prepared, before && repo?.known ? limit : 0)
    context.delivery.count(context)
    // Every additional notice must be included in the fingerprint, even
    // when no page survived the budget or the session delivery cursor.
    try { context.trace?.(store, text, context.delivery.includedPages) }
    catch { /* A failed local observation must not discard a prepared reply. */ }
    return text ? JSON.stringify({ ...(context.warning && { systemMessage: context.warning }),
      hookSpecificOutput: { hookEventName: event, additionalContext: text } }) : ''
  } catch { return '' } finally { store?.close() }
}

// Antigravity는 도구 전후에 글을 붙일 수 없다. 예약과 실제 전달을 다른 작업자 키로 구별한다.
// 원문이나 명령은 적지 않고 쪽 id와 판, 행동 종류, 편집한 상대 경로만 기록한다.
// 같은 대화 번호가 여러 사본을 오가더라도 대기 자료는 대상 폴더에서만 꺼낸다.
const agyQueue = root => '#agy-pending:' + rootKeyOf(root)
// 따옴표로 감싼 Node 실행 경로와 위키가 안내하는 Python 짝 시험도 알아본다.
const AGY_TEST = new RegExp(String.raw`${START}(?:(?:"[^"\n]*/node"|'[^'\n]*/node')\s[^;&|\n]*--test\b|(?:\S*/)?python3?\s[^;&|\n]*\btest_\w+\.py\b)`)

async function queueAntigravityTool(context, event, { name, args }) {
  const { store, delivery, cwd, env, root } = context
  const sessionId = delivery.sessionId
  if (!delivery.recording) return
  if (event === 'PostToolUse') {
    if (typeof args.Path !== 'string' || !args.Path) return
    const file = locateFile(args.Path, cwd)
    if (!file.known || containsSecret(file.path)) return
    // 편집 원장에는 바로 적고, 짝 시험과 낡음 안내는 아직 전달된 것으로 치지 않는다.
    const pending = new Delivery(store, { session_id: sessionId, agent_id: agyQueue(root) })
    if (file.root === root) afterEdit({ ...context, delivery: pending, files: [file.path], cwd: file.root })
    return
  }

  const active = actionState(context)
  if (active?.paused || active?.issue) return
  const kind = name === 'invoke_subagent' && typeof args.Prompt === 'string' ? 'delegate'
    : name === 'run_command' && typeof args.CommandLine === 'string'
      ? (AGY_TEST.test(args.CommandLine) ? 'test' : toolKind('exec_command', args.CommandLine))
    : typeof args.Path !== 'string' || !args.Path ? null
    : name === 'read_file' ? 'read' : ['edit_file', 'write_file'].includes(name) ? 'edit' : null
  const signal = !active && !context.crossRoot && activeCue(context, kind)
  // 도구 반환에는 글을 실을 수 없다. 다음 호출에서 같은 요청인지 다시 확인한다.
  if (signal) store.deliver({ sessionId, agentKey: agyQueue(root), items: [{ key: 'choice:feedback:' + kind, rev: signal.serial }] })
  if (name === 'invoke_subagent') {
    if (typeof args.Prompt === 'string') await beforeAgent({ ...context, cueSpace: signal ? signal.message.length + 2 : 0,
      input: { ...args, prompt: args.Prompt } })
    return
  }
  const items = []
  let files = []
  if (name === 'run_command' && typeof args.CommandLine === 'string') {
    files = filesInCommand(args.CommandLine)
    const actions = ACTIONS.filter(({ pattern, kind }) => pattern.test(args.CommandLine) || (kind === 'test' && AGY_TEST.test(args.CommandLine)))
    for (const action of actions) items.push({ key: `action:${action.kind}`, rev: 1 })
    if (!active) noteTestRequest(context, args.CommandLine)
  } else if (['read_file', 'edit_file', 'write_file'].includes(name) && typeof args.Path === 'string' && args.Path) {
    files = [args.Path]
  }
  if (files.length) {
    const pages = store.listPages()
    const located = files.map(file => locateFile(file, cwd))
    const matched = matchFiles(pages, located).flatMap(match => match.pages)
    const query = located.filter(f=>f.known && f.root===root && !containsSecret(f.path)).map(f=>f.path).join(' ')
    if (query) for (const topic of capabilityTopics({ env,root }, query)) items.push({key:'capability:'+topic,rev:1})
    for (const page of withPending(matched, pages)) items.push({ key: page.id, rev: page.rev })
  }
  if (items.length) store.deliver({ sessionId, agentKey: agyQueue(root), items })
}

function antigravityNotices(context, reserved = 0) {
  const { store, delivery, root, env, origin } = context
  if (!delivery.recording) return ''
  // 길이 한도로 생략한 쪽과 이미 사라진 쪽도 이번 예약에서 끝낸다. 실제 전달 기록은 Delivery가 따로 남긴다.
  const pending = store.takeDeliveries(delivery.sessionId, agyQueue(root))
  if (!pending.length) return ''
  const active = actionState(context)
  if (active?.paused || active?.issue) return ''
  const pages = store.listPages()
  const feedback = 'choice:feedback:'
  const keys = new Set(pending.map(item => item.key).filter(key => !key.startsWith(feedback)))
  const pendingActions = ACTIONS.filter(action => keys.has(`action:${action.kind}`))
  const actions = pendingActions.filter(action => delivery.once(`action:${action.kind}`))
  const notes = []
  if (!active && pendingActions.some(action => ['test','build'].includes(action.kind))) notes.push(resourceNotice(context, 'heavy'))
  if (!active && origin.invocationNum > 0 && !context.warning) {
    for (const { key, rev } of pending) {
      if (!key.startsWith(feedback)) continue
      const signal = activeCue(context, key.slice(feedback.length))
      if (signal?.serial === rev) notes.push(deliverCue(context, signal))
    }
  }
  const topics = [...keys].filter(k=>k.startsWith('capability:')).map(k=>k.slice('capability:'.length))
  if (topics.length) notes.push(capabilityContext({env,root,delivery},{ phase:'file', topics, max:900 }))
  if (actions.length) {
    keys.add('rule/hygiene-tests')
    notes.push(`EG-Desk 개발 위키에서 ${actions.map(action => action.label).join(', ')}에 적용되는 기준은 rule/hygiene-tests에 있어요.`)
    notes.push(...new Set(actions.map(action => actionGuidance(action.kind)).filter(Boolean)))
  }
  if (!active) {
    const review = pendingActions.find(action => ['commit', 'push', 'pr'].includes(action.kind))
    if (review) notes.push(testNoteOnce(context, review.kind, pages, 580))
  }
  notes.push(delivery.pages(withPending(store.resumedPages(pages, keys), pages), {
    max: LIMIT.file-reserved-notes.reduce((length, note) => length + (note ? note.length + 2 : 0), 0), limit: 6, header: 'EG-Desk 개발 위키에서 방금 한 작업에 걸린 글이에요.',
  }))
  // 원문 상태는 다시 읽되, 안내 재생이 새 편집이 되지 않도록 한다.
  for (const key of keys) if (key.startsWith('post:')) notes.push(afterEdit({ ...context, files: [key.slice(5)], cwd: root, replay: true }))
  return notes.filter(Boolean).join('\n\n')
}

function antigravityStart(context, parentId) {
  const { store, delivery, payload } = context
  const { sessionId } = delivery
  // 시작 알림이 다시 와도 전달 기록을 지우거나 다음 작업자 몫을 꺼내지 않는다.
  if (delivery.recording && store.deliveries(sessionId).length) payload.source = 'resume'
  const common = sessionStart(context)
  if (!delivery.recording || payload.source === 'resume' || typeof parentId !== 'string' || !parentId || parentId === sessionId) return common
  const ids = store.takeHandoff(parentId, '', sessionId, 'antigravity')
  const parentRule = actionState(context, { parent: parentId })?.paused || deadlinePassed(deadlineSnapshot(context))
    ? '' : localRule(context, { parent: parentId, once: true })
  if (!ids.length) return [parentRule, common].filter(Boolean).join('\n\n')
  const pages = store.listPages()
  const work = delivery.pages(withPending(store.resumedPages(pages, new Set(ids)), pages), {
    max: LIMIT.SubagentStart - common.length - parentRule.length - 4, header: 'EG-Desk 개발 위키에서 맡은 일과 이어지는 글이에요.',
  })
  return [parentRule, common, work].filter(Boolean).join('\n\n')
}

function antigravityWorkspace({ cwd, workspacePaths }) {
  // 명시한 작업 폴더가 다른 저장소이면 거기서 멈춘다. 폴더가 없을 때만 작업 공간들을 차례로 본다.
  const workspaces = Array.isArray(workspacePaths) && workspacePaths.length ? workspacePaths : [process.cwd()]
  const candidates = cwd ? [cwd] : workspaces
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate || candidate.includes('\0')) continue
    let at
    try { at = realpathSync.native(candidate) } catch { continue }
    const repo = findRepo(at)
    if (repo?.known) return { cwd: at, root: repo.root }
  }
  return null
}

/** Antigravity의 엄격한 protojson에는 각 시점이 받는 필드만 보낸다. */
export async function runAntigravityHook(event, raw, { env = process.env } = {}) {
  let store
  try {
    if (env.EGDESK_DEV_WIKI_HOOKS === 'off') return ''
    const input = JSON.parse(raw)
    if (!isObject(input) || (input.hookEventName && input.hookEventName !== event)) return ''
    const readOnly = env.EGDESK_DEV_WIKI_READONLY === 'on'
    if (readOnly && event !== 'SessionStart') return ''
    if (event === 'Stop') {
      if (input.fullyIdle === false || input.continuationActive === true) return ''
      if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return ''
      if (env.EGDESK_DEV_WIKI_STOP_CHECK !== 'on') {
        const paths = storagePaths(env)
        if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
      }
    } else if (event === 'PreInvocation') {
      if (!Number.isInteger(input.invocationNum) || input.invocationNum < 0) return ''
    } else if (event === 'PreToolUse' || event === 'PostToolUse') {
      if (!isObject(input.toolCall?.args)) return ''
      if (event === 'PostToolUse' && (input.error || !['edit_file', 'write_file'].includes(input.toolCall.name))) return ''
    } else if (event !== 'SessionStart') return ''

    const source = antigravityWorkspace(input)
    if (!source || containsSecret(input.conversationId)) return ''
    let workspace = source
    if (event === 'PreToolUse' && input.toolCall.name === 'run_command') {
      const cwd = shellDirectory(input.toolCall.args, source.cwd)
      if (!cwd) return ''
      workspace = antigravityWorkspace({ cwd })
      if (!workspace) return ''
    } else if (['PreToolUse', 'PostToolUse'].includes(event)
        && ['read_file', 'edit_file', 'write_file'].includes(input.toolCall.name)) {
      const file = input.toolCall.args.Path
      if (typeof file !== 'string' || !file) return ''
      const target = locateFile(file, source.cwd)
      if (!target.known || containsSecret(target.path)) return ''
      workspace = { cwd: source.cwd, root: target.root }
    }
    const payload = { session_id: input.conversationId, prompt: input.lastUserInput, transcript_path: input.transcriptPath }
    store = openDevWikiStore({ env, readOnly })
    const delivery = new Delivery(store, payload)
    const crossRoot = source.root !== workspace.root
    const context = { store, delivery, payload, ...workspace, env, channel:'antigravity', origin: input, crossRoot }
    if (event === 'PreToolUse') recordPreToolEntry(context)
    if (crossRoot && event === 'PreToolUse') {
      store.rootKey = rootKeyOf(source.root)
      if (actionState(context)) return ''
    }
    store.rootKey = rootKeyOf(workspace.root)
    const ask = event === 'PreInvocation' && input.invocationNum === 0 && typeof payload.prompt === 'string' && !isNoise(payload.prompt)
    // 도구 시점에는 주입하지 않고 다음 모델 호출에서만 전달을 확정한다.
    const reserved = event === 'PreInvocation' && !ask ? delivery.reserveChanges() : 0
    if (event === 'Stop') {
      endCue(context)
      if (env.EGDESK_DEV_WIKI_STOP_CHECK !== 'on') return ''
    }
    let repeated
    if (event === 'PreInvocation' && input.invocationNum > 0 && typeof payload.prompt === 'string'
        && !isNoise(payload.prompt) && directRequest(context, payload.prompt)) {
      const mix = workingMix(context, payload.prompt)
      // Repeated input can add a restriction only. In particular it must
      // not resolve "tomorrow" a second time after midnight.
      repeated = mix ? mix.parts?.action : resolveActionDirective(payload.prompt) && payload.prompt
    }
    const active = event === 'PreInvocation' && !ask ? actionState(context,
      repeated ? { prompt: repeated, restrictOnly: true } : {}) : null
    if (repeated && active) rememberCue(context, true, true)
    const timing = event === 'PreInvocation' && !ask && deadlineSnapshot(context)
    if (event === 'PreInvocation' && !ask && !active && !timing?.current?.until && !reserved && (!delivery.recording || !store.deliveries(delivery.sessionId, agyQueue(workspace.root)).length)) return ''
    if (!active?.paused) indexRepo(store, workspace.root)
    if (event === 'Stop') {
      const reason = beforeStop(context)
      return reason ? JSON.stringify({ decision: 'continue', reason }) : ''
    }
    if (event === 'PreToolUse' || event === 'PostToolUse') {
      await queueAntigravityTool(context, event, input.toolCall)
      return ''
    }
    const common = event === 'SessionStart' ? antigravityStart(context, input.rootConversationId)
      : [ask ? await promptSubmit(context) : actionNote(context, active), deadlineNote(timing),
        !deadlinePassed(timing) && antigravityNotices(context, reserved + (active ? 300 : 0))].filter(Boolean).join('\n\n')
    const text = delivery.finish(common)
    delivery.count(context)
    return text ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) : ''
  } catch { return '' } finally { store?.close() }
}
