import { linkedTeam, teamHooksOn } from './team-connection.mjs'
import { antigravityTurn, commonTurn } from './team-turn.mjs'
import { troubleAtStart } from './wiki-trouble.mjs'
// 여섯 시점에 필요한 글을 붙인다. 기본은 로컬이며 공용 스위치는 질문과 위임, 대화별 동의는 직접 질문에서만 앱의 중계를 쓴다.
// 어떤 고장에도 빈 글을 돌려주고(명령줄은 종료 코드 0), 도구를 막거나 바꾸는 답은 하지 않는다. 사람이 한 말과 작업 지시문은 저장하지 않는다.
// 사용자가 이미 답한 것을 묻는 질문 카드만 한 번 돌려준다(before-question.mjs). 같은 카드를 다시 부르면 그대로 뜬다.
import path from 'node:path'
import { createHash } from 'node:crypto'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { openDevWikiStore, validHookSession } from './store.mjs'
import { storagePaths } from './schema.mjs'
import { indexRepo, rootKeyOf } from './indexer.mjs'
import { capabilityDeliveryScope, findRepo, locateFile, readCapabilityRows, readOntologyCodeLinks } from './readers.mjs'
import { ontologyCodeLinksContext, questionContext, stateQuestions } from './ontology-context.mjs'
import { checkOntologyCompletion, evaluateLayerGate } from './ontology-layer-gate.mjs'
import { activePovPolicy, filterPagesByPov, povBoundaryNotice } from './pov-firewall.mjs'
import { asksAhead, asksState, devSpace } from './dev-space.mjs'
import { nowFacts } from './now-facts.mjs'
import { firstOffer } from './first-offer.mjs'
import { handedWithoutId, handedWork } from './handed-work.mjs'
import { HANDED, liveAnswers, USAGE } from './live-answers.mjs'
import { usageLine, usageNote } from './usage-left.mjs'
import { assignedTopic, holdsSecret, isAppNotice, isNoise, isT3Schedule, localAssignmentPages, matchFiles, nameFiles, selectAssignmentPages, selectPages, spoken, withPending } from './selector.mjs'
import { alwaysAttached, callsGitShow, deadlineClock, decidedByUser, hearsayNote, labelOf, renderAssignment, renderContext, renderPriorityContext, shorten, staleNotes, testCommands, untilText } from './formatter.mjs'
import { testRequest } from './test-outcome.mjs'
import { cleanText, containsSecret, withoutSecrets } from './sanitizer.mjs'
import { T3_SENDER, answerAbove, answerReviewHistory, byPrintMode, cardAnswer, engineWorker, hasAssistantCitation, hasIndirectNotice, indirectAuthor, isRollout, openedByProgram, ownWords, readConversation, relayedMessage, scheduledOrQuoted, toolsSinceWords, unwrapT3Prompt, wasHeard, withoutAttachments } from './conversation.mjs'
import { openedByT3 } from './said-record.mjs'
import { citationFeedback, citedSpeech, splitSpeechPieces } from './speech-pieces.mjs'
import { approvedBy, approvedLineIn, isAgreement } from './corrections.mjs'
import { confirmationLine, confirmedDecision, localDecision, recordLocalDecision } from './auto-correction.mjs'
import { editorHandlesFeedback, observeEditorPrompt, wakeEditor } from './wiki-editor.mjs'
import { KEEP_NOTE, correctionCue, evaluateTurn, localTurnReaction, noteFor } from './feedback-tracker.mjs'
import { unkeptNote } from './unkept-speech.mjs'
import { askAgain, markAsked } from './asked-again.mjs'
import { fixNote } from './fix-requests.mjs'
import { beforeActionGuidance, directFeedbackGuidance, feedbackCue, questionGuidance, resourceInstruction, resourcePointer, RESOURCE_PAGE } from './resource-guidance.mjs'
import { resolveActionDirective, resolveDeadlineDirective, resolveWorkerDirective, setsAnyCondition, setsConditionsOnly, splitWorkingInstructions, workerDelegationCheck, workerNotice } from './directive-context.mjs'
import { BROKEN, codexPromptMode, createDecider, decisionSetting } from './selector-decision.mjs'
import { contextLimit, contextPacket } from './context-delivery.mjs'
import { changedEditions } from './changed-editions.mjs'
import { detourEnd } from './wiki-lifetime.mjs'
import { fromParent, leaveWorkflow, workflowPages, workflowScript, workflowTask } from './workflow-context.mjs'
import { majorAction, majorPages, majorWork } from './major-actions.mjs'
import { compactedEditions, matchedPages, messageKey, planItems, PLAN_TOOLS, promptReceipt, receiptOutcome, recordTurnFinal, routingDigest, rewoundTopic, stripTopicTreeText, topicFrame, topicNotice, topicTreePromptCandidates, rememberTopic, topicPages } from './routing-events.mjs'
import { rewoundSince, rewoundSpans } from './rewound-turns.mjs'
import { antigravityPreparation, promptDigest, tracePreparation } from './prompt-trace.mjs'
import { antigravityContinues, antigravityFinalAnswer, antigravityTranscriptPath } from './antigravity-trace.mjs'
import { NOTICE_ROOM, SHARED_START, lastCompaction, roomAfter } from './antigravity-compaction.mjs'
import { claudePreparation, claudeTranscriptPath, isClaudeHook } from './claude-trace.mjs'
import { firedSchedule, keepSchedules } from './claude-schedules.mjs'
import { SKIP_KINDS, reviewEligible, reviewNote, usableAnswer, waitingQuestion, WAIT_NOTE } from './answer-check.mjs'
import { LOOKED, answerReviewHash, answerRuleSummaries, checkCompletion, questionInput, QUESTION_TOOLS, retiredKinds, sortReviewIssues } from './completion-review.mjs'
import { askedAgain, beforeCard } from './before-question.mjs'
import { answersElsewhere, answersNote, relatedAnswers } from './answers-elsewhere.mjs'
import { heldBy, partlyHeld, passesOn, standingLimits, startsWork, wish } from './stop-request.mjs'
import { t3AnswerAbove, t3AnswerContext, t3Said } from './t3-answer-source.mjs'
import { conversationAround, recentSpeech, speechBehind } from './t3-talk.mjs'
import { assignedWork, pagesAtStart, pagesForWork, tasksIn, withoutPreface } from './assigned-work.mjs'
import { screenGuides } from './screen-request.mjs'
import { readCited } from './cited-turn.mjs'
import { copyChanges, patchCopyChanges, readerCopyNotice } from './reader-copy-review.mjs'
import { screenTryout } from './screen-tryout.mjs'
import { readByPeople, writingGuide } from './reader-first.mjs'
import { WRITING_GUIDE, writingGist } from './writing-request.mjs'
import { newCopyNote } from './new-copy.mjs'
import { editsLeft, editsOf, watchShell } from './shell-edits.mjs'
import { stalePass } from './stale-pass.mjs'
import { FRESH, asksFreshEyes, freshEyes, keepFresh } from './fresh-eyes.mjs'
import { comparisonText, mergesPullRequest, operationComparison } from './operation-comparison.mjs'
import { fileMemoQueuedPaths, fileMemoQueueItems, memoRepo, renderFileMemos } from './file-memos.mjs'
import { isMemoPath, shellMemoPaths, wrappedMemoPaths } from './file-memo-paths.mjs'

// SessionStart는 지금 상태까지 합쳐 Codex가 받는 5000자 안에 둔다.
const LIMIT = { SessionStart: 4900, UserPromptSubmit: 8000, file: 4000, Bash: 2000, SubagentStart: 6000, short: 1000, now: 1500 }
const NOTE_LIMIT = 900
const DECIDED_LIMIT = 900
const DECIDED_HEADER = '사람이 정한 것 (지금 일과 걸리면 따름. 전문은 wiki_get, 더 찾기는 wiki_search)'
// Daily counters distinguish the two hook protocols. Session keys also
// distinguish Claude from Codex within the common protocol.
const protocol = channel => channel === 'antigravity' ? channel : 'common'
const MORE_CHANGES = '아직 전달하지 못한 지시 변경이 있습니다. 이전 조건을 적용하기 전에 변경 내용을 확인하세요.'
const OUTSIDE_CHANGE = '위키 지시가 변경됐습니다. 이전 조건을 적용하기 전에 원래 작업 폴더에서 최신 지시를 확인하세요.'
/** Stop 안내는 작업자끼리 공유하되 실제 편집 판과 작업 폴더를 구별한다. */
const stopLedger = (store, channel) => '#edits:' + (channel ?? 'common') + ':' + store.rootKey
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']
const SHELL_TOOLS = ['Bash', 'shell', 'local_shell', 'exec_command']
// T3 Code에서 일을 맡기는 도구와 공통 훅에서 부르는 이름. 새 대화를 열어 시키는 것도 맡기는 것이다.
const T3_DELEGATE = 'mcp__t3_code_direct__delegate_task', T3_SEND = 'mcp__t3_code__t3_thread_send'
const T3_ASSIGNMENTS = new Map([['delegate_task', T3_DELEGATE], ['t3_thread_send', T3_SEND],
  ['create_threads', 'mcp__t3_code__create_threads'], ['t3_thread_launch', 'mcp__t3_code__t3_thread_launch']])
const SEPARATE_ASSIGNMENTS = ['followup_task', ...T3_ASSIGNMENTS.values()]
const DIRECT_TOOL_ALIASES = new Map([...T3_ASSIGNMENTS].flatMap(([name, tool]) =>
  [['mcp__t3-code__' + name, tool], [tool.slice(0, -name.length - 2) + '.' + name, tool]]))
const AGENT_TOOLS = ['Agent', 'Task', 'Workflow', 'spawn_agent', ...SEPARATE_ASSIGNMENTS]
/** 앞서 맡긴 T3 작업의 대화인지. 사람이 연 대화에 보내는 말은 위임이 아니다. */
const isDelegatedThread = id => typeof id === 'string' && /^thread:delegated-task:\S+$/.test(id)
// T3 Code의 tool_call은 여러 도구를 감싼다. 일을 맡기는 도구만 공통 훅의 이름으로 바꾸고 나머지는 null이다.
const T3_QUESTIONS = ['request_user_input', 'request_user_input_async', 'ask_user']
const t3Assignment = (name, input) => T3_ASSIGNMENTS.has(name) && isObject(input) ? { tool: T3_ASSIGNMENTS.get(name), input } : null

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
/** 맡기는 글. 대화를 여러 개 여는 도구에는 대화마다 따로 있다. */
const threadTexts = input => Array.isArray(input.threads) ? input.threads.map(thread => thread?.prompt).filter(text => typeof text === 'string') : undefined
const assignedText = input => input.prompt ?? input.message ?? input.task ?? threadTexts(input)?.join('\n\n')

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
const directiveNote = summary => cleanText(summary, 400, { singleLine: true }).replace(/\b(?:fix|note)\/[a-f0-9]{12}\b/gi, '[위키 쪽]')
const directiveClock = until => (Number.isFinite(Date.parse(until)) ? ` (기한 ${deadlineClock(until)})` : '')
const usableDirective = ({ kind, summary }) => (kind === 'current' || kind === 'replace') && !!summary && !containsSecret(summary)
function directiveNotice({ kind, summary, until }) {
  if (kind === 'withdraw') return '앞서 받은 위키 지시는 철회되어 효력이 끝났습니다. 같은 범위에 이전 조건을 다시 적용하지 마세요.'
  if (kind === 'expired') return '앞서 받은 위키 지시는 기한이 만료되어 효력이 끝났습니다. 이전 조건으로 돌아가지 마세요.'
  if (!usableDirective({ kind, summary })) return '앞서 받은 위키 지시의 현재 효력이 불분명합니다. 이전 값을 추정하지 말고 실행 전에 변경 내용을 먼저 확인하세요.'
  return `앞서 받은 위키 지시는 교체되어 효력이 끝났습니다. 같은 범위에 적용할 최신 직접 지시${directiveClock(until)}\n${directiveNote(summary)}`
}

// 누가 언제 정했고 언제 따르는지를 한 번만 밝히고, 지시는 나중에 한 말부터 한 줄씩 적는다.
const DIRECTIVES = '사람이 직접 정한 지시예요. 지금 일이 여기에 걸리면 따라 주세요.'
function directiveText(changes) {
  const current = changes.filter(change => change.kind === 'current' && usableDirective(change))
  const day = at => { const time = Date.parse(at); return Number.isFinite(time) ? `${new Date(time).getMonth() + 1}/${new Date(time).getDate()}` : '' }
  const lines = current.toSorted((a, b) => (Date.parse(b.saidAt) || 0) - (Date.parse(a.saidAt) || 0))
    .map(({ summary, until, saidAt }) => `- ${[day(saidAt), directiveNote(summary)].filter(Boolean).join(': ')}${directiveClock(until)}`)
  return [...changes.filter(change => !current.includes(change)).map(directiveNotice), lines.length ? [DIRECTIVES, ...lines].join('\n') : ''].filter(Boolean).join('\n\n')
}

/**
 * 세션 하나, 작업자 하나의 전달을 다룬다. 세션 번호가 없으면 기록 없이 붙인다.
 * 쪽은 id 그대로, 쪽이 아닌 것은 머리글(line:, action:, tests:, post:, stop:)을 붙여 적는다.
 */
class Delivery {
  #updates = new Set()
  #prepared = new Set()
  includedPages = 0
  renderedPages = null

