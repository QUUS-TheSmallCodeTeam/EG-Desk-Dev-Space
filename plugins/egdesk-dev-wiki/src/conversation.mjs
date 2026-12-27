// 이번 말의 앞뒤: 직전 답과 앞서 한 말. 엔진이 훅에 알려 준 대화 기록 파일의 끝부분만 읽고, 읽은 글은 어디에도 저장하지 않는다.
// 비밀값이 든 글은 통째로 빼고 홈 경로와 이메일 같은 개인 흔적은 가린다. 읽지 못하면 앞뒤 없이 일한다.
import fs from 'node:fs'
import path from 'node:path'
import { clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { isNoise, isT3Completion } from './selector.mjs'
import { citationFeedback, splitSpeechPieces } from './speech-pieces.mjs'

const TAIL_BYTES = 1024 * 1024
export const TALK_LIMITS = Object.freeze({ message: 8000, answer: 2000, earlier: 6, earlierText: 600, reply: 600, replies: 12, pieces: 40 })

// 행동 안내로 읽을 수 있는 댓글도 정정의 근거나 모델 입력에는 쓰지 않는다.
// 일반 대화 주소는 남기고, 인용 링크와 잘려서 본문 형식만 남은 경우까지 거른다.
export function hasAssistantCitation(value) {
  if (typeof value !== 'string') return false
  const text = value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
  if (/\[\s*(?:인용(?:문)?|quote|citation|\d+)\s*\]\(\s*<?t3-thread:\/\//i.test(text)) return true
  if (/"citation"\s*:\s*\{|Each optional citation\.comment is a user-authored request/i.test(text)) return true
  if (/"text"\s*:/.test(text) && /"comment"\s*:/.test(text) && /"(?:environmentId|threadId|messageId|start|end)"\s*:/.test(text)) return true
  return citationFeedback(text.replace(/\bt3-thread:\/\/(?=[a-z0-9])/gi, ' ')) !== undefined
}

// 출처가 MODEL인 답변도 대화의 일부다. 자동 발화임을 명시한 표지만 본다.
export function isAutomatedOrigin(part) {
  if (!part || typeof part !== 'object') return false
  return Boolean(part.automation || part.automated || part.isAutomation || part.is_automation || part.isAutomated || part.is_automated
    || part.automationId || part.automation_id || part.scheduleId || part.schedule_id
    || part.scheduled || part.isScheduled || part.is_scheduled || part.scheduledTaskId || part.scheduled_task_id
    || part.isMeta || part.is_meta || part.isSidechain || part.isSideChain || part.is_sidechain || part.is_side_chain
    || (typeof part.source === 'string' && /^(?:scheduled?(?:[_-]?task)?|user[_-]scheduled|automation|automated|timer|quoted?|reminder|cron)$/i.test(part.source.trim())))
}

// 'quote:' 같은 코드의 필드명과 실제 발화 머리말을 구분한다.
const NOTICE_LABEL = /^[ \t]*(?:자동[ \t]*(?:턴|알림|예약|이벤트)[ \t]*$|(?:자동[ \t]*(?:턴|알림|예약|이벤트)|예약|알림|위임|중계|전달|(?:다른[ \t]*)?작업자|인용|quote|automation|scheduled task)[ \t]*:)/im
const visibleNotice = text => text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/gu, '')

// 머리말 앞에 다른 발화가 붙거나 줄바꿈이 섞일 수 있다. 본문에서 주제를 언급한 것과 구분한다.
export function hasIndirectNotice(value) {
  if (typeof value !== 'string') return false
  const text = visibleNotice(value)
  if (NOTICE_LABEL.test(text) && NOTICE_LABEL.test(splitSpeechPieces(text).ownText)) return true
  return text.split(/[\r\n\u2028\u2029]/).some(raw => {
    const line = raw.trim()
    if (!line || line.startsWith('>')) return false
    if (isT3Completion(line)) return true
    if (/(?<!\x60)<\/?(?:task-notification|subagent_notification|system-reminder|turn_aborted)\b/i.test(line)) return true
    if (/^(?:Message Type\s*:\s*(?:MESSAGE|FINAL_ANSWER)\b|# AGENTS\.md\b|Context handoff \(full_thread_summary\):|Provider context handoff\. Thread:|Delegated task finished\. Read the result with task_status\b)/i.test(line)) return true
    if (/^\[\s*T3\s+Code\s*:\s*(?:(?:the|an)\s+)?(?:scheduled|agent|automation|automated|automatic|forwarded)\b/i.test(line)) {
      return line.endsWith(']') || /not the user(?: typing in this chat)?\.\]\s/i.test(line)
    }
    if (/^\[\s*(?:Historical user;|(?:automation|subagent)\b)/i.test(line)) return true
    if (/^\[\s*(?:자동\s*(?:이벤트|알림|예약|턴)|예약|알림|위임|중계|전달|(?:다른[ \t]*)?작업자|인용)\s*[\]:]/.test(line)) return true
    const timer = line.match(/^\[[^\]]{1,96}\]/)?.[0]
    return timer && isNoise(timer)
  })
}

const noticePart = part => isAutomatedOrigin(part)
  || ['assistant_citations', 'assistantCitations', 'task-notification', 'subagent_notification', 'system-reminder', 'turn_aborted'].includes(part?.type)
  || (part != null && (Object.hasOwn(part, 'assistant_citations') || Object.hasOwn(part, 'assistantCitations')))
const forwarded = part => noticePart(part) || part?.senderThreadId || part?.sender_thread_id
const indirect = part => forwarded(part)
  || part?.isDelegated || part?.is_delegated || part?.delegated || part?.isSubagent || part?.isSubAgent || part?.is_subagent || part?.is_sub_agent

// 전달 봉투와 내용 조각만 본다. 도구 인자의 임의 객체나 본문 문자열을
// 발신자로 해석하지 않는다. 비정상적으로 깊거나 큰 봉투는 직접 발화가 아니다.
function hasPart(row, check) {
  let left = 256
  function visit(part, depth) {
    if (!part || typeof part !== 'object') return false
    if (depth > 8 || --left < 0 || check(part)) return true
    if (visit(part.message, depth + 1) || visit(part.payload, depth + 1)) return true
    if (!Array.isArray(part.content)) return visit(part.content, depth + 1)
    return part.content.length > left || part.content.some(piece => visit(piece, depth + 1))
  }
  return visit(row, 0)
}
const otherAgent = part => part.parent_agent_id || part.parentAgentId || part.subagent_type || part.subagentType ||
  part.sub_agent_type || part.subAgentType ||
  [part.agent_type, part.agentType, part.agent_id, part.agentId].some(id => id && id !== 'main')
const indirectMessage = row => hasPart(row, part => indirect(part) || otherAgent(part))
// 배정된 작업자 자체는 위키를 읽을 수 있어야 한다. 수신한 알림의 출처와 구분한다.
export const scheduledOrQuoted = row => hasPart(row, noticePart)
export const relayedMessage = row => hasPart(row, forwarded)
const unknownSource = source => source != null && (typeof source !== 'string'
  || !/^(?:user|human|user[_-](?:input|explicit)|direct[_-]user)$/i.test(source.trim()))

// 겉봉투의 사용자 표지만으로 안쪽의 다른 발신자를 덮어쓰지 않는다.
// 작업 배정 자료 읽기는 허용하되 이런 문장으로 직접 지시를 바꾸지 않는다.
export const indirectAuthor = (row, sessionId) => hasPart(row, part => indirect(part) || unknownSource(part.source)
  || (part.role != null && !/^(user|human)$/i.test(part.role))
  || otherAgent(part)
  || [part.rootConversationId, part.root_conversation_id].some(id => id && id !== sessionId))

function readTail(file) {
  const empty = { text: '', cut: false }
  if (typeof file !== 'string' || !path.isAbsolute(file)) return empty
  let handle
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0))
    const info = fs.fstatSync(handle)
    if (!info.isFile()) return empty
    const start = Math.max(0, info.size - TAIL_BYTES)
    const buffer = Buffer.alloc(info.size - start)
    const text = buffer.subarray(0, fs.readSync(handle, buffer, 0, buffer.length, start)).toString('utf8')
    const newline = text.indexOf('\n')
    return { cut: start > 0, text: start ? (newline === -1 ? '' : text.slice(newline + 1)) : text }
  } catch { return empty } finally { if (handle !== undefined) fs.closeSync(handle) }
}

function indirectRow(row, text) {
  // Citations may carry a direct user's own comment. A scheduled or relayed
  // request, however, also disqualifies the answers generated on its behalf.
  const relay = hasIndirectNotice(text) || hasPart(row, part => otherAgent(part) || isAutomatedOrigin(part) || part.senderThreadId || part.sender_thread_id ||
    part.isDelegated || part.is_delegated || part.delegated || part.isSubagent || part.isSubAgent ||
    part.is_subagent || part.is_sub_agent || ['task-notification','subagent_notification','system-reminder'].includes(part.type))
  return { role:'unknown', relay }
}

/** 기록 한 줄에서 화면에 보인 글만 꺼낸다. 생각, 도구 호출과 결과, 하위 작업자의 글은 뺀다. */
function shown(line) {
  let row
  try { row = JSON.parse(line) } catch { return null }
  if (row?.type === 'USER_INPUT' || row?.type === 'PLANNER_RESPONSE') {
    // Antigravity는 사용자 본문 뒤에 작업 환경과 설정을 덧붙인다. 도구 호출도 답과 같은 종류로 적는다.
    if (row.status !== 'DONE' || typeof row.content !== 'string' || row.tool_calls?.length) return null
    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
      const text = row.content.match(/^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1].trim()
      if (indirectMessage(row)) return indirectRow(row, text)
      return text ? { role: 'user', text } : null
    }
    if (indirectMessage(row)) return indirectRow(row)
    return row.type === 'PLANNER_RESPONSE' && row.source === 'MODEL' && row.content.trim()
      ? { role: 'assistant', text: row.content.trim() } : null
  }
  const message = row?.type === 'response_item' && row.payload?.type === 'message' ? row.payload : ['user', 'assistant'].includes(row?.type) ? row.message : null
  if (!['user', 'assistant'].includes(message?.role)) return null
  if (row.type !== 'response_item' && row.type !== message.role) return { role: 'unknown', relay: true }
  if (message.role === 'user' && (unknownSource(row.source) || unknownSource(message.source))) return { role: 'unknown', relay: true }
  const text = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string').map(part => part.text).join('\n') : ''
  if (indirectMessage(row)) return indirectRow(row, message.role === 'user' ? text : undefined)
  return text.trim() ? { role: message.role, text: text.trim() } : null
}

const letters = text => (text.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join('')
const tail = (text, max) => (text.length > max ? text.slice(-max).toWellFormed().replace(/^\uFFFD/, '') : text)
/** 아주 긴 말은 붙여 넣은 글이 대부분이고 부탁은 앞이나 끝에 있다. */
const ends = (text, max) => (text.length > max ? `${clip(text, max / 2 - 10)}\n...\n${tail(text, max / 2 - 10)}` : text)
// '>' 아래에 직접 단 답장은 살리되 알림 원문은 인용 칸이나 발화 조각으로도 넘기지 않는다.
function conversationText(text, user) {
  if (hasAssistantCitation(text) || hasIndirectNotice(text)) return ''
  if (user && /^\s*\p{Quotation_Mark}[^\p{Quotation_Mark}]+\p{Quotation_Mark}[.!?。]*\s*$/u.test(text)) return ''
  // 머리말과 인용 표시만 정규화해 직접 쓴 답장의 글자는 그대로 둔다.
  if (!/[>＞]/.test(text)) return text
  const marked = text.replace(/^[^\r\n\u2028\u2029>＞]*[>＞]/gm, prefix => visibleNotice(prefix).trim() === '>' ? '>' : prefix)
  if (!/^>/m.test(marked)) return text
  const { ownText, quoteText } = splitSpeechPieces(marked)
  if (user && !ownText) return ''
  if (hasIndirectNotice(visibleNotice(quoteText).replace(/^[ \t>]+/gm, ''))) return user ? ownText : ''
  return text
}

export const forModel = (text, max) => ends(scrubPersonal(conversationText(text, false)), max)

/** 사람이 답의 한 대목을 인용했으면 그 대목이 든 답을, 아니면 화면의 마지막 답을 고른다. */
function answerTo(answers, quote) {
  const wanted = letters(quote).slice(0, 40)
  return (wanted.length >= 8 && answers.slice(-20).findLast(text => letters(text).includes(wanted))) || answers.at(-1) || ''
}

export function readConversation(request) {
  const { prompt, transcriptPath } = request
  // 조각으로 가르거나 앞뒤를 자르면 인용 표지가 사라질 수 있어 원문에서 먼저 판별한다.
  const current = indirectAuthor(request) || indirectAuthor(request.origin) ? '' : conversationText(String(prompt ?? ''), true)
  if (!current) {
    return { speech: splitSpeechPieces(''), latestMessage: '', replyingTo: '', previousAnswer: '', earlierMessages: [] }
  }
  const speech = splitSpeechPieces(current)
  const history = readTail(transcriptPath)
  const rows = history.text.split('\n').map(shown).filter(Boolean)
  // 엔진에 따라 이번 말이 이미 적혀 있다.
  while (rows.at(-1)?.role === 'user' && rows.at(-1).text === String(prompt).trim()) rows.pop()
  const answers = [], earlier = []
  // If the request is outside our bounded tail, its answer has no known
  // owner. A subsequent ordinary user message starts a fresh exchange.
  let skipReplies = !!history.cut
  for (const row of rows) {
    const text = row.role === 'unknown' ? '' : conversationText(row.text, row.role === 'user')
    // 알림을 인용한 뒤 직접 쓴 의견만 남아도 그 앞의 확인 질문과 동의를 잇지 않는다.
    if (!text || (row.role === 'user' && (isNoise(text) || /^(?:<|# AGENTS\.md)/.test(text)))) {
      // A private or overlong direct input can be filtered without being
      // an automated sender. Only a delivery boundary suppresses its replies.
      if (row.relay || (row.role === 'user' && hasIndirectNotice(row.text))) skipReplies = true
      else if (row.role === 'user' && text && !/^(?:<|# AGENTS\.md)/.test(text)) skipReplies = false
      answers.length = 0
      continue
    }
    if (text !== row.text) answers.length = 0
    if (row.role === 'assistant') {
      if (!skipReplies) answers.push(text)
    } else {
      skipReplies = false
      earlier.push(text)
    }
  }
  const answer = answerTo(answers, speech.quoteText)
  return {
    speech,
    latestMessage: forModel(speech.pieces.filter(piece => piece.kind !== 'quote').map(piece => piece.text.trim()).join('\n') || current, TALK_LIMITS.message),
    replyingTo: forModel(speech.quoteText, TALK_LIMITS.answer),
    previousAnswer: containsSecret(answer) ? '' : tail(scrubPersonal(answer), TALK_LIMITS.answer),
    earlierMessages: earlier.slice(-TALK_LIMITS.earlier).map(text => clip(scrubPersonal(text), TALK_LIMITS.earlierText)),
  }
}

// 오프라인 재생 전용. 규칙은 검토한 시험 문항에서만 받는다. 문장 안의 주장과
// 반례를 찾는 보조 판정이다. 인용, 부정의 범위, 생략과 새로운 표현은 사람이
// 재검토해야 한다. 문항이나 판정 결과를 훅, 결정 모델, 저장소에 보내지 않는다.
function assessInterpretation({ required, contradictions }, answer) {
  const sentences = answer.normalize('NFKC').toLowerCase().split('\n')
    .filter(line => !line.trimStart().startsWith('>'))
    .flatMap(line => line.match(/[^.!?。]+[.!?。]?/gu) ?? [])
    .filter(sentence => !sentence.endsWith('?'))
    .map(sentence => sentence.replace(/[\s*_`.!。]/gu, ''))
  const matches = pattern => {
    const check = new RegExp(pattern, 'u')
    return sentences.some(sentence => check.test(sentence))
  }
  const keys = Object.keys(required)
  const missing = keys.filter(key => !matches(required[key]))
  const errors = Object.keys(contradictions).filter(key => matches(contradictions[key]))
  const verdict = errors.length ? 'incorrect' : missing.length || !keys.length ? 'insufficient' : 'accurate'
  return { method: 'sentence-patterns', needsReview: true, verdict, missing, errors }
}

/**
 * 같은 턴의 훅 출력과 수신 쪽에 따로 남은 자동 주입 본문만 대조한다.
 * 제목 재사용은 질문에 없던 제목을 답에서 찾은 것까지다. 수신이나 이해를
 * 추론하지 않는다. null은 비교 자료가 없다는 뜻이다. 실측 기록은 만들지 않는다.
 */
export function evaluateReplayTurn(rubric, { preparedContext, received, answer } = {}) {
  const text = value => typeof value === 'string' ? value.normalize('NFC').trim() : ''
  const context = text(preparedContext)
  const prepared = typeof preparedContext === 'string' ? !!context : null
  const receipt = context && received?.via === 'hook' && typeof received.context === 'string'
    ? context === text(received.context) : null
  const reply = text(answer)
  const titles = [...context.matchAll(/^## (?:적용 기준|참고 자료): (.{6,180}) \[[a-z0-9/-]+, \d+판\]$/gmu)]
    .map(match => match[1])
  const question = text(rubric.query)
  const citation = reply && titles.length ? titles.some(title => !question.includes(title) && reply.includes(title)) : null
  // 제목에 든 낱말이 답의 주장을 대신할 수 없다.
  let body = reply
  for (const title of titles) body = body.replaceAll(title, ' ')
  return { source: 'replay', prepared, receipt, citation, interpretation: reply ? assessInterpretation(rubric, body) : null }
}
