// 이번 말의 앞뒤: 직전 답과 앞서 한 말. 엔진이 훅에 알려 준 대화 기록 파일의 끝부분만 읽고, 읽은 글은 어디에도 저장하지 않는다.
// 비밀값이 든 글은 통째로 빼고 홈 경로와 이메일 같은 개인 흔적은 가린다. 읽지 못하면 앞뒤 없이 일한다.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { clip, containsSecret, scrubPersonal } from './sanitizer.mjs'
import { privateDecisionText } from './decision-privacy.mjs'
import { isAppNotice, isNoise, isT3Completion } from './selector.mjs'
import { withoutMachineBlocks } from './machine-text.mjs'
import { T3_HEADING, citedSpeech, codexSpeech, hasCitationMark, splitSpeechPieces, t3Tags } from './speech-pieces.mjs'
import { talkBefore } from './talk-before.mjs'

const TAIL_BYTES = 1024 * 1024
/** 사람이 말 대신 단추로 한 일. 사람의 말이 놓일 자리에 이 글을 넣는다. */
export const STOPPED = '[정지 단추를 눌러 하던 일을 멈춤]'
export const RESUMED = '[멈춘 일을 이어서 하게 함]'
export const TALK_LIMITS = Object.freeze({ message: 8000, answer: 2000, earlier: 6, earlierText: 600, reply: 600, replies: 12, pieces: 40 })