  // 훅 한 번에 같은 종류는 한 번만 센다. 수신, 인용, 실제 실행 통계와 섞지 않는다.
  mark(event) { this.#prepared.add(event) }

  count({ env, root, channel = 'common' }) {
    if (!this.#prepared.size || this.store.readOnly) return
    try {
      const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
      if (scope) this.store.recordLocalDecision(scope, protocol(channel), [...this.#prepared])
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
    if (this.recording) {
      const notices = []
      let room = beforeLimit ? beforeLimit - body.length : NOTE_LIMIT
      for (const { id, rev, title, state, back } of this.store.expiryNoticeCandidates(this.sessionId, this.agentKey)) {
        const line = state === 'expired' ? `앞서 받은 위키 쪽 「${title}」은 적용 기간이 끝났어요.${back ? ` 이제 본래 정한 대로예요: ${shorten(back.summary, 100)} [${back.id}]` : ''}`
          : state === 'reviewed' ? `앞서 받은 위키 쪽 「${title}」은 이전 적용 기간이 끝나 위키가 기한을 다시 정리했어요.`
            : `앞서 받은 위키 쪽 「${title}」은 기한 조건을 확인할 수 없어 이번 요청에서 적용을 보류해요.`
        if (line.length + 2 <= room && this.once(`line:wiki-lifetime:${state}:${id}`, { rev })) {
          notices.push(line)
          room -= line.length + 2
        }
      }
      if (notices.length) body = [...notices, body].filter(Boolean).join('\n\n')
    }
    // 선별 때 변경이 없었어도 도구 실행 직전에는 다시 읽는다. 뒤늦게
    // 도착한 요지가 들어가지 않으면 수신 처리하지 않고 확인을 요청한다.
    if (!this.#updates.size && !(beforeLimit && this.hasChanges())) return body
    const room = beforeLimit ? Math.min(NOTE_LIMIT, beforeLimit - (body ? body.length + 2 : 0)) : NOTE_LIMIT
    const changes = []
    let text = '', pending = false
    this.store.deliverDirectiveChanges(this.sessionId, this.agentKey, change => {
      const next = directiveText([...changes, change])
      if (next.length + MORE_CHANGES.length + 2 > room) {
        pending = true
        return false
      }
      changes.push(change)
      text = next
      const event = { replace: 'directiveReplaced', withdraw: 'directiveWithdrawn', expired: 'directiveExpired', uncertain: 'directiveUncertain' }[change.kind]
      if (event) this.mark(event)
      return true
    })
    return [text, pending && MORE_CHANGES, body].filter(Boolean).join('\n\n')
  }

  /** 아직 이 작업자에게 붙이지 않은 판만 골라 글로 만든다. */
  pages(pages, { max, header, limit = Infinity, tests = true, priority, packet, follow, compact }) {
    this.includedPages = 0
    this.renderedPages = null
    this.deferredPages = []
    if (this.agyTrace) for (const page of pages) this.agyTrace.selected.add(page.id)
    if (max <= 0 && !priority) return ''
    let text = ''
    const items = [...new Map(pages.filter(page => !this.#updates.has(page.id)).map(page => [page.id, { key: page.id, rev: page.rev, page }])).values()]
    // 도구 앞에서는 자리가 모자란 쪽을 처음 한 번만 요지로 알린다. 전문은 자리가 있는 다음 작업 앞에서 온다.
    const briefs = priority || !this.recording ? [] : items.map(item => ({ ...item, key: 'brief:' + item.key }))
    this.#deliver([...items, ...briefs], unread => {
      const fresh = unread.filter(item => !briefs.includes(item))
      const told = briefs.length ? new Set(briefs.filter(item => !unread.includes(item)).map(item => item.page.id)) : undefined
      const selected = fresh.slice(0, limit)
      const included = [], directives = [], noted = []
      // 위임을 처음 받은 자식도 지시의 내부 키, 부가 설명과 인용 근거를 받지 않는다.
      for (const item of selected) {
        const directive = item.page.provenance.directive
        if (!directive) continue
        const change = { kind: 'current', summary: item.page.summary, until: directive.until, saidAt: item.page.saidAt }
        const next = directiveText([...directives, change])
        if (next.length > max) continue
        directives.push(change)
        text = next
        included.push(item)
      }
      const regular = selected.filter(item => !item.page.provenance.directive)
      const left = max - (text ? text.length + 2 : 0)
      if (regular.length && (left > 0 || priority)) {
        const candidates = regular.map(item => item.page)
        const options = { max: left, header, noteLimit: NOTE_LIMIT, tests, root: this.store.repoRoot }
        let rendered = priority ? renderPriorityContext(candidates, { ...options, follow, compact }) : renderContext(candidates, { ...options, told })
        const extra = priority && rendered.omitted.length ? packet?.room : 0
        if (extra) {
          rendered = renderPriorityContext(candidates, { ...options, follow, compact, extra })
          if (rendered.extra) packet.extra = rendered.extra
        }
        text = [text, rendered.text].filter(Boolean).join('\n\n')
        // The formatter can omit candidates and reorder the remaining pages.
        // An unnumbered directive notice is not a rendered wiki edition.
        const primary = rendered.primary ?? rendered.included
        if (primary.length) this.renderedPages = { ...rendered, included: primary }
        if (rendered.included.length) this.agyTrace?.blocks.push(rendered)
        included.push(...regular.filter(item => rendered.included.includes(item.page)))
        noted.push(...briefs.filter(item => rendered.noted?.includes(item.page)))
      }
      this.includedPages = included.length
      this.deferredPages = fresh.filter(item => !included.includes(item)).map(item => item.key)
      return [...included, ...noted]
    })
    return text
  }

  assignment(pages, { max, header }) {
    if (!pages.length || max <= header.length) return ''
    let text = ''
    const items = pages.flatMap(page => [page.id, 'brief:' + page.id].map(key => ({ key, rev: page.rev, page })))
    this.#deliver(items, fresh => {
      const available = new Map(fresh.map(item => [item.key, item]))
      const unseen = fresh.filter(({ key }) => available.has('brief:' + key)).map(item => item.page)
      const rendered = renderAssignment(unseen, { max, header, root: this.store.repoRoot })
      text = rendered.text
      return rendered.included.map(({ page, brief }) => available.get((brief ? 'brief:' : '') + page.id))
    })
    return text
  }

  once(key, { rev = 1, agentKey } = {}) { return this.#deliver([{ key, rev }], items => items, agentKey).length > 0 }

  /** 이 작업자에게 이미 붙은 쪽의 id. */
  pageIds() { return [...new Set(this.store.deliveries(this.sessionId, this.agentKey).map(row => row.key))].filter(key => !/^(?:brief|line|action|edit|ran|tests|post|stop|capability|timeline|code-link|choice|directive|now|file-memo|team):/.test(key)) }

  /** 전문이든 한 줄이든 이 작업자가 이미 받은 쪽의 id. */
  heardIds() { return this.recording ? this.store.deliveries(this.sessionId, this.agentKey).map(row => row.key.replace(/^line:/, '')) : [] }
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
  return delivery.once('tests:' + key) ? pairedNote(status, max, store.repoRoot) : ''
}

function noteTestRequest({ store, delivery, env, channel = 'common', cwd, root }, command) {
  if (!delivery.recording) return
  const { files, open } = testRequest(command, cwd, root, env?.HOME)
  // 이름을 아는 시험과 모르는 시험을 한 명령에서 함께 돌렸으면 둘 다 남긴다.
  if (files.length) store.testActivity(delivery.sessionId, channel, { kind: 'requested', files })
  if (open) store.testActivity(delivery.sessionId, channel, { kind: 'requested', files: [] })
}

/** 셸 명령이 고친 파일도 고침으로 남긴다. 한 명령에서 고친 뒤 시험까지 돌렸으면 그 시험이 나중이다. */
function noteShellEdits({ store, delivery, channel = 'common' }, edits) {
  if (!edits || !delivery.recording) return
  const prior = store.rootKey
  const note = (kind, files) => store.testActivity(delivery.sessionId, channel, { kind, files })
  try {
    store.rootKey = rootKeyOf(edits.root)
    if (edits.before.length) {
      note('shell', edits.before)
      if (edits.tests?.files.length) note('requested', edits.tests.files)
      if (edits.tests?.open) note('requested', [])
    }
    if (edits.after.length) note('shell', edits.after)
  } finally { store.rootKey = prior }
}

/** 뒤 훅이 오지 않은 앞 명령의 몫을 셈한다. command를 주면 곧 돌 명령이 고칠 수도 있는 파일을 적어 둔다. */
function settleShell(context, command) {
  const { env, payload, root, delivery } = context
  const own = { session_id: delivery.sessionId, agent_id: payload.agent_id }
  try {
    for (const edits of editsLeft({ env, payload: own, end: command === undefined })) noteShellEdits(context, edits)
    if (command && delivery.recording && !context.crossRoot) watchShell(command, { env, payload: own, cwd: context.at ?? context.cwd, root })
  } catch { /* 고침 하나를 놓쳐도 이 훅이 붙일 글은 남긴다. */ }
}

/** 방금 끝난 셸 명령이 고친 파일. 없으면 위키를 열지 않는다. */
function editedByShell(event, payload, env) {
  if (!['PostToolUse', 'PostToolUseFailure'].includes(event) || !SHELL_TOOLS.includes(payload.tool_name) || env.EGDESK_DEV_WIKI_READONLY === 'on') return null
  try { return editsOf(commandOf(isObject(payload.tool_input) ? payload.tool_input : {}), { env, payload }) } catch { return null }
}

function pairedNote(status, max, root) {
  if (!status || max <= 0) return ''
  const { missing, requested, unclear } = status
  const parts = []
  if (requested.length) parts.push('시험 요청됨 · 실행과 결과 미확인 (' + requested.length + '개)')
  if (unclear.length) parts.push('시험 요청은 있으나 개별 파일 미확인 (' + unclear.length + '개)')
  const left = max - parts.join('\n').length - 1
  const pending = pendingTestNote(missing, left, root)
  if (pending) parts.push(pending)
  else if (requested.length && requested.join(', ').length < left) parts.push(requested.join(', '))
  return parts.join('\n')
}

// ---- 시점마다 하는 일 ----

// 예약, 위임, 인용은 새 지시를 만들지도 직전 요청의 한시 조건을 끝내지도 않는다.
// SessionStart의 source는 대화를 어떻게 열었는지이고, 누가 보냈는지가 아니다.
const OPENED = ['startup', 'resume', 'clear', 'compact']
function mainActor({ delivery, payload, origin = payload }) {
  const sender = OPENED.includes(origin.source) ? { ...origin, source: undefined } : origin
  return delivery.agentKey === 'main' && !indirectAuthor(sender, delivery.sessionId)
}

/**
 * 다른 AI나 프로그램이 claude -p나 codex exec로 띄운 대화인지. 맡긴 글의 조건은 그대로 지키고 위키 글도 붙이되, 사람이 한 말로 세거나 남기지 않는다.
 * 첫 말을 받을 때는 기록 파일이 아직 없을 수 있어 환경의 표시도 본다. T3가 연 대화는 T3 기록이 가른다.
 */
function handedOver(context, prompt = '') {
  const { env, delivery } = context, file = reviewTranscript(context)
  return (openedByProgram(file, env) || byPrintMode(env.CLAUDE_CODE_ENTRYPOINT, prompt)) && !openedByT3(env, file ?? delivery.sessionId)
}

function directRequest(context, prompt) {
  if (context.fired || !mainActor(context) || hasAssistantCitation(prompt)) return false
  const raw = prompt.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').trim()
  if (isNoise(raw) || hasIndirectNotice(raw) || T3_SENDER.test(raw)) return false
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
  const assigned = AGENT_TOOLS.includes(name) && text(assignedText(input))
  if (name === T3_SEND) return assigned ? 't3Followup' : null
  if (name.startsWith('mcp__')) return assigned ? 't3Delegate' : null
  if (assigned) return 'delegate'
}

function recordPreToolEntry(context) {
  const { env, root, channel = 'common', delivery, store } = context
  if (!delivery.recording || !delivery.sessionId.trim() || context.crossRoot) return
  try {
    const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
    if (!scope) return
    const kind = preToolKind(context)
    if (kind) store.recordPreToolEntry(scope, protocol(channel), kind)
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
function actionState(context, { prompt, parent, restrictOnly = false, start = false } = {}) {
  const { store, delivery, channel = 'common' } = context
  const root = channel === 'antigravity' ? context.origin?.rootConversationId : null
  const session = parent ?? (validHookSession(root) ? root : delivery.sessionId)
  const direct = prompt !== undefined && directRequest(context, prompt)
  const resolve = direct || start ? previous => {
    if (!restrictOnly) {
      const next = direct ? resolveActionDirective(prompt, previous) : null
      // 멈춘 뒤에 이어 하라거나(back) 다른 일을 하라고(work) 한 말은 그 멈춤보다 나중 지시다.
      return start && previous?.paused ? { paused: false, readOnly: (next ?? previous).readOnly } : next
    }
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
    return previous ? { ended: !previous.paused ? 'readOnly' : start === 'work' ? 'work' : 'pause' } : null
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
    notes.push(state.ended === 'work' ? '작업 중단이 해제됐습니다. 이번 요청의 범위와 권한을 따르세요.'
      : state.ended === 'pause' ? '작업 중단이 해제됐습니다. 재개로 기존 권한이 넓어지지는 않습니다.'
      : '직전 요청의 읽기 전용 조건이 끝났습니다. 이번 요청의 범위와 권한을 따르세요.')
  }
  // 멈춘 뒤에도 묻거나 커밋을 시킬 수 있다. 그 일에 쓰는 도구까지 멈추라고 하지 않는다.
  if (state.paused) notes.push('사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 하던 일과 위임을 멈추세요. 그 뒤에 묻거나 시킨 것만 하세요.')
  if (state.readOnly && (!before || payload.tool_name !== 'Read')) {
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
  // '마감일 칸을 넣어 줘'처럼 낱말만 같고 정한 조건이 없으면 보통 말로 다룬다.
  if (!parts && (resolveDeadlineDirective(prompt, basis) || !setsAnyCondition(prompt, basis))) return null
  return { parts, basis }
}

function submitWorkingMix(context, mix, serial) {
  const { store, delivery, channel = 'common' } = context
  const { parts, basis } = mix
  if (!parts) {
    return { submitted: workerState(context), action: actionState(context, { start: wish(context.payload.prompt).back && 'back' }), unclear: true }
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


// 지금 읽지 못한 값은 달라진 값이 아니다. 판은 커밋으로 견주고, 둘 중 하나라도 커밋을 모르면 빌드로 견준다.
const UNREAD = '확인 못 함'
const valueOf = ({ state, note, version, build }) => [state, note, version, build].map(item => item || null)
const sameValue = (old, now) => old[0] === now[0] && old[1] === now[1] &&
  (old[2] && now[2] ? old[2] === now[2] : !old[3] || !now[3] || old[3] === now[3])
const valueText = ([state, note, version, build]) => [version ?? build?.slice(0, 9), state, note && `(${note})`].filter(Boolean).join(' ')

/** 이만큼 지나지 않았으면 앞에 준 이지데스크 상태를 방금 받은 것으로 본다. */
const SPACE_FRESH_MS = 10 * 60_000

/** 그 결정을 사람이 끝을 정해 잠시 바꾼 말. 열려 있는 동안은 이것이 지금 따를 것이고, 끝나면 본래 결정으로 돌아간다. */
const heldOver = (page, pages) => pages.filter(item => item.corrects === page.id && item.correctionState === 'pending' && !item.provenance.directive && decidedByUser(item)).sort((a, b) => (a.saidAt < b.saidAt ? 1 : -1))[0]
const decidedPages = pages => pages.filter(page => page.authoredBy === 'ai' && !page.corrects && !page.provenance.directive && decidedByUser(page))
  .map(page => ({ page, at: heldOver(page, pages)?.saidAt ?? page.saidAt })).sort((a, b) => (a.at < b.at ? 1 : -1)).map(item => item.page)
/** 결정 하나를 한 줄로 알릴 때의 글. */
function decidedText(page, pages) {
  const now = heldOver(page, pages), own = `${shorten(page.summary, 100)} [${page.id}]`
  return now ? `${now.until ? `${untilText(now.until)}는` : '지금은'} ${shorten(now.summary, 100)} [${now.id}] ${now.until ? '그 뒤에는' : '그 앞에는'} ${own}` : own
}
/** 묻지 않고 늘 붙일 쪽. 고정한 글 다음에, 사람이 늘 지키라고 정한 규칙을 나중에 한 말부터 놓는다. */
const standingPages = pages => pages.filter(alwaysAttached).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.pinned || a.saidAt === b.saidAt ? 0 : a.saidAt < b.saidAt ? 1 : -1))
/** 앞으로를 물을 때 옛 계획보다 앞에 놓을 것. 목표나 다음 할 일을 정한 말이 먼저고, 그 안에서는 나중에 한 말이 먼저다. 이 대화에 이미 준 것(given)은 뺀다. */
function decidedLines(pages, given = []) {
  const goal = page => Number(!/목표|계획|단계|다음/.test(page.title + page.summary))
  return decidedPages(pages).sort((a, b) => goal(a) - goal(b)).slice(0, 3).filter(page => !given.includes(page.id)).map(page => `- ${labelOf(page)} ${shorten(page.title, 60)}: ${decidedText(page, pages)}`)
}

/**
 * 이지데스크 개발 공간의 지금 상태. 시작할 때는 전부 준다. 상태를 묻거나 병합, 올리기, 배포가 끝나면 다시 재어, 앞에 준 값이 그대로면 아직 주지 않은 줄만, 달라졌으면 전부 다시 준다.
 * 그 밖에는 앞에 준 뒤 달라진 값만 한 줄로 준다.
 * asked면 다시 재고, always면 앞에 준 것과 같아도, first면 이 대화에 준 적이 없을 때 준다. more는 상태 뒤, 옛 계획 앞에 놓을 줄이다.
 * 읽을 상태가 없으면 null, 있어도 할 말이 없으면 빈 글이다.
 * 앞에 준 값은 전달 장부에 now:<자리>:<값>으로, 앞에 준 줄은 now:line:<지문>으로 남고, 판 번호는 잰 시각이다.
 */
async function stateNow({ env, root, store, delivery, channel = 'codex' }, { asked = false, always = false, first = false, query = '', more = [], budgetMs } = {}) {
  const rows = delivery.recording ? store.deliveries(delivery.sessionId, delivery.agentKey).filter(row => row.key.startsWith('now:')).sort((a, b) => a.rev - b.rev) : []
  const told = new Map(rows.filter(row => !row.key.startsWith('now:line:')).map(row => [row.key.split(':')[1], row]))
  if (first && !told.size) asked = true
  if (!asked && !told.size) return ''
  const space = await devSpace({ env, root, asked, budgetMs, facts: nowFacts(store, env) })
  if (!space) return null
  try {
    const { name: whose, view, describe } = space
    if (!describe({ query })) return null
    const rev = Date.parse(view.measuredAt) || 1
    // 상태 확인 뒤 글을 내지 않을 수도 있다. 이 시각만으로 대화 수신을 판단할 수 없다.
    if (delivery.recording) delivery.once(`now:engine:${channel}`, { rev })
    const moved = []
    let changedAt = 0
    for (const part of view.parts) {
      const row = told.get(part.key)
      changedAt = Math.max(changedAt, row?.rev ?? 0)
      if (part.state === UNREAD) continue
      const name = `now:${part.key}:`
      const before = row && JSON.parse(row.key.slice(name.length))
      const now = valueOf(part)
      const same = before && sameValue(before, now)
      const next = name + JSON.stringify(same ? now.map((item, i) => item ?? before[i]) : now)
      if (next === row?.key) continue
      delivery.once(next, { rev })
      if (!same) changedAt = rev
      if (before && !same) moved.push(`${part.label} ${valueText(before)} → ${valueText(now)}`)
    }
    const clock = deadlineClock(new Date(rev).toISOString())
    if (!asked) return moved.length ? cleanText(`이지데스크 개발 공간에서 달라진 것 (${clock}) · ${moved.join(' · ')}`, 500, { singleLine: true }) : ''
    const text = describe({ max: LIMIT.now, query, more })
    const [, ...lines] = text.split('\n')
    const keyOf = line => 'now:line:' + createHash('sha256').update(line).digest('hex')
    const given = new Map(rows.filter(row => row.key.startsWith('now:line:')).map(row => [row.key, row.rev]))
    const last = Math.max(0, ...given.values())
    for (const line of lines) delivery.once(keyOf(line), { rev })
    if (always || !given.size || last < changedAt) return text
    const left = lines.filter(line => !given.has(keyOf(line)))
    if (left.length) return [`앞에 준 ${whose} 상태는 그대로이고, 이 질문에 더 볼 것 (${clock}에 잼)`, ...left].join('\n')
    // 방금 받은 상태는 되풀이하지 않는다. 한참 전에 받은 것이면 다시 재도 그대로라는 것만 알린다.
    return rev - last > SPACE_FRESH_MS ? `앞에 준 ${whose} 상태는 다시 재도 그대로예요 (${clock}에 잼).` : ''
  } catch { return null }
}

/** 지금 상태에, 이 컴퓨터에서 한 번만 하는 안내를 더한다. 대화를 여는 때에는 사람이 열었는지 다른 AI가 맡겼는지 알 수 없어, 안내는 사람이 직접 한 말에만 붙인다. */
async function spaceNow(context, options) {
  const { env, store, delivery, payload: { prompt } } = context
  const offer = delivery.recording && typeof prompt === 'string' && directRequest(context, prompt) ? firstOffer(store, env) : ''
  const now = await stateNow(context, options)
  return offer ? [now, offer].filter(Boolean).join('\n\n') : now
}

// 마감은 시각만 잰다. 지났다는 사실로 작업을 멈추거나 다른 안내를 빼지 않는다. 중단은 사용자가 직접 말할 때만 건다.
function deadlineNote(snapshot, { request, prior = false, asked = false, env } = {}) {
  const current = snapshot?.current
  const previous = snapshot?.previous
  const notes = []
  if (request?.kind === 'unrecorded') notes.push('작업 마감 변경을 기록하지 못했습니다. 실행 전 최신 직접 지시를 확인하세요.')
  if (request?.kind === 'clarify') notes.push('마감 시각 확인 필요. 날짜와 오전·오후가 분명해질 때까지 임의로 기한을 바꾸지 마세요.')
  if (current?.until) {
    notes.push('작업 마감 · ' + deadlineClock(current.until) + (snapshot.now >= current.until
      ? ' · 마감 시각이 지났습니다. 마감 경과는 중단 지시가 아닙니다.'
      : current.remaining != null ? ' · 지시 당시 잔량 ' + current.remaining + '%. ' + (leftNow(env) || '현재 잔량과 초기화 시각은 별도로 확인하세요.') : ''))
  } else if (current && (asked || (request?.kind === 'withdraw' && request.serial === current.serial))) {
    notes.push('작업 마감은 철회됐습니다. 이전 기한을 다시 적용하지 마세요.')
  } else if (asked) notes.push('이 대화에 기록된 작업 마감을 확인하지 못했습니다.')
  if (prior) notes.push(previous ? '이전 마감 · ' + deadlineClock(previous.until) + ' · 현재 적용되지 않습니다.'
    : '최근 30일의 마감 변경 32건에서 이전 마감을 확인하지 못했습니다.')
  return notes.join('\n')
}

/** 이 맥에 적힌 구독 잔량이 있으면 AI가 따로 찾지 않게 값으로 준다. */
function leftNow(env) {
  const line = env && usageLine(env)
  return line ? '지금 구독 잔량은 ' + line + '.' : ''
}

// 끝을 정해 잠깐 시킨 일("두 시간만 이것부터 하고 돌아가")의 끝. 요약으로 구간이 바뀌어도 남게 작업자 이름 대신 이 이름으로 적는다.
const DETOUR = 'detour'
function rememberDetour({ store, delivery, payload, channel = 'common' }, now) {
  try {
    const until = detourEnd(payload.prompt, now)
    if (until !== undefined) store.routingState(delivery.sessionId, DETOUR, channel, 'until', until && { until })
  } catch { /* 적지 못하면 알림만 없다. */ }
}
/** 그 끝이 지났으면 돌아갈 때라고 메인에게 한 번만 알린다. 멈추거나 막지 않는다. */
function detourOver({ store, delivery, channel = 'common' }, now) {
  if (!now || delivery.agentKey !== 'main') return ''
  const saved = store.routingState(delivery.sessionId, DETOUR, channel, 'until')
  if (!saved || saved.until > now) return ''
  store.routingState(delivery.sessionId, DETOUR, channel, 'until', null)
  return `사용자가 잠깐 먼저 시킨 일의 끝(${deadlineClock(saved.until)})이 지났습니다. 원래 하던 일로 돌아갈 때입니다. 그 뒤에 사용자가 달리 말했으면 그 말이 먼저입니다.`
}

const DUE_KINDS = ['edit', ...ACTIONS.map(action => action.kind)]
/** 마감 한 줄. 말을 받거나 시작할 때(kinds 없음)와 맡기기 직전에는 늘 붙인다. 그 밖의 도구 앞에서는 같은 마감을 일의 종류마다 한 번, 지난 뒤에 다시 한 번만 알린다. */
function deadlineOnce(context, snapshot, kinds, options) {
  const { delivery, env } = context
  const back = detourOver(context, snapshot?.now)
  const current = snapshot?.current
  if (!current?.until) return [back, deadlineNote(snapshot, options)].filter(Boolean).join('\n')
  const key = `action:deadline:${current.serial}:${snapshot.now >= current.until ? 'past' : 'open'}:`
  const fresh = ['seen', ...DUE_KINDS.filter(kind => kinds?.includes(kind))].filter(kind => delivery.once(key + kind))
  return [back, (!kinds || kinds.includes('delegate') || fresh.length) && deadlineNote(snapshot, { ...options, env })].filter(Boolean).join('\n')
}

function speedNote(rules) {
  if (!rules?.codexTier) return ''
  const mode = rules.codexTier.mode === 'standard' ? 'Standard' : 'Fast'
  return 'Codex 속도 · ' + mode + '. 새 요청과 위임의 실제 설정을 확인하세요. 속도 지시로 지출 권한은 달라지지 않습니다.'
}

// These are user-selected working conditions. A stored flag never authorizes
// a charge, establishes an account balance or changes a provider setting.
function resourceText(rules, kind, env) {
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
      (leftNow(env) || '구독 잔량을 실측하세요.') + ' 구독분이 남으면 Fast, 소진이 확인된 뒤에만 보유 크레딧 범위에서 Standard를 쓰세요. 실제 적용 모드와 잔액을 확인하세요. 신규 결제나 충전은 허용되지 않습니다.',
  ].filter(Boolean).join('\n')
}

function resourceNotice(context, kind, { reserve = false } = {}) {
  const { delivery, store, channel = 'common' } = context
  if (!delivery.recording) return ''
  try {
    const root = channel === 'antigravity' && context.origin?.rootConversationId
    const current = store.resourceRules(validHookSession(root) ? root : delivery.sessionId, channel)
    const text = resourceText(current, kind, context.env)
    if (text && !reserve) delivery.mark('guidancePrepared')
    return text
  } catch {
    return '세션의 작업·비용 조건을 확인하지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.'
  }
}

/** 공동 판으로 이어진 컴퓨터에서만, 다른 컴퓨터에서 정한 것을 글을 고르기 전에 들인다. send면 여기서 정하고 아직 올리지 않은 것을 뒤에서 올린다. */
async function shareTeam({ store, env, root }, send = false) {
  if (env.EGDESK_DEV_WIKI_TEAM_HOOKS === 'off' || !linkedTeam(env)) return
  try {
    const { receiveShared, shareWaits, wakeSharing } = await import('./team-share.mjs')
    if (!send) await receiveShared(store, env)
    else if (shareWaits(store, env)) wakeSharing(env, root)
  } catch { /* 이 컴퓨터의 위키로 이어 간다. 다음 차례에 다시 맞춘다. */ }
}

async function teamSignal(context, event) {
  const env = context.teamEnv ?? context.env // 훅이 온 대화로 바로잡은 것
  if (!context.delivery.recording || !teamHooksOn(env)) return ''
  try {
    if (event === 'SessionStart') {
      // A lifecycle source describes how this session opened. It is never
      // evidence that somebody spoke or that another session is this one.
      const origin = context.origin || context.payload
      const source = ['startup', 'resume', 'clear', 'compact'].includes(origin.source) ? undefined : origin.source
      if (!mainActor({ ...context, origin: { ...origin, source } })) return ''
    } else {
      // 비밀값이 섞였거나 답을 인용해 단 말도 사람이 한 말이다. 말의 글은 공동 판에 보내지 않는다.
      const { prompt } = context.payload
      if (!directRequest(context, withoutSecrets(citedSpeech(prompt)?.text ?? prompt))) return ''
    }
    return await (await import('./team-hooks.mjs')).teamNotice({ ...context, env }, event === 'UserPromptSubmit')
  } catch { return '' } // Team availability must never suppress local guidance.
}

/** 글쓰기 안내의 요지 한 줄. 늘 붙는 글과 함께 가고, 요약되거나 되감겨 사라지면 함께 다시 간다. 전문을 이미 받은 대화에는 주지 않는다. */
function writingLine({ delivery }, pages) {
  const page = pages.find(item => item.id === WRITING_GUIDE)
  return page && !delivery.pageIds().includes(page.id) && delivery.once(`line:${page.id}`, { rev: page.rev }) ? writingGist(page) : ''
}

// 첫 말이나 작업자의 첫 도구에서 시작 글을 대신 냈다는 표지. 판 번호는 낸 때다.
const FILLED = 'choice:filled'

/** 여는 훅의 글을 받지 못한 대화나 작업자인지. 판을 바꾸는 사이에 열렸거나 훅이 시한에 끊기면, 늘 붙는 글이 장부에 하나도 없다. */
function unstarted({ store, delivery, env }) {
  if (!delivery.recording || env.EGDESK_DEV_WIKI_START_FILL === 'off') return false
  const given = new Set(store.deliveries(delivery.sessionId, delivery.agentKey).map(row => row.key))
  return !given.has(FILLED) && !standingPages(store.listPages()).some(page => given.has(page.id))
}

/** 첫 말의 훅이 여는 훅보다 먼저 시작 글을 냈는지. 거의 함께 돈 때만 그렇게 본다. */
const filledFirst = ({ store, payload, delivery, started, sameTurn }) => !sameTurn && delivery.recording && !['clear', 'compact'].includes(payload.source)
  && store.deliveries(delivery.sessionId, delivery.agentKey).some(row => row.key === FILLED && Math.abs(started - row.rev) < 10_000)

async function sessionStart(context) {
  const { store, payload, delivery } = context
  const joined = filledFirst(context)
  const resumed = payload.source === 'resume' || joined
  if (delivery.recording && delivery.agentKey === 'main' && !context.sameTurn && !joined) {
    // 재개·요약에 턴 번호가 없으면 직전 무번호 요청과의 연속성을 확인할 수 없다.
    try {
      if ((!resumed && payload.source !== 'compact') || cueTurn(context) == null) {
        store.clearAnswerCheck(delivery.sessionId, context.channel ?? 'common', resumed || payload.source === 'compact')
      }
      if (!resumed && payload.source !== 'compact') store.setFeedbackCue(delivery.sessionId, context.channel ?? 'common', null)
      else if (cueTurn(context) == null) store.clearFeedbackCue(delivery.sessionId, context.channel ?? 'common', null)
    } catch { /* optional */ }
  }
  if (delivery.recording && payload.source === 'clear' && delivery.agentKey === 'main') {
    if (context.channel === 'claude') store.setClaudePromptOptIn(delivery.sessionId, false)
    else if (!context.channel) store.setCodexPromptOptIn(delivery.sessionId, false)
    store.clearWorkerRule(delivery.sessionId, context.channel ?? 'common')
    store.clearActionRule(delivery.sessionId, context.channel ?? 'common')
    store.clearTestActivity(delivery.sessionId, context.channel ?? 'common')
    store.newEpoch(delivery.sessionId, stopLedger(store, context.channel))
    store.newEpoch(delivery.sessionId, DETOUR)
  }
  let activeTopic
  if (!resumed && delivery.recording) {
    const compact = payload.source === 'compact'
    const channel = context.channel ?? 'common'
    const prior = compact && store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt')
    const file = compact && ownedRoutingTranscript(context)
    const known = file ? new Map(store.deliveries(delivery.sessionId, delivery.agentKey).map(row => [row.key, row.rev])) : null
    const surviving = known ? compactedEditions(file, channel, store.listPages().filter(page => known.get(page.id) === page.rev)) : []
    // 이 훅이 도는 사이에 첫 말의 훅이 낸 글은 지우지 않는다. 그 글은 이미 대화에 있다.
    store.newEpoch(delivery.sessionId, delivery.agentKey, { compact: payload.source === 'compact', after: context.started + 1 })
    if (surviving.length) store.deliver({ sessionId: delivery.sessionId, agentKey: delivery.agentKey,
      items: surviving.map(page => ({ key: page.id, rev: page.rev, page })) })
    if (prior) {
      activeTopic = new Set([...prior.selected, ...(prior.pending ?? [])])
      store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt', prior)
    }
    store.pruneSessions()
  }
  // 두 훅이 겹치면 지금 상태도 먼저 잡은 쪽만 낸다.
  const state = !joined && ((resumed && !context.filling) || delivery.once('choice:state'))
  const now = [state && await spaceNow(context, { asked: true, always: true, budgetMs: 1500 }), payload.source === 'compact' && await handedWork(context, { compacted: true }),
    await teamSignal(context, 'SessionStart')].filter(Boolean).join('\n\n')
  const limit = contextLimit(context, 'start', LIMIT.SessionStart) - (now ? now.length + 2 : 0)
  const pov = context.povPolicy = activePovPolicy(context, payload.prompt ?? '')
  const povNote = pov.profile !== 'implementer' && delivery.once('pov:' + pov.profile) ? povBoundaryNotice(pov) : ''
  const pages = pov.profile !== 'implementer' ? filterPagesByPov(store.listPages(), pov) : store.listPages()
  const pinned = standingPages(pages)
  const before = new Set(resumed && delivery.recording ? store.deliveries(delivery.sessionId, delivery.agentKey).map(row => row.key) : [])
  const near = withPending(pinned, pages).filter(page => !pinned.includes(page))
  // 다른 쪽에 걸린 대기 정정은 있다는 것만 한 줄로 알리고, 글은 그 쪽이 쓰일 때 함께 붙인다.
  const others = pages.filter(page => page.correctionState === 'pending' && !page.provenance.directive && !near.includes(page) && delivery.once(`line:${page.id}`, { rev: page.rev }))
  const lines = others.slice(0, 6).map(page => `- ${page.corrects}: ${shorten(page.title, 90)}${hearsayNote(page)} [${page.id}]`)
  const list = lines.length ? `열려 있는 대기 정정 (글은 그 쪽이 쓰일 때 붙음)\n${lines.join('\n')}${others.length > lines.length ? `\n- 그 밖에 ${others.length - lines.length}건` : ''}` : ''
  const active = actionState(context)
  const deadline = deadlineSnapshot(context)
  const stopped = active?.paused
  const worker = stopped ? '' : localRule(context, { once: true })
  const root = context.channel === 'antigravity' && context.origin?.rootConversationId
  const returning = resumed || payload.source === 'compact' || (validHookSession(root) && root !== delivery.sessionId)
  const guide = [actionNote(context, active), deadlineOnce(context, deadline), worker, !active && !stopped && returning && resourceNotice(context, 'start'),
    !stopped && writingLine(context, pages),
    !stopped && pages.some(page => page.id === RESOURCE_PAGE) && delivery.once('choice:start') && resourcePointer].filter(Boolean).join('\n')
  const reserved = resumed || payload.source === 'compact' ? delivery.reserveChanges() : 0
  const channel = context.channel ?? 'common'
  const frame = activeTopic || resumed ? store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt') : null
  const activeIds = frame && new Set([...frame.selected, ...(frame.pending ?? [])])
  const scopedIds = frame ? new Set(topicPages(pages, pages).map(page => page.id)) : null
  const previous = pages.filter(page => before.has(page.id) && (!scopedIds?.has(page.id) || activeIds.has(page.id)))
  const returningPages = activeTopic ? withPending(store.resumedPages(pages, activeTopic), pages) : []
  // Keep the existing decision list's candidate count. When a provider offers
  // a larger window, spend it on the bodies of those same decisions.
  const selectedDecisions = []
  let decisionRoom = DECIDED_LIMIT - DECIDED_HEADER.length
  for (const page of decidedPages(pagesAtStart(pages, assignedWork(context)))) {
    if (pinned.includes(page)) continue
    const line = `- ${shorten(page.title, 60)}: ${decidedText(page, pages)}`
    if (line.length + 1 > decisionRoom) break
    selectedDecisions.push({ page, line })
    decisionRoom -= line.length + 1
  }
  const expanded = limit + (now ? now.length + 2 : 0) > LIMIT.SessionStart
  const text = delivery.pages([...pinned, ...near, ...previous, ...returningPages, ...(expanded ? withPending(selectedDecisions.map(item => item.page), pages) : [])], {
    priority: true, packet: context.packet, compact: payload.source === 'compact',
    max: limit - (list ? list.length + 2 : 0) - (guide ? guide.length + 2 : 0) - reserved,
    header: resumed && pinned.some(page => before.has(page.id)) ? 'EG-Desk 개발 위키에서 그 사이 바뀌었거나 새로 붙는 글이에요.' : 'EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글이에요. 질문이나 파일에 걸린 글은 그때 이어서 붙어요. 직접 찾는 도구는 wiki_search와 wiki_get이에요.',
  })
  if (activeTopic && frame) {
    const pending = delivery.deferredPages.filter(id => activeTopic.has(id))
    store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt', { ...frame, pending })
  }
  const decided = []
  let room = limit - reserved - [text, list, guide].filter(Boolean).join('\n\n').length - 4 - DECIDED_HEADER.length
  if (!expanded) for (const { page, line } of selectedDecisions) {
    if (line.length + 1 > room) break
    if (!delivery.once(`line:${page.id}`, { rev: page.rev })) continue
    decided.push(line)
    room -= line.length + 1
  }
  return [now, povNote, text, list, decided.length ? [DECIDED_HEADER, ...decided].join('\n') : '', guide].filter(Boolean).join('\n\n')
}

// 같은 질문 안에서 목차·본문·반응을 따로 물을 수 있다. 분류 답만 왔어도
// 'answered'는 맞지만, 쪽 선택까지 모델이 했다는 뜻은 아니다.
function decisionRoute(context, purpose, { priority = false, count = true } = {}) {
  const { store, env, root, channel = 'common' } = context
  const on = !context.crossRoot && decisionSetting(env, store).enabled
  const events = new Set([on ? 'switchOn' : 'switchOff'])
  const stages = { pick_s1: 'none', pick_s2: 'none', classify_turn: 'none' }
  let selected = false
  const observe = (event, kind) => {
    events.add(event)
    if (Object.hasOwn(stages, kind)) stages[kind] = event
    if (event === 'answered' && (kind === 'pick_s2' || kind === 'delegate')) selected = true
  }
  if (priority && on && purpose !== 'assignment') events.add('priority')
  const reader = on ? createDecider({ env, store, observe, started: context.started, delivery: context.delivery, channel }) : null
  const decider = priority ? null : reader
  return {
    decider,
    reader,
    finish(by) {
      if (!count || store.readOnly || context.crossRoot) return
      const route = by === 'fallback' ? 'fallback' : by === 'decide' && selected ? 'model' : 'local'
      events.add(route)
      try {
        const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
        if (scope) store.recordDecisionRoute(scope, protocol(channel), purpose === 'assignment' && decider ? 'delegation' : purpose, [...events])
        return { scope, route, stages }
      } catch { /* 경로 집계가 없어도 이미 고른 쪽은 돌려준다. */ }
    },
  }
}

// 새 대화로 분리된 작업에는 부모 세션의 전달 키가 없다. 작업 주제에 맞는 저장소 글과
// 사람이 정한 글만 읽고 발화·승인·조건·피드백·질문 커서에는 관여하지 않는다.
async function assignedContext(context) {
  const { store, root, env, topic, delivery } = context
  const available = pagesForWork(store.listPages(), topic)
  // 사람의 말로 확인된 정정은 그 쪽과 함께 붙인다. 지시이거나 확인되지 않은 정정이 걸린 쪽은 뺀다.
  const settled = available.filter(page => page.correctionState === 'pending' && !page.provenance.directive && decidedByUser(page))
  const corrected = new Set(available.filter(page => !settled.includes(page)).map(page => page.corrects).filter(Boolean))
  // 대화 시작 때는 사람이 정한 것 가운데 최근 몇 개만 보인다. 나머지는 여기서 맡은 일에 걸린 것을 고른다.
  const readable = available.filter(page => (decidedByUser(page) || (page.authoredBy === 'repo_doc' && !page.appEdited)) &&
    !page.provenance?.directive && !page.correctionState && !corrected.has(page.id))
  // T3의 배정문은 사람이 직접 쓴 질문과 구별한다. 공용 설정을 저장한 위키에서만
  // 배정 본문을 고를 글의 제목과 함께 보내고, 환경변수는 켜짐 여부를 우선 결정한다.
  const model = decisionRoute(context, 'assignment', { priority: !delivery.recording || store.decisionRouting() === null })
  // 낱말로만 고를 때는 짧은 결정이 흔한 말에도 걸린다. 저장소 글과 사람이 고친 저장소 글만 본다.
  // 맡기는 글마다 앞에 붙는 머리말 세 줄에는 무슨 일인지가 없다. 떼고 고른다.
  const shared = readable.filter(page => page.authoredBy !== 'ai'), work = withoutPreface(topic)
  const local = () => localAssignmentPages(shared, work, tasksIn(work), terms => store.searchText(terms))
  const answers = answersElsewhere(context)
  let ids
  const picked = model.decider ? await model.decider.pickForWork({ pages: readable, answers, work: topic, said: recentSpeech(context, topic, { assigned: true }) })
    .then(found => { model.finish('decide'); ids = found; return store.resumedPages(readable, new Set(ids)) },
      () => { model.finish('fallback'); return local() }) : await local()
  if (!model.decider) model.finish('local')
  // 화면을 만들거나 겉모양을 고치는 일이면 그리기 전에 볼 짧은 쪽을 맨 앞에, 긴 써 보는 방법을 고른 쪽 뒤에 더한다.
  const [guide, ...more] = screenGuides(work, { assigned: true }).flatMap(id => shared.filter(page => page.id === id))
  const chosen = [...new Set([guide, ...picked, ...more].filter(Boolean))]
  const [decided, docs] = [true, false].map(own => withPending(chosen.filter(page => decidedByUser(page) === own), settled))
  const now = await spaceNow(context, { asked: asksState(topic), first: true, query: asksState(topic) ? topic : '' })
  const { timeline, evidence } = questionContext({ store, root, env }, stateQuestions(topic), 1100)
  const basis = [now, answersNote(context, relatedAnswers(answers, { ids, text: work })), timeline, evidence].filter(Boolean).join('\n\n')
  const heading = 'EG-Desk 개발 위키에서 맡은 일과 이어지는 공개 자료예요.'
  // 같은 작업자에게 같은 판을 또 붙이지 않고 재개 때 개정판을 찾을 수 있게 한다.
  const max = LIMIT.file - basis.length - (basis ? 2 : 0)
  const own = delivery.assignment(decided, { header: 'EG-Desk 개발 위키에서 맡은 일과 이어지는, 사람이 정한 글이에요.', max: Math.min(max, 1600) })
  const refs = delivery.assignment(docs, { header: heading, max: max - (own ? own.length + 2 : 0) })
  return [basis, refs, own].filter(Boolean).join('\n\n')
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
  const deadline = deadlineNote(snapshot.deadline, { asked: question.deadlineQuery, prior: question.previousDeadline, env: context.env })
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
    if (actual.startsWith(root + path.sep) && isRollout(name, sessionId)) return actual
  } catch { /* 기록이 없으면 앞 대화는 보내지 않는다. */ }
}

function ownedRoutingTranscript(context) {
  const { payload, delivery, env, root, channel } = context
  if (!delivery.recording) return
  let file
  if (channel === 'claude') file = claudeTranscriptPath(env, delivery.sessionId, root)
  else if (channel === 'antigravity') file = antigravityTranscriptPath(env, delivery.sessionId)
  else return codexTranscript(payload.transcript_path, delivery.sessionId, env)
  if (!payload.transcript_path || file === payload.transcript_path) return file
  // Antigravity는 한 대화를 전체와 줄인 것 두 파일로 남기고, 훅에는 줄인 쪽의 이름을 준다.
  if (file && channel === 'antigravity' && payload.transcript_path === path.join(path.dirname(file), 'transcript.jsonl')) return file
}

function recordRoutingReceipt(context, text) {
  const { store, delivery, channel = 'common', routingTranscript } = context
  if (!routingTranscript || !delivery.recording) return
  const receipt = promptReceipt(routingTranscript, text, context.routingPages)
  if (receipt) store.routingState(delivery.sessionId, delivery.agentKey, channel, 'receipt', receipt)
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

function observeAntigravity(context, serial, observed) {
  const { store, delivery, payload, env, origin } = context
  if (context.channel !== 'antigravity' || !serial) return
  try {
    const sessionId = delivery.sessionId
    if (!store.antigravityPromptSince(sessionId)) return
    if (!observed) observed = { scope: capabilityDeliveryScope(env, context.root, { pinnedOnly: true }),
      route: 'local', stages: { pick_s1: 'none', pick_s2: 'none', classify_turn: 'none' } }
    if (!observed.scope) return
    const { initialNumSteps } = origin
    if (initialNumSteps != null && (!Number.isSafeInteger(initialNumSteps) || initialNumSteps < 0)) return
    const turn = cueTurn(context)
    const turnId = turn === null && initialNumSteps != null ? 'PreInvocation:' + initialNumSteps : turn
    const file = antigravityTranscriptPath(env, sessionId)
    // The host can name the compact view even when the complete log is
    // present. Capture offsets in the same file the receipt reader selects.
    const compact = file && path.join(path.dirname(file), 'transcript.jsonl')
    if (file && payload.transcript_path && file !== payload.transcript_path && compact !== payload.transcript_path) return
    const cursor = file && payload.transcript_path ? transcriptCursor(file, serial) : undefined
    delivery.agyTrace = antigravityPreparation({ ...observed, sessionId, serial, turnId, prompt: context.hostPrompt, cursor })
  } catch { /* 대조 기록이 없어도 훅은 원래 안내를 보낸다. */ }
}

/** 이번 말에 남길 것이 있으면 그 안내만, 없으면 앞서 남지 않은 말을 다시 짚고, 그것도 없으면 글로 안 고쳐지는 놓침을 고칠 일로 넘긴다. */
function keepNote(context, cue) {
  const { store, delivery, crossRoot } = context
  if (cue) return KEEP_NOTE
  try {
    if (!delivery.recording) return ''
    const unkept = unkeptNote(context)
    if (unkept) return unkept
    const fix = delivery.agentKey === 'main' && !crossRoot && store.feedback.takeFix(id => store.getPage(id))
    return fix ? fixNote(fix) : ''
  } catch { return '' }
}

/** 답을 인용해 단 말의 안내 뒤에 남길 것이 있다는 안내와 이지데스크의 지금 상태, 이어지는 글을 붙인다. 중단이나 읽기 전용이면 다시 알릴 말로 세기만 한다. */
async function citedAnswer(context, state) {
  const { store, delivery, payload, origin = payload } = context
  const said = citedSpeech(payload.prompt)?.text
  if (!said || !delivery.recording || relayedMessage(origin) || !directRequest(context, said) || handedOver(context, said)) return text => text
  const team = !state?.paused && await teamSignal(context, 'UserPromptSubmit')
  const withTeam = text => [text, team].filter(Boolean).join('\n\n')
  if (state) {
    const cue = correctionCue(said)
    try { if (cue) store.feedback.recordTurn({ sessionId: delivery.sessionId, result: null, cue, prompt: said }) } catch { /* 세지 못해도 안내는 보낸다. */ }
    return withTeam
  }
  const asking = splitSpeechPieces(said).ownText
  const [cited, now] = await Promise.all([
    readCited(context, said, decisionRoute(context, 'prompt', { priority: delivery.hasChanges() }), { limit: LIMIT.UserPromptSubmit }),
    spaceNow(context, { asked: asksState(asking), query: asking }),
  ])
  const keep = cited.note || keepNote(context, cited.cue)
  return text => cited.attach([withTeam([text, keep].filter(Boolean).join('\n')), now].filter(Boolean).join('\n\n'))
}

// 한 낱말 동의는 이 대화의 표준 기록에서 직전 답을 찾고, Stop 때 남긴 지문과도 대조한다.
function approvalFor({ payload, delivery, channel, env, root }) {
  if (!isAgreement(payload.prompt)) return null
  const session = delivery.sessionId
  const file = channel === 'claude' ? claudeTranscriptPath(env, session, root)
    : channel === 'antigravity' ? antigravityTranscriptPath(env, session)
      : codexTranscript(payload.transcript_path, session, env)
  if (!file || (file !== payload.transcript_path && !(channel === 'antigravity' &&
    path.join(path.dirname(file), 'transcript.jsonl') === payload.transcript_path))) return null
  const talk = readConversation({ prompt: payload.prompt, transcriptPath: file })
  return confirmedDecision(payload.prompt, talk.previousAnswer)
}

/**
 * 사람이 한 말이 아닌 차례(완료 알림, 다른 대화의 글, 이어 가라는 글). 그 글의 낱말로 쪽이나 결정 모델을 고르지 않는다.
 * 걸려 있는 중단, 앞에 준 상태에서 달라진 것, 공동 판 소식만 붙인다.
 */
async function noticeTurn(context) {
  const { delivery } = context
  const env = context.teamEnv ?? context.env // 훅이 온 대화로 바로잡은 것
  const active = actionState(context)
  const news = async () => {
    if (active?.paused || !delivery.recording || delivery.agentKey !== 'main' || !teamHooksOn(env)) return ''
    try { return await (await import('./team-hooks.mjs')).teamNotice({ ...context, env }, true, false) } catch { return '' }
  }
  delivery.reserveChanges()
  const [now, team] = await Promise.all([spaceNow(context), news()])
  return [actionNote(context, active), now, team].filter(Boolean).join('\n\n')
}

const KEPT_INSIDE = '비밀값처럼 보이는 글이 있어 이 요청은 외부 결정 모델에 보내지 않았어요.'
/** 비밀값처럼 보이는 글이 든 말. 그 값을 뺀 글로 이 컴퓨터에서 고른 쪽과 걸려 있는 중단만 붙인다. */
async function secretTurn(context) {
  const { store, delivery, payload, env } = context
  if (relayedMessage(context.origin ?? payload) || hasIndirectNotice(payload.prompt)) return noticeTurn(context)
  const active = actionState(context)
  const team = !active?.paused && await teamSignal(context, 'UserPromptSubmit')
  const front = [actionNote(context, active), team, decisionSetting(env, store).enabled && KEPT_INSIDE].filter(Boolean).join('\n\n')
  const { pages } = active?.paused ? { pages: [] } : await selectPages({ pages: store.listPages(),
    query: withoutSecrets(citedSpeech(payload.prompt)?.text ?? payload.prompt), searchText: terms => store.searchText(terms) })
  const max = contextLimit(context, 'prompt', LIMIT.UserPromptSubmit) - (front ? front.length + 2 : 0) - delivery.reserveChanges()
  return [front, delivery.pages(pages, { max, header: 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.', tests: false, priority: true, packet: context.packet, follow: true })].filter(Boolean).join('\n\n')
}

const UNCLEAR_RULES = '여러 작업 조건을 함께 해석하지 못했습니다. 기존 제한을 유지하고 실행 전 바뀐 조건을 확인하세요.'

async function promptSubmit(context) {
  const { store, payload, delivery } = context
  // 인용 자체는 지시·권한이 아니다. 중단, 재개, 작업자 수, 기한은 댓글로 바뀌지 않고, 행동 안내는 발신자가 확인된 짧은 댓글로만 고른다.
  // 위키 글과 바로잡음은 손으로 '> 답' 아래에 적은 말처럼 고른다. 대화와 답의 식별자는 모델이나 저장소에 넘기지 않는다.
  if (hasAssistantCitation(payload.prompt) || Object.hasOwn(payload, 'assistant_citations') || Object.hasOwn(payload, 'assistantCitations')) {
    const comment = citationFeedback(payload.prompt)
    const state = actionState(context)
    const withKeep = await citedAnswer(context, state)
    if (!comment || !mainActor(context) || state) return withKeep(actionNote(context, state))
    const current = workerState(context)
    if (current?.recordIssue || current?.mode === 'clarify') return withKeep(ruleText(context, current))
    const cue = feedbackCue(comment)
    rememberCue(context, true, false, comment)
    if (!cue) return withKeep('')
    const note = directFeedbackGuidance(comment)
    if (note) delivery.mark('guidancePrepared')
    return withKeep(note)
  }
  // 예약과 전달은 승인 판단·문맥 선별·한시 조건 종료의 계기가 아니다.
  const origin = context.origin ?? payload
  if (relayedMessage(origin) || hasIndirectNotice(payload.prompt)) return noticeTurn(context)
  const human = directRequest(context, payload.prompt)
  const person = human && !handedOver(context, payload.prompt)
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
      if (scope) proof = { scope, turnId, promptHash: promptDigest(scope, delivery.sessionId, 'prompt', context.hostPrompt) }
    } catch { /* Optional evidence must not suppress the owner's instructions. */ }
  }
  let serial, approval
  const auto = person && delivery.recording && !context.crossRoot && !store.readOnly &&
    env.EGDESK_DEV_WIKI_AUTO_RECORD !== 'off' && cueTurn(context) !== undefined
  if (auto) {
    try { approval = approvalFor(context) } catch { /* 확인한 답이 없으면 동의만으로 저장하지 않는다. */ }
  }
  if (human && delivery.recording) {
    try {
      if (approval) {
        const start = store.beginDirectPrompt(delivery.sessionId, context.channel ?? 'common', proof, approval.previousAnswer)
        serial = start.serial
        if (!start.confirmed) approval = null
      } else serial = store.beginPrompt(delivery.sessionId, context.channel ?? 'common', proof)
    }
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
  // 일을 시키는 말은 앞의 중단을 푼다. 마감, 인원, 비용 같은 조건만 정한 말은 일을 시킨 것이 아니다.
  const start = human && !change && !setsConditionsOnly(payload.prompt) && startsWork(payload.prompt) && (wish(payload.prompt).back ? 'back' : 'work')
  const action = combined ? combined.action : actionState(context, { ...update, start })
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
  if (question) {
    // A local rules answer can still be followed by queued wiki pages.
    observeAntigravity(context, serial)
    const team = !action?.paused && await teamSignal(context, 'UserPromptSubmit')
    return [sessionRuleSummary(context, submitted, action, question), team].filter(Boolean).join('\n\n')
  }
  // 위키를 읽지 말라고 한 말이면 이 말로 건 조건까지만 적고 알린다. 쪽은 고르지 않는다.
  if (context.fresh) {
    const { worker, active, superseded, resources, deadline } = promptRules(context, submitted, action, serial)
    const failed = resourceFailure || (combined?.unclear && !superseded ? UNCLEAR_RULES : '')
    if (failed) context.warning = [context.warning, failed].filter(Boolean).join('\n')
    return [actionNote(context, active), deadlineOnce(context, deadline, null, { request: superseded ? null : timing }), ruleText(context, worker),
      failed, change && !failed && resourceText(resources, 'prompt', env)].filter(Boolean).join('\n\n')
  }
  // 사람이 방금 지적한 문제는 같은 지적이 반복돼도 다시 짚는다. 다음 요청의
  // 조건이나 중복 방지 지문으로 저장하지 않는다.
  // A request to stop can follow a critique in the same message, or still
  // be in effect from an earlier turn. Keep the facts, omit action prompts.
  const askedAboutWait = human && !restricted && waitingQuestion(payload.prompt)
  const direct = human && !restricted ? (askedAboutWait ? WAIT_NOTE : directFeedbackGuidance(payload.prompt)) : ''
  const directive = submitted && !submitted.ended
  const priority = !!combined || timing || direct || action || directive || change || (decisionSetting(env, store).enabled && delivery.hasChanges())
  // 하위 작업자는 이 사본의 공개 자료를 조회할 수 있지만, 원문을 중계하지 않는다.
  const route = decisionRoute(context, 'prompt', { priority: !human || priority, count: human })
  const settings = decisionSetting(env, store)
  const transcriptPath = scoped || settings.source === 'wiki' ? ownedRoutingTranscript(context) : payload.transcript_path
  const cursor = scoped ? transcriptCursor(transcriptPath, turnId) : undefined
  const topics = settings.source === 'wiki' && settings.enabled
  if (topics && human && transcriptPath) {
    const channel = context.channel ?? 'common'
    context.routingTranscript = transcriptPath
    try {
      const last = store.routingState(delivery.sessionId, delivery.agentKey, channel, 'receipt')
      const outcome = receiptOutcome(transcriptPath, channel, last)
      if (outcome) store.closePromptReceipt(delivery.sessionId, delivery.agentKey, channel, last, outcome === 'missing')
    } catch { /* 수신 기록이 없더라도 현재 질문에는 답한다. */ }
  }
  const talk = route.decider && conversationAround(context, { transcriptPath, topics })
  // 조건을 정하거나 직접 나무란 말은 쪽을 이 컴퓨터에서 고른다. 이런 말일수록 앞 답에 대한 반응인지 알아야 하므로 그 물음 하나만 묻고, 세기만 한다.
  const gauge = !route.decider && person && !action?.paused ? route.reader : null
  const behind = gauge && conversationAround(context, { transcriptPath, topics })
  // 인용을 뺀 답글만 보면 반응을 놓친다. 원문 전체가 독립된 인사일 때만 로컬에서 처리한다.
  const greeting = talk && !talk.lastAnswer && !talk.replyingTo &&
    /^(?:안녕|안녕하세요|고마워요?|고맙습니다|감사해요?|감사합니다|감사드립니다|hi|hello|thanks|thank you)[.!~。！]*$/iu.test(payload.prompt.trim().normalize('NFC'))
  const decider = greeting ? null : route.decider
  const attached = (decider || gauge) && delivery.recording ? delivery.pageIds() : []
  const pov = context.povPolicy = activePovPolicy(context, payload.prompt)
  const povNote = pov.profile !== 'implementer' && delivery.once('pov:' + pov.profile) ? povBoundaryNotice(pov) : ''
  const rawListed = store.listPages()
  const listed = pov.profile !== 'implementer' ? filterPagesByPov(rawListed, pov) : rawListed
  const routingChannelEarly = context.channel ?? 'common'
  const priorTree = human && !context.crossRoot && delivery.recording && env.EGDESK_DEV_WIKI_TOPIC_TREE !== 'off'
    ? store.routingState(delivery.sessionId, delivery.agentKey, routingChannelEarly, 'prompt')?.tree : null
  const textByKey = new Map()
  for (const msg of [...(talk?.topicMessages ?? []), ...(talk?.earlierMessages ?? [])]) {
    if (typeof msg === 'string' && msg.trim()) textByKey.set(messageKey(msg), msg)
  }
  const treeCandidates = priorTree ? topicTreePromptCandidates(priorTree, { textByKey }) : null
  const turnTalk = talk && treeCandidates?.topics?.length ? { ...talk, topicTree: treeCandidates.topics, turnPairs: treeCandidates.pairs } : talk
  const asking = spoken(payload.prompt), asked = asksState(asking), ahead = asked && asksAhead(asking)
  const again = decider && person && delivery.recording && !context.crossRoot ? askAgain(context, talk, decider) : null
  const answers = person && !restricted && !context.crossRoot ? answersElsewhere(context) : [], live = decider && human ? liveAnswers(context) : []
  let answerIds
  const [{ pages: picked, reason, by }, turn, now, gauged] = await Promise.all([
    selectPages({ pages: listed, query: payload.prompt, searchText: terms => store.searchText(terms),
      decide: decider && (async ({ pages, localPages, signal }) => (answerIds = await decider.pick({ pages, answers: [...answers, ...live], talk, signal, calibrated: topics,
        groundedIds: localPages.map(page => page.id) }))) }),
    decider?.readTurn({ talk: turnTalk }),
    // 상태 글은 앞에 더하기만 한다. 고른 쪽은 버리지 않는다. 상태를 묻는 말로 잘못 읽어도 답이 될 쪽은 남는다.
    spaceNow(context, { asked, query: asking, more: ahead ? decidedLines(listed, delivery.heardIds()) : [] }),
    behind?.lastAnswer && gauge.readTurn({ talk: behind, until: Date.now() + 3000 }),
  ])
  again?.stop()
  // 맡긴 결과를 아직 기다리는지 물으면 확인할 것(WAIT_NOTE)이 답이다. "기다린다"는 낱말이 겹쳤을 뿐인 화면 글은 붙이지 않는다.
  const pages = askedAboutWait && by !== 'decide' ? [] : picked
  const observed = route.finish(by)
  const { worker, active, superseded, resources, deadline } = promptRules(context, submitted, action, serial)
  if (human && deadline) rememberDetour(context, deadline.now)
  if (!superseded) again?.hear()
  if (scoped && !superseded && observed?.scope) {
    context.trace = tracePreparation({ ...observed, sessionId: delivery.sessionId, serial,
      turnId, cursor, prompt: context.hostPrompt, selected: pages.length })
  }
  if (human && !superseded && observed) {
    if (context.channel === 'claude') {
      try { context.trace = claudePreparation(context, serial, observed, pages.length) }
      catch { /* A failed local observation must not suppress the hook. */ }
    } else observeAntigravity(context, serial, observed)
  }
  const free = human && !superseded && !restricted && !active?.paused && !active?.readOnly && !active?.issue
  const canAdvise = free && !worker?.recordIssue && worker?.mode !== 'clarify'
  if (canAdvise && direct) delivery.mark('guidancePrepared')
  let note = ''
  let feedback
  const broken = BROKEN.includes(reason)
  const judged = decider && person && delivery.recording && (turn || broken)
  if (judged && turn) feedback = evaluateTurn(turn, { approvedLine: approvedBy(payload.prompt, talk.previousAnswer), asked: approvedLineIn(talk.previousAnswer) !== null })
  if (!feedback && person && canAdvise && delivery.recording && env.EGDESK_DEV_WIKI_ANSWER_CHECK !== 'off') {
    const trusted = reviewTranscript(context)
    if (trusted) feedback = localTurnReaction(payload.prompt, conversationAround(context, { transcriptPath: trusted }).lastAnswer)
  }
  // 바로잡음이나 앞으로 지킬 것은 이 차례에 남기게 하고, 남기지 않고 끝났으면 다음 직접 말에서, 그 뒤로는 하루에 한 번 다시 알린다.
  // 결정 모델이 판정했으면 그 판정을 그대로 쓴다. 중단이나 읽기 전용이면 알리지 않고 그 뒤의 말까지 열어 둔다.
  const hear = text => person && !superseded && delivery.recording ? correctionCue(text) : null
  // 카드의 물음은 AI의 말이다. 기록을 뒤지는 일이라 신호가 보일 때만 가른다.
  const said = (hear(payload.prompt) && cardAnswer(payload.prompt, transcriptPath)) ?? payload.prompt
  const heard = hear(said)
  const proposal = auto && canAdvise && serial && said === payload.prompt && !change && !timing && !combined &&
    (approval || localDecision(said))
  const cue = proposal && !approval ? heard ?? { again: false }
    : !feedback || feedback.flags?.localReaction ? heard : feedback.correction ? heard ?? { again: false } : null
  const counted = gauged && delivery.recording ? evaluateTurn(gauged) : null
  let candidate
  try {
    if (judged || feedback || counted || cue || (askedAboutWait && person && canAdvise && delivery.recording && env.EGDESK_DEV_WIKI_ANSWER_CHECK !== 'off')) {
      const id = store.feedback.recordTurn({ sessionId: delivery.sessionId, result: feedback ?? counted,
        attached: feedback?.flags?.localReaction ? delivery.pageIds() : attached, cause: broken ? 'machinery' : null,
        cue, prompt: said, waitingFollowup: askedAboutWait && canAdvise && env.EGDESK_DEV_WIKI_ANSWER_CHECK !== 'off' })
      if (cue) candidate = id
      note = canAdvise && feedback ? noteFor(feedback.action, id, { automatic: editorHandlesFeedback(store, env) }) : ''
    }
  } catch { /* 세지 못해도 이미 준비한 지시와 글은 보낸다. */ }
  let kept
  if (proposal) {
    try { kept = recordLocalDecision(store, proposal) } catch { /* 기존 대조 안내를 계속 쓴다. */ }
    if (kept) await shareTeam(context, true)
  }
  if (!kept && cue && auto && canAdvise && said === payload.prompt && !change && !timing && !combined) {
    observeEditorPrompt(context, said)
  }
  if (kept) {
    candidate = undefined
    note = '이번 결정은 원문과 대조해 위키에 남겼습니다. 같은 내용을 다시 기록하지 마세요. [' + kept.id + ']'
  } else if (free) note ||= keepNote(context, cue)
  const answerTurn = cueTurn(context)
  if (canAdvise && delivery.recording && answerTurn !== undefined && reviewEligible(said) && env.EGDESK_DEV_WIKI_ANSWER_CHECK !== 'off') {
    try { store.prepareAnswerCheck(delivery.sessionId, context.channel ?? 'common', answerTurn, serial, candidate, payload.prompt) }
    catch { /* 점검 표지가 없어도 요청에 붙인 내용은 유지한다. */ }
  }
  const {timeline,evidence:records,linked,coverage}=questionContext(context,asking)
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
      resourceText(resources, 'prompt', env),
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
    // 같은 구성은 한 대화에 한 번만 붙인다.
    const heard=new Set(timeline ? store.deliveries(delivery.sessionId,delivery.agentKey).map(row=>row.key) : [])
    const fresh=store.deliverQuestionContext(delivery.sessionId,delivery.agentKey,[...bodies.keys()].filter(key=>!key.startsWith('timeline:') || !heard.has(key)))
    evidence=fresh.map(key=>bodies.get(key)).join('\n\n')
    const outcome = (...types) => fresh.some(key=>types.some(type=>key.startsWith(type+':'))) ? 'prepared'
      : prepared.some(([kind])=>types.includes(kind)) ? 'repeated' : 'missing'
    if (guidance) delivery.mark(outcome('choice') === 'prepared' ? 'guidancePrepared' : 'guidanceRepeated')
    if (coverage.hookEvidence) {
      const proofs=[]
      if (linked) proofs.push('timeline')
      if (coverage.hasHookProof) proofs.push('capability:question')
      sections.hookEvidence=outcome(...proofs)
      if (sections.hookEvidence==='missing' && coverage.toldHookProof) sections.hookEvidence='repeated'
    }
    if (coverage.structure) {
      sections.composition = outcome('timeline')
      sections.design = coverage.design ? sections.composition : 'missing'
    }
  } else {
    evidence=prepared.map(([,body])=>body).join('\n\n')
    if (guidance) delivery.mark('guidancePrepared')
  }
  const currentRule = ruleText(context, worker)
  const timingText = deadlineOnce(context, deadline, null, { request: superseded ? null : timing })
  if (!superseded && timing?.kind === 'unrecorded') delivery.mark('ruleUnrecorded')
  if (!superseded && timing?.kind === 'clarify') delivery.mark('ruleUncertain')
  if (timingText && !superseded && ['unrecorded', 'clarify'].includes(timing?.kind)) {
    context.warning = [context.warning, timingText].filter(Boolean).join('\n')
  }
  if (combined?.unclear && !superseded) {
    delivery.mark('ruleUncertain')
    resourceFailure = UNCLEAR_RULES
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
  const team = !active?.paused && await teamSignal(context, 'UserPromptSubmit')
  const codeLinks = !superseded && !active?.paused
    ? ontologyCodeLinksContext(context, { query: asking, max: 450, limit: 3 }) : ''
  const front = [actionNote(context, active), povNote, now, human && await handedWork(context, { asked: asking, picked: answerIds?.includes(HANDED) }), human && usageNote(env, asking, now, answerIds?.includes(USAGE)),
    free && answersNote(context, relatedAnswers(answers, { ids: by === 'decide' ? answerIds : undefined, text: asking })), timingText, currentRule, resourceFailure, resourceGuide, team,
    canAdvise && direct, note, evidence, codeLinks, talk?.externalBlocked && KEPT_INSIDE].filter(Boolean).join('\n\n')
  let selected = superseded ? [] : pages
  context.matched = withPending(selected, listed).map(page => page.id)
  let frame, prior, notice = ''
  const routingChannel = context.channel ?? 'common'
  if (human && !superseded && !context.crossRoot && delivery.recording && !talk?.externalBlocked) {
    prior = store.routingState(delivery.sessionId, delivery.agentKey, routingChannel, 'prompt')
    const scoped = topicPages(selected, listed)
    const cue = scoped[0]?.id ?? selected[0]?.id
    const before = prior && again ? again.settled(prior, !!turn) : prior
    frame = topicFrame(before, talk?.topicText || talk?.latestMessage || asking, talk?.topicMessages ?? [], turn?.topic, scoped.map(page => page.id), cue, {
      topicRoute: turn?.topicRoute,
      topicNeed: turn?.topicNeed,
      turnNo: turnOf(context),
      trackTree: env.EGDESK_DEV_WIKI_TOPIC_TREE !== 'off',
    })
    const returning = frame.topics.find(item => item.topic === frame.topic)
    if (returning) {
      const pending = new Set([...returning.pages, ...returning.pending])
      // Re-resolve both permissions and editions before any deferred material is used.
      selected = withPending([...new Map([...store.resumedPages(listed, pending), ...selected].map(page => [page.id, page])).values()], listed)
    }
    // 합친 주제를 이어 가면 앞에서 끝났다고 알린 글을 다시 적용한다고 알린다.
    notice = topicNotice(before?.topic === frame.topic ? prior : before, frame, listed, selected, store.deliveries(delivery.sessionId, delivery.agentKey))
    if (decider) frame = markAsked(frame, prior, talk, turn)
  }
  const changed = superseded || context.crossRoot ? { pages: [], notice: '' } : changedEditions(delivery, listed)
  selected = [...changed.pages, ...selected]
  const lead = [front, changed.notice, notice].filter(Boolean).join('\n\n')
  const left = contextLimit(context, 'prompt', LIMIT.UserPromptSubmit) - (lead ? lead.length + 2 : 0) - delivery.reserveChanges()
  const wiki = delivery.pages(selected, { max: left, header: 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.',
    tests: false, priority: true, packet: context.packet, follow: true })
  if (context.routingTranscript) context.routingPages = delivery.renderedPages?.included
  if (frame) {
    const scoped = topicPages(selected, listed).map(page => page.id)
    const pending = delivery.deferredPages
    store.routingState(delivery.sessionId, delivery.agentKey, routingChannel, 'prompt', rememberTopic(frame, scoped, pending, delivery.pageIds(), matchedPages(pages, by)))
  }
  const text = [lead, wiki].filter(Boolean).join('\n\n')
  if (Object.keys(sections).length) {
    try {
      const scope = capabilityDeliveryScope(env, context.root, { pinnedOnly:true })
      if (scope) store.recordHookCoverage(scope, protocol(context.channel), sections)
    } catch { /* A missing counter must not suppress the prepared context. */ }
  }
  return text
}

function layerGateNote(context, params) {
  try {
    const worker = !mainActor(context)
    const gate = evaluateLayerGate({
      ...params,
      env: context.env,
      root: context.root,
      worker,
      approved: !worker && !context.crossRoot,
    })
    if (gate.decision === 'deny' && gate.reason) {
      context.returned = gate.reason
      return ''
    }
    if (gate.decision === 'advisory' && gate.advisory && gate.key) {
      if (!context.delivery?.recording || context.delivery.once('ont-gate:' + gate.key)) return gate.advisory
    }
    return ''
  } catch { return '' }
}

function beforeFiles(context) {
  const { store, delivery, files, cwd, max, payload } = context
  context.povPolicy = context.povPolicy ?? activePovPolicy(context)
  const rawPages = context.pages ?? store.listPages()
  const pages = context.povPolicy.profile !== 'implementer' ? filterPagesByPov(rawPages, context.povPolicy) : rawPages
  const located = files.map(file => locateFile(file, cwd))
  const gate = !context.command ? layerGateNote(context, {
    tool: payload?.tool_name ?? 'Read',
    files: located.filter(item => item.known && item.root === context.root).map(item => item.path),
  }) : ''
  if (context.returned) return ''
  const matches = matchFiles(pages, located)
  const rulesOf = nameFiles(withPending([...writingGuide(context, pages), ...matches.flatMap(match => match.pages)], pages), matches)
  const reserved = context.command ? 0 : delivery.reserveChanges(true)
  const rules = delivery.pages(rulesOf, { max: Math.max(0, max - reserved - (gate ? gate.length + 2 : 0)), limit:6,
    header: `EG-Desk 개발 위키에서 이 파일${rulesOf.some(page => page.openedBy) ? '들' : ''}에 걸린 글이에요.` })
  const usedAfterRules = (rules ? rules.length + 2 : 0) + (gate ? gate.length + 2 : 0)
  const notes = fileNotes(context, located, max - reserved - usedAfterRules, 6 - delivery.includedPages)
  return [gate, rules, notes].filter(Boolean).join('\n\n')
}

function fileNotes(context, located, max, slots) {
  const pov = context.povPolicy ?? activePovPolicy(context)
  const knownFiles = located.filter(item => item.known && item.root === context.root && !containsSecret(item.path)).map(item => item.path)
  const codeLinks = knownFiles.length && pov.allowCodeLinks !== false
    ? ontologyCodeLinksContext(context, { files: knownFiles, max: Math.min(600, max), limit: 3 }) : ''
  const used = codeLinks ? codeLinks.length + 2 : 0
  const memos = context.deferFileMemos || pov.allowCodeMemos === false ? '' : safeFileMemos(context, max - used, slots)
  return [codeLinks, memos].filter(Boolean).join('\n\n')
}

function safeFileMemos(context, max, slots) {
  try { return renderFileMemos(context, max, slots) } catch { return '' }
}

function pendingTestNote(files, max, root) {
  if (!files.length) return ''
  const prefix = '최근 편집 이후 짝 시험 요청 기록 없음 · '
  const all = testCommands(files, root).join(' / ')
  if (prefix.length + all.length <= max) return prefix + all
  // Keep a complete command. A cut-off last path cannot be run as printed.
  let note = prefix + files.length + '개'
  for (let n = 1; n < files.length; n++) {
    const next = prefix + testCommands(files.slice(0,n), root).join(' / ') + '\n그 밖에 시험 ' + (files.length-n) + '개'
    if (next.length > max) break
    note = next
  }
  return note
}

async function beforeCommand(context) {
  const { store, delivery, command, cwd, env } = context
  context.povPolicy = context.povPolicy ?? activePovPolicy(context)
  const pages = store.listPages()
  const files = context.fresh ? [] : filesInCommand(command)
  const gate = layerGateNote(context, {
    tool: context.payload?.tool_name ?? 'Bash',
    command,
    files: files.map(file => locateFile(file, cwd)).filter(item => item.known && item.root === context.root).map(item => item.path),
  })
  if (context.returned) return ''
  const action = ACTIONS.find(item => item.pattern.test(command))
  if (!context.caution) noteTestRequest(context, command)
  const kind = majorAction(command, { cwd, env })
  const ceiling = action || kind ? contextLimit(context, 'action', LIMIT.Bash) : LIMIT.Bash
  context.toolContextLimit = ceiling
  const [picked, copy] = await Promise.all([beforeMajorAction(context, kind, pages), action?.kind === 'commit' && newCopy(context, { command, within: 3500 })])
  const max = ceiling - delivery.reserveChanges(true) - (context.caution || 0) - (context.cueSpace || 0) - (copy ? copy.length + 2 : 0)
  let text = ''
  const fresh = action && delivery.once(`action:${action.kind}`)
  const pending = !context.caution && action ? testNoteOnce(context, action.kind, pages, Math.min(580, max - 250)) : ''
  if (fresh || pending) {
    const related = withPending(pages.filter(page => page.id === 'rule/hygiene-tests'), pages)
    const header = `EG-Desk 개발 위키에서 ${action.label} 직전에 걸리는 글이에요.`
    const wiki = delivery.pages(related, { max: Math.max(0, max - pending.length - 2), header, priority: true })
    text = [wiki, pending].filter(Boolean).join('\n\n')
  }
  // 몇 개씩 돌릴지 적지 않은 시험 명령에만, 받은 지 오래된 규칙에서 그 명령에 맞는 모양을 다시 알린다.
  if (!text && action?.kind === 'test' && /\s--test(?![\w-])/.test(command) && !/--test-concurrency\b/.test(command) && delivery.once('action:test-form')) {
    const form = pages.find(page => page.id === 'rule/hygiene-tests')?.body.match(/`(node --test\b[^`]+)`/)?.[1]
    const alone = files.some(file => file.endsWith('.mjs') && callsGitShow(path.resolve(cwd, file)))
    if (form) text = `이 저장소의 시험은 이렇게 돌려요: ${alone ? form.replace(/(--test-concurrency=)\d+/, '$11') + ' (git show를 부르는 시험은 한 번에 하나씩)' : form}`
  }
  if (picked.length) text = [text, delivery.pages(picked, {
    max: max - text.length - (text ? 2 : 0), priority: true, header: 'EG-Desk 개발 위키에서 이 행동 직전에 읽을 글이에요.',
  })].filter(Boolean).join('\n\n')
  const room = Math.min(LIMIT.file, max) - text.length - 2
  const rules = files.length && room > 600 ? beforeFiles({ ...context, files, pages, max: room, deferFileMemos: true }) : ''
  const existing = [copy, text, rules].filter(Boolean).join('\n\n')
  const memoFiles = text ? [] : context.memoFiles
  const memoRoom = LIMIT.file - (ceiling - max) - (existing ? existing.length + 2 : 0)
  const memos = memoFiles.length && context.povPolicy?.allowCodeMemos !== false ? safeFileMemos({ ...context, files: memoFiles }, memoRoom, 6 - delivery.includedPages) : ''
  if (memos) context.fileMemoAttached = true
  return [gate, existing, memos].filter(Boolean).join('\n\n')
}

/** 저장소나 사용자의 자료를 바꾸는 큰 명령인지. 시험과 빌드는 아니다. */
const weighty = (command, { cwd, env }) => !!majorAction(command, { cwd, env }) ||
  ACTIONS.some(({ kind, pattern }) => !['test', 'build'].includes(kind) && pattern.test(command))

/** 처음 온 눈으로 둔 대화에도 그대로 가는 글. 사용자가 건 중단과 읽기 전용 같은 조건, 맡길 때 지킬 조건, 큰 명령 앞의 글이다. */
async function freshNotes(context, event, known) {
  if (event === 'UserPromptSubmit' && directRequest(context, context.payload.prompt)) return promptSubmit(context)
  const state = actionState(context), { payload, command, run, store, root } = context
  const caution = actionNote(context, state, { before: event === 'PreToolUse' })
  const handing = AGENT_TOOLS.includes(payload.tool_name) && !context.pauseOnly
  if (event !== 'PreToolUse' || !known || state?.paused || !(handing || (run === beforeCommand && weighty(command, context)))) return caution
  try { indexRepo(store, root) } catch { return caution } // 글을 찾지 못해도 사용자가 건 조건은 알린다.
  Object.assign(context, { memoFiles: [] }, state && { caution: 300 })
  return [caution, await run(context)].filter(Boolean).join('\n\n')
}

/** 지금 차례를 가르는 값. 번호를 주지 않는 엔진에서는 위키가 센 말의 번호다. */
const turnOf = context => cueTurn(context) ??
  context.store.sessionRules(context.delivery.sessionId, context.channel ?? 'common', { includePrompt: true })?.promptSerial

async function beforeMajorAction(context, kind, pages) {
  const { store, delivery } = context
  if (!kind || !delivery.recording || context.caution || context.crossRoot || delivery.agentKey !== 'main' ||
      !decisionSetting(context.env, store).enabled) return []
  if (!delivery.once('action:route:' + routingDigest([turnOf(context), kind]))) return []
  const decider = createDecider(context)
  const work = majorWork(kind)
  const { pages: picked, by } = await selectPages({ pages: majorPages(kind, pages), query: work, searchText: terms => store.searchText(terms),
    decide: ({ pages, signal }) => decider.pickForWork({ pages, work, ...speechBehind(context, work, { transcriptPath: ownedRoutingTranscript(context) }), signal }) })
  // 낱말이 겹치는 것만으로는 행동에 걸리는지 알 수 없다. 결정 모델이 고른 것만 붙인다.
  return by === 'decide' ? picked : []
}

async function afterPlan(context) {
  const { store, delivery, input, payload, env, crossRoot } = context
  if (!delivery.recording || crossRoot || !decisionSetting(env, store).enabled || actionState(context)?.paused) return ''
  const tasks = planItems(payload.tool_name, input)
  const work = [...new Map(tasks.map(text => [routingDigest(text), text]))]
    .filter(([hash]) => delivery.once('action:plan:' + hash))
  if (!work.length) return ''
  const decider = createDecider(context)
  const pages = store.listPages()
  let prepared
  try {
    prepared = await decider.preparePlan({ pages, items: work.map(([, text]) => text) })
  } catch {
    prepared = work.map(([, text]) => selectAssignmentPages(pages, text).map(page => page.id))
  }
  work.forEach(([hash], i) => store.routingState(delivery.sessionId, delivery.agentKey, context.channel ?? 'common', 'plan:' + hash, prepared[i]))
  return ''
}

/** 맡은 일과 이어지는 쪽. 사용자가 다른 대화의 카드에서 고른 답 가운데 이어지는 것은 context.answers에 둔다. */
async function workPages(context, prompt, priority) {
  const { store, delivery } = context
  if (isNoise(prompt)) return []
  const route = decisionRoute(context, 'delegation', { priority })
  const { decider } = route
  const said = decider ? recentSpeech(context, prompt, { transcriptPath: ownedRoutingTranscript(context) }) : []
  const answers = fromParent(context, () => answersElsewhere(context))
  let ids
  const { pages, by } = await selectPages({
    pages: pagesForWork(store.listPages(), prompt), query: withoutPreface(prompt), limit: 4, assigned: true, searchText: terms => store.searchText(terms), decide: decider && (async ({ query, pages, signal }) => (ids = await decider.pickForWork({ pages, answers, work: query, said, signal }))),
  })
  route.finish(by)
  context.answers = relatedAnswers(answers, { ids: by === 'decide' ? ids : undefined, text: withoutPreface(prompt) })
  if (by !== 'decide' && delivery.recording) {
    const prepared = store.routingState(delivery.sessionId, delivery.agentKey, context.channel ?? 'common', 'plan:' + routingDigest(prompt))
    if (prepared?.length) {
      const current = pagesForWork(store.listPages(), prompt)
      return withPending(store.resumedPages(current, new Set([...prepared, ...pages.map(page => page.id)])), current)
    }
  }
  return pages
}

/** 사람이 하지 말라고 한 뒤 달라지지 않은 말. 맡기는 글에 이미 적은 것은 뺀다. 저장된 중단과 읽기 전용은 그 안내가 맡는다. */
function limitsFor(context, task) {
  if (!reviewActor(context) || actionState(context)) return []
  try {
    const said = t3Said(context.env, context.delivery.sessionId, context.channel ?? 'common') ?? (handedOver(context) ? [] : answerReviewHistory(reviewTranscript(context)).said)
    return standingLimits(said ?? []).filter(limit => !passesOn(task, limit))
  } catch { return [] } // 앞선 말을 읽지 못해도 맡기는 일은 그대로 간다.
}

/** 그 말을 사람이 한 그대로 한 차례에 한 번 알린다. 말은 저장하지 않고 지문만 적는다. */
function limitNote(context, limits) {
  const words = limits.map(limit => limit.words).filter(text => context.delivery.once('choice:limit:' + routingDigest([turnOf(context), text])))
  return words.length ? `사용자가 앞서 ${words.map(text => `"${shorten(text, 80)}"`).join(', ')}라고 했습니다. 그 뒤에 달라진 말이 없으면 맡긴 일에도 지켜지게 하세요.` : ''
}

/** 일을 맡기기 직전. 사람이 하지 말라고 한 것을 먼저, 인원 조건을 그다음에 알린다. */
async function beforeHandoff(context) {
  const rule = await beforeAgent(context)
  const task = assignedText(context.input) ?? (context.payload.tool_name === 'Workflow' ? workflowScript(context) : undefined)
  return [limitNote(context, limitsFor(context, String(task ?? ''))), rule].filter(Boolean).join('\n')
}

/** 부모에게는 현재 제약을, 자식에게는 그 시점에 살아 있는 쪽만 안내한다. */
async function beforeAgent(context) {
  const { store, delivery, input, env } = context
  const act = actionState(context)
  if (act?.paused) return ''
  const task = assignedText(input) ?? (context.payload.tool_name === 'Workflow' ? workflowScript(context) : undefined)
  // 설명이 앞에 붙으면 예약·인계 머리말이 가려진다. 각 부분을 먼저 거른다.
  const parts = [input.description, task].filter(value => typeof value === 'string' && value.trim())
  const indirect = [context.origin, context.payload, input].some(relayedMessage) ||
    parts.some(part => isNoise(part) || hasIndirectNotice(part) || hasAssistantCitation(part))
  const prompt = indirect ? '' : parts.join('\n')
  const rule = workerState(context)
  // 후속 요청과 독립 대화는 다음 세션 내 SubagentStart의 자료로 넘기지 않는다.
  if (!SEPARATE_ASSIGNMENTS.includes(context.payload?.tool_name) && !input.resume) {
    const local = act || context.caution || context.cueSpace || rule || (decisionSetting(env, store).enabled && delivery.hasChanges())
    const pages = asksFreshEyes(task) ? [{ id: FRESH }] : await workPages(context, prompt, local)
    const given = [...pages, ...context.answers ?? []]
    if (context.payload.tool_name === 'Workflow') leaveWorkflow(context, given)
    else if (delivery.recording) store.leaveHandoff(delivery.sessionId, String(input.subagent_type ?? input.agent_type ?? ''),
      given.map(page => page.id), context.channel ?? 'common', context.origin?.rootConversationId || delivery.sessionId)
  }
  if (context.channel !== 'antigravity') delivery.reserveChanges()
  // 대상 선별 중 부모가 중단된 경우 하한을 다시 권하지 않는다.
  if (actionState(context)?.paused) return ''
  const latest = workerState(context)
  context.workerSerial = latest?.serial ?? 0
  const text = ruleText(context, latest)
  if (!text || context.warning || indirect) return text
  // 대화를 여러 개 열면 글마다 따로 견준다. 이어 붙이면 한 대화에만 적힌 인원이 다른 글에 묻힌다.
  const own = input.prompt ?? input.message ?? input.task
  const checks = (own === undefined && threadTexts(input)?.length ? threadTexts(input) : [task]).map(text => workerDelegationCheck(latest, text))
  const { notice, conflict, capReminder } = checks.find(check => check.conflict) ?? checks.find(check => check.capReminder) ?? checks[0]
  if (notice) delivery.mark('delegationChecked')
  if (conflict) delivery.mark('delegationConflict')
  if (capReminder) {
    context.warning = notice.replace(workerNotice(latest), () => text)
    return context.warning
  }
  if (conflict) context.warning = notice
  return [text, notice].filter(Boolean).join('\n')
}

/** 맡기기 직전의 글에 번호 없이 맡긴 것을 더한다. 멈추라고 한 동안에는 맡기는 법을 말하지 않는다. */
const withHandingId = (context, text) => [text, !actionState(context)?.paused && handedWithoutId(context, context.payload.tool_name, context.input)].filter(Boolean).join('\n')

async function subagentStart(context) {
  const { store, payload, delivery } = context
  const pages = store.listPages()
  const take = type => (delivery.recording ? fromParent(context, () => store.takeHandoff(delivery.sessionId, type, delivery.agentKey, context.channel)) : [])
  const type = String(payload.agent_type ?? '')
  const taskFromWorkflow = context.workflowTask
  // 워크플로 작업자면 고른 쪽이 없어도 목록이 온다. Agent 작업자에게 맡겨 둔 글을 대신 가져가지 않는다.
  const workflow = taskFromWorkflow ? [] : fromParent(context, () => workflowPages(context))
  const handed = workflow ? [] : take(type)
  const ids = workflow ?? (handed.length || !type ? handed : take(''))
  const active = actionState(context)
  if (ids.includes(FRESH) || asksFreshEyes(payload.prompt ?? payload.task ?? taskFromWorkflow)) {
    keepFresh(context)
    return actionNote(context, active)
  }
  const deadline = deadlineSnapshot(context)
  const stopped = active?.paused
  const worker = stopped ? '' : localRule(context, { once: true })
  const guide = [actionNote(context, active), deadlineOnce(context, deadline), worker, !active && !stopped && resourceNotice(context, 'start'),
    !stopped && writingLine(context, pages),
    !stopped && pages.some(page => page.id === RESOURCE_PAGE) && delivery.once('choice:start') && resourcePointer].filter(Boolean).join('\n')
  const now = await spaceNow(context, { asked: true, always: true, budgetMs: 1500 })
  const reserved = payload.agent_id ? delivery.reserveChanges() : 0
  const task = payload.prompt ?? payload.task ?? payload.description ?? taskFromWorkflow
  const pov = context.povPolicy = activePovPolicy(context, typeof task === 'string' ? task : '')
  const povNote = pov.profile !== 'implementer' && delivery.once('pov:' + pov.profile) ? povBoundaryNotice(pov) : ''
  const hasTask = !stopped && typeof task === 'string' && !isNoise(task) && !hasIndirectNotice(task) && !hasAssistantCitation(task)
  const [answerIds, pageIds] = [true, false].map(own => ids.filter(id => id.startsWith('answer/') === own))
  const rawWork = hasTask && (workflow?.length || !pageIds.length) ? await workPages(context, task, active)
    : store.resumedPages(pages, new Set(pageIds))
  const work = pov.profile !== 'implementer' ? filterPagesByPov(rawWork, pov) : rawWork
  const told = stopped ? '' : answersNote(context, context.answers ?? (answerIds.length ? relatedAnswers(answersElsewhere(context), { ids: answerIds }) : []))
  const pinned = standingPages(pages)
  const allowed = pov.profile !== 'implementer' ? filterPagesByPov([...pinned, ...withPending([...pinned, ...work], pages)], pov) : [...pinned, ...withPending([...pinned, ...work], pages)]
  const text = delivery.pages(allowed, {
    max: contextLimit(context, 'worker', LIMIT.SubagentStart) - [now, povNote, told, guide].reduce((sum, part) => sum + (part ? part.length + 2 : 0), 0) - reserved,
    priority: true, packet: context.packet, header: 'EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글과, 맡은 일과 이어지는 글이에요.',
  })
  return [now, povNote, told, text, guide].filter(Boolean).join('\n\n')
}

/** 작업자에게 있어야 할 글이 없으면 도구 앞에서 메운다. 시작 훅이 글을 내지 못한 작업자는 시작 글을, 요약된 작업자는 사라진 글을 받는다. */
async function missingForWorker(context, max) {
  const { delivery } = context
  if (delivery.agentKey === 'main' || !unstarted(context)) return afterWorkerCompaction(context, max)
  delivery.once(FILLED, { rev: context.started })
  return subagentStart({ ...context, room: { worker: max } })
}

/** Codex가 스스로 띄운 작업자는 요약돼도 여는 훅이 오지 않는다. 기록에 남은 요약의 때를 보고, 함께 사라진 글을 다음 도구 앞에서 다시 붙인다. */
function afterWorkerCompaction(context, max) {
  const { store, delivery, payload, env, channel } = context
  if (channel || delivery.agentKey === 'main' || !delivery.recording) return ''
  const file = codexTranscript(payload.transcript_path, delivery.agentKey, env)
  const after = file && lastCompaction(file, 'codex')
  const had = after && delivery.pageIds()
  if (!after || !store.newEpoch(delivery.sessionId, delivery.agentKey, { compact: true, after })) return ''
  const pages = store.listPages()
  const pinned = standingPages(pages)
  const gist = writingLine(context, pages)
  return [delivery.pages([...pinned, ...withPending([...pinned, ...store.resumedPages(pages, had)], pages)], {
    max: max - delivery.reserveChanges() - (gist ? gist.length + 2 : 0), priority: true, compact: true, header: '대화가 요약되며 사라진 EG-Desk 개발 위키의 글을 다시 붙여요.',
  }), gist].filter(Boolean).join('\n\n')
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
      `${located.path}에 짝지은 시험: ${testCommands(tests, root).join(' / ') || '없음'}`,
      ...stale.map(page => `위키 쪽 ${page.id}: ${staleNotes({ sources: page.sources.filter(source => source.path === located.path) }).join(', ')}`),
    ].join('\n')]
  })
  const tryout = screenTryout({ delivery, pages, queued }, locatedFiles.filter(file => file.known && file.root === root))
  return [shorten(notes.join('\n'), LIMIT.short), tryout].filter(Boolean).join('\n')
}

function reviewTranscript({ channel, env, delivery, payload, root }) {
  const file = channel === 'claude' ? claudeTranscriptPath(env, delivery.sessionId, root)
    : channel === 'antigravity' ? antigravityTranscriptPath(env, delivery.sessionId)
      : codexTranscript(payload.transcript_path, delivery.sessionId, env)
  return file && (file === payload.transcript_path || channel === 'antigravity') ? file : undefined
}

function markReviewTool(context) {
  const { store, delivery, channel = 'common', payload, env } = context
  const turn = cueTurn(context)
  if (env.EGDESK_DEV_WIKI_ANSWER_CHECK === 'off' || !reviewActor(context) || turn === undefined) return
  try {
    const t3 = t3AnswerContext(env, delivery.sessionId, channel)
    if (t3?.anchor) store.markT3AnswerReviewTool(t3)
    if (mainActor(context)) store.markAnswerReviewTool(delivery.sessionId, channel, turn, payload.prompt)
  }
  catch { /* A missing marker cannot affect the tool. */ }
}

const answerAdvisory = env => !['off', 'observe'].includes(env.EGDESK_DEV_WIKI_ANSWER_CHECK)
const reviewActor = ({ delivery, payload, origin = payload }) => delivery.recording && delivery.agentKey === 'main' &&
  !engineWorker(origin, delivery.sessionId)
const backgroundCount = origin => {
  const active = list => Array.isArray(list) ? list.filter(task =>
    !/^(?:cancelled|canceled|completed|failed|interrupted|done|stopped|finished|succeeded|aborted)$/i.test(task?.status)).length : 0
  return { tasks: Math.max(active(origin.background_tasks), active(origin.backgroundTasks)), crons: active(origin.session_crons) }
}
const backgroundWork = origin => Object.values(backgroundCount(origin)).some(Boolean)

/** 붙일 글을 돌려준다. 카드 대신 돌려줄 글은 context.returned에 둔다. */
async function beforeQuestion(context) {
  const { store, delivery, payload, env, channel = 'common', started } = context
  const turn = cueTurn(context)
  if (!answerAdvisory(env) || !delivery.recording || !mainActor(context) || turn === undefined || actionState(context)) return ''
  const file = reviewTranscript(context)
  const history = answerReviewHistory(file)
  const own = store.answerReviewState(delivery.sessionId, channel, turn, channel === 'antigravity' ? payload : undefined, history.prompt)?.verifiedPrompt
  const questions = questionInput(payload.tool_input)
  const { returned, text } = await beforeCard(context, { questions, whole: questions.length === (payload.tool_input?.questions?.length ?? 1),
    ...(own && { file, history }), decider: createDecider({ env, store }), until: started + 3000 })
  if (returned) context.returned = text
  return returned ? '' : text
}

function afterReaderCopy({ root, cwd, payload, env, origin }) {
  if (!answerAdvisory(env)) return ''
  const tool = payload.tool_name ?? origin?.toolCall?.name
  const input = payload.tool_input ?? origin?.toolCall?.args
  if (!input || payload.tool_response?.is_error || payload.tool_response?.error || origin?.error) return ''
  const name = input.file_path ?? input.path ?? input.Path
  const files = tool === 'apply_patch' ? patchCopyChanges(input.command ?? input.input ?? input.patch)
    : new Map(typeof name === 'string' ? [[name, copyChanges(name, input, tool)]] : [])
  return readerCopyNotice({ files: new Map([...files].filter(([name]) => readByPeople(name, cwd))), cwd, root })
}

/** 새로 쓴 글에 독자가 볼 필요 없는 말이 섞였는지 묻는다. 커밋이면 그 커밋의 글을, 답을 끝낼 때는 이 대화가 고친 파일의 글을 본다. */
async function newCopy(context, { command, within }) {
  const { store, delivery, env, channel = 'common' } = context
  if (!answerAdvisory(env) || context.crossRoot || context.caution || actionState(context)) return ''
  const files = command ? null : store.testActivity(delivery.sessionId, channel).edits.filter(edit => !edit.shell).map(({ file }) => file)
  try { return await newCopyNote(context, { command, files, decider: createDecider({ env, store }), until: context.started + within }) } catch { return '' }
}

function ontologyStopNote(context) {
  try {
    const { store, delivery, env, root, channel = 'common' } = context
    const answerText = context.answer
      || (typeof context.payload?.last_assistant_message === 'string' ? context.payload.last_assistant_message : '')
      || (typeof context.origin?.response === 'string' ? context.origin.response : '')
    if (!answerText || actionState(context) || context.stopped || context.t3Answer?.active || backgroundWork(context.origin ?? context.payload)) return ''
    const hashKey = 'ont-stop:' + answerReviewHash(answerText)
    if (delivery.recording && !delivery.once(hashKey)) return ''
    if (delivery.recording) {
      const prior = store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt')
      if (prior?.tree) {
        const lastTurn = Math.max(0, ...Object.keys(prior.tree.turns ?? {}).map(Number))
        if (lastTurn > 0) {
          const nextTree = stripTopicTreeText(recordTurnFinal(prior.tree, lastTurn, answerText, { keepText: false }))
          store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt', { ...prior, tree: nextTree })
        }
      }
    }
    const activity = delivery.recording ? store.testActivity(delivery.sessionId, channel) : null
    const verifiedTools = (activity?.tests ?? []).map(item => item.file || item.command || '').filter(Boolean)
    const capabilityRows = readCapabilityRows(env, root)
    return checkOntologyCompletion({ answer: answerText, env, root, verifiedTools, capabilityRows }).note
  } catch { return '' }
}

async function stopNotes(context) {
  const review = await reviewAtStop(context)
  const { payload, origin = payload } = context
  // 답을 살핀 뒤에야 사람이 멈추라고 했는지 안다. 이어서 다시 끝내는 답에는 되풀이하지 않는다.
  const again = payload.stop_hook_active || origin.continuationActive || origin.executionNum > 0
  const ontNote = !again ? ontologyStopNote(context) : ''
  const copy = context.answer && !again && !context.t3Answer?.active && !backgroundWork(origin) ? await newCopy(context, { within: 8200 }) : ''
  return [review, ontNote, passedEarlier(context), copy].filter(Boolean).join('\n')
}

/** 답을 살펴 이어서 할 일이 있으면 그 글을 돌려준다. 살폈는지, 지나갔으면 왜인지를 센다. */
async function reviewAtStop(context) {
  const { store, delivery, channel = 'common', env } = context
  if (!reviewActor(context) || cueTurn(context) === undefined || env.EGDESK_DEV_WIKI_ANSWER_CHECK === 'off') return ''
  let note = '', result
  try { ({ note = '', ...result } = await reviewAnswer(context)) } catch { result = { answerSkipped: 'failed' } }
  try {
    if (result.answerKinds || SKIP_KINDS.includes(result.answerSkipped)) store.feedback.recordTurn({ ...result,
      sessionId: delivery.sessionId, result: null, engine: channel === 'common' ? 'codex' : channel })
  } catch { /* 세지 못해도 이어서 할 일은 알린다. */ }
  return note
}

const skip = answerSkipped => ({ answerSkipped })

async function reviewAnswer(context) {
  const { store, delivery, channel = 'common', env, payload, origin = payload } = context
  const turn = cueTurn(context)
  if (actionState(context)) return skip('stopped')
  const t3 = t3AnswerContext(env, delivery.sessionId, channel)
  context.t3Answer = t3
  context.stopped = ['stopped', 'answerOnly', 'unread'].includes(t3?.excluded)
  if (t3?.excluded) return skip(t3.excluded)
  if (!t3 && !mainActor(context)) return skip('notAsked')
  // 느린 파일 읽기가 다음 요청의 판을 덮지 않도록 종료 직전에 한 번만 대조한다.
  let answer = payload.last_assistant_message
  let latest
  if (channel === 'antigravity') {
    if (origin.fullyIdle !== true || origin.terminationReason !== 'NO_TOOL_CALL' || origin.error) return {}
    latest = antigravityFinalAnswer(env, delivery.sessionId, origin.transcriptPath, { allowIndirect: Boolean(t3) })
    if (!latest || (payload.prompt && payload.prompt.trim() !== latest.prompt.trim()) ||
        (t3 && latest.answered < t3.requested)) return skip('unread')
    answer = latest.answer
  }
  const history = answerReviewHistory(reviewTranscript(context), t3 && { earlier: 0 })
  const hostText = latest?.prompt?.trim() ?? history.prompt
  // T3 기록이 사람과 차례와 요청을 이미 확정한다. 대화 기록에서는 T3가 모르는 요청이 그새 시작됐는지만 본다.
  if (t3 && hostText && !history.indirect && !hasIndirectNotice(hostText) && !t3.inputs.includes(withoutAttachments(hostText))) return skip('newer')
  if (t3?.joined !== undefined && !wasHeard(reviewTranscript(context), t3.joined)) return skip('newer')
  if (!t3 && history.indirect) return skip('notAsked')
  const held = !t3 && heldBy(history.said ?? [])
  context.stopped = Boolean(held)
  if (held) return skip(held)
  const [prompt, ...earlier] = t3 ? [t3.prompt, ...t3.earlier]
    : [...(history.since ?? []), hostText && (ownWords(hostText) ?? ''), ...(history.earlier ?? [])]
  const valid = usableAnswer(answer)
  if (t3 && !valid) return skip('unread')
  if (t3 && !reviewEligible(prompt)) return skip('answerOnly')
  const engineState = !t3?.indirect && store.answerReviewState(delivery.sessionId, channel, turn, latest, hostText ?? prompt)
  const directState = t3 && !engineState?.verifiedPrompt ? null : engineState
  const state = t3 ? store.t3AnswerReviewState(t3) : directState
  if (!state) return skip('unread')
  if ((payload.stop_hook_active || origin.continuationActive || origin.executionNum > 0) && !state.answerHash) return {}
  // A conflicting host input can mean that the next prompt has started writing.
  if (prompt && !t3 && !state.verifiedPrompt) return skip('newer')
  const verified = t3 || state.verifiedPrompt ? prompt : ''
  const decider = verified && createDecider({ env, store })
  const background = { ...backgroundCount(origin), delegated: t3?.active ?? 0 }
  const answerHash = valid ? answerReviewHash(answer) : null
  if (valid && answerHash === state.answerHash && (!t3 || state.runHash === t3.run)) return {}
  // 짧은 말이 가리키는 앞 답. 붙일 글을 고를 때와 같은 길로 비밀값이 든 답은 빼고 끝 2,000자만 쓴다.
  const above = () => {
    try {
      const text = t3 ? t3AnswerAbove(env, delivery.sessionId, channel) : answerAbove(reviewTranscript(context))
      return text && readConversation({ prompt, rows: [{ role: 'assistant', text }] }).lastAnswer
    } catch { return '' }
  }
  // 사람이 이 대화에서 한 말들. 멈춤 같은 일과 읽지 못한 말은 뺀다.
  const spoken = () => {
    try {
      return (t3 ? t3Said(env, delivery.sessionId, channel) : history.said ?? []).map(one => one?.card ?? one).filter(one => typeof one === 'string')
    } catch { return [] }
  }
  let answerUncompared = 0
  // Without the request text, the reply cannot establish that the person assigned any unfinished work.
  const findings = valid && verified ? await checkCompletion({ answer, prompt: verified, earlier: earlier.slice(0, 6),
    background, partly: t3 ? t3.partly : partlyHeld(history.said ?? []), rules: decider ? answerRuleSummaries(store, delivery.sessionId, `${prompt}\n${answer}`) : [],
    tools: decider ? toolsSinceWords(reviewTranscript(context), LOOKED) : 0, decider, until: context.started + 7600, above, spoken, missed: count => { answerUncompared = count },
    again: (asks, until) => askedAgain(context, asks, { file: reviewTranscript(context), decider, until }) }) : []
  const result = valid && sortReviewIssues(findings, answer, t3 && !state.continued && !state.revised
    ? { ...state, answerHash: null } : state, findings.length ? retiredKinds(store) : undefined)
  const issues = result ? result.issues : []
  const observe = env.EGDESK_DEV_WIKI_ANSWER_CHECK === 'observe'
  const confirmation = !t3?.indirect && !context.crossRoot && env.EGDESK_DEV_WIKI_AUTO_RECORD !== 'off' &&
    valid && issues.length === 0 && confirmationLine(answer) ? answer : null
  const mayRemind = valid && !state.revised && issues.length < 2
  if (t3) {
    const current = t3AnswerContext(env, delivery.sessionId, channel)
    if (current?.anchor !== t3.anchor || current?.run !== t3.run || actionState(context) ||
        !store.takeT3AnswerReview(t3, state, answerHash, observe ? {} : result)) return skip('newer')
  }
  const check = directState && store.takeAnswerCheck(delivery.sessionId, channel, turn, latest,
    !observe && mayRemind, confirmation, { serial: directState.serial, previousHash: directState.answerHash, answerHash,
      ...(!t3 && !observe && result && { reason: result.reason, revise: result.revise }) })
  if (!valid) return skip('unread')
  if (!t3 && !check) return skip('newer')
  context.answer = answer
  if (check?.unrecorded && mayRemind) issues.push({ kind: 'unrecorded' })
  if (!verified && !issues.length) return skip('unread')
  // 받지 못한 기준은 다른 글과 같은 길로 붙여 받은 것으로 적는다. 다음 말에 되풀이하지 않고, 바꾸거나 거두면 그때 알린다.
  if (!observe) for (const issue of issues) if (issue.unseen?.length) issue.ruleText = delivery.pages(issue.unseen, { max: 900, header: '', tests: false }).trim()
  return { answerKinds: [...new Set([...issues, ...findings.filter(issue => issue.observe)].map(issue => issue.kind))],
    answerRules: findings.flatMap(issue => issue.rule ?? []), // 알림에 싣지 못한 것도 센다.
    answerUncompared,
    note: observe ? '' : reviewNote(issues) }
}

/** 답이 통과했다고 말한 시험이 마지막 고침보다 앞선 것뿐이면 알린다. 켜 둔 종료 안내가 같은 시험을 알릴 때는 겹치지 않는다. */
function passedEarlier(context) {
  const { store, channel, env } = context
  if (!context.answer || !answerAdvisory(env) || env.EGDESK_DEV_WIKI_STOP_CHECK === 'on' || context.t3Answer?.active ||
    actionState(context) || backgroundWork(context.origin ?? context.payload)) return ''
  return stalePass(context, { max: LIMIT.short, agentKey: stopLedger(store, channel) })
}
function beforeStop(context) {
  // 중단·읽기 전용이거나 조건을 확인할 수 없을 때는 재실행을 권하지 않는다.
  if (actionState(context) || context.stopped || context.t3Answer?.active || backgroundWork(context.origin ?? context.payload)) return ''
  const { store, delivery, channel = 'common' } = context
  const status = pairedStatus(context, store.listPages())
  if (!status?.missing.length) return ''
  const key = createHash('sha256').update(JSON.stringify([store.rootKey, channel,
    status.missing.map(file => [file, status.latest.get(file)])])).digest('hex')
  if (!delivery.once('stop:' + key, { agentKey: stopLedger(store, channel) })) return ''
  return pendingTestNote(status.missing, LIMIT.short, store.repoRoot)
}

// ---- 들머리 ----

function beforePlainCommand(context) {
  context.delivery.reserveChanges()
  if (context.command) {
    const gate = layerGateNote(context, { tool: context.payload?.tool_name ?? 'Bash', command: context.command })
    if (context.returned) return ''
    if (!context.caution) noteTestRequest({ ...context, cwd: context.at }, context.command)
    return gate
  }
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
    if (holdsSecret(payload.prompt)) return { run: secretTurn, at: cwd }
    const topic = scheduledOrQuoted(payload) ? '' : assignedTopic(payload.prompt)
    if (topic && !hasIndirectNotice(topic) && !hasAssistantCitation(topic)) return { run:assignedContext, topic, at:cwd }
    return isAppNotice(payload.prompt) ? { run: noticeTurn, at: cwd } : null
  }
  if (event === 'Stop') {
    return { run: env.EGDESK_DEV_WIKI_STOP_CHECK === 'on' ? beforeStop : endCue, at: cwd }
  }
  if (event === 'PostToolUse' && PLAN_TOOLS.includes(tool)) return { run: afterPlan, at: cwd, input }
  if (event === 'PreToolUse' && QUESTION_TOOLS.test(tool ?? '')) return { run: beforeQuestion, at: cwd }
  if (event === 'PreToolUse' && AGENT_TOOLS.includes(tool)) {
    if (tool === T3_SEND && !isDelegatedThread(input.threadId)) {
      return { run: beforePlainCommand, at: cwd, pauseOnly: true }
    }
    return { run: async context => withHandingId(context, await beforeHandoff(context)), at: cwd, input }
  }
  // 감싼 JS의 문자열로 안쪽 도구나 작업 폴더를 추정하지 않는다.
  // 현재 대화에 걸린 중단·읽기 전용 등의 조건은 실행 전에 알린다.
  if (event === 'PreToolUse' && tool === 'functions.exec') {
    const files = wrappedMemoPaths(input.input ?? input.code ?? input.source, cwd, shellDirectory)
    return { run: files.length ? beforeWrappedFiles : beforePlainCommand, at: cwd, files, max: LIMIT.file }
  }
  if (['PreToolUse', 'PostToolUse'].includes(event) && SHELL_TOOLS.includes(tool)) {
    const command = commandOf(input)
    if (!command.trim()) return null
    let at
    try { at = shellDirectory(input, cwd) } catch { /* 유효하지 않은 실행 위치로 글을 조회하지 않는다. */ }
    const memoFiles = event === 'PreToolUse' ? shellMemoPaths(command, at) : []
    const plain = !ACTIONS.some(action => action.pattern.test(command)) && !majorAction(command, { cwd: at, env }) && !filesInCommand(command).length && !memoFiles.length
    if (plain && !validHookSession(payload.session_id)) return null
    if (event === 'PostToolUse') {
      const comparison = answerAdvisory(env) && operationComparison({ command, input, result: payload.tool_response, cwd: at ?? cwd, env, host: { env, payload } })
      return comparison ? { run: beforePlainCommand, at, command, comparison } : null
    }
    return { run: plain || !at ? beforePlainCommand : beforeCommand, at, command, memoFiles }
  }
  if (event === 'PostToolUse' && mergesPullRequest(tool, input)) {
    const comparison = answerAdvisory(env) && operationComparison({ tool, input, result: payload.tool_response ?? {}, cwd })
    return comparison ? { run: beforePlainCommand, at: cwd, comparison } : null
  }
  if (event === 'PreToolUse' && /^(?:mcp__egdesk(?:__|\.)egdesk|egdesk)$/i.test(tool ?? '')) {
    return { run: context => layerGateNote(context, { tool, mcpTool: tool, mcpArgs: input }), at: cwd, input }
  }
  if ((event === 'PreToolUse' && tool === 'Read') || (['PreToolUse', 'PostToolUse'].includes(event) && EDIT_TOOLS.includes(tool))) {
    const files = filesOf(tool, input)
    // 다른 폴더에서 시작한 세션이라도 이 저장소의 파일을 만지면 그 파일이 있는 저장소를 본다.
    const at = files.map(file => locateFile(file, cwd)).find(located => located.known)?.root ?? cwd
    return files.length ? { run: event === 'PreToolUse' ? beforeFiles : afterEdit, at, files, max: LIMIT.file } : null
  }
  return null
}

/** 끝난 병합, 배포, DB 변경에 붙일 글. 하루에 여러 번 합치는 대화에 같은 글이 되풀이되지 않게 한다. state는 이 맥의 상태도 함께 줄 때다. */
function comparisonNote(context, found) {
  const { kinds, merge } = found
  const state = !(merge?.here && !merge.pushed && !kinds.length) && context.delivery.once('choice:compare:' + (kinds.join('+') || 'merge'))
  return { state, note: comparisonText(found, context, state) }
}

// 감싼 호출에서 확인한 경로는 코드 연결과 파일 메모에만 쓴다.
function beforeWrappedFiles(context) {
  const reserved = context.delivery.reserveChanges(true)
  const located = context.files.map(file => locateFile(file, context.cwd))
  return fileNotes(context, located, context.max - reserved)
}

/** 훅 하나를 처리해 표준 출력에 쓸 글을 돌려준다. 붙일 것이 없거나 무언가 고장 났으면 빈 글이다. */
export const runHook = (event, raw, { env = process.env, part = false } = {}) => part ? wikiHook(event, raw, { env, part })
  : commonTurn(event, raw, env, turn => wikiHook(event, raw, { env, teamEnv: turn.env }))

async function wikiHook(event, raw, { env, teamEnv, part = false }) {
  const started = Date.now()
  let store, packet, context
  try {
    if (env.EGDESK_DEV_WIKI_HOOKS === 'off') return ''
    const payload = JSON.parse(raw)
    if (!isObject(payload)) return ''
    if (event === 'PreToolUse' && DIRECT_TOOL_ALIASES.has(payload.tool_name)) payload.tool_name = DIRECT_TOOL_ALIASES.get(payload.tool_name)
    else if (event === 'PreToolUse' && payload.tool_name === 'mcp__t3-code__tool_call') {
      const name = payload.tool_input?.name
      const args = payload.tool_input?.arguments
      const call = T3_QUESTIONS.includes(name) && isObject(args)
        ? { tool: 't3-code.request_user_input', input: args } : t3Assignment(name, args)
      if (!call) return ''
      payload.tool_name = call.tool
      payload.tool_input = call.input
    }
    // 판정은 봉투를 푼 말로 하고, 호스트 기록과의 대조에는 받은 원문을 쓴다.
    const hostPrompt = payload.prompt
    if (event === 'UserPromptSubmit') payload.prompt = unwrapT3Prompt(hostPrompt)
    const cwd = typeof payload.cwd === 'string' && path.isAbsolute(payload.cwd) ? payload.cwd : env.CLAUDE_PROJECT_DIR || process.cwd()
    const edited = part ? null : editedByShell(event, payload, env)
    const job = plan(event, payload, cwd, env) ?? (edited && { run: beforePlainCommand, at: cwd })
    // 파일과 무관한 명령에는 기존 전달 기록만 대조한다. 빈 저장소를 만들거나 씨앗을 다시 읽지 않는다.
    if ([beforePlainCommand, noticeTurn, endCue].includes(job?.run)) {
      const paths = storagePaths(env)
      if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
    }
    if (!job) return ''
    const repo = job.at && findRepo(job.at)
    const origin = job.at !== cwd && (event === 'PreToolUse' || event === 'PostToolUse') ? findRepo(cwd) : repo
    if (!repo?.known && !origin?.known) return ''
    if (!repo?.known) {
      const paths = storagePaths(env)
      if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
    }
    store = openDevWikiStore({ env, readOnly: env.EGDESK_DEV_WIKI_READONLY === 'on' })
    context = { ...job, store, payload, hostPrompt, started, teamEnv, cwd: job.run === beforeCommand ? job.at : cwd,
      root: repo?.known ? repo.root : origin.root, env, delivery: new Delivery(store, payload),
      crossRoot: !origin?.known || origin.root !== repo?.root }
    if (isClaudeHook(env, payload, origin?.root ?? context.root)) context.channel = 'claude'
    // 도구가 가리킨 폴더는 자료 선택에 쓰고, 실행 조건은 요청을 받은
    // 세션 쪽에서만 읽는다. 외부 폴더에는 위키 글과 경로를 붙이지 않는다.
    if (origin?.known) store.rootKey = rootKeyOf(origin.root)
    store.repoRoot = context.root
    if (event === 'Stop') keepSchedules(context)
    else if (event === 'UserPromptSubmit' && firedSchedule(context)) { context.fired = true; context.run = job.run = noticeTurn }
    if (edited) noteShellEdits(context, edited)
    if (edited && !job.comparison) return ''
    if (event === 'SubagentStart' && (context.channel === 'claude' || env.CLAUDE_PROJECT_DIR || env.CLAUDECODE)) {
      context.workflowTask = workflowTask(context)
      if (context.workflowTask) context.channel = 'claude'
    }
    const fresh = await freshEyes(context, event, () => freshNotes(context, event, repo?.known))
    if (fresh !== null) return !fresh || part || event === 'Stop' ? '' : JSON.stringify({ ...(context.warning && { systemMessage: context.warning }),
      hookSpecificOutput: { hookEventName: event, additionalContext: fresh } })
    packet = context.packet = contextPacket(context, event, raw)
    if (part) {
      const text = await packet?.receive()
      return text ? JSON.stringify({ hookSpecificOutput: { hookEventName: event,
        additionalContext: '[위키 2/2] 번호 순서로 읽으세요.\n\n' + text } }) : ''
    }
    if ((event === 'SessionStart' || event === 'Stop') && mainActor(context) && !actionState(context)) {
      wakeEditor(context)
      await shareTeam(context, true)
    }
    if (event === 'Stop') {
      settleShell(context)
      if (payload.stop_hook_active !== true) endCue(context)
      const review = await stopNotes(context)
      if (review) {
        const tests = job.run === beforeStop ? beforeStop(context) : ''
        const reason = [review, tests].filter(Boolean).join('\n')
        // Codex의 block은 도구 차단이 아니라 현재 턴을 이어서 점검하라는 응답이다.
        return JSON.stringify(context.channel === 'claude'
          ? { hookSpecificOutput: { hookEventName: event, additionalContext: reason } }
          : { decision: 'block', reason })
      }
      if (job.run === endCue || payload.stop_hook_active === true) return ''
    }
    const before = event === 'PreToolUse' && origin?.known
    if (before) markReviewTool(context)
    if (before && repo?.known && job.command) settleShell(context, job.command)
    if (job.comparison) {
      if (!origin?.known || origin.root !== repo?.root) return ''
      const { note, state } = comparisonNote(context, job.comparison)
      const text = [note, state && await spaceNow(context, { asked: true })].filter(Boolean).join('\n\n')
      return text && JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } })
    }
    if (before && repo?.known && origin.root === repo.root) recordPreToolEntry(context)
    const prior = before || job.pauseOnly ? actionState(context) : null
    // 되감은 대화는 다시 여는 훅이나 그다음 말에서 안다.
    const rewound = repo?.known && (event === 'UserPromptSubmit' || payload.source === 'resume') && forgetRewound(context)
    // 요약 직후의 여는 훅이 글을 내지 못했거나, 늘 붙는 글까지 되감았는데 여는 훅이 오지 않았으면 그 글을 이번 차례에 낸다. 알림이나 예약이 연 차례여도 같다.
    // 여는 훅이 아예 글을 내지 못한 대화도 첫 말에서 시작 글을 함께 받는다.
    const filling = event === 'UserPromptSubmit' && repo?.known && context.delivery.agentKey === 'main' && unstarted(context)
    const missed = event === 'UserPromptSubmit' && repo?.known && (compactedSince(context) ? 'compact' : (rewound || filling) && 'resume')
    // 예약과 일반 스레드 전달에는 위임 자료나 질문 선별 결과를 붙이지 않는다.
    if (job.pauseOnly && (prior?.paused || prior?.issue)) {
      const message = actionNote(context, prior, { before: true })
      context.delivery.count(context)
      return JSON.stringify({ systemMessage: message, hookSpecificOutput: { hookEventName: event, additionalContext: message } })
    }
    if (job.pauseOnly && !missed) return ''
    const applicable = before && !prior && repo?.root === origin.root
    const kind = applicable && toolKind(payload.tool_name, job.command)
    // The first generic action may be a commit, even if the same direct
    // command also runs a test. Never unpack a JavaScript wrapper here.
    const heavy = applicable && job.run === beforeCommand &&
      ACTIONS.some(action => ['test', 'build'].includes(action.kind) && action.pattern.test(job.command))
    const resourceKind = kind === 'delegate' ? 'delegate' : heavy ? 'heavy' : null
    const checkTime = before && repo?.root === origin.root && payload.tool_name !== 'Read'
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
    if (repo?.known && ![beforePlainCommand, beforeWrappedFiles, beforeQuestion, noticeTurn].includes(job.run) && !prior?.paused) {
      try { indexRepo(store, repo.root) }
      catch (error) {
        // 대상 사본을 색인할 수 없어도 대화의 기존 제한은 실행 전에 알려야 한다.
        const current = before ? actionState(context) : prior
        if (!current && !checkTime) throw error
        // Reread the active session after a slow index failure. Do not
        // prepare pages, register an assignment or infer tool permission.
        // Only a restriction the user set is shown to them as a warning.
        const caution = actionNote(context, current, { before: true })
        const message = [
          caution,
          deadlineNote(checkTime && deadlineSnapshot(context)),
          resourceKind && !current && resourceNotice(context, resourceKind),
        ].filter(Boolean).join('\n')
        return message ? JSON.stringify({ ...(caution && { systemMessage: caution }),
          hookSpecificOutput: { hookEventName: event, additionalContext: message } }) : ''
      }
    }
    if (['SessionStart', 'UserPromptSubmit'].includes(event) && repo?.known && job.run !== noticeTurn && !prior?.paused) await shareTeam(context)
    if (prior) {
      context.caution = 300
      if (context.max) context.max -= context.caution
    }
    // 중단 중에는 새 작업 인계나 시험 이력을 만들지 않는다. 권한 허용·거부는 호출자가 결정한다.
    if (prior?.paused && repo?.known) context.delivery.reserveChanges()
    const room = missed && contextLimit(context, 'prompt', LIMIT.UserPromptSubmit)
    if (filling) context.delivery.once(FILLED, { rev: started })
    const restored = missed ? await sessionStart({ ...context, packet: undefined, payload: { ...payload, source: missed }, sameTurn: true, filling, room: { start: room - LIMIT.file } }) : ''
    if (restored) context.room = { prompt: room - restored.length - 2 }
    const lost = before && repo?.known && !prior?.paused ? lostToRewind(context) : null
    const body = !repo?.known || prior?.paused ? '' : [
      await job.run(context), event === 'PostToolUse' && EDIT_TOOLS.includes(payload.tool_name) && afterReaderCopy(context),
    ].filter(Boolean).join('\n\n')
    if (context.transcriptEnd?.leaf && event === 'UserPromptSubmit') holdRewind(context, { ...context.transcriptEnd, pages: context.matched ?? [] })
    const outsideChange = before && !repo?.known && context.delivery.hasChanges()
    const current = before ? actionState(context) : prior
    if (current?.paused) context.warning = undefined
    if (outsideChange) context.warning = OUTSIDE_CHANGE
    const caution = actionNote(context, current, { before: true })
    const timing = deadlineOnce(context, checkTime && deadlineSnapshot(context), [toolKind(payload.tool_name, job.command)])
    const guide = current ? '' : deliverCue(context, signal)
    const resources = resourceKind && !current && resourceNotice(context, resourceKind)
    const returned = current ? '' : context.returned
    let prepared = [restored, caution, timing, outsideChange && OUTSIDE_CHANGE, guide, resources, current?.paused ? '' : body].filter(Boolean).join('\n\n')
    let limit = SHELL_TOOLS.includes(payload.tool_name) && !context.fileMemoAttached ? context.toolContextLimit ?? LIMIT.Bash : LIMIT.file
    // 이 도구에 붙일 글이 있으면 그것이 먼저다. 요약으로 사라진 글은 다음 도구에서 붙고, 되감아 사라진 글은 남은 자리에 함께 붙는다.
    if (before && repo?.known && (!body || lost) && !current?.paused) {
      const most = contextLimit(context, 'action', LIMIT.file), left = most - (prepared ? prepared.length + 2 : 0)
      const again = lost ? await afterRewind(context, lost, left) : await missingForWorker(context, left)
      if (again) [prepared, limit] = [[prepared, again].filter(Boolean).join('\n\n'), most]
    }
    const finished = context.delivery.finish(prepared, before && repo?.known ? limit : 0)
    const text = [returned, packet?.extra ? '[위키 1/2] 번호 순서로 읽으세요.\n\n' + finished : finished].filter(Boolean).join('\n\n')
    context.delivery.count(context)
    // Every additional notice must be included in the fingerprint, even
    // when no page survived the budget or the session delivery cursor.
    try { context.trace?.(store, text, packet?.extra ? context.delivery.renderedPages?.included.length ?? 0 : context.delivery.includedPages,
      context.delivery.renderedPages) }
    catch { /* A failed local observation must not discard a prepared reply. */ }
    try { recordRoutingReceipt(context, text) } catch { /* 다음 질문에 필요한 자료만 기록한다. */ }
    return text ? JSON.stringify({ ...(context.warning && { systemMessage: context.warning }), hookSpecificOutput: { hookEventName: event,
      ...(returned ? { permissionDecision: 'deny', permissionDecisionReason: text } : { additionalContext: text }) } }) : ''
  } catch (error) {
    // 카드 대신 돌려줄 답은 찾아 두었다. 함께 붙일 글을 고르다 색인이 잠겨 막혔어도 그 답은 준다.
    if (context?.returned) return JSON.stringify({ hookSpecificOutput: { hookEventName: event, permissionDecision: 'deny', permissionDecisionReason: context.returned } })
    const text = part ? '' : troubleAtStart(event, raw, env, error)
    return text ? JSON.stringify({ systemMessage: text, hookSpecificOutput: { hookEventName: event, additionalContext: text } }) : ''
  } finally {
    try { if (!part) await packet?.finish(packet.extra) } catch { /* An optional packet must not stop the hook. */ }
    store?.close()
  }
}

// Antigravity는 도구 전후에 글을 붙일 수 없다. 예약과 실제 전달을 다른 작업자 키로 구별한다.
// 원문이나 명령은 적지 않고 쪽 id와 판, 행동 종류, 편집한 상대 경로만 기록한다.
// 위임 안내는 인원 조건의 판과 함께 둔다. 정해진 문장에 인원수만 채운 글이라 맡긴 말은 남지 않는다.
// 같은 대화 번호가 여러 사본을 오가더라도 대기 자료는 대상 폴더에서만 꺼낸다.
const agyQueue = root => '#agy-pending:' + rootKeyOf(root)
const DELEGATION_NOTE = 'choice:worker:'
const LIMIT_NOTE = 'choice:said:'
const AGY_ROUTE_PAGE = 'action:route-page:'
const AGY_SPACE = 'choice:space'
const AGY_FILE = 'choice:file:'
const AGY_CODE_LINK = 'choice:code-link-file:'
// 따옴표로 감싼 Node 실행 경로와 위키가 안내하는 Python 짝 시험도 알아본다.
const AGY_TEST = new RegExp(String.raw`${START}(?:(?:"[^"\n]*/node"|'[^'\n]*/node')\s[^;&|\n]*--test\b|(?:\S*/)?python3?\s[^;&|\n]*\btest_\w+\.py\b)`)

/** 다른 작업자에게 일을 맡기는 호출이면 그 인자, 아니면 null. T3 Code의 도구는 공통 훅의 이름도 함께 주어 하위 작업자에게 넘길 글과 섞지 않는다. */
function antigravityAssignment({ name, args }) {
  const filled = value => typeof value === 'string' && value.trim() !== ''
  if (name === 'invoke_subagent') return typeof args.Prompt === 'string' ? { input: { ...args, prompt: args.Prompt } } : null
  const direct = /^mcp_t3-code_(.+)$/.exec(name)?.[1]
  const call = direct === 'tool_call' ? t3Assignment(args.name, args.arguments) : t3Assignment(direct, args)
  if (!call) return null
  // 이어 시키는 말은 앞서 맡긴 작업의 대화로 보낼 때만 위임이다.
  return filled(assignedText(call.input)) && (call.tool !== T3_SEND || isDelegatedThread(call.input.threadId)) ? call : null
}

/** 사용자에게 묻는 호출이면 그 카드의 칸, 아니면 null. */
function antigravityQuestion({ name, args }) {
  if (name === 'ask_question') return args
  const direct = /^mcp_t3-code_(.+)$/.exec(name)?.[1]
  const [tool, input] = direct === 'tool_call' ? [args.name, args.arguments] : [direct, args]
  return T3_QUESTIONS.includes(tool) && isObject(input) ? input : null
}

/** 도구 시점에 볼 글을 다음 모델 호출 몫으로 적재한다. 위임 안내를 적재했으면 true이고, 이때만 준비한 횟수를 센다. */
async function queueAntigravityTool(context, event, { name, args }) {
  const { store, delivery, cwd, env, root } = context
  const sessionId = delivery.sessionId
  if (!delivery.recording) return
  if (event === 'PostToolUse') {
    if (PLAN_TOOLS.includes(name)) {
      await afterPlan({ ...context, payload: { ...context.payload, tool_name: name }, input: args })
      return
    }
    // Antigravity의 입력에는 명령의 결과가 없고, 실패했을 때만 error가 있다.
    const shell = name === 'run_command'
    if (shell) try { noteShellEdits(context, editsOf(args.CommandLine, { env, payload: { session_id: sessionId } })) } catch { /* 고침 하나를 놓쳐도 끝난 일의 글은 남긴다. */ }
    const compared = answerAdvisory(env) && !context.origin.error && !context.crossRoot && operationComparison({ tool: name, input: args, cwd, env,
      ...(shell ? { command: args.CommandLine, result: context.origin.toolResult ?? { exitCode: 0 } } : { result: context.origin.toolResult }) })
    const { note, state } = compared ? comparisonNote(context, compared) : { note: !shell && !context.crossRoot && afterReaderCopy(context) }
    const items = [note && 'choice:review:' + note, state && AGY_SPACE].filter(Boolean).map(key => ({ key, rev: 1 }))
    if (items.length) store.deliver({ sessionId, agentKey: agyQueue(root), items })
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
  const assignment = antigravityAssignment({ name, args })
  const kind = assignment ? 'delegate'
    : name === 'run_command' && typeof args.CommandLine === 'string'
      ? (AGY_TEST.test(args.CommandLine) ? 'test' : toolKind('exec_command', args.CommandLine))
    : typeof args.Path !== 'string' || !args.Path ? null
    : name === 'read_file' ? 'read' : ['edit_file', 'write_file'].includes(name) ? 'edit' : null
  const signal = !active && !context.crossRoot && activeCue(context, kind)
  // 도구 반환에는 글을 실을 수 없다. 다음 호출에서 같은 요청인지 다시 확인한다.
  if (signal) store.deliver({ sessionId, agentKey: agyQueue(root), items: [{ key: 'choice:feedback:' + kind, rev: signal.serial }] })
  if (assignment) {
    // 말은 적지 않는다. 다음 호출에서 대화를 다시 읽어, 그때도 살아 있는 말만 붙인다.
    const held = limitsFor(context, assignedText(assignment.input)).map(limit => ({ key: LIMIT_NOTE + routingDigest(limit.words), rev: 1 }))
    if (held.length) store.deliver({ sessionId, agentKey: agyQueue(root), items: held })
    const asked = { ...context, cueSpace: signal ? signal.message.length + 2 : 0,
      payload: { ...context.payload, tool_name: assignment.tool }, input: assignment.input }
    const rule = await beforeAgent(asked)
    // 읽기 전용이면 다음 호출에서 그 제한부터 알리므로 확인이 필요한 경고만 더한다.
    if (active && !asked.warning) return
    const note = withHandingId(asked, rule)
    // 붙일 인원 조건이 없어도 마감이 걸린 대화면 자리를 남긴다. 다음 호출이 맡기는 때인 줄 알고 마감과 지금 남은 구독 양을 붙인다.
    if (!note && !deadlineSnapshot(context)?.current?.until) return
    store.deliver({ sessionId, agentKey: agyQueue(root), items: [{ key: DELEGATION_NOTE + note, rev: asked.workerSerial }] })
    return true
  }
  const items = []
  let files = []
  let memoFiles = []
  if (name === 'run_command' && typeof args.CommandLine === 'string') {
    files = context.fresh ? [] : filesInCommand(args.CommandLine)
    const actions = ACTIONS.filter(({ pattern, kind }) => pattern.test(args.CommandLine) || (kind === 'test' && AGY_TEST.test(args.CommandLine)))
    for (const action of actions) items.push({ key: `action:${action.kind}`, rev: 1 })
    const copy = actions.some(({ kind }) => kind === 'commit') && await newCopy(context, { command: args.CommandLine, within: 3500 })
    if (copy) items.push({ key: 'choice:review:' + copy, rev: 1 })
    if (!actions.length && !context.fresh) memoFiles = shellMemoPaths(args.CommandLine, cwd)
    settleShell(context, args.CommandLine)
    if (!active) noteTestRequest(context, args.CommandLine)
    if (!active) for (const page of await beforeMajorAction(context, majorAction(args.CommandLine, { cwd, env }), store.listPages())) {
      items.push({ key: AGY_ROUTE_PAGE + page.id, rev: page.rev })
    }
  } else if (['read_file', 'edit_file', 'write_file'].includes(name) && typeof args.Path === 'string' && args.Path) {
    files = [args.Path]
    if (isMemoPath(args.Path)) memoFiles = files
  }
  if (memoFiles.length && activePovPolicy(context).allowCodeMemos !== false) items.push(...fileMemoQueueItems({ files: memoFiles, cwd, repo: memoRepo(root) }))
  if (files.length) {
    const pov = activePovPolicy(context)
    const rawPages = store.listPages()
    const pages = pov.profile !== 'implementer' ? filterPagesByPov(rawPages, pov) : rawPages
    const located = files.map(file => locateFile(file, cwd))
    const matches = matchFiles(pages, located)
    for (const page of withPending([...writingGuide(context, pages), ...matches.flatMap(match => match.pages)], pages)) items.push({ key: page.id, rev: page.rev })
    // 다음 호출에서 글마다 어느 파일 때문인지 적을 수 있게 파일도 함께 적재한다.
    for (const { path: file, known } of located) {
      if (known && matches.some(match => match.path === file) && !containsSecret(file)) items.push({ key: AGY_FILE + file, rev: 1 })
    }
    const knownFiles = located.filter(item => item.known && item.root === root && !containsSecret(item.path)).map(item => item.path)
    if (knownFiles.length && pov.allowCodeLinks !== false && readOntologyCodeLinks(env, root, { filePaths: knownFiles, limit: 1 }).length) {
      for (const file of knownFiles) items.push({ key: AGY_CODE_LINK + file, rev: 1 })
    }
  }
  if (items.length) store.deliver({ sessionId, agentKey: agyQueue(root), items })
}

/** freshNotes와 같은 글이다. 도구 앞에서는 쌓아 두고 다음 모델 호출에 낸다. */
async function freshAntigravityNotes(context, event, { toolCall, invocationNum, initialNumSteps, lastUserInput }) {
  const { store, delivery, root, payload } = context
  const state = actionState(context), caution = actionNote(context, state)
  if (event === 'PreToolUse' && !state?.paused && (antigravityAssignment(toolCall) ||
      (toolCall.name === 'run_command' && typeof toolCall.args.CommandLine === 'string' && weighty(toolCall.args.CommandLine, context)))) {
    store.repoRoot = root
    indexRepo(store, root)
    await queueAntigravityTool(context, event, toolCall)
  }
  if (event !== 'PreInvocation') return caution
  // 처음 온 눈이 되기 전에 쌓인 글은 내지 않는다.
  if (invocationNum === 0) {
    store.takeDeliveries(delivery.sessionId, agyQueue(root))
    if (directRequest(context, payload.prompt) && !antigravityContinues(context.env, delivery.sessionId, initialNumSteps, lastUserInput)) return promptSubmit(context)
  }
  return [caution, antigravityNotices(context)].filter(Boolean).join('\n\n')
}

function antigravityNotices(context, reserved = 0) {
  const { store, delivery, root, env } = context
  if (!delivery.recording) return ''
  // 행동에 고른 쪽이 한도에 걸리면 다음 호출에 이어 보낸다. 파일별 쪽은 기존 파일 훅의 차례를 따른다.
  const pending = store.takeDeliveries(delivery.sessionId, agyQueue(root))
  if (!pending.length) return ''
  const active = actionState(context)
  if (active?.paused || active?.issue) return ''
  const pages = store.listPages()
  const feedback = 'choice:feedback:'
  const keys = new Set(pending.map(item => item.key).filter(key => !key.startsWith(feedback) && !key.startsWith(DELEGATION_NOTE)))
  const routed = new Set([...keys].filter(key => key.startsWith(AGY_ROUTE_PAGE)).map(key => key.slice(AGY_ROUTE_PAGE.length)))
  for (const id of routed) keys.add(id)
  const pendingActions = ACTIONS.filter(action => keys.has(`action:${action.kind}`))
  const actions = pendingActions.filter(action => delivery.once(`action:${action.kind}`))
  // 적재한 뒤 인원 조건이 바뀌었으면 옛 기준으로 대조한 글은 버린다. 판을 읽지 못했던 경고(0)는 그대로 전한다.
  const delegated = pending.filter(item => item.key.startsWith(DELEGATION_NOTE))
  const serial = delegated.length ? workerState(context)?.serial : null
  const lines = delegated.filter(({ rev }) => !rev || rev === serial).flatMap(({ key }) => key.slice(DELEGATION_NOTE.length).split('\n'))
  const limits = pending.some(item => item.key.startsWith(LIMIT_NOTE))
    ? limitsFor(context, '').filter(limit => pending.some(item => item.key === LIMIT_NOTE + routingDigest(limit.words))) : []
  const notes = [[limitNote(context, limits), ...new Set(lines)].filter(Boolean).join('\n')]
  if (!active && context.sameRequest) notes.push(...pending.filter(item => item.key.startsWith('choice:review:')).map(item => item.key.slice(14)))
  if (!active && pendingActions.some(action => ['test','build'].includes(action.kind))) notes.push(resourceNotice(context, 'heavy'))
  if (!active && context.sameRequest && !context.warning) {
    for (const { key, rev } of pending) {
      if (!key.startsWith(feedback)) continue
      const signal = activeCue(context, key.slice(feedback.length))
      if (signal?.serial === rev) notes.push(deliverCue(context, signal))
    }
  }
  if (actions.length) {
    keys.add('rule/hygiene-tests')
  }
  if (!active) {
    const review = pendingActions.find(action => ['commit', 'push', 'pr'].includes(action.kind))
    if (review) notes.push(testNoteOnce(context, review.kind, pages, 580))
  }
  const opened = [...keys].filter(key => key.startsWith(AGY_FILE)).map(key => key.slice(AGY_FILE.length))
  notes.push(delivery.pages(nameFiles(withPending(store.resumedPages(pages, keys), pages), matchFiles(pages, opened)), {
    max: (pendingActions.length || routed.size ? contextLimit(context, 'action', LIMIT.file) : LIMIT.file) -
      reserved - notes.reduce((length, note) => length + (note ? note.length + 2 : 0), 0),
    priority: !!pendingActions.length || !!routed.size, limit: 6, header: 'EG-Desk 개발 위키에서 방금 한 작업에 걸린 글이에요.',
  }))
  const memoSlots = 6 - delivery.includedPages
  if (delivery.deferredPages.length) {
    const deferred = new Set(delivery.deferredPages)
    store.deliver({ sessionId: delivery.sessionId, agentKey: agyQueue(root),
      items: pages.filter(page => deferred.has(page.id) && routed.has(page.id)).map(page => ({ key: AGY_ROUTE_PAGE + page.id, rev: page.rev, page })) })
  }
  // 원문 상태는 다시 읽되, 안내 재생이 새 편집이 되지 않도록 한다.
  for (const key of keys) if (key.startsWith('post:')) notes.push(afterEdit({ ...context, files: [key.slice(5)], cwd: root, replay: true }))
  const codeLinkFiles = [...keys].filter(key => key.startsWith(AGY_CODE_LINK)).map(key => key.slice(AGY_CODE_LINK.length))
  if (codeLinkFiles.length) {
    const used = notes.reduce((length, note) => length + (note ? note.length + 2 : 0), 0)
    notes.push(ontologyCodeLinksContext(context, { files: codeLinkFiles, max: Math.min(600, LIMIT.file - reserved - used), limit: 3 }))
  }
  const memoFiles = fileMemoQueuedPaths(pending)
  if (memoFiles.length) {
    const used = notes.reduce((length, note) => length + (note ? note.length + 2 : 0), 0)
    notes.push(safeFileMemos({ ...context, files: memoFiles, cwd: root }, LIMIT.file - reserved - used, memoSlots))
  }
  return notes.filter(Boolean).join('\n\n')
}

async function antigravityStart(context, parentId) {
  const { store, delivery, payload } = context
  const { sessionId } = delivery
  // 시작 알림이 다시 와도 전달 기록을 지우거나 다음 작업자 몫을 꺼내지 않는다.
  if (payload.source !== 'compact' && delivery.recording && store.deliveries(sessionId).some(row => !context.filling || row.key !== FILLED)) payload.source = 'resume'
  const common = await sessionStart(context)
  if (!delivery.recording || payload.source === 'resume' || typeof parentId !== 'string' || !parentId || parentId === sessionId) return common
  const ids = store.takeHandoff(parentId, '', sessionId, 'antigravity')
  if (ids.includes(FRESH)) {
    keepFresh(context)
    return actionNote(context, actionState(context))
  }
  const parentRule = actionState(context, { parent: parentId })?.paused ? '' : localRule(context, { parent: parentId, once: true })
  if (!ids.length) return [parentRule, common].filter(Boolean).join('\n\n')
  const pages = store.listPages()
  const work = delivery.pages(withPending(store.resumedPages(pages, new Set(ids)), pages), {
    max: contextLimit(context, 'worker', LIMIT.SubagentStart) - common.length - parentRule.length - 4,
    priority: true, header: 'EG-Desk 개발 위키에서 맡은 일과 이어지는 글이에요.',
  })
  return [parentRule, common, work].filter(Boolean).join('\n\n')
}

/** 이 구간에 글을 붙인 뒤로 대화가 요약되었는지. Claude는 요약 줄을 여는 훅보다 늦게 적어, 여는 훅이 있는 엔진에서는 1분까지 같은 요약으로 본다. */
function compactedSince(context) {
  const { store, delivery, payload, channel = 'codex' } = context
  const since = delivery.recording && store.epochStart(delivery.sessionId, delivery.agentKey)
  const file = since && ownedRoutingTranscript(context)
  return !!file && lastCompaction(payload.transcript_path || file, channel) > since + (channel === 'antigravity' ? 0 : 60_000)
}

/** 사라진 차례의 글을 장부와 주제에서 빼, 다시 붙을 수 있게 한다. 뺀 것의 이름을 돌려준다. owed는 이번 말에 걸려 곧 다시 붙일 쪽이라 주제에 남긴다. */
function forgetSpans({ store, delivery, channel = 'common' }, spans, owed = []) {
  if (!spans.length) return new Set()
  const gone = new Set(store.forgetRewound(delivery.sessionId, spans))
  const topic = store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt')
  const kept = topic && rewoundTopic(topic, at => spans.some(({ from, until }) => at > from && at <= until), [...delivery.pageIds(), ...owed])
  if (kept !== topic) store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt', kept)
  return gone
}

/** 사람이 되감아 사라진 차례의 글을 다시 붙을 수 있게 한다. 늘 붙는 글까지 사라졌으면 참이다. */
function forgetRewound(context) {
  const { store, delivery, env, channel = 'common' } = context
  if (!delivery.recording || delivery.agentKey !== 'main') return false
  try {
    const { spans, end } = rewoundSpans(env, delivery.sessionId, channel, () => ownedRoutingTranscript(context), context.payload.prompt)
    context.transcriptEnd = end
    const gone = forgetSpans(context, spans)
    // 앞 차례의 도구 앞에서 늘 붙는 글을 다시 붙일 자리가 없었으면 이번 말에 붙인다.
    return !!end && !!store.routingState(delivery.sessionId, delivery.agentKey, channel, UNSURE)?.standing
      || gone.size > 0 && standingPages(store.listPages()).some(page => gone.has(page.id))
  } catch { return false } // 되감은 것을 몰라도 이번 말에 붙일 글은 붙인다.
}

// 이번 말이 되감은 뒤의 첫 말인지 아직 모르는 동안 두는 칸. 말을 보낼 때 기록이 끝난 자리와 그 말에 걸린 쪽을 적고, 알아낸 뒤에는 아직 붙이지 못한 것만 남긴다.
const UNSURE = 'rewind'
const holdRewind = ({ store, delivery, channel }, held) => {
  try { store.routingState(delivery.sessionId, delivery.agentKey, channel, UNSURE, held) } catch { /* 적지 못하면 사라진 글은 다음 말에 다시 붙는다. */ }
}

/**
 * T3 밖의 Claude는 되감은 뒤 처음 한 말을 훅이 끝난 뒤에 적는다. 그래서 그 말에는 사라진 글을 이미 붙은 것으로 알고 뺀다.
 * 그 차례의 첫 도구 앞에서 기록을 한 번 더 보고, 되감은 것이면 그 말에서 뺐던 쪽과 늘 붙는 글까지 사라졌는지를 돌려준다. 되감지 않았으면 그 차례에는 다시 보지 않는다.
 */
function lostToRewind(context) {
  const { store, delivery, channel } = context
  if (channel !== 'claude' || !delivery.recording || delivery.agentKey !== 'main') return null
  try {
    const held = store.routingState(delivery.sessionId, delivery.agentKey, channel, UNSURE)
    if (!held?.leaf) return held
    const file = ownedRoutingTranscript(context), spans = file && rewoundSince(file, held)
    if (!spans) return null
    const gone = forgetSpans(context, spans, held.pages), standing = gone.size ? standingPages(store.listPages()).map(page => page.id) : []
    const lost = { standing: standing.some(id => gone.has(id)), pages: held.pages.filter(id => gone.has(id) && !standing.includes(id)) }
    return store.routingState(delivery.sessionId, delivery.agentKey, channel, UNSURE, lost.standing || lost.pages.length ? lost : null)
  } catch { return null } // 되감은 것을 몰라도 이 도구에 붙일 글은 붙인다.
}

/** 되감으며 사라진 글을 붙인다. 늘 붙는 글이 먼저이고, 자리가 모자라 남은 것은 다음 도구 앞에서 붙인다. */
async function afterRewind(context, { standing, pages }, max) {
  const { store, delivery } = context, room = max - delivery.reserveChanges(true)
  let text = ''
  if (!standing && room > 0) {
    text = delivery.pages(store.resumedPages(store.listPages(), pages), { max: room, tests: false, header: 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.' })
    pages = delivery.deferredPages
  } else if (standing && max >= LIMIT.SessionStart) {
    text = await sessionStart({ ...context, packet: undefined, payload: { ...context.payload, source: 'resume' }, sameTurn: true, room: { start: max } })
    standing = false
  }
  holdRewind(context, standing || pages.length ? { standing, pages } : null)
  return text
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
export const runAntigravityHook = (event, raw, { env = process.env } = {}) =>
  antigravityTurn(event, raw, env, turn => wikiAntigravityHook(event, raw, { env, teamEnv: turn.env, teamNote: turn.note }))

async function wikiAntigravityHook(event, raw, { env, teamEnv, teamNote }) {
  const started = Date.now()
  let store
  try {
    if (env.EGDESK_DEV_WIKI_HOOKS === 'off') return ''
    const input = JSON.parse(raw)
    if (!isObject(input) || (input.hookEventName && input.hookEventName !== event)) return ''
    const readOnly = env.EGDESK_DEV_WIKI_READONLY === 'on'
    if (readOnly && event !== 'SessionStart') return ''
    if (event === 'Stop') {
      if (input.fullyIdle === false) return ''
      if (input.terminationReason && input.terminationReason !== 'NO_TOOL_CALL') return ''
      if (env.EGDESK_DEV_WIKI_STOP_CHECK !== 'on') {
        const paths = storagePaths(env)
        if (!existsSync(paths.mainPath) || (!existsSync(paths.indexPath) && !existsSync(paths.oldIndexPath))) return ''
      }
    } else if (event === 'PreInvocation') {
      if (!Number.isInteger(input.invocationNum) || input.invocationNum < 0) return ''
    } else if (event === 'PreToolUse' || event === 'PostToolUse') {
      if (!isObject(input.toolCall?.args)) return ''
      // 위임도 질문도 책상 쓰기도 아닌 MCP 호출은 저장소를 찾거나 위키를 열기 전에 끝낸다.
      const isLazyDeskMcp = input.toolCall.name === 'call_mcp_tool' && input.toolCall.args?.ServerName === 'egdesk' && input.toolCall.args?.ToolName === 'egdesk'
      const isDeskMcp = /^(?:mcp[_]+egdesk[_]+egdesk|egdesk)$/i.test(input.toolCall.name) || isLazyDeskMcp
      if (event === 'PreToolUse' && input.toolCall.name === 'call_mcp_tool' && !isLazyDeskMcp) return ''
      if (event === 'PreToolUse' && /^mcp_/.test(input.toolCall.name) && !antigravityAssignment(input.toolCall) && !antigravityQuestion(input.toolCall) && !isDeskMcp) return ''
      const { name, args } = input.toolCall
      if (event === 'PostToolUse' && !(answerAdvisory(env) && (name === 'run_command' || mergesPullRequest(name, args))) &&
          (input.error || !['edit_file', 'write_file', ...PLAN_TOOLS].includes(name))) return ''
    } else if (event !== 'SessionStart') return ''

    const source = antigravityWorkspace(input)
    if (!source || containsSecret(input.conversationId)) return ''
    let workspace = source
    if ((event === 'PreToolUse' || event === 'PostToolUse') && input.toolCall.name === 'run_command') {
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
    const payload = { session_id: input.conversationId, prompt: unwrapT3Prompt(input.lastUserInput), transcript_path: input.transcriptPath,
      ...(event === 'SessionStart' && input.source === 'compact' && { source: 'compact' }) }
    store = openDevWikiStore({ env, readOnly })
    const delivery = new Delivery(store, payload)
    const crossRoot = source.root !== workspace.root
    const context = { store, delivery, payload, hostPrompt: input.lastUserInput, started, ...workspace, env, teamEnv, channel:'antigravity', origin: input, crossRoot }
    if (event === 'PreToolUse') recordPreToolEntry(context)
    if (crossRoot && event === 'PreToolUse') {
      store.rootKey = rootKeyOf(source.root)
      if (actionState(context)) return ''
    }
    store.rootKey = rootKeyOf(workspace.root)
    const fresh = await freshEyes(context, event, () => freshAntigravityNotes(context, event, input))
    if (fresh !== null) return fresh && ['SessionStart', 'PreInvocation'].includes(event) ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: fresh } }] }) : ''
    if (event === 'PreToolUse' && !crossRoot) markReviewTool(context)
    const question = event === 'PreToolUse' && antigravityQuestion(input.toolCall)
    if (question) {
      payload.tool_input = question
      const note = await beforeQuestion(context)
      if (context.returned) return JSON.stringify({ decision: 'deny', reason: context.returned })
      if (note) store.deliver({ sessionId: delivery.sessionId, agentKey: agyQueue(workspace.root), items: [{ key: 'choice:review:' + note, rev: 1 }] })
      return ''
    }
    if (event === 'PreToolUse') {
      const tc = input.toolCall
      const lazyDesk = tc.name === 'call_mcp_tool' && tc.args?.ServerName === 'egdesk' && tc.args?.ToolName === 'egdesk'
      const gateNote = layerGateNote(context, {
        tool: lazyDesk ? 'mcp_egdesk_egdesk' : tc.name,
        command: tc.name === 'run_command' && typeof tc.args?.CommandLine === 'string' ? tc.args.CommandLine : '',
        files: ['read_file', 'edit_file', 'write_file'].includes(tc.name) && typeof tc.args?.Path === 'string' ? [locateFile(tc.args.Path, source.cwd).path] : [],
        mcpTool: lazyDesk ? 'mcp_egdesk_egdesk' : (/^mcp_|^egdesk/i.test(tc.name) ? tc.name : ''),
        mcpArgs: lazyDesk ? (tc.args?.Arguments ?? {}) : tc.args,
      })
      if (context.returned) return JSON.stringify({ decision: 'deny', reason: context.returned })
      if (gateNote && delivery.recording) store.deliver({ sessionId: delivery.sessionId, agentKey: agyQueue(workspace.root), items: [{ key: 'choice:review:' + gateNote, rev: 1 }] })
    }
    if ((event === 'SessionStart' || event === 'Stop') && mainActor(context) && !actionState(context)) {
      wakeEditor(context)
      await shareTeam(context, true)
    }
    const first = event === 'PreInvocation' && input.invocationNum === 0 && typeof payload.prompt === 'string'
    // 새 말 없이 이어진 호출이면 같은 요청이다. 앞에서 이미 답한 말로 다시 고르지 않는다.
    const continued = first && antigravityContinues(env, delivery.sessionId, input.initialNumSteps, input.lastUserInput)
    context.sameRequest = input.invocationNum > 0 || continued
    const ask = first && !continued && !isNoise(payload.prompt)
    const secret = first && !continued && holdsSecret(payload.prompt)
    const topic = first && !continued && !ask && !scheduledOrQuoted(input) && assignedTopic(payload.prompt)
    const notice = continued || (first && !ask && !topic && !isT3Schedule(payload.prompt) && isAppNotice(payload.prompt))
    // 도구 시점에는 주입하지 않고 다음 모델 호출에서만 전달을 확정한다.
    const reserved = event === 'PreInvocation' && !ask ? delivery.reserveChanges() : 0
    if (event === 'Stop') {
      settleShell(context)
      if (input.continuationActive !== true) endCue(context)
      const review = await stopNotes(context)
      if (review) {
        const tests = env.EGDESK_DEV_WIKI_STOP_CHECK === 'on' ? beforeStop(context) : ''
        return JSON.stringify({ decision: 'continue', reason: [review, tests].filter(Boolean).join('\n') })
      }
      if (env.EGDESK_DEV_WIKI_STOP_CHECK !== 'on' || input.continuationActive === true) return ''
    }
    let repeated
    if (event === 'PreInvocation' && context.sameRequest && typeof payload.prompt === 'string'
        && !isNoise(payload.prompt) && directRequest(context, payload.prompt)) {
      const mix = workingMix(context, payload.prompt)
      // Repeated input can add a restriction only. In particular it must
      // not resolve "tomorrow" a second time after midnight.
      repeated = mix ? mix.parts?.action : resolveActionDirective(payload.prompt) && payload.prompt
    }
    const active = event === 'PreInvocation' && !ask ? actionState(context,
      repeated ? { prompt: repeated, restrictOnly: true } : {}) : null
    if (repeated && active) rememberCue(context, true, true)
    const queued = event === 'PreInvocation' && !ask && delivery.recording ? store.deliveries(delivery.sessionId, agyQueue(workspace.root)).map(row => row.key) : []
    const timing = event === 'PreInvocation' && !ask && deadlineOnce(context, deadlineSnapshot(context), queued.map(key =>
      key.startsWith('action:') ? key.slice(7) : key.startsWith('post:') ? 'edit' : key.startsWith(DELEGATION_NOTE) ? 'delegate' : ''))
    store.repoRoot = workspace.root
    const compacted = event === 'PreInvocation' && compactedSince(context)
    const filling = event === 'PreInvocation' && !compacted && unstarted(context)
    const quiet = event === 'PreInvocation' && !ask && !secret && !topic && !compacted && !filling && !active && !timing && !reserved && !queued.length
      && (!delivery.recording || !store.expiryNoticeCandidates(delivery.sessionId, delivery.agentKey).length)
    if (quiet && !notice) return ''
    if (!active?.paused && !quiet) indexRepo(store, workspace.root)
    if ((event === 'SessionStart' || ask) && !active?.paused) await shareTeam(context)
    if (event === 'Stop') {
      const reason = beforeStop(context)
      return reason ? JSON.stringify({ decision: 'continue', reason }) : ''
    }
    if (event === 'PreToolUse' || event === 'PostToolUse') {
      if (await queueAntigravityTool(context, event, input.toolCall)) delivery.count(context)
      return ''
    }
    let restored = ''
    if (compacted || filling) {
      const shared = ask || secret || topic || store.deliveries(delivery.sessionId, agyQueue(workspace.root)).length
      const start = { ...context, payload: { ...payload, ...(compacted && { source: 'compact' }) }, sameTurn: true, filling, room: shared && { start: SHARED_START, worker: SHARED_START + 2000 } }
      if (filling) delivery.once(FILLED, { rev: started })
      restored = await (compacted ? sessionStart(start) : antigravityStart(start, input.rootConversationId))
      context.room = { prompt: roomAfter(restored) }
    }
    const space = !active && context.sameRequest && queued.includes(AGY_SPACE) ? await spaceNow(context, { asked: true }) : ''
    const common = event === 'SessionStart' ? await antigravityStart(context, input.rootConversationId)
      : [restored, teamNote, ask ? await promptSubmit(context) : secret ? await secretTurn(context) : topic && !active?.paused ? await assignedContext({ ...context, topic })
        : !restored && (notice ? await noticeTurn(context) : actionNote(context, active)), !restored && timing,
        antigravityNotices(context, reserved + (active ? 300 : 0) + (space?.length ?? 0) + Math.max(0, restored.length - NOTICE_ROOM)), space].filter(Boolean).join('\n\n')
    const text = delivery.finish(common)
    delivery.count(context)
    try { delivery.agyTrace?.record(store, text) }
    catch { /* 보조 기록이 실패해도 이미 준비한 본문을 유지한다. */ }
    try { recordRoutingReceipt(context, text) } catch { /* 다음 질문에 필요한 자료만 기록한다. */ }
    return text ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) : ''
  } catch (error) {
    const text = troubleAtStart(event, raw, env, error)
    return text ? JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }) : ''
  } finally { store?.close() }
}