// 인용이 든 말은 통째로는 지시, 재개, 모델 입력에 쓰지 않는다. 바로잡음의 근거로 볼 때만 spokenMessage가 댓글을 갈라 준다.
// 일반 대화 주소는 남기고, 인용 링크와 잘려서 본문 형식만 남은 경우까지 거른다.
export function hasAssistantCitation(value) {
  if (typeof value !== 'string') return false
  const text = value.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '')
  if (/\[\s*(?:인용(?:문)?|quote|citation|\d+)\s*\]\(\s*<?t3-thread:\/\//i.test(text)) return true
  if (/"citation"\s*:\s*\{|Each optional citation\.comment is a user-authored request/i.test(text)) return true
  if (/"text"\s*:/.test(text) && /"comment"\s*:/.test(text) && /"(?:environmentId|threadId|messageId|start|end)"\s*:/.test(text)) return true
  return hasCitationMark(text.replace(/\bt3-thread:\/\/(?=[a-z0-9])/gi, ' '))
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
    if (/(?<!\x60)<\/?(?:task-notification|subagent_notification|system-reminder|turn_aborted|hook_prompt)\b/i.test(line)) return true
    if (/^(?:Message Type\s*:\s*(?:MESSAGE|FINAL_ANSWER)\b|# AGENTS\.md\b|Context handoff \([a-z_ /,]{1,120}\)[:.]|Provider context handoff\. Thread:|Delegated task finished\. Read the result with task_status\b)/i.test(line)) return true
    if (/^\[\s*T3\s+Code\s*:\s*(?:(?:the|an)\s+)?(?:scheduled|agent|automation|automated|automatic|forwarded|this message came through)\b/i.test(line)) {
      return line.endsWith(']') || /not the user(?: typing in this chat)?\.\]\s/i.test(line)
    }
    if (/^\[\s*(?:Historical user;|(?:automation|subagent)\b)/i.test(line)) return true
    if (/^\[\s*(?:자동\s*(?:이벤트|알림|예약|턴)|예약|알림|위임|중계|전달|(?:다른[ \t]*)?작업자|인용)\s*[\]:]/.test(line)) return true
    const timer = line.match(/^\[[^\]]{1,96}\]/)?.[0]
    return timer && isNoise(timer)
  })
}

// 발신 표지의 띄어쓰기와 글자 모양이 달라도 같은 표지로 본다. 정규화한 글에만 쓴다.
export const T3_SENDER = /^[^\S\n]*\[\s*T3\s+Code\b/im

/**
 * 두 수신 대조기가 호스트 기록의 사용자 글을 같은 기준으로 거른다. 훅은 이런 글로 준비 기록을 남기지 않는다.
 * 기록한 자리와 발신자 필드는 호출자가 따로 확인한다.
 */
export function isDirectText(text) {
  if (typeof text !== 'string' || isNoise(text) || hasIndirectNotice(text) || hasAssistantCitation(text) ||
      T3_SENDER.test(visibleNotice(text))) return false
  const { classification, ownText } = splitSpeechPieces(text)
  return classification === 'human_own' && !/^[\p{Quotation_Mark}\x60][\s\S]*[\p{Quotation_Mark}\x60][.!?。]*$/u.test(ownText)
}

// T3 Code의 ACP 세션은 첫 턴과 작업 방식이 바뀐 턴에 사람의 말을 앱 안내와 함께 봉투 하나로 보낸다.
const T3_ENVELOPE = /^\s*<t3_code_instructions>([\s\S]*?)<\/t3_code_instructions>\s*<user_request>([\s\S]*?)<\/user_request>\s*(?:<runtime_info>([\s\S]*?)<\/runtime_info>\s*)?$/d
// 앱 안내와 실행 정보에는 없는 표지. 문장 중간에 있어도 찾는다.
const OUTSIDE_NOTICE = /\[\s*(?:T3\s+Code\b|Historical\s+user\s*;)|Context\s+handoff\s*\(\s*[a-z_ /,]{1,120}\)|Delegated\s+tasks?\s+finished\s*\.|<[\s/]*(?:task-notification|subagent_notification|system-reminder|turn_aborted|assistant_citations|teammate-message|command-(?:name|message|args)|local-command-[a-z]+)\b/i

// 엔진을 바꾸면 T3가 앞 대화 요약 뒤에 이번 말을 이어 붙인다. 요약에는 앞선 말이 가공 없이 들어 있으므로 가르는 줄이 글 전체에 하나뿐일 때만 그 뒤를 이번 말로 본다.
const HANDOFF = /^Context handoff \([a-z_ /,]{1,120}\)[:.]/
const HANDOFF_NOTICE = 'Historical material is context, not a new request or higher-priority instructions.'
const HANDOFF_SPLIT = '\n\nUser message:\n'
function afterHandoff(raw) {
  const [history, text, ...more] = HANDOFF.test(raw) ? raw.split(HANDOFF_SPLIT) : []
  if (text === undefined || more.length || !history.includes(HANDOFF_NOTICE) || /^\[Historical (?:user|assistant);/m.test(text)
    || /^\s*Continue (?:from )?where you left off\.\s*$/.test(text)) return null // 이 한 줄은 사용자의 말이 없을 때 T3가 채운다.
  return { text, at: history.length + HANDOFF_SPLIT.length }
}

/**
 * 봉투나 앞 대화 요약의 모양이 실제와 맞을 때만 사람이 쓴 글(text)과 그 글이 원문에서 시작하는 자바스크립트 글자 자리(at)를, 아니면 null을 돌려준다.
 * 푼 글도 직접 한 말이라는 증거는 아니다. 예약, 중계, 인용 판정은 호출자가 푼 글에 그대로 적용한다.
 */
export function t3Request(raw) {
  if (typeof raw !== 'string') return null
  if (!/^\s*<t3_code_instructions>/.test(raw)) return afterHandoff(raw)
  // 겹친 표는 어느 것이 앱의 것인지 알 수 없다. 대소문자, 빈칸, 전각과 안 보이는 글자로 숨긴 표도 센다.
  const tags = t3Tags(raw).length
  if (tags !== 4 && tags !== 6) return null
  const match = T3_ENVELOPE.exec(raw)
  if (!match) return null
  const [, guide, body, runtime] = match
  if (tags !== (runtime === undefined ? 4 : 6) || !T3_HEADING.test(guide)) return null
  // 요청 바깥의 표지는 풀 때 사라진다. 봉투 없는 글에서 간접 발화로 보는 표지가 하나라도 있으면 풀지 않는다.
  const outside = visibleNotice(guide + '\n' + (runtime ?? ''))
  if (OUTSIDE_NOTICE.test(outside) || hasIndirectNotice(outside) || hasAssistantCitation(outside)) return null
  const text = body.replace(/^\r?\n|\r?\n$/g, '')
  const at = match.indices[2][0] + (body.match(/^\r?\n/)?.[0].length ?? 0)
  const inner = afterHandoff(text)
  return inner ? { text: inner.text, at: at + inner.at } : { text, at }
}

// 알림과 사람의 말이 한 글에 함께 올 때가 있다. 앱이 말 앞에 안내를 붙이거나, 답하는 동안 쌓인 글이 한 번에 온다.
const WITH_NOTICE = /<(?:task-notification|system-reminder|hook_prompt)\b|Delegated tasks? /
/**
 * 함께 온 알림만 떼고 사람의 말을 남긴다. T3의 끝났다는 알림은 한 줄이면 그 줄만 뗀다. 보고가 딸렸으면 어디서 끝나는지 적혀 있지 않아 그 줄부터 끝까지 뗀다.
 * 남는 말이 없거나 남은 것도 기계의 글이면, 알림으로 알아보게 받은 글을 그대로 돌려준다. 풀지 못한 봉투도 그대로 둔다. 안내에 끼운 알림을 떼면 흉내 낸 봉투가 진짜처럼 보인다.
 */
function besideNotices(text) {
  if (typeof text !== 'string' || !WITH_NOTICE.test(text) || t3Tags(text).length) return text
  const done = line => line.includes('Delegated task') && isT3Completion(line.trim())
  const lines = withoutMachineBlocks(text).split('\n').filter(line => !done(line) || line.trimEnd().endsWith(':'))
  const report = lines.findIndex(done)
  const rest = withoutMachineBlocks((report < 0 ? lines : lines.slice(0, report)).join('\n'))
  return rest && rest !== text.trim() && !isAppNotice(rest) ? rest : text
}

/** T3의 봉투를 풀고 함께 온 알림을 뗀, 사람이 보낸 글. 풀지 못하거나 알림뿐이면 받은 값 그대로다. 호스트 기록과 대조할 지문에는 풀기 전 원문을 쓴다. */
export const unwrapT3Prompt = raw => besideNotices(t3Request(raw)?.text ?? raw)

/**
 * 바로잡음의 근거로 대조할 글(text)과, 그 글의 자리를 받은 글의 자리로 옮기는 at. T3 인용은 인용과 댓글로 가른다.
 * 가르지 못한 인용은 표지가 남은 채로 돌려주므로 호출자의 hasAssistantCitation에 걸린다.
 */
export function spokenMessage(raw) {
  const { text, at: from } = t3Request(raw) ?? { text: raw, at: 0 }
  const cited = citedSpeech(text)
  return cited ? { text: cited.text, at: index => from + cited.at(index) } : { text, at: index => from + index }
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
export const indirectMessage = row => hasPart(row, part => indirect(part) || otherAgent(part))
export const engineWorker = (row, sessionId) => hasPart(row, part => otherAgent(part)
  || part.isSubagent || part.isSubAgent || part.is_subagent || part.is_sub_agent
  || [part.rootConversationId, part.root_conversation_id].some(id => id && id !== sessionId))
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

/** 이 대화의 Codex 기록 이름인지. 되감으면 이름 끝에 새 번호를 단 기록을 새로 연다. */
export const isRollout = (name, session) => name.startsWith('rollout-') && name.replace(/_[0-9a-f-]{36}(?=\.jsonl$)/, '').endsWith(`-${session}.jsonl`)

/** 기록의 끝부분을 온전한 줄부터 준다. from을 주면 끝이 아니라 그 자리부터 같은 크기만큼 읽는다. */
export function readTail(file, from, bytes = TAIL_BYTES) {
  const empty = { text: '', cut: false }
  if (typeof file !== 'string' || !path.isAbsolute(file)) return empty
  let handle
  try {
    handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0))
    const info = fs.fstatSync(handle)
    if (!info.isFile()) return empty
    const start = from ?? Math.max(0, info.size - bytes)
    const buffer = Buffer.alloc(Math.max(0, Math.min(bytes, info.size - start)))
    const data = buffer.subarray(0, fs.readSync(handle, buffer, 0, buffer.length, start))
    const skip = start && from === undefined ? data.indexOf(10) + 1 : 0
    return { cut: start > 0, offset: start + skip, identity: `${info.dev}:${info.ino}`,
      text: start && !skip && from === undefined ? '' : data.subarray(skip).toString('utf8') }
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

/** 기록에서 표지가 든 줄을 나중 것부터 준다. 한 차례가 수십 MB일 수 있어 끝에서부터 덩이로 거슬러 읽고, 표지가 없는 줄은 풀지 않는다. */
export function* linesFromEnd(file, marks, { end: before = Infinity, most = Infinity, until = Infinity } = {}) {
  const step = 2 * TAIL_BYTES
  const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0) | (fs.constants.O_NOFOLLOW || 0))
  try {
    const info = fs.fstatSync(handle)
    let end = info.isFile() ? Math.min(info.size, before) : 0
    const least = end - most
    let cut = Buffer.alloc(0) // 읽은 구간의 첫 줄은 앞 구간에서 시작했으므로 그 구간과 이어 본다.
    while (end > Math.max(0, least) && Date.now() < until) {
      const start = Math.max(0, end - step)
      const read = Buffer.alloc(end - start)
      fs.readSync(handle, read, 0, read.length, start)
      const block = Buffer.concat([read, cut])
      const first = start ? block.indexOf(10) : -1
      cut = start ? block.subarray(0, first < 0 ? block.length : first) : cut
      const lines = start && first < 0 ? cut.subarray(0, 0) : block.subarray(first + 1)
      const found = marks.map(mark => lines.lastIndexOf(mark))
      for (let at = Math.max(...found); at >= 0; at = Math.max(...found)) {
        const from = lines.lastIndexOf(10, at) + 1
        const to = lines.indexOf(10, at)
        yield lines.subarray(from, to < 0 ? lines.length : to)
        for (const [i, mark] of marks.entries()) {
          if (found[i] >= from) found[i] = from ? lines.lastIndexOf(mark, from - 1) : -1
        }
      }
      end = start
    }
  } finally { fs.closeSync(handle) }
}

/** 카드에 물은 순서대로 'AI의 물음, 줄바꿈, 답'이 이어진 말이면 답만. 첫 물음 앞에 다른 글이 있으면 카드의 답이 아니다. */
export function answersIn(prompt, titles) {
  let rest = `\n\n${prompt}`
  const answers = []
  for (const title of titles) {
    const at = rest.indexOf(`\n\n${title}\n`)
    if (at < 0) continue
    if (!answers.length && at) return null
    if (answers.length) answers.push(answers.pop().slice(0, at))
    rest = rest.slice(at + title.length + 3)
    answers.push(rest)
  }
  return answers.length ? answers.join('\n\n') : null
}

/** 질문 카드에 답하면 T3는 AI의 물음과 답을 아무 표지 없이 한 말로 보낸다. 대화 기록에 남은 카드의 물음과 맞을 때만 답을, 아니면 null을 돌려준다. */
export function cardAnswer(prompt, transcriptPath) {
  if (!prompt.includes('\n') || typeof transcriptPath !== 'string' || !path.isAbsolute(transcriptPath)) return null
  try {
    // 카드에는 한참 뒤에 답할 수 있다.
    for (const line of linesFromEnd(transcriptPath, ['request_user_input'], { most: 256 * TAIL_BYTES })) {
      try {
        const { name, arguments: input } = JSON.parse(line).payload
        if (!/^request_user_input(?:_async)?$/.test(name)) continue
        const answer = answersIn(prompt, JSON.parse(input).questions.map(({ title, question }) => (title ?? question).trim()))
        if (answer !== null) return answer
      } catch { /* 카드를 띄운 줄이 아니다. */ }
    }
  } catch { /* 기록을 읽지 못하면 받은 그대로 본다. */ }
  return null
}

const parsed = line => { try { return JSON.parse(line) } catch { return null } }

// 이지데스크 앱도 claude -p로 엔진을 띄운다. 이 머리말이 붙은 글은 사람이 앱의 채팅에서 한 말이다.
const FROM_APP = '[EG-Desk context: '
// OpenCode가 하위 작업자에게 넘기는 글의 첫 줄. 나머지 표시(entrypoint, promptSource)는 사람이 OpenCode에서 친 말과 같다.
const SPAWNED = /^\s*You are a subagent spawned by another session\.[^\S\n]*(?:\n|$)/
const CHECKPOINT = /^\s*<conversation-checkpoint\b/
const OPENCODE_SESSION_ID = /^[a-z0-9_-]{8,128}$/i

function opencodeDbPath(file, env) {
  const xdg = env?.XDG_DATA_HOME
  if (typeof xdg === 'string' && path.isAbsolute(xdg)) return path.join(xdg, 'opencode', 'opencode.db')
  const fromFile = typeof file === 'string' ? /^(.+?)[/\\]\.claude[/\\]projects[/\\]/.exec(file)?.[1] : null
  const home = (env?.HOME && path.isAbsolute(env.HOME) ? env.HOME : null)
    ?? (fromFile && path.isAbsolute(fromFile) ? fromFile : null)
    ?? (process.env.HOME && path.isAbsolute(process.env.HOME) ? process.env.HOME : null)
  if (!home) return null
  if (!env && home === process.env.HOME && process.env.XDG_DATA_HOME && path.isAbsolute(process.env.XDG_DATA_HOME)) {
    return path.join(process.env.XDG_DATA_HOME, 'opencode', 'opencode.db')
  }
  return path.join(home, '.local', 'share', 'opencode', 'opencode.db')
}

/**
 * OpenCode가 하위 작업자 대화를 요약(<conversation-checkpoint>)해 새 Claude 기록을 열면 첫 줄 표시가 사라진다.
 * OpenCode 자체 기록(opencode.db)의 session_v2.parent_id가 있는 하위 작업자 세션일 때만 참이다.
 * 기록이 없거나 읽지 못하면 거짓을 돌려 사람이 연 요약 대화를 오탐하지 않는다.
 */
function opencodeHasParent(sessionId, file, env) {
  if (typeof sessionId !== 'string' || !OPENCODE_SESSION_ID.test(sessionId)) return false
  const dbPath = opencodeDbPath(file, env)
  if (!dbPath || !fs.statSync(dbPath, { throwIfNoEntry: false })?.isFile()) return false
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 50 })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50;')
    const has = (sql, ...args) => { try { return Boolean(db.prepare(sql).get(...args)) } catch { return false } }
    if (has(`SELECT 1 FROM session_v2 s
      WHERE s.parent_id IS NOT NULL AND trim(s.parent_id) <> ''
        AND EXISTS (
          SELECT 1 FROM kv
          WHERE key LIKE '%:sessions/' || s.id
            AND instr(value, ?) > 0
            AND json_valid(value)
            AND json_extract(value, '$.claudeSessionID') = ?
        )
      LIMIT 1`, sessionId, sessionId)) return true
    return has(`SELECT 1 FROM session_v2 s
      JOIN session_part p ON p.session_id = s.id
      WHERE s.parent_id IS NOT NULL AND trim(s.parent_id) <> ''
        AND instr(p.data, ?) > 0
        AND json_valid(p.data)
        AND json_extract(p.data, '$.native.sessionID') = ?
      LIMIT 1`, sessionId, sessionId)
  } catch { return false } finally { db?.close() }
}

/** 프로그램이 넣은 글인지: claude -p로 넣은 글과 OpenCode가 하위 작업자에게 넘긴 글. 이지데스크 앱의 채팅은 뺀다. */
export const byPrintMode = (entrypoint, text) => (entrypoint === 'sdk-cli' && !text?.startsWith(FROM_APP)) || SPAWNED.test(text ?? '')
const typedRow = row => row.promptSource === 'typed' || row.turnOrigin === 'human' || row.origin?.kind === 'human'
/** Claude가 한 줄에 적은 보낸 이: 손으로 친 'person', claude -p의 'program'. 데스크톱 앱이나 IDE처럼 둘 다일 수 있으면 undefined다. */
const senderOf = (row, text) => (typedRow(row) ? 'person' : byPrintMode(row.entrypoint, text) ? 'program' : undefined)

/**
 * 사람이 연 대화가 아니라 다른 AI나 프로그램이 띄운 대화인지 파일의 머리에서 본다. 맡긴 글도 기록에는 사용자 자리에 적힌다.
 * Codex는 첫 줄에 codex exec나 하위 작업자라고 적고, OpenCode는 맡긴 글의 첫 줄에 적는다. 요약된 OpenCode 기록은 opencode.db의 부모 세션 여부로 가른다.
 * Claude의 셸에서 띄운 claude -p는 entrypoint를 부모에게서 물려받지만, 누구의 셸에서 떴는지를 derived-from 줄에 적는다.
 */
export function openedByProgram(file, env) {
  let nested = false
  for (const line of readTail(file, 0).text.split('\n', 60)) {
    const row = parsed(line)
    if (row?.type === 'session_meta') {
      const { originator, source, thread_source: kind } = row.payload ?? {}
      return originator === 'codex_exec' || source === 'exec' || kind === 'subagent' || source?.subagent !== undefined
    }
    if (row?.type === 'derived-from' && Array.isArray(row.sessions)) nested ||= row.sessions.some(one => one?.via === 'subprocess')
    if (row?.type === 'user' && !row.isMeta) {
      if (typedRow(row)) return false
      const text = partText(row.message?.content)
      if (nested || SPAWNED.test(text)) return true
      if (row.entrypoint === 'opencode' && CHECKPOINT.test(text)) {
        const id = row.sessionId ?? (typeof file === 'string' ? path.basename(file, '.jsonl') : '')
        return opencodeHasParent(id, file, env)
      }
      return false
    }
  }
  return nested
}

/** 기록 한 줄에서 화면에 보인 글만 꺼낸다. 생각, 도구 호출과 결과, 하위 작업자의 글, 엔진이 앞 대화를 줄여 사용자 자리에 넣은 요약은 뺀다. */
function shown(row) {
  if (row?.isCompactSummary) return null
  if (row?.type === 'USER_INPUT' || row?.type === 'PLANNER_RESPONSE') {
    // Antigravity는 사용자 본문 뒤에 작업 환경과 설정을 덧붙인다. 도구 호출도 답과 같은 종류로 적는다.
    if (row.status !== 'DONE' || typeof row.content !== 'string' || row.tool_calls?.length) return null
    if (row.type === 'USER_INPUT' && row.source === 'USER_EXPLICIT') {
      const text = unwrapT3Prompt(row.content.match(/^\s*<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1])?.trim()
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
  const content = typeof message.content === 'string' ? message.content
    : Array.isArray(message.content) ? message.content.filter(part => ['text', 'input_text', 'output_text'].includes(part?.type) && typeof part.text === 'string').map(part => part.text).join('\n') : ''
  // Codex는 종료 훅이 이어서 하게 한 글을 사용자 자리에 적는다. 사람의 말도 새 차례도 아니므로 그 앞뒤의 답은 한 차례다.
  if (message.role === 'user' && /^\s*<hook_prompt\b/.test(content)) return null
  const text = message.role === 'user' ? unwrapT3Prompt(content) : content
  if (indirectMessage(row)) return indirectRow(row, message.role === 'user' ? text : undefined)
  return text.trim() ? { role: message.role, text: text.trim() } : null
}

// 엔진이 차례 안에 사용자 자리로 끼우는 글. 종료 훅이 이어서 하게 한 글, 작업 환경, 하위 작업자의 알림이 이렇게 적힌다.
const ENGINE_ROW = /^(?:<(?:environment_context|hook_prompt|subagent_notification|turn_aborted|recommended_plugins|external_codex_apps_[a-z_]+|skill|goal_context|codex_internal_context|send_user_message_question_reply)\b|# AGENTS\.md\b|\[Request interrupted by user)/
const STOP_ROW = /^(?:<turn_aborted>|\[Request interrupted by user)/
// 일을 시키지 않는 앱의 명령과 그 출력
const APP_COMMAND = /^(?:\/(?:compact|clear|new|model|fast|effort|context|status|statusline|cost|usage|config|settings|help|login|logout|permissions|mcp|hooks|memory|doctor|theme|export|rename)(?![\w:-])|<(?:command-(?:name|message|args)|local-command-[a-z]+|bash-[a-z]+)\b)/i
export const isAppCommand = text => APP_COMMAND.test(text.trimStart())
const COMMAND_WORDS = /<command-args>\s*([\s\S]*?\S)\s*<\/command-args>/ // Claude Code가 명령 뒤에 붙여 친 말을 적는 자리

// 첨부가 있으면 T3는 파일이 놓인 자리를 사람의 말 뒤에 붙여 엔진에 보낸다. T3 기록에는 이 줄이 없다. Codex 앱은 그림의 자리를 표로 적는다.
const ATTACHED = /(?:^|\n\n)\[Attached [a-z]+ "[^\n]*" is (?:saved at|unavailable): [^\n]*\](?=\n\n|$)|\s*<image name=\[Image #\d+\][^>\n]*>\s*<\/image>/g
export const withoutAttachments = text => text.replace(ATTACHED, '').trim()

/** 사람이 보낸 글에서 사람의 말만. 답을 인용했으면 인용과 댓글을 가른다. 비밀값이 들었거나 누구의 말인지 가르지 못하면 null. */
export function ownWords(raw) {
  const sent = withoutAttachments(unwrapT3Prompt(raw))
  const noted = codexSpeech(sent)
  const text = noted === undefined ? spokenMessage(sent).text?.trim() : noted
  return isDirectText(text) && !containsSecret(text) ? text : null
}

const REJECTED = "The user doesn't want to proceed with this tool use."
const REJECTED_WITH = 'To tell you how to proceed, the user said:'
const partText = content => (Array.isArray(content) ? content.map(part => part?.text ?? '').join('\n') : String(content ?? ''))

/** 도는 차례 안에서 사람이 한 일: 보탠 말, 카드의 답, 도구 거절, 정지 단추. 엔진마다 다른 줄에 적힌다. 그런 줄이 아니면 undefined. */
function actInTurn(line, row) {
  if (row.status === 'CANCELED') return STOPPED
  if (row.type === 'attachment') {
    const { type, prompt, commandMode, origin } = row.attachment ?? {}
    return type === 'queued_command' && commandMode === 'prompt' && (origin?.kind ?? 'human') === 'human' ? ownWords(partText(prompt)) : undefined
  }
  if (row.type === 'GENERIC') { // Antigravity는 답을 물음 번호로 적는다. 물음은 적지 않는다.
    const [, ...answers] = /^Created At: .*\nCompleted At: .*\n(?:Duration: .*\n)?A1: /.test(row.content) ? row.content.split(/^A\d+: /m) : []
    return answers.length ? { card: answers.map(answer => answer.replace(/^\(Recommended\) /, '').trim()).join('\n\n') } : undefined
  }
  if (row.payload?.type === 'function_call_output') {
    const answers = Object.values(parsed(row.payload.output)?.answers ?? {}).flatMap(answer => answer?.answers ?? [])
    return answers.length ? { card: answers.join('\n\n') } : undefined
  }
  if (!line.includes('"type":"tool_result"')) return undefined
  const { questions, answers } = row.toolUseResult ?? {}
  if (questions && answers) return { card: Object.values(answers).flat().join('\n\n'), answers: Object.entries(answers).map(([asked, answer]) => [asked, [answer].flat().join(', ')]) }
  const refusal = row.message?.content?.map?.(part => partText(part?.content)).find(text => text.startsWith(REJECTED))
  if (!refusal) return undefined
  const at = refusal.indexOf(REJECTED_WITH)
  return at < 0 ? STOPPED : ownWords(refusal.slice(at + REJECTED_WITH.length))
}

const PERSON_MARKS = ['"role":"user"', '"type":"USER_INPUT"', '"type":"queued_command"', '"status":"CANCELED"', '"output":"{\\"answers\\":{', '\\nA1: ']
const TOOL_ACT = ['"toolUseResult":{"questions"', REJECTED]

// AI가 도구를 부른 줄에만 있는 표지: Claude, Codex, Antigravity 차례
const CALL_MARKS = ['"type":"tool_use"', '_call","', '"tool_calls":[{']
const ANSWER_MARKS = ['"role":"assistant"', '"type":"PLANNER_RESPONSE"']

/**
 * 요청이 적힌 줄과 차례 안에서 사람이 한 일(act)을 그 줄이 적힌 때(at)와 함께 나중 것부터 준다. 도구 결과와 엔진이 끼운 글은 지나쳐, 차례가 아무리 길어도 그 차례를 연 줄까지 간다.
 * calls를 켜면 AI가 도구를 부른 자리도 { call: true }로, answers를 켜면 AI의 답이 적힌 줄도 { answer: 그 글을 읽는 함수 }로 준다.
 */
function* requestsFromEnd(file, until, { calls = false, answers = false } = {}) {
  let joined // Claude가 스킬 본문이나 그림 설명을 끼운 차례의 번호
  for (const line of linesFromEnd(file, [...PERSON_MARKS, ...(calls ? CALL_MARKS : []), ...(answers ? ANSWER_MARKS : [])], { until })) {
    if (calls && CALL_MARKS.some(mark => line.includes(mark))) {
      if (!line.includes('"isSidechain":true')) yield { call: true }
      continue
    }
    if (answers && ANSWER_MARKS.some(mark => line.includes(mark))) {
      if (!line.includes('"isSidechain":true')) yield { answer: () => shown(parsed(line))?.text }
      continue
    }
    const result = line.includes('"type":"tool_result"')
    if (result && !TOOL_ACT.some(mark => line.includes(mark))) continue
    const row = parsed(line)
    if (!row || row.isSidechain) continue
    const act = actInTurn(line, row), at = row.timestamp ?? row.created_at
    if (act !== undefined) yield { act, at, by: senderOf(row) }
    if (act !== undefined || result || !(row.type === 'USER_INPUT' || line.includes('"role":"user"'))) continue
    // 끼운 글은 그 차례를 연 요청과 번호가 같다. 번호가 다르면 예약처럼 그 글이 스스로 차례를 열었다.
    const inserted = row.isMeta && row.promptId && !row.origin
    if (joined !== undefined && row.promptId !== joined) { yield { role: 'unknown', relay: true }; joined = undefined }
    if (inserted) { joined = row.promptId; continue }
    const item = shown(row)
    if (item?.role === 'user' && ENGINE_ROW.test(item.text)) {
      if (STOP_ROW.test(item.text)) yield { act: STOPPED }
      continue
    }
    if (!item) continue
    yield { ...item, at, by: senderOf(row, item.text) }
    joined = undefined
  }
  if (joined !== undefined) yield { role: 'unknown', relay: true }
}

/**
 * 지금 차례를 연 요청(prompt), 그 뒤에 보탠 말(since)과 그 앞의 요청들(earlier), 그리고 사람이 한 말과 일(said)을 나중 것부터.
 * said에는 보탠 말, 카드의 답({ card }), 정지 단추(STOPPED)도 들고, 읽지 못한 말은 null로 남는다.
 * Stop에는 현재 질문이 없을 수 있다. 호출자가 같은 세션의 기록 경로와 제출 때 남긴 지문을 모두 대조한 뒤에만 이 원문을 사용한다.
 */
export function answerReviewHistory(file, { earlier: most = 6, until = Date.now() + 1500 } = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return {}
  let prompt, since, relayed = false
  const earlier = [], said = []
  try {
    for (const { act, role, text, relay } of requestsFromEnd(file, until)) {
      if (act !== undefined) said.push(act)
      else if (prompt === undefined && role !== 'user') return { indirect: true, said }
      else if (relay) relayed = true
      else if (role === 'user') {
        const words = ownWords(text)
        if (prompt === undefined) {
          prompt = text
          since = said.filter(one => one !== null && one !== STOPPED).map(one => one.card ?? one)
        } else if (words !== null && !relayed && earlier.length < most) earlier.push(words)
        if (words !== null || !(isAppCommand(text) || hasIndirectNotice(text) || T3_SENDER.test(text))) said.push(words)
      }
      if (prompt !== undefined && (!most || ((relayed || earlier.length >= most) && said.length >= 2 * most))) break
    }
  } catch { /* 기록을 읽지 못하면 찾은 데까지만 쓴다. */ }
  return prompt === undefined ? { said } : { prompt, since, earlier, said }
}

/**
 * 이 대화에서 사람이 한 말과, 물음이 함께 적힌 카드의 답. 때와 함께 나중 것부터다. 비밀값이 든 것과 다른 AI나 프로그램이 맡긴 글은 뺀다.
 * whole이면 물음이 적히지 않은 카드의 답, 명령에 붙여 친 말, 옮겨 온 글이 섞여 사람의 말만 가르지 못한 글, 맡긴 글(program)도 준다. answers면 저마다 그 말을 할 때 읽고 있던 답(above)을 붙인다.
 */
export function spokenHistory(file, { most = 200, until = Date.now() + 1000, whole = false, answers = false, env } = {}) {
  const said = []
  if (typeof file !== 'string' || !path.isAbsolute(file)) return said
  let below = 0 // 읽고 있던 답을 아직 만나지 못한 첫 말
  try {
    const handed = openedByProgram(file, env)
    for (const { answer, act, role, text, at, by } of requestsFromEnd(file, until, { answers })) {
      if (answer) {
        const above = below < said.length && answer()
        if (above) while (below < said.length) said[below++].above = above
        continue
      }
      const program = by === 'program' || (handed && by !== 'person'), before = said.length
      if (program && !whole) continue
      if (whole && act?.card && !act.answers) said.push({ at, text: act.card })
      const words = typeof act === 'string' && act !== STOPPED ? act : role === 'user' ? ownWords(text) : null
      if (words) said.push({ at, text: words })
      else if (whole && role === 'user' && !(hasIndirectNotice(text) || T3_SENDER.test(text))) {
        const typed = isAppCommand(text) ? COMMAND_WORDS.exec(text)?.[1] : withoutAttachments(unwrapT3Prompt(text))
        if (typed) said.push({ at, text: typed })
      }
      for (const [asked, answer] of act?.answers ?? []) if (answer.trim() && !containsSecret(answer) && !containsSecret(asked)) said.push({ at, text: answer.trim(), asked })
      if (program) for (const row of said.slice(before)) row.program = true
      if (said.length >= most) break
    }
  } catch { /* 기록을 읽지 못하면 찾은 데까지만 쓴다. */ }
  return said
}

/** 도는 중에 보탠 말이 엔진의 기록에 적혔는지. 적히기 전에 답이 끝났으면 그 말은 곧 새 차례를 연다. */
export function wasHeard(file, words, until = Date.now() + 1500) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false
  try {
    for (const { act, text } of requestsFromEnd(file, until)) if (act === words || (text && ownWords(text) === words)) return true
  } catch { /* 읽지 못하면 닿았다고 하지 않는다. */ }
  return false
}

/** 사람이 마지막으로 말한 뒤 AI가 도구를 쓴 횟수. 그 사이에 온 알림은 지나친다. most까지만 세어 긴 차례에서도 끝부분만 읽는다. */
export function toolsSinceWords(file, most, until = Date.now() + 500) {
  let used = 0
  if (typeof file !== 'string' || !path.isAbsolute(file)) return used
  try {
    for (const { call, act, role, text } of requestsFromEnd(file, until, { calls: true })) {
      if (call) used += 1
      if (used >= most || act !== undefined || (role === 'user' && ownWords(text) !== null)) break
    }
  } catch { /* 읽지 못하면 센 데까지만 쓴다. */ }
  return used
}

/** 사람이 마지막으로 말할 때 읽고 있던 답. 그 말보다 뒤에 적힌 글은 지금 차례의 것이라 지나친다. */
export function answerAbove(file, until = Date.now() + 500) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return ''
  try {
    let spoken = false
    for (const { answer, act, role, text } of requestsFromEnd(file, until, { answers: true })) {
      if (!answer) spoken ||= (act !== undefined && act !== STOPPED) || (role === 'user' && ownWords(text) !== null)
      else if (spoken && answer()) return answer()
    }
  } catch { /* 읽지 못하면 앞 답 없이 본다. */ }
  return ''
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
  const { transcriptPath } = request
  const prompt = unwrapT3Prompt(request.prompt)
  // 조각으로 가르거나 앞뒤를 자르면 인용 표지가 사라질 수 있어 원문에서 먼저 판별한다.
  const current = indirectAuthor(request) || indirectAuthor(request.origin) ? '' : conversationText(String(prompt ?? ''), true)
  if (!current) {
    return { speech: splitSpeechPieces(''), latestMessage: '', replyingTo: '', lastAnswer: '', previousAnswer: '', earlierMessages: [] }
  }
  const externalBlocked = privateDecisionText(prompt)
  const speech = splitSpeechPieces(current)
  const history = readTail(transcriptPath)
  const rows = [...(history.cut ? talkBefore(transcriptPath, history.offset) : []), ...history.text.split('\n')].map(line => shown(parsed(line))).filter(Boolean)
  // 엔진에 따라 이번 말이 이미 적혀 있다.
  while (rows.at(-1)?.role === 'user' && rows.at(-1).text === String(prompt).trim()) rows.pop()
  // 부른 쪽이 T3의 기록에서 읽어 왔으면 그것을 쓴다. 그때는 기록 파일의 자리를 받지 않는다.
  if (request.rows) rows.push(...request.rows)
  const answers = [], earlier = [], places = []
  // If the request is outside our bounded tail, its answer has no known
  // owner. A subsequent ordinary user message starts a fresh exchange.
  let skipReplies = !!history.cut
  for (const [place, row] of rows.entries()) {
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
      places.push(place)
    }
  }
  const answer = answerTo(answers, speech.quoteText)
  // 사람은 누가 연 차례였든 화면에서 읽은 답을 보고 말한다. 글을 고르고 반응을 볼 때만 쓰고, 동의의 근거는 위의 answer뿐이다.
  const seen = answerTo(rows.filter(row => row.role === 'assistant').map(row => conversationText(row.text, false)).filter(Boolean), speech.quoteText)
  // 앞말과 이번 말을 같은 모양으로 줄여야, 다음 차례에 이 말이 앞말이 되었을 때 같은 말로 알아본다.
  const inTopic = text => (privateDecisionText(text) ? '' : clip(scrubPersonal(text), TALK_LIMITS.earlierText))
  return {
    speech,
    lastAnswer: privateDecisionText(seen) ? '' : tail(scrubPersonal(seen), TALK_LIMITS.answer),
    latestMessage: forModel(speech.pieces.filter(piece => piece.kind !== 'quote').map(piece => piece.text.trim()).join('\n') || current, TALK_LIMITS.message),
    replyingTo: forModel(speech.quoteText, TALK_LIMITS.answer),
    previousAnswer: privateDecisionText(answer) ? '' : tail(scrubPersonal(answer), TALK_LIMITS.answer),
    earlierMessages: earlier.slice(-TALK_LIMITS.earlier).filter(text => !privateDecisionText(text)).map(text => clip(scrubPersonal(text), TALK_LIMITS.earlierText)),
    // 답은 자리 번호로 돌아온다. 보내지 않는 말도 자리는 남겨 다른 말과 이어지지 않게 한다.
    ...(request.topics && { topicMessages: earlier.slice(-20).map(inTopic), topicText: inTopic(conversationText(request.recorded ?? '', true) || current.trim()),
      // 앞말 하나를 그 말을 들은 때의 앞뒤와 함께 되돌린다. answered는 그 말에 한 마지막 답이다.
      asThen: i => {
        const at = places.slice(-20)[i], next = rows.findIndex((row, place) => place > at && row.role === 'user')
        const answered = rows.slice(at + 1, next < 0 ? undefined : next).findLast(row => row.role === 'assistant')?.text ?? ''
        return { ...readConversation({ prompt: rows[at].text, rows: rows.slice(0, at), topics: true }), said: rows[at].text, answered: privateDecisionText(answered) ? '' : forModel(answered, TALK_LIMITS.answer) }
      } }),
    ...(externalBlocked && { externalBlocked }),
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
