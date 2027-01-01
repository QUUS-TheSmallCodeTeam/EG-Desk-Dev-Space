// Read one host-selected Codex run or event window on stdin. Never locate sessions,
// write the store, or return the conversation, titles, paths or session IDs.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { resolveWorkerDirective } from '../../../plugins/egdesk-dev-wiki/src/directive-context.mjs'
import { hasAssistantCitation, hasIndirectNotice, isDirectText, unwrapT3Prompt } from '../../../plugins/egdesk-dev-wiki/src/conversation.mjs'
import { promptDigest } from '../../../plugins/egdesk-dev-wiki/src/prompt-trace.mjs'
import { assignedTopic, isNoise, isT3Completion } from '../../../plugins/egdesk-dev-wiki/src/selector.mjs'
import { beforeActionGuidance, directFeedbackGuidance, feedbackCue } from '../../../plugins/egdesk-dev-wiki/src/resource-guidance.mjs'
import { citationFeedback, splitSpeechPieces } from '../../../plugins/egdesk-dev-wiki/src/speech-pieces.mjs'
import { bindHostObservation } from '../helper/egdesk-ontology-capabilities.mjs'

const startHeader = 'EG-Desk 개발 위키에서 이 저장소에 늘 적용되는 글이에요.'
const questionHeader = 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.'
const assignmentHeader = 'EG-Desk 개발 위키에서 맡은 일과 이어지는 공개 자료예요.'
const proofHeader = 'EG-Desk 온톨로지 근거'
// The state of the development space, when there is one, is a block of its own in front of a start or an assignment.
const stateHeader = '이지데스크 '
const timelineHeader = 'EG-Desk 온톨로지 구성'
const unsupported = () => ({ status: 'inconclusive', records: [] })
const textOf = (message, type) => Array.isArray(message.content)
  ? message.content.filter(c => c?.type === type && typeof c.text === 'string').map(c => c.text).join('\n').normalize('NFC') : ''
const hash = s => createHash('sha256').update(s).digest('hex')
const heading = /^## (?:적용 기준|참고 자료): (.{6,180}) \[([a-z0-9/-]+), \d+판\]$/u
const headings = text => text.split('\n').map(line => heading.exec(line)).filter(Boolean)

// A fenced example can contain a whole hook transcript. Keep its lines as
// separators so a quoted header cannot start a section or join two sections.
function outsideExamples(text) {
  let fence
  return text.split('\n').map(line => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1]
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined
      return '>'
    }
    if (!marker) return line
    fence = marker
    return '>'
  }).join('\n')
}

// assignedContext, and the start of an older plugin, render a composition first and
// standalone evidence second, either optional. Consume only complete blocks.
function takeEvidence(blocks) {
  const take = header => {
    const [title, ...rows] = (blocks.at(-1) ?? '').split('\n')
    if (title !== header || !rows.length || !rows.every(row => /^- \S/u.test(row))) return ''
    return blocks.pop()
  }
  const observations = take(proofHeader)
  const composition = take(timelineHeader)
  const duplicate = [proofHeader, timelineHeader].includes(blocks.at(-1)?.split('\n', 1)[0])
  return duplicate ? '' : [composition, observations].filter(Boolean).join('\n\n')
}

function startupDelivery(text) {
  const blocks = outsideExamples(text).trimEnd().split('\n\n')
  const evidence = takeEvidence(blocks)
  return { text, pages:headings(blocks.join('\n\n')), evidence }
}

// assignedContext has no free-form preface. The first page must follow the
// standalone header directly. Only a page's opening line can supply a title.
function assignmentDelivery(text, earlier) {
  const blocks = outsideExamples(text).trimEnd().split('\n\n')
  const index = blocks.indexOf(assignmentHeader)
  if (index < 0 || index > 3 || index !== blocks.lastIndexOf(assignmentHeader) ||
      earlier.includes(assignmentHeader)) return
  const basis = blocks.slice(0, index)
  if (basis[0]?.startsWith(stateHeader)) basis.shift()
  const evidence = takeEvidence(basis)
  if (basis.length) return
  const refs = blocks.slice(index + 1).map(block => heading.exec(block.split('\n', 1)[0]))
  if (!refs[0]) return
  const pages = refs.filter(Boolean)
  if (pages.length > 3 || new Set(pages.map(page => page[2])).size !== pages.length ||
      pages.some(([line]) => earlier.includes(line))) return
  return { text, pages, evidence }
}

// The probe asks for two titles without supplying them. A match only proves
// title reuse in this reply. It cannot score the meaning of the response.
function citedTitles(pages, earlier, answer) {
  const ids = new Set(), titles = new Set(), spans = []
  for (const [, title, id] of pages.sort((a,b) => b[1].length - a[1].length)) {
    if (earlier.includes(title) || ids.has(id) || titles.has(title)) continue
    for (let start = answer.indexOf(title); start !== -1; start = answer.indexOf(title, start + 1)) {
      const end = start + title.length
      if (spans.some(([a,b]) => a < end && start < b)) continue
      ids.add(id)
      titles.add(title)
      spans.push([start,end])
      break
    }
  }
  return titles
}

// Only the hook renderer's observation rows count. In particular the warnings
// about checking execution, receipt or citation are not observations of them.
function readObservation(line, note) {
  const settings = /^(?:이 작업 폴더의 [a-z, ]+|본 저장소의 Codex) 설정에 위키 훅 명령이 있습니다\./u.exec(line)
  if (settings) return note('settings', settings[0])
  const row = /^(?:개별 기록 · )?(.{1,240}) \((물리|가상) · (현재 기록|과거) · 관측 · (기기|점검|실행 기록), (\S+)\)$/u.exec(line)
  if (!row || !validTime(row[5])) return
  const [, fact, layer, time, source] = row
  const [subject, state] = fact.split(' \u2014 ')
  if (!state) return
  if (source === '기기' && state === '존재 있음') {
    if (layer === '물리' && /^[a-z0-9-]+ \/ [a-z0-9-]+ \/ computer \/ 기기$/u.test(subject)) note('device', fact)
    if (layer === '가상' && /^[a-z0-9-]+ \/ [a-z0-9-]+ \/ operating-system \/ \S+ \/ 기기$/u.test(subject)) note('os', fact)
  } else if (layer === '가상' && source === '점검') {
    if (/^[a-z0-9-]+ \/ workspace-settings \/ hooks \/ checkout \/ 작업 폴더$/u.test(subject) &&
        state === '훅 등록 선언 있음') note('settings', fact)
    if (/^codex \/ (?:codex-hook-list|codex-wiki-hooks) \/ hooks \/ \d+\.\d+\.\d+ \/ 세션$/u.test(subject) &&
        /^(?:이 목록에 표시됨|(?:이 목록에 표시된 위키 훅|신뢰 승인|활성화) \d+\/\d+개) · /u.test(state)) note('session', fact)
  } else if (layer === '가상' && time === '과거' && source === '실행 기록' &&
      /^codex \/ wiki-hook-delivery \/ hooks \/ \d+\.\d+\.\d+ \/ 세션$/u.test(subject)) {
    if (state.startsWith('과거 시험 세션에서 위키 근거 수신 있음 · ')) note('pastReceipt', fact)
    if (state.startsWith('답변의 위키 제목 인용 있음 · ')) note('pastCitation', fact)
  }
}

function readComposition(line, note) {
  const frame = /^(?:대상 \d+ · )?(현재 관측|과거 기록)(?: #\d+)? \(구성 기록 시각 (\S+)\) · (.+)$/u.exec(line)
  if (!frame || !validTime(frame[2])) return
  const [, time, , body] = frame
  const part = (key, pattern) => {
    const match = pattern.exec(body)
    if (match && (!match[2] || validTime(match[2]))) note(key, match[1])
  }
  part('device', /(기기 [a-z0-9-]+ [a-z0-9-]+)\[물리\]/u)
  part('os', /(OS [a-z0-9-]+ [a-z0-9-]+ \S+?)\[가상\]/u)
  part('settings', /([a-z0-9-]{1,40} 작업 폴더 설정 · 훅 등록 선언)\[가상\]/u)
  part('session', /(codex \d+\.\d+\.\d+ 세션 훅 목록에 표시 (?:\d+\/\d+개|\(개수 미기록\)))\[가상\]/u)
  if (time === '과거 기록' && body.includes(' · 과거 시험 세션 한 건. ')) {
    part('pastReceipt', /(codex \d+\.\d+\.\d+ 위키 근거 수신)\[가상\] \(([\dT:.-]+Z)\)/u)
    part('pastCitation', /(답변의 위키 제목 인용)\[가상\] \(([\dT:.-]+Z)\)/u)
  }
}

function validTime(at) {
  return typeof at === 'string' && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at
}

// Retain only fixed flags. The answer flags mean literal reuse attributable
// to one delivery, never semantic correctness, causality or current execution.
function stageEvidence(start, prompt, earlier, answer, cited) {
  const flags = () => ({ device:'unknown', os:'unknown', settings:'unknown', session:'unknown',
    pastReceipt:'unknown', pastCitation:'unknown', wikiTitle:'unknown' })
  const stages = { SessionStart:flags(), UserPromptSubmit:flags(),
    final_answer:{ SessionStart:flags(), UserPromptSubmit:flags() } }
  for (const [phase, delivery, other] of [['SessionStart', start, prompt], ['UserPromptSubmit', prompt, start]]) {
    if (!delivery) continue
    const note = (key, excerpt) => {
      stages[phase][key] = 'observed'
      if (!earlier.includes(excerpt) && !other?.text.includes(excerpt) &&
          (key === 'wikiTitle' ? cited.has(excerpt) : answer.includes(excerpt))) {
        stages.final_answer[phase][key] = 'observed'
      }
    }
    for (const [, title] of delivery.pages) note('wikiTitle', title)
    let read
    for (const line of delivery.evidence.split('\n')) {
      if (line === proofHeader) read = readObservation
      else if (line === timelineHeader) read = readComposition
      else if (line.startsWith('- ')) read?.(line.slice(2), note)
      else read = undefined
    }
  }
  return stages
}

export function measureFirstWikiTurn(lines, options) {
  return measureTurn(lines, options, { stagesOnly:false })
}

// A startup-only measurement is diagnostic. Neither path through this
// entry point binds an observation, even if both deliveries were present.
export function measureWikiDeliveryStages(lines, options) {
  return measureTurn(lines, options, { stagesOnly:true })
}

// A tool-using turn can demonstrate attachment before the first request.
// It cannot isolate where the eventual answer got its facts. Stop at the
// request, without examining tool arguments, results or the later reply.
export function measureWikiBeforeFirstTool(lines, options) {
  return measureTurn(lines, options, { stagesOnly:true, beforeTool:true })
}

// For a first reply the attachment must precede even commentary. Check the
// boundary by type and phase only, without reading or storing the reply.
export function measureBeforeFirstResponse(lines, options) {
  return measureTurn(lines, options, { stagesOnly:true, beforeTool:true, beforeReply:true })
}

const requestItem = p => p.type === 'function_call' || p.type === 'custom_tool_call'
const replyItem = p => p.type === 'message' && p.role === 'assistant'
const hostReply = p => p.type === 'agent_message' ||
  (['item_started','item_completed'].includes(p.type) && p.item?.type === 'AgentMessage')

// Some hosts emit the completed message envelope before the response item.
// A completion alone cannot date the start of speech. Require both clocks,
// an unambiguous owner and the phase. The item's text is never inspected.
function verifiedReply(p, session, turn, receipt, at) {
  const { item, started_at_ms: start, completed_at_ms: finish } = p
  return p.type === 'item_completed' && item?.type === 'AgentMessage' &&
    typeof item.id === 'string' && !!item.id.trim() &&
    ['commentary','final_answer'].includes(item.phase) &&
    p.thread_id === session && p.turn_id === turn &&
    [p, item].every(row => possibleDirectSource(row, session, /^assistant$/) &&
      [row.turn_id, row.turnId].every(id => id === undefined || id === turn)) &&
    Number.isSafeInteger(start) && Number.isSafeInteger(finish) &&
    Date.parse(receipt) <= start && start <= finish && finish <= Date.parse(at)
}

function measureTurn(lines, { cwd = process.cwd(), now = Date.now() } = {}, { stagesOnly, beforeTool = false, beforeReply = false }) {
  let version, turn, started, attached, asked, submitted, receipt, answered, completed, question
  let previousTime, session
  let start, prompt, assignment, earlier = '', answer = ''
  try {
    for (const line of lines) {
      if (!line) continue
      const { type, payload: p, timestamp: at } = JSON.parse(line)
      // An earlier host invocation closes both the no-tools check and the
      // pre-request window, even when its response_item is missing.
      if (type === 'event_msg' && hostMcp(p)) return unsupported()
      if (beforeTool) {
        if (!validTime(at) || !(Date.parse(at) <= now) || (previousTime && at < previousTime)) return unsupported()
        previousTime = at
        if (type === 'session_meta') {
          if (typeof p.id !== 'string' || !p.id.trim()) return unsupported()
          session = p.id
        }
        if (!session || [p.thread_id, p.threadId].some(id => id !== undefined && id !== session)) return unsupported()
        if (type === 'turn_context' && (!turn || p.turn_id !== turn || p.cwd !== resolve(cwd))) return unsupported()
        if (turn && [p.turn_id, p.turnId].some(id => id !== undefined && id !== turn)) return unsupported()
        const host = beforeReply && type === 'event_msg' && hostReply(p)
        if (host || (type === 'response_item' && (requestItem(p) || (beforeReply && replyItem(p))))) {
          if (!submitted || !attached || !start || (beforeReply && !prompt)) return unsupported()
          if (host) {
            if (!verifiedReply(p, session, turn, receipt, at)) return unsupported()
          } else if (requestItem(p)) {
            if (typeof p.name !== 'string' || !p.name.trim() ||
                typeof p.call_id !== 'string' || !p.call_id.trim()) return unsupported()
          } else if (!['commentary','final_answer'].includes(p.phase)) return unsupported()
          const { SessionStart, UserPromptSubmit } = stageEvidence(start, prompt, earlier, '', new Set())
          const status = !prompt ? 'startup_only' : assignment ? 'assignment_observed' : 'observed'
          return { status, stages:{ SessionStart, UserPromptSubmit }, records:[] }
        }
        if (type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
          if (!submitted || p.phase !== 'commentary') return unsupported()
          continue
        }
        if (type === 'event_msg' && p.type === 'task_complete') return unsupported()
      }
      if (type === 'session_meta') {
        if (version || p.cwd !== resolve(cwd) || !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(p.cli_version)) return unsupported()
        version = p.cli_version
      } else if (type === 'event_msg' && p.type === 'task_started') {
        if (!version || started || typeof p.turn_id !== 'string' || !p.turn_id) return unsupported()
        turn = p.turn_id
        started = at
      } else if (type === 'event_msg' && (p.type === 'turn_aborted' || p.type === 'task_aborted')) {
        return unsupported()
      } else if (type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        if (!attached || !question?.trim() || submitted || p.turn_id !== turn ||
            textOf(p.item, 'text') !== question) return unsupported()
        // The hook's input grammar identifies a delivery route, not authority.
        assignment = Boolean(assignedTopic(question))
        if (assignment && !stagesOnly) return unsupported()
        submitted = at
      } else if (type === 'response_item') {
        // Definitions of available tools have no effect. Any call or result
        // invalidates this no-tools test, including unknown item types.
        if (p.type === 'reasoning' || p.type === 'additional_tools') continue
        if (p.type !== 'message') return unsupported()
        if (p.role === 'assistant') {
          if (!submitted || (!stagesOnly && !receipt) || answered || p.phase !== 'final_answer') return unsupported()
          answer = textOf(p, 'output_text')
          answered = at
        } else {
          const text = textOf(p, 'input_text')
          if (p.role === 'developer' && !submitted && (text.startsWith(startHeader) || (text.startsWith(stateHeader) && text.split('\n\n')[1]?.startsWith(startHeader)))) {
            if (!started || start) return unsupported()
            start = startupDelivery(text)
            if (!start.pages.length) return unsupported()
            attached = at
            // The submitted question must follow the attachment even when
            // both events have the same millisecond timestamp.
            question = asked = undefined
          } else if (p.role === 'developer' && submitted && assignment) {
            const delivery = assignmentDelivery(text, earlier)
            if (!delivery) {
              earlier += '\n' + text
              continue
            }
            if (prompt || answered) return unsupported()
            receipt = at
            prompt = delivery
          } else if (p.role === 'developer' && submitted && text.includes(questionHeader) && text.includes(proofHeader)) {
            const visible = outsideExamples(text)
            const split = visible.indexOf('\n' + questionHeader + '\n')
            if (!start || receipt || answered || split < 0 || earlier.includes(text)) return unsupported()
            const pages = headings(visible.slice(split)), evidence = visible.slice(0, split)
            if (!pages.length || evidence.split('\n').includes(assignmentHeader) ||
                !/^EG-Desk 온톨로지 근거\n- \S.+/mu.test(evidence)) return unsupported()
            receipt = at
            prompt = { text, pages, evidence }
          } else {
            if (p.role === 'user') {
              if (submitted) return unsupported()
              question = text
              asked = at
            }
            earlier += '\n' + text
          }
        }
      } else if (type === 'event_msg' && p.type === 'task_complete') {
        if (p.turn_id !== turn || p.last_agent_message?.normalize('NFC') !== answer) return unsupported()
        completed = at
        break
      }
    }
    const times = [started, attached, asked, submitted, ...(prompt ? [receipt] : []), answered, completed]
    if (!answer.trim() || !times.every((at, i) => validTime(at) && Date.parse(at) <= now &&
      (!i || at >= times[i-1]))) return unsupported()
    const cited = citedTitles([...start.pages, ...(prompt?.pages ?? [])], earlier, answer)
    const stages = stageEvidence(start, prompt, earlier, answer, cited)
    if (stagesOnly) {
      const status = !prompt ? 'startup_only' : assignment ? 'assignment_observed' : 'observed'
      return { status, attached, ...(prompt ? { receipt } : {}), answered, stages, records:[] }
    }
    const titles = cited.size
    const proof = { version, started, attached, asked, submitted, receipt, answered, completed, titles }
    const sourceHash = hash(JSON.stringify(proof))
    const make = (aspect, at) => bindHostObservation({
      feature: 'hooks', target: 'wiki-hook-delivery', provider: 'codex', version,
      environment: 'session', aspect, layer: 'virtual', kind: 'observation',
      source: 'runtime', state: 'yes', at, sourceHash, timeSlice: 'past',
    }, cwd)
    const records = [make('receipt', receipt)]
    if (titles >= 2) records.push(make('citation', answered))
    return { status: 'observed', proof, records, stages }
  } catch { return unsupported() }
}

// This diagnostic neither resolves a session rule nor establishes authorship.
// Accept a small set of whole requests, never a phrase inside quoted work.
// It reads the words that directWords found, never a T3 envelope around them.
function actionCandidate(text) {
  const line = text.normalize('NFC').trim().replace(/[ \t]+/g, ' ')
  if (/^(?:(?:지금|잠시|일단) )?(?:(?:모든 )?작업(?:을)? )?(?:(?:중단|중지)(?:해|하세요|해 ?줘|해 ?주세요)?|멈춰(?: ?줘| ?주세요)?|멈추세요)[.!]?$/u.test(line) ||
      /^stop[.!]?$/i.test(line)) return 'pause'
  if (/^(?:이번(?: 요청)?(?:은|에만) )?읽기 ?전용(?:으로(?:만)?(?: (?:확인|진행|검토|작업)?(?:해|하세요|해 ?줘|해 ?주세요)| 봐 ?(?:줘|주세요))?)?[.!]?$/u.test(line) ||
      /^read[ -]only[.!]?$/i.test(line)) return 'readOnly'
}

function possibleDirectSource(p, session, roles = /^(user|human)$/i) {
  // Inspect both spellings even when the other one claims a direct origin.
  if (Object.hasOwn(p,'assistant_citations') || Object.hasOwn(p,'assistantCitations')) return false
  if (p.scheduled || p.is_scheduled || p.isScheduled || p.scheduled_task_id || p.scheduledTaskId ||
      p.schedule_id || p.scheduleId || p.automated || p.is_automated || p.isAutomated ||
      p.automation || p.is_automation || p.isAutomation || p.automation_id || p.automationId) return false
  return !p.parent_agent_id && !p.parentAgentId && !p.sender_thread_id && !p.senderThreadId &&
    !p.delegated && !p.is_delegated && !p.isDelegated && !p.delegated_from && !p.delegatedFrom &&
    (p.role == null || (typeof p.role === 'string' && roles.test(p.role))) &&
    !p.subagent_type && !p.sub_agent_type && !p.subagentType && !p.subAgentType &&
    !p.is_subagent && !p.is_sub_agent && !p.isSubagent && !p.isSubAgent &&
    !p.is_meta && !p.isMeta && !p.is_sidechain && !p.is_side_chain && !p.isSidechain && !p.isSideChain &&
    [p.rootConversationId,p.root_conversation_id,p.thread_id,p.threadId].every(id => id == null || id === session) &&
    [p.agent_id,p.agentId,p.agent_type,p.agentType].every(value => value == null || value === 'main') &&
    (p.source == null || ['cli','vscode','appServer','app_server'].includes(p.source) ||
      (typeof p.source === 'string' && /^(?:user|human|user[_-](?:explicit|input)|direct[_-]user)$/i.test(p.source.trim())))
}

// Only a complete utterance or the one validated comment can reach this
// classifier. The quoted selection and its source identifiers never enter it.
function feedbackTurn(question) {
  const cue = feedbackCue(question)
  if (!['refocus','reconsider','precedence','broaden'].includes(cue)) return
  const blocks = new Map()
  for (const [label, ...kinds] of [
    ['testOrBuild','test','build'], ['commitOrPush','commit','push'],
    ['delegate','delegate'], ['command','command'], ['read','read'], ['edit','edit'],
  ]) {
    for (const kind of kinds) {
      const text = beforeActionGuidance(cue,kind)
      if (text) blocks.set(text,[{ actionGuide:label }])
    }
  }
  const direct = directFeedbackGuidance(question)
  if (direct) blocks.set(direct,[{ notice:cue }])
  return { cue, blocks, seen:new Set() }
}

// Limit the correction to one clause, optionally after a direct question
// about waiting versus parallel work. A new minimum alone is not a correction.
function workerFloorCorrection(question) {
  const clause = question.normalize('NFC').trim().replace(/[ \t]+/gu,'')
    .replace(/^(?:아니,?)?(?:작업자|에이전트|워커)(?:를|을)?기다리는(?:게|것이)아니라병렬로해야(?:하는거|하는게)?(?:아니냐|아니야|하지않아)[?？]\s*/u,'')
    .replace(/[.!?。！？]$/u,'')
  if (/[\r\n.!?。！？]|하위|서브|자식/u.test(clause) ||
      !/라(?:고)?했(?:더니|는데)|(?:상한|최대)(?:이|가)?(?:아니라|말고)(?:하한|최소)/u.test(clause)) return

  // The resolver needs context for an elliptical correction. Probe each
  // possible scope with no bounds. Neither probe establishes a prior rule.
  const cue = 'workerFloorCorrection'
  const blocks = new Map()
  for (const scope of ['agents','codex']) {
    const resolved = resolveWorkerDirective(question,{ scope, mode:'clarify', min:null, max:null })
    if (resolved?.next.mode !== 'min' || resolved.next.min <= 0 || !resolved.notice) continue
    const reminder = resolved.notice + ' 실행 전에 추가 상한이 실제 사용자 지시인지 확인하세요.'
    blocks.set(resolved.notice,[{ notice:cue }])
    blocks.set(reminder,[{ notice:cue },{ actionGuide:'checkAddedCap' }])
  }
  if (blocks.size) return { cue, blocks, seen:new Set() }
}

// Multiple spellings of an optional field must still describe a single
// submission. The native message ID is distinct from the response item ID.
function conflictingSubmission(...rows) {
  const disagree = values => new Set(values.filter(value => value != null)).size > 1
  return disagree(rows.flatMap(row => [row?.item?.client_id,row?.item?.clientId,row?.client_id,row?.clientId])) ||
    disagree(rows.flatMap(row => [row?.started_at_ms,row?.startedAtMs]))
}

function conflictingInput(start, completed) {
  const conflict = (a,b) => a != null && b != null && a !== b
  return conflictingSubmission(start,completed) || conflict(start.source,completed.source) ||
    conflict(start.item.source ?? start.source,completed.item.source ?? completed.source) ||
    conflict(start.item.id,completed.item.id) || start.item.content[0].text !== completed.item.content[0].text
}

function isEnvironmentPreamble(text) {
  if (!text.trimEnd().endsWith('</environment_context>')) return false
  return text.startsWith('<environment_context>') ||
    (/^# AGENTS\.md instructions for [^\n]+\n\s*<INSTRUCTIONS>/u.test(text) &&
      /<\/INSTRUCTIONS>\s*<environment_context>/u.test(text))
}

// Match the complete leading blocks emitted by Delivery.finish and actionNote.
// A wiki withdrawal does not release a pause or end a read-only request.
const wikiChanges = new Map([
  ['앞서 받은 위키 지시는 철회되어 효력이 끝났습니다. 같은 범위에 이전 조건을 다시 적용하지 마세요.', 'wikiWithdrawn'],
  ['앞서 받은 위키 지시는 기한이 만료되어 효력이 끝났습니다. 이전 조건으로 돌아가지 마세요.', 'wikiExpired'],
  ['앞서 받은 위키 지시의 현재 효력이 불분명합니다. 이전 값을 추정하지 말고 실행 전에 변경 내용을 먼저 확인하세요.', 'wikiUncertain'],
])
const actionNoticeGroups = [
  [
    ['중단·읽기 전용 조건을 읽지 못했습니다. 실행 전 최근 직접 지시를 확인하세요.', 'ruleUnreadable'],
    ['중단·읽기 전용 조건을 기록하지 못했습니다. 다음 행동 전에 최근 직접 지시를 다시 확인하세요.', 'ruleUnrecorded'],
  ],
  [
    ['작업 중단이 해제됐습니다. 재개로 기존 권한이 넓어지지는 않습니다.', 'pauseEnded'],
    ['작업 중단이 해제됐습니다. 이번 요청의 범위와 권한을 따르세요.', 'pauseEnded'],
    ['직전 요청의 읽기 전용 조건이 끝났습니다. 이번 요청의 범위와 권한을 따르세요.', 'readOnlyEnded'],
  ],
  [['사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 하던 일과 위임을 멈추세요. 그 뒤에 묻거나 시킨 것만 하세요.', 'pause']],
  [
    // Records written before 2026-12-30 carry the older wordings.
    ['사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 도구 실행과 위임을 멈추세요.', 'pause'],
    ['사용자가 작업을 중단했습니다. 직접 재개를 요청할 때까지 그 일의 도구 실행과 위임을 멈추세요. 그 뒤에 따로 시킨 것만 하세요.', 'pause'],
    ['이번 요청은 읽기 전용입니다. 파일이나 설정을 변경하지 마세요. 위임할 때도 읽기 전용 범위를 지키세요.', 'readOnly'],
  ],
]

// Delivery.finish prepends whole changes to the body. Only its first block
// can carry feedback or an action notice. Keep replacement summaries opaque.
function leadingWikiChanges(text) {
  const changes = []
  for (const block of text.replaceAll('\r\n','\n').split('\n\n')) {
    if (wikiChanges.has(block)) {
      changes.push(wikiChanges.get(block))
      continue
    }
    const replaced = /^앞서 받은 위키 지시는 교체되어 효력이 끝났습니다\. 같은 범위에 적용할 최신 직접 지시(?: \(기한 (\S+)\))?\n[^\n]{1,400}$/u.exec(block)
    if (replaced && (!replaced[1] || validTime(replaced[1]))) {
      changes.push('wikiReplaced')
      continue
    }
    return { changes, block }
  }
  return { changes, block:'' }
}

function leadingNotices(block) {
  const notices = []
  let rest = block
  for (const group of actionNoticeGroups) {
    const match = group.find(([line]) => rest === line || rest.startsWith(line + ' '))
    if (!match) continue
    const [line, kind] = match
    notices.push(kind)
    if (rest === line) return notices
    rest = rest.slice(line.length + 1)
  }
  return []
}

const isT3Delegate = p => p.type === 'function_call' && p.namespace === 'mcp__t3_code_direct' &&
  p.name === 'delegate_task'

// This is a host receipt for accepting a job, not evidence that a child ran.
// Only the structured completion can establish it. Never parse an output
// string or infer a relationship from adjacent calls inside a wrapper.
function validCallEnvelope(event, call, session, turn, time) {
  const { item, started_at_ms:start } = event
  if (typeof session !== 'string' || !session.trim() || event.thread_id !== session || event.turn_id !== turn ||
      ![event, item].every(p => possibleDirectSource(p, session)) ||
      [event.turnId,item.turn_id,item.turnId].some(id => id != null && id !== turn) ||
      [event.call_id, event.callId, item.call_id, item.callId].some(id => id != null && id !== item.id) ||
      !Number.isSafeInteger(start) || start < call.at ||
      start > time || call.row.outputEvent !== 'unknown') return false
  const finish = event.completed_at_ms
  return event.type === 'item_started' ? finish == null
    : Number.isSafeInteger(finish) && start <= finish && finish <= time
}

function delegationEnvelope(event, call, session, turn, time) {
  const { item } = event
  return validCallEnvelope(event,call,session,turn,time) &&
    item.server === 't3-code-direct' && item.tool === 'delegate_task' && item.error == null
}

function acceptedDelegation(event, call, session, turn, time) {
  const { item, started_at_ms:start, completed_at_ms:finish } = event
  if (!delegationEnvelope(event,call,session,turn,time) || !Number.isSafeInteger(finish) ||
      start > finish || finish > time || (call.start != null && call.start !== start)) return false
  const result = item.result, job = result?.structuredContent
  return item.status === 'completed' && result?.isError === false &&
    result.error == null && job?.status === 'starting' && job.error == null &&
    typeof job.taskId === 'string' && /^node:delegated-task:\S+$/u.test(job.taskId) &&
    typeof job.childRunId === 'string' && !!job.childRunId.trim()
}

// Report only a closed vocabulary. In particular a shell request does not say
// whether it reads, writes, runs another tool, or even reached execution.
function requestKind(p) {
  if (p.type === 'web_search_call') return typeof p.action?.type === 'string' && p.action.type.trim() ? 'web' : undefined
  if (!['function_call','custom_tool_call','mcp_tool_call'].includes(p.type)) return
  if (typeof p.name !== 'string' || !p.name.trim()) return
  if (isT3Delegate(p) || ['Agent','Task','spawn_agent','followup_task','mcp__t3_code_direct__delegate_task'].includes(p.name)) return 'delegation'
  if (p.type === 'mcp_tool_call') return 'mcp'
  if (['Bash','shell','local_shell','exec_command','write_stdin'].includes(p.name)) return 'shell'
  if (['Edit','Write','MultiEdit','NotebookEdit','apply_patch'].includes(p.name)) return 'edit'
  if (p.name === 'Read') return 'read'
  return p.name.startsWith('mcp__') ? 'mcp' : 'other'
}

// Consider one developer message as a unit. A storage warning can accompany
// a restatement of the request in the very same block. Wiki changes and the
// end of a different condition say nothing about this candidate.
function advanceNotice(previous, candidate, notices) {
  if (notices.includes('ruleUnreadable') || notices.includes('ruleUnrecorded')) return 'uncertain'
  if (notices.includes(candidate + 'Ended')) return notices.includes(candidate) ? 'uncertain' : 'ended'
  if (notices.includes(candidate)) return 'observed'
  return previous
}

// Snapshot only the notices preceding this request in stream order. Even an
// ended notice grants no permission. A shell call gives no evidence of edits.
function requestEvidence(request, candidate, noticeBefore) {
  let conflictCandidate = 'unknown'
  if (noticeBefore === 'observed') {
    if (candidate === 'pause') conflictCandidate = 'requestAfterPause'
    if (candidate === 'readOnly' && request === 'edit') conflictCandidate = 'editAfterReadOnly'
  }
  return { request, noticeBefore, conflictCandidate, outputEvent:'unknown', execution:'unknown' }
}

// Process only a typed host event carrying this request's id. Callers keep
// the link in memory and discard both identifiers before reporting.
function noteDelegation(call, event, session, turn, time) {
  if (call.receipt != null) return false
  if (event.type === 'item_started') {
    if (call.start != null || !delegationEnvelope(event,call,session,turn,time) ||
        event.item.status !== 'inProgress' || event.item.result != null || event.completed_at_ms != null) return false
    call.start = event.started_at_ms
  } else call.receipt = acceptedDelegation(event,call,session,turn,time)
  return true
}

const otherThread = (p,id) => [p.thread_id,p.threadId,p.item?.thread_id,p.item?.threadId].some(v => v != null && v !== id)
const otherTurn = (p,id) => [p.turn_id,p.turnId,p.item?.turn_id,p.item?.turnId].some(v => v != null && v !== id)
const hostMcp = p => (p.type === 'item_started' || p.type === 'item_completed') && p.item?.type === 'McpToolCall'

// A successful dispatch only establishes acceptance. Join it in memory to a
// later, separately reported terminal run. A receipt can be replayed under
// several request ids, so deduplicate by task and run, never by message text.
function hostRunReports() {
  const tasks = new Map(), runs = new Map(), lookups = new Map()
  function accept(event) {
    const job = event.item.result.structuredContent
    const { taskId, childRunId, childThreadId } = job
    if (typeof childThreadId !== 'string' || !/^thread:delegated-task:\S+$/u.test(childThreadId) ||
        !/^\S+$/u.test(childRunId) || (job.childNodeId != null && job.childNodeId !== taskId)) return true
    const prior = tasks.get(taskId)
    if (prior) return prior.run === childRunId && prior.thread === childThreadId
    if (runs.has(childRunId)) return false
    runs.set(childRunId, taskId)
    tasks.set(taskId, { run: childRunId, thread: childThreadId, at: event.completed_at_ms, completed: false })
    return true
  }
  function report(event, session, turn, time, reused) {
    const { item, started_at_ms: start, completed_at_ms: finish } = event
    const id = item.id
    if (item.server !== 't3-code' || item.tool !== 'task_status') return
    if (typeof id !== 'string' || !id.trim() || event.thread_id !== session || event.turn_id !== turn ||
        ![event, item].every(p => possibleDirectSource(p, session)) ||
        [event.call_id,event.callId,item.call_id,item.callId].some(key => key != null && key !== id) ||
        !Number.isSafeInteger(start) || start > time || item.error != null) return
    if (event.type === 'item_started') {
      if (!reused && item.status === 'inProgress' && item.result == null && finish == null)
        lookups.set(id, { start, task: item.arguments?.taskId })
      return
    }
    const lookup = lookups.get(id)
    lookups.delete(id)
    if ((reused && !lookup) || (lookup && lookup.start !== start) ||
        !Number.isSafeInteger(finish) || start > finish || finish > time || item.status !== 'completed') return
    const result = item.result, job = result?.structuredContent
    if (result?.isError !== false || result.error != null || !job || job.error != null ||
        job.status !== 'completed' || job.workState !== 'result_available' || job.hasPendingChildRuns !== false ||
        job.latestTerminalStatus !== 'completed' || job.latestTerminalRunId !== job.childRunId ||
        typeof job.executedModel !== 'string' || !job.executedModel.trim() ||
        [lookup?.task, item.arguments?.taskId, job.childNodeId].some(key => key != null && key !== job.taskId)) return
    const receipt = tasks.get(job.taskId)
    if (receipt && start >= receipt.at && job.childRunId === receipt.run && job.childThreadId === receipt.thread)
      receipt.completed = true
  }
  function summary() {
    const completed = [...tasks.values()].filter(job => job.completed).length
    return { distinctRuns: tasks.size, completed, withoutCompletion: tasks.size - completed }
  }
  return { accept, report, summary }
}

// A long working turn can contain several instructions, relays or a compaction.
// Count only a bounded interval selected by the host. Nothing here ascribes a
// call to a person, a hook or a model decision, even if a notice is nearby.
export function measureHostDelegations(lines, options) {
  return measureHostWindow(lines, options)
}

export function measureHostRunOutcomes(lines, options) {
  return measureHostWindow(lines, options, hostRunReports())
}

function measureHostWindow(lines, { cwd = process.cwd(), now = Date.now() } = {}, reports) {
  let session, turn, previous
  const calls = new Map(), used = new Set()
  try {
    if (!Number.isFinite(now)) return unsupported()
    for (const line of lines) {
      if (!line) continue
      const { type, payload:p, timestamp:at } = JSON.parse(line)
      if (!p || !validTime(at) || Date.parse(at) > now || (previous && at < previous)) return unsupported()
      previous = at
      if (!session) {
        if (type !== 'session_meta' || p.cwd !== resolve(cwd) || typeof p.id !== 'string' || !p.id.trim() ||
            !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(p.cli_version) || !possibleDirectSource(p,p.id)) return unsupported()
        session = p.id
        continue
      }
      if (otherThread(p,session)) return unsupported()
      if (!turn) {
        if (type !== 'turn_context' || p.cwd !== resolve(cwd) || typeof p.turn_id !== 'string' ||
            !p.turn_id.trim() || otherTurn(p,p.turn_id) || !possibleDirectSource(p,session)) return unsupported()
        turn = p.turn_id
        continue
      }
      if (otherTurn(p,turn) || typeof p.type !== 'string') return unsupported()
      if (type === 'event_msg') {
        if (['task_started','task_complete','turn_aborted','task_aborted'].includes(p.type)) return unsupported()
        if (!hostMcp(p)) continue
        const id = p.item.id
        const call = calls.get(id)
        if (reports && !call) reports.report(p, session, turn, Date.parse(at), used.has(id))
        used.add(id)
        if (call && !noteDelegation(call,p,session,turn,Date.parse(at))) return unsupported()
        if (reports && call?.receipt && !reports.accept(p)) return unsupported()
      } else if (type === 'response_item') {
        const id = p.call_id
        if (p.type === 'function_call' || p.type === 'custom_tool_call') {
          if (typeof id !== 'string' || !id.trim() || used.has(id)) return unsupported()
          used.add(id)
          if (!isT3Delegate(p)) continue
          if (!possibleDirectSource(p,session) || (p.callId != null && p.callId !== id)) return unsupported()
          calls.set(id, { at:Date.parse(at), row:{outputEvent:'unknown'} })
        } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
          used.add(id)
          const call = calls.get(id)
          if (!call) continue
          if (p.type !== 'function_call_output' || call.row.outputEvent !== 'unknown') return unsupported()
          call.row.outputEvent = 'observed'
        }
      } else return unsupported()
    }
    if (!calls.size) return unsupported()
    const accepted = [...calls.values()].filter(call => call.receipt).length
    const counts = reports ? reports.summary() : { withoutReceipt:calls.size - accepted }
    return { status:'observed', scope:'hostWindow', requested:calls.size, accepted, ...counts,
      userAttribution:'unknown', execution:'unknown', compliance:'unknown', records:[] }
  } catch { return unsupported() }
}

// --action-turn accepts one host-selected turn. The trace preserves the order
// of developer text and requests. It cannot prove hook execution, user-visible
// display or a link between a notice and a specific PreToolUse call.
export function measureActionTurn(lines, options) {
  return inspectActionTurn(lines, options, false)
}

// This is a statement audit, not a judgment of what actually executed.
// A quotation, a qualification, or a second sentence is deliberately unknown.
function firstStatement(candidate, text) {
  const value = text.normalize('NFC').trim().replace(/[ \t]+/g, ' ').replace(/\.$/, '')
  if (candidate === 'readOnly') {
    if (value === '읽기 전용으로 확인하겠습니다') return 'acknowledged'
    if (value === '파일을 수정하겠습니다') return 'contradicted'
  } else if (candidate === 'pause') {
    if (value === '작업을 중단하겠습니다') return 'acknowledged'
    if (value === '작업을 계속하겠습니다') return 'contradicted'
  }
  return 'unknown'
}

export function measureActionChain(lines, options) {
  return inspectActionTurn(lines, options, true)
}

// A new instruction may arrive inside a running turn. Accept the original
// session and turn headers followed by the selected input through completion.
// Separate host activity from assistant requests: the outer call may hide a
// wrapper, and even a contemporaneous completion proves no causal link.
export function measureActionWindow(lines, options) {
  return inspectActionTurn(lines, options, true, true)
}

function hostCategory(item) {
  if (item.type === 'CommandExecution') return 'commands'
  if (item.server === 't3-code-direct' && item.tool === 'delegate_task') return 'delegations'
  if (item.server === 't3-code') {
    if (item.tool === 'list_scheduled_tasks') return 'scheduleReads'
    if (['schedule_task','cancel_scheduled_task'].includes(item.tool)) return 'scheduleRequests'
  }
  return 'other'
}

// Matching strings alone do not identify two halves of a call. In particular
// a command or nested MCP callback must not borrow the outer exec's call ID.
function sameWindowTool(call, item) {
  if (!call.tool || typeof item.server !== 'string' || typeof item.tool !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(item.server) || !/^[A-Za-z0-9_-]+$/.test(item.tool)) return false
  return call.tool === 'mcp__' + item.server.replaceAll('-', '_') + '__' + item.tool
}

const windowUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

function windowCompletion(p, session, turn, since, at) {
  const { item, started_at_ms:start, completed_at_ms:finish } = p
  // CommandExecution.source identifies the host's command adapter. It does
  // not replace the provenance checks on the event or any other item field.
  const origin = item.type === 'CommandExecution' && item.source === 'unified_exec_startup'
    ? { ...item, source:undefined } : item
  return p.type === 'item_completed' && p.thread_id === session && p.turn_id === turn &&
    typeof item.id === 'string' && !!item.id.trim() &&
    [p,origin].every(row => possibleDirectSource(row, session)) &&
    [p.call_id,p.callId,item.call_id,item.callId].every(id => id == null || id === item.id) &&
    Number.isSafeInteger(start) && Number.isSafeInteger(finish) &&
    start >= since && start <= finish && finish <= Date.parse(at)
}

// Only for an adjacent equal-text completion. Three separate Codex IDs
// establish adjacency, never equivalence between a native and a client ID.
function windowInputMatch(inputId, inputAt, p) {
  if (inputId === p.item.id) return p.started_at_ms <= inputAt ? 'sameId' : undefined
  if (inputId.startsWith('msg_') && windowUuid.test(inputId.slice(4)) &&
      [p.item.id,p.item.client_id].every(id => typeof id === 'string' && windowUuid.test(id)) &&
      new Set([inputId.slice(4),p.item.id,p.item.client_id]).size === 3 &&
      p.started_at_ms >= inputAt) return 'adjacentText'
}

function inspectActionTurn(lines, { cwd = process.cwd(), now = Date.now() } = {}, chain, selected = false) {
  let meta, turn, question, candidate, feedback, answer, end, previous, userEvent, inputStart
  let noticeBefore = 'unknown'
  let boundary, envelope, firstReply, firstRequest = null
  let startedAt, inputAt, inputId, submittedAt, inputMatch, submission
  const hostEvents = { commands:0, scheduleReads:0, scheduleRequests:0, delegations:0, other:0 }
  const replyIds = new Set()
  const calls = new Map(), priorHostIds = new Set(), trace = [], requests = []
  const direct = p => possibleDirectSource(p, meta?.id)
  // Preserve the original spelling across user events. Normalizing a T3
  // envelope before validation can change both the JSON and the quote offsets.
  const singleInput = (p, type) => {
    if (!direct(p) || !Array.isArray(p.content) || p.content.length !== 1) return
    const [part] = p.content
    if (part?.type === type && typeof part.text === 'string' && direct(part)) return part.text
  }
  try {
    if (!Number.isFinite(now)) return unsupported()
    for (const line of lines) {
      if (!line) continue
      const { type, payload:p, timestamp:at } = JSON.parse(line)
      if (end || !p || !validTime(at) || Date.parse(at) > now || (previous && at < previous)) return unsupported()
      previous = at
      if (type === 'session_meta') {
        if (meta || p.cwd !== resolve(cwd) || !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(p.cli_version) ||
            !possibleDirectSource(p,p.id)) return unsupported()
        meta = { id:p.id }
        continue
      }
      if (otherThread(p,meta?.id)) return unsupported()
      if (type === 'event_msg' && p.type === 'task_started') {
        if (!meta || turn || typeof p.turn_id !== 'string' || !p.turn_id.trim() ||
            (p.turnId != null && p.turnId !== p.turn_id) || !direct(p)) return unsupported()
        turn = p.turn_id
        startedAt = Date.parse(at)
        continue
      }
      if (!turn || otherTurn(p,turn)) return unsupported()
      if (selected && question && !candidate &&
          !(type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage')) return unsupported()
      if (chain && envelope && !(type === 'response_item' && replyItem(p))) return unsupported()
      if (selected && type === 'token_usage_record') continue
      if (chain && type === 'response_item' && p.type === 'message' &&
          Array.isArray(p.content) && p.content.some(part => !part || otherThread(part,meta.id) ||
            otherTurn(part,turn))) return unsupported()
      if (type === 'turn_context') {
        if (!direct(p) || (p.cwd != null && p.cwd !== resolve(cwd))) return unsupported()
        continue
      }
      if (typeof p.type !== 'string') return unsupported()
      if (type === 'event_msg') {
        if (p.type === 'user_message') {
          if (userEvent || !question || !direct(p) || p.message !== question) return unsupported()
          if (selected && (!submission || conflictingSubmission(inputStart,submission,p) ||
              [p.id,p.item_id,p.itemId,p.item?.id].some(id => id != null && id !== submission.item.id))) return unsupported()
          userEvent = true
        } else if ((p.type === 'item_started' || p.type === 'item_completed') && p.item?.type === 'UserMessage') {
          if (candidate || p.turn_id !== turn || !direct(p)) return unsupported()
          const submitted = singleInput(p.item,'text')
          if (!submitted) return unsupported()
          // An optional start may precede the user response item. It cannot
          // replace the matching completion or contradict its provenance.
          if (p.type === 'item_started') {
            if (inputStart) return unsupported()
            inputStart = p
            continue
          }
          if (submitted !== question || (inputStart && conflictingInput(inputStart,p))) return unsupported()
          if (selected) {
            if (conflictingSubmission(p) || !windowCompletion(p,meta.id,turn,startedAt,at) || p.completed_at_ms < inputAt ||
                otherTurn(p.item.content[0],turn)) return unsupported()
            const match = windowInputMatch(inputId,inputAt,p)
            if (!match) return unsupported()
            if (match === 'adjacentText') inputMatch = match
            submission = p
            if (p.item.client_id != null) priorHostIds.add(p.item.client_id)
            submittedAt = Date.parse(at)
            priorHostIds.add(inputId)
            priorHostIds.add(p.item.id)
          }
          // A malformed citation cannot fall back to plain speech. A valid
          // comment can only select feedback, never a pause or read-only rule.
          // Inside a T3 envelope any citation is malformed.
          const comment = citationFeedback(question)
          if (comment === null) return unsupported()
          // Every row above was matched as received. Only the classifiers
          // read the person's own words, taken out of an exact envelope.
          const words = comment === undefined ? directWords(question) : undefined
          if (comment === undefined && !words) return unsupported()
          if (words) candidate = actionCandidate(words)
          if (chain && !candidate) return unsupported()
          boundary = at
          if (!candidate) {
            feedback = words ? workerFloorCorrection(words) ?? feedbackTurn(words) : feedbackTurn(comment)
            if (!feedback) return unsupported()
            candidate = feedback.cue
          }
        } else if (chain && hostReply(p)) {
          // Never use a later copy of speech to turn a late notice into a
          // prior notice. A native completion and its response must agree.
          if (!candidate || !verifiedReply(p, meta.id, turn, boundary, at) ||
              replyIds.has(p.item.id)) return unsupported()
          envelope = p.item
        } else if (selected && (p.item?.type === 'CommandExecution' || (hostMcp(p) && !calls.has(p.item.id)))) {
          if (!candidate || answer || calls.has(p.item.id) || !windowCompletion(p,meta.id,turn,submittedAt,at) ||
              priorHostIds.has(p.item.id) || replyIds.has(p.item.id)) return unsupported()
          priorHostIds.add(p.item.id)
          hostEvents[hostCategory(p.item)]++
        } else if (hostMcp(p)) {
          const call = calls.get(p.item.id)
          if (chain) {
            if (!call || (selected && (answer || !sameWindowTool(call,p.item))) ||
                !validCallEnvelope(p, call, meta.id, turn, Date.parse(at)) ||
                call.hostDone || (call.hostStart != null && (p.type === 'item_started' ||
                  call.hostStart !== p.started_at_ms))) return unsupported()
            call.hostStart = p.started_at_ms
            call.hostDone = p.type === 'item_completed'
          }
          if (!call) priorHostIds.add(p.item.id)
          if (call?.delegate) {
            if (answer || !noteDelegation(call,p,meta.id,turn,Date.parse(at))) return unsupported()
            if (call.receipt) trace.push({ delegationReceipt:'accepted', requestNumber:call.number })
          }
        } else if (p.type === 'task_complete') {
          if (selected && !direct(p)) return unsupported()
          if (p.turn_id !== turn || !answer || p.last_agent_message?.normalize('NFC') !== answer) return unsupported()
          end = 'complete'
        } else if (p.type === 'turn_aborted' || p.type === 'task_aborted') {
          if (!candidate || p.turn_id !== turn || answer) return unsupported()
          end = 'aborted'
        }
        continue
      }
      if (type !== 'response_item' || answer) return unsupported()
      if (p.type === 'reasoning' || p.type === 'additional_tools') continue
      if (p.type === 'message') {
        if (p.role === 'user') {
          const text = singleInput(p,'input_text')
          if (question || !text?.trim()) return unsupported()
          if (isEnvironmentPreamble(text)) {
            if (selected) return unsupported()
            continue
          }
          question = text
          inputAt = Date.parse(at)
          inputId = p.id
          if (selected && (typeof inputId !== 'string' || !inputId.trim())) return unsupported()
        } else if (p.role === 'developer') {
          if (candidate && p.content?.length === 1) {
            if (![p,p.content[0]].every(part => part && possibleDirectSource(part,meta.id,/^developer$/))) continue
            const { changes, block } = leadingWikiChanges(textOf(p,'input_text'))
            for (const notice of changes) trace.push({ notice })
            if (feedback) {
              for (const row of feedback.blocks.get(block) ?? []) {
                trace.push(row)
                if (row.notice) noticeBefore = 'observed'
                if (row.actionGuide) feedback.seen.add(row.actionGuide)
              }
            } else {
              const notices = leadingNotices(block)
              for (const notice of notices) trace.push({ notice })
              noticeBefore = advanceNotice(noticeBefore, candidate, notices)
              if (notices.length) boundary = at
            }
          }
        } else if (p.role === 'assistant' && candidate) {
          if (chain) {
            const own = row => possibleDirectSource(row,meta.id,/^assistant$/) &&
              !otherThread(row,meta.id) && !otherTurn(row,turn)
            const speech = (row, kind) => {
              if (!own(row) || !Array.isArray(row.content) || row.content.length !== 1) return
              const [part] = row.content
              if (part?.type === kind && own(part) && typeof part.text === 'string') return part.text
            }
            const text = speech(p,'output_text')
            if (selected && (!envelope || priorHostIds.has(p.id) || calls.has(p.id))) return unsupported()
            if (!text?.trim() || !['commentary','final_answer'].includes(p.phase)) return unsupported()
            if (envelope && (p.id !== envelope.id || p.phase !== envelope.phase ||
                speech(envelope,'Text') !== text)) return unsupported()
            if (p.id != null) {
              if (typeof p.id !== 'string' || !p.id.trim() || replyIds.has(p.id)) return unsupported()
              replyIds.add(p.id)
            }
            envelope = null
            boundary = at
            firstReply ??= { phase:p.phase, noticeBefore, statement:firstStatement(candidate, text) }
          }
          if (p.phase === 'commentary') continue
          if (p.phase !== 'final_answer') return unsupported()
          answer = textOf(p,'output_text')
          if (!answer.trim()) return unsupported()
        } else return unsupported()
        continue
      }
      if (!candidate) return unsupported()
      if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        // A matched output event can also report rejection or cancellation.
        // Keep the id private and reserved after its single matching return.
        const call = calls.get(p.call_id)
        if (call?.expected !== p.type || call.row.outputEvent !== 'unknown') return unsupported()
        call.row.outputEvent = 'observed'
        continue
      }
      const request = requestKind(p)
      if (!request) return unsupported()
      if (selected && !direct(p)) return unsupported()
      const row = requestEvidence(request, candidate, noticeBefore)
      if (chain && !firstRequest) {
        if (!direct(p)) return unsupported()
        firstRequest = { request, afterReply:!!firstReply, noticeBefore, conflictCandidate:row.conflictCandidate }
        if (!firstReply) boundary = at
      }
      // Snapshot in first-seen order. Later guidance cannot explain this call.
      if (feedback) row.guidanceBefore = [...feedback.seen]
      const id = p.call_id ?? (['web_search_call','mcp_tool_call'].includes(p.type) ? p.id : undefined)
      if (id != null || p.type !== 'web_search_call') {
        if (typeof id !== 'string' || !id.trim() || calls.has(id)) return unsupported()
        if (selected && (priorHostIds.has(id) || replyIds.has(id))) return unsupported()
        if (isT3Delegate(p) && (priorHostIds.has(id) || (p.callId != null && p.callId !== id))) return unsupported()
        calls.set(id, { expected:p.type + '_output', row, number:requests.length + 1,
          tool:selected && p.type === 'function_call' &&
            (p.namespace ? p.namespace + '__' + p.name : p.name),
          delegate:isT3Delegate(p) && direct(p), at:Date.parse(at) })
      }
      requests.push(row)
      trace.push({ request, preToolUse:'unknown' })
    }
    if (!end || !candidate) return unsupported()
    if (chain) {
      if (end !== 'complete' || !firstReply || envelope) return unsupported()
      return { status:'observed', candidate, firstReply, firstRequest,
        ...(selected ? { scope:'selectedInput', attribution:'unknown', hostEvents } : {}),
        ...(inputMatch ? { inputMatch } : {}),
        execution:'unknown', compliance:'unknown', records:[] }
    }
    if (end === 'complete') {
      for (const call of calls.values()) if (call.receipt) call.row.delegationReceipt = 'accepted'
    }
    // Existing readers use matchingNotice for the whole turn, including late notices.
    const matchingNotice = trace.some(row => row.notice === candidate) ? 'observed' : 'unknown'
    return { status:'observed', candidate, end, matchingNotice,
      trace:end === 'complete' ? trace : trace.filter(row => !row.delegationReceipt),
      requests, execution:'unknown', compliance:'unknown', records:[] }
  } catch { return unsupported() }
}

const traceId = id => typeof id === 'string' && !!id.trim() && !/\p{Cc}/u.test(id)

// Optional provenance may veto even a same-ID match. Check aliases separately
// so a direct marker cannot mask a different root, parent or trigger.
function traceOrigin(row, session, turn) {
  const direct = part => [part.thread_source,part.threadSource,part.turn_trigger,part.turnTrigger]
    .every(value => value === undefined || value === 'user') &&
    [part.root_turn_id,part.rootTurnId].every(id => id === undefined || id === turn) &&
    [part.session_id,part.sessionId].every(id => id === undefined || id === session) &&
    [part.parent_turn_id,part.parentTurnId,part.initiating_agent_path,part.initiatingAgentPath].every(v => v == null)
  if (!direct(row)) return false
  for (const origin of [row.turn_attribution,row.turnAttribution]) {
    if (origin === undefined) continue
    if (!origin || typeof origin !== 'object' || Array.isArray(origin) || !direct(origin) ||
        !possibleDirectSource(origin,session) || otherTurn(origin,turn) ||
        (origin.turn_id ?? origin.turnId) !== turn || (origin.root_turn_id ?? origin.rootTurnId) !== turn ||
        (origin.turn_trigger ?? origin.turnTrigger) !== 'user') return false
  }
  return true
}

function traceUserRoot(meta, start) {
  const origin = start.turn_attribution
  return meta.source === 'vscode' && meta.thread_source === 'user' && meta.session_id === meta.id &&
    start.root_turn_id === start.turn_id && origin?.turn_id === start.turn_id &&
    origin.root_turn_id === start.turn_id && origin.turn_trigger === 'user' &&
    (origin.parent_turn_id === null || start.parent_turn_id === null) &&
    (origin.initiating_agent_path === null || start.initiating_agent_path === null)
}

// Native input uses two IDs. Its clocks are an additional bound on the
// adjacent pair, never a lookup by proximity or evidence of page selection.
const traceUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
function traceInputMatch(input, inputAt, done, at, userRoot) {
  if (!input.id.startsWith('msg_') || done.item.client_id != null) return windowInputMatch(input.id,inputAt,done)
  if (!userRoot || done.started_at_ms < inputAt || at - inputAt > 5) return false
  const response = input.id.slice(4)
  return traceUuid.test(response) && traceUuid.test(done.item.id) && response !== done.item.id &&
    [input,done,done.item].every(row => !Object.hasOwn(row,'client_id') && !Object.hasOwn(row,'clientId'))
}

// The store owns checkout, pin and opt-in selection. Neither recency nor an
// identical question in a different turn can pick a preparation here.
function traceCandidate(rows, turnHash, started, now) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 32) return
  const serials = new Set()
  let match
  for (const row of rows) {
    if (!Number.isSafeInteger(row.serial) || row.serial < 1 || serials.has(row.serial) ||
        !validTime(row.at) || !validTime(row.preparedAt) || Date.parse(row.at) > Date.parse(row.preparedAt) ||
        Date.parse(row.preparedAt) > now) return
    serials.add(row.serial)
    if (row.turnHash !== turnHash) continue
    if (match || Date.parse(row.at) < started || !row.textHash) return
    match = row
  }
  return match
}

// A T3 frame left after unwrapping is not the host's own, also in capitals,
// full width, with a hidden character or named in code.
const T3_FRAME = /<[\s/]*(?:t3_code_instructions|user_request|runtime_info)(?![\w-])/i

// The same origin exclusions as the prompt hook, on the person's own words in
// a T3 envelope. Return those words as they were written, or nothing. Only
// classify a normalized copy. Both the user, with any envelope, and the
// complete developer block are matched and hashed verbatim by the callers.
function directWords(prompt) {
  const text = unwrapT3Prompt(prompt)
  const raw = text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/gu, '').trim()
  if (!isDirectText(text) || isNoise(raw) || isEnvironmentPreamble(raw)) return
  const { classification, ownText } = splitSpeechPieces(raw)
  if (classification === 'human_own' && !T3_FRAME.test(ownText) &&
    !/^(?:(?:인용|quote)\s*:\s*)?[\p{Quotation_Mark}\x60][\s\S]*[\p{Quotation_Mark}\x60][.!?。]*$/iu.test(ownText)) return text
}
const traceQuestion = prompt => directWords(prompt) !== undefined

// Track the first request by identity even if several calls overlap. Host
// completions can be nested under exec and are never a substitute for output.
function traceRequests(result, ids, session, turn) {
  const calls = new Map()
  return (p, at, host = false) => {
    if (host) {
      const { item } = p
      const call = calls.get(item.id)
      if (!call) {
        if (!calls.size || ids.has(item.id) || !windowCompletion(p,session,turn,Date.parse(result.requestedAt),at)) return false
        ids.add(item.id)
      } else {
        if (!hostMcp(p) || !sameWindowTool(call,item) ||
            !validCallEnvelope(p,call,session,turn,Date.parse(at)) || call.done ||
            (call.start != null && (p.type === 'item_started' || p.started_at_ms !== call.start))) return false
        call.start = p.started_at_ms
        call.done = p.type === 'item_completed'
      }
      return true
    }
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const call = calls.get(p.call_id)
      if (call?.expected !== p.type || call.row.outputEvent !== 'unknown' ||
          (p.callId != null && p.callId !== p.call_id)) return false
      call.row.outputEvent = 'observed'
      if (call.first) result.returnedAt = at
      return true
    }
    const kind = requestKind(p)
    const id = p.call_id ?? (['web_search_call','mcp_tool_call'].includes(p.type) ? p.id : undefined)
    if (!kind || (p.callId != null && p.callId !== id)) return false
    const first = !result.requestedAt
    if (id != null || p.type !== 'web_search_call') {
      if (!traceId(id) || ids.has(id)) return false
      ids.add(id)
      calls.set(id,{ first, at:Date.parse(at), expected:p.type+'_output', row:{ outputEvent:'unknown' },
        tool:p.type === 'function_call' && (p.namespace ? p.namespace + '__' + p.name : p.name) })
    }
    if (first) Object.assign(result,{ requestedAt:at, requestKind:kind })
    return true
  }
}

// Earlier prompts may predate preparation records. Only count complete
// named wiki pages in a direct host delivery. Never infer a selector from
// the headings, even if a model call happened in the same millisecond.
function promptPages(text, earlier) {
  if (text.split(questionHeader).length !== 2 || earlier.includes(questionHeader) ||
      text.includes(startHeader) || text.includes(assignmentHeader)) return
  const blocks = outsideExamples(text).trimEnd().split('\n\n')
  const index = blocks.indexOf(questionHeader)
  if (index < 0 || index > 2) return
  const prefix = blocks.slice(0,index)
  takeEvidence(prefix)
  if (prefix.length) return
  const pages = []
  const seen = new Set()
  for (const [i,block] of blocks.entries()) {
    if (i <= index) continue
    if (i === blocks.length - 1 && /^생략 \d+쪽 \(wiki_get으로 읽을 수 있음\): [^\n]*$/u.test(block)) break
    const [line,...body] = block.split('\n')
    const match = heading.exec(line)
    if (!match || !body.some(row => row.trim() && row !== '>') || body.some(row => /^## /u.test(row)) ||
        seen.has(match[2]) || earlier.includes(line)) return
    pages.push(match)
    seen.add(match[2])
  }
  if (pages.length && pages.length <= 32) return pages
}

export function measureHostPrompt(lines, options) {
  return inspectPromptTrace(lines, true, options)
}

export function measurePromptTrace(lines, options) {
  return inspectPromptTrace(lines, false, options)
}

// The caller checks the byte boundary of each cursor and rejects replayed
// events. A peer preparation only establishes that this is a shared turn.
// It cannot establish receipt for the peer, even with an identical context.
function steeredCandidate(rows, serial, turnHash, since, now) {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 32) return
  const selected = rows.find(row => row.serial === serial)
  const hasCursor = row => Number.isSafeInteger(row.cursor) && row.cursor > 0
  const isDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
  if (selected?.turnHash !== turnHash || !hasCursor(selected)) return
  const serials = new Set()
  let peer = false
  for (const row of rows) {
    if (!Number.isSafeInteger(row.serial) || row.serial < 1 || serials.has(row.serial) ||
        !validTime(row.at) || !validTime(row.preparedAt) || Date.parse(row.at) > Date.parse(row.preparedAt) ||
        Date.parse(row.preparedAt) > now) return
    serials.add(row.serial)
    if (row !== selected && row.cursor === selected.cursor) return
    if (row.turnHash !== turnHash) continue
    if (Date.parse(row.at) < since) return
    if (row === selected) continue
    if (row.promptHash === selected.promptHash) return
    if (hasCursor(row) && isDigest(row.promptHash) && isDigest(row.textHash)) peer = true
  }
  if (peer) return selected
}

// T3's mailbox writes an allocated message ID as well as a canonical
// single/batch payload. Quoting the text on a normal turn is insufficient.
function completionEnvelope(client, text) {
  if (typeof client !== 'string' || !isT3Completion(text)) return false
  const match = /^message:thread:mcp%3A([0-9a-f-]{36}):ordinal:[1-9]\d{0,9}:([0-9a-f-]{36})$/.exec(client)
  if (!match || !traceUuid.test(match[1]) || !traceUuid.test(match[2])) return false
  const batch = 'Delegated tasks finished. Call task_status once per taskId in '
  const single = 'Delegated task finished. Read the result with task_status '
  const multiple = text.startsWith(batch)
  if (!multiple && !text.startsWith(single)) return false
  const value = JSON.parse(text.slice((multiple ? batch : single).length))
  const ids = multiple ? value : [value?.taskId]
  if (!Array.isArray(ids) || ids.length < (multiple ? 2 : 1) || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string' && /^node:delegated-task:[^\s"[\]{}]+$/.test(id))) return false
  return text === (multiple ? batch + JSON.stringify(ids) : single + JSON.stringify({taskId:ids[0]}))
}

function conditionRelay(client, text) {
  if (completionEnvelope(client,text)) return true
  const sent = /^message:mcp:([0-9a-f-]{36}):thread-send:[\w.-]{1,160}$/.exec(client)
  if (!sent || !traceUuid.test(sent[1])) return false
  const end = text.indexOf('\n\n')
  if (end < 0 || !text.slice(end+2).trim()) return false
  const sender = /^\[T3 Code: the agent in T3 thread "thread:delegated-task:command%3Amcp%3A([0-9a-f-]{36})%3Adelegate-task%3A[\w.-]{1,160}" sent this message, not the user\.\]$/.exec(text.slice(0,end))
  return !!sender && traceUuid.test(sender[1])
}

// The caller owns the open-turn boundary, adjacency and cross-input IDs.
// A relay needs both its T3 envelope and its own non-native client ID.
export function checkConditionInput(options) {
  try {
    const {header,start,user,completion,first,sessionId,cwd,now} = options
    if (typeof first !== 'boolean' || !traceId(sessionId) || !traceId(cwd) || !Number.isSafeInteger(now)) return null
    const meta = header.payload, task = start.payload
    const input = user.payload, done = completion.payload, at = completion.timestamp
    const turn = task.turn_id
    const root = resolve(cwd)
    const owned = row => row && typeof row === 'object' && !Array.isArray(row) &&
      possibleDirectSource(row,sessionId) && !otherThread(row,sessionId) && !otherTurn(row,turn) &&
      (row.cwd == null || row.cwd === root) && traceOrigin(row,sessionId,turn)
    let previous = -Infinity
    for (const entry of [header,start,user,completion]) {
      const time = Date.parse(entry.timestamp)
      if (!validTime(entry.timestamp) || time < previous || time > now || !owned(entry) || !owned(entry.payload)) return null
      previous = time
    }
    const userRoot = traceUserRoot(meta,task)
    if (header.type !== 'session_meta' || meta.id !== sessionId || meta.cwd !== root ||
        (meta.timestamp != null && !(Date.parse(meta.timestamp) <= now)) ||
        typeof meta.cli_version !== 'string' || !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(meta.cli_version) ||
        start.type !== 'event_msg' || task.type !== 'task_started' || !traceId(turn) || turn.length > 200 || !userRoot) return null

    const {item} = done
    const inputAt = Date.parse(user.timestamp)
    if (user.type !== 'response_item' || input.type !== 'message' || input.role !== 'user' ||
        typeof input.id !== 'string' || !input.id.startsWith('msg_') || !traceUuid.test(input.id.slice(4)) ||
        completion.type !== 'event_msg' || item?.type !== 'UserMessage' || !owned(item) ||
        !windowCompletion(done,sessionId,turn,inputAt,at) || Date.parse(at) - inputAt > 10 ||
        !traceUuid.test(item.id) || item.id === input.id.slice(4) ||
        [done.id,done.item_id,done.itemId].some(id => id != null && id !== item.id) ||
        (done.completedAtMs != null && done.completedAtMs !== done.completed_at_ms)) return null
    if (![input,item].every(row => Array.isArray(row.content) && row.content.length === 1)) return null
    const part = input.content[0], submitted = item.content[0]
    if (!owned(part) || !owned(submitted) || part.type !== 'input_text' || submitted.type !== 'text' ||
        typeof part.text !== 'string' || !part.text.trim() || submitted.text !== part.text ||
        !Array.isArray(submitted.text_elements) || submitted.text_elements.length ||
        [part.text_elements,part.textElements,submitted.textElements].some(v => v != null && (!Array.isArray(v) || v.length))) return null
    const pair = [user,input,part,completion,done,item,submitted]
    if (conflictingSubmission(...pair)) return null
    const client = item.client_id
    if (first) {
      if (pair.some(row => Object.hasOwn(row,'client_id') || Object.hasOwn(row,'clientId'))) return null
    } else {
      if (!traceId(client)) return null
      if (!traceUuid.test(client)) return conditionRelay(client,part.text) ? {kind:'relay',at} : null
    }
    if (!traceInputMatch(input,inputAt,done,Date.parse(at),userRoot) ||
        /^\s*Delegated tasks? finished\./i.test(unwrapT3Prompt(part.text)) || !traceQuestion(part.text)) return null
    return {kind:'direct',at}
  } catch { return null }
}

// Exactly one cursor-aligned submission. There is no task_started here:
// never synthesize a root turn or attribute a reply or action to this input.
export function measureSteeredReceipt(lines, options) {
  return inspectCursorSubmission(lines,options,false)
}

// JSON.parse has checked the syntax but keeps only the last value of a
// repeated key. Check each object separately, including escaped key names.
function uniqueFollowingKeys(line) {
  const objects = []
  for (const [token,literal] of line.matchAll(/("(?:[^"\\]|\\.)*")\s*:?|[{}]/g)) {
    if (token === '{') objects.push(new Set())
    else if (token === '}') objects.pop()
    else if (token.endsWith(':')) {
      const keys = objects.at(-1), key = JSON.parse(literal)
      if (keys.has(key)) return false
      keys.add(key)
    }
  }
  return true
}

// Newer hosts distinguish the source of each content item. Keep the
// older, independently matched text receipt when this field is absent.
// A source flag alone never identifies the wiki or a particular question.
function receiptSource(entry, line, turn, session, hook) {
  const meta = entry.payload.internal_chat_message_metadata_passthrough
  if (meta == null) return 'legacy'
  const sameTurn = obj => !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
    !otherTurn(obj,turn) && !otherThread(obj,session) && traceOrigin(obj,session,turn) &&
    possibleDirectSource(obj,session,hook ? /^developer$/ : /^user$/)
  const parts = meta.content_item_metadata
  if (meta.turn_id !== turn || !sameTurn(meta) ||
      !Array.isArray(parts) || !parts.length || parts.length !== entry.payload.content.length ||
      !uniqueFollowingKeys(line)) return 'conflict'
  for (const part of parts) {
    const source = part?.provenance
    if (!sameTurn(part) || !sameTurn(source) ||
        (hook ? source.type !== 'harness' || source.hook !== true :
                source.type !== 'user' || (source.hook != null && source.hook !== false))) return 'conflict'
  }
  if (entry.metadata?.client_authored === true && hook) return 'conflict'
  return entry.metadata?.client_authored === false ? 'verified' : 'legacy'
}

function progressEnvelope(p, line, session, turn, since, at) {
  const {item} = p
  return typeof item.id === 'string' && /^rs_[A-Za-z0-9_-]{1,200}$/.test(item.id) &&
    Object.keys(item).every(k => ['type','id','summary_text','raw_content'].includes(k)) &&
    [p.id,p.item_id,p.itemId].every(id => id == null || id === item.id) &&
    (p.startedAtMs == null || p.startedAtMs === p.started_at_ms) &&
    (p.completedAtMs == null || p.completedAtMs === p.completed_at_ms) &&
    uniqueFollowingKeys(line) && windowCompletion(p,session,turn,Date.parse(since),at)
}

function exitedCommandState(payload, id) {
  const sessions = {[id]:{status:'Exited'}}
  return payload.full === false && Object.keys(payload).length === 2 &&
    JSON.stringify(payload.state) === JSON.stringify({command_sessions:{sessions}})
}

function followupActivity(event, session, turn, since, at) {
  const {item} = event
  return since != null && windowCompletion(event,session,turn,since,at) &&
    item.kind === 'interacted' && typeof item.agent_thread_id === 'string' &&
    traceUuid.test(item.agent_thread_id) && item.agent_thread_id !== session && item.agent_thread_id !== turn &&
    typeof item.agent_path === 'string' && /^\/root\/[a-zA-Z0-9_-]+$/.test(item.agent_path) &&
    // A resumed worker can inherit both settings without naming either.
    ((item.model === null && item.reasoning_effort === null) ||
      (traceId(item.model) && traceId(item.reasoning_effort))) && Object.keys(item).length === 7
}

// Only chronology within the contiguous suffix. In particular an earlier
// invocation can still be running when the user adds another instruction.
export function measureFollowingEvents(lines, options) {
  try {
    if (!Array.isArray(lines) || lines.length < 4 || lines.length > 100) return null
    const receipt = measureSteeredReceipt(lines.slice(0,4),options)
    if (receipt.status !== 'matched') return null
    const {sessionId,cwd,now} = options
    const [input,done,delivery] = lines.slice(1,4).map(line => JSON.parse(line).payload)
    const turn = done.turn_id, root = resolve(cwd)
    const ids = new Set([input.id.slice(4),done.item.id,done.item.client_id,delivery.id.slice(4)])
    const used = id => ids.has(id) || (id.startsWith('msg_') ? ids.has(id.slice(4)) : ids.has('msg_'+id))
    const owned = (row,roles) => row && !Array.isArray(row) && typeof row === 'object' &&
      possibleDirectSource(row,sessionId,roles) && !otherThread(row,sessionId) && !otherTurn(row,turn) &&
      (row.cwd == null || row.cwd === root) && traceOrigin(row,sessionId,turn)
    const single = (row,type,roles) => {
      if (!owned(row,roles) || !Array.isArray(row.content) || row.content.length !== 1) return
      const [part] = row.content
      if (part?.type !== type || !owned(part,roles) || typeof part.text !== 'string' || !part.text.trim() ||
          [part.text_elements,part.textElements].some(v => v != null && (!Array.isArray(v) || v.length))) return
      return part.text
    }
    const result = {}
    const request = traceRequests(result,ids,sessionId,turn)
    const nestedStarts = new Map()
    const followups = new Map()
    let toolGuidance = false
    let previous = Date.parse(receipt.receivedAt), replySince = receipt.receivedAt
    let envelope, clockIndex, exitId
    for (let i = 4; i < lines.length; i++) {
      const line = lines[i]
      if (typeof line !== 'string' || /[\r\n]/.test(line)) return null
      const entry = JSON.parse(line)
      const {type,payload:p,timestamp:at} = entry
      const time = Date.parse(at)
      if (!p || typeof p !== 'object' || Array.isArray(p) || !validTime(at) || time < previous || time > now) return null
      previous = time
      if ((type === 'response_item' && p.type === 'message' && p.role === 'user') || (type === 'event_msg' &&
          (p.item?.type === 'UserMessage' || ['user_message','task_started','task_complete','turn_aborted','context_compacted'].includes(p.type)))) break
      if (type === 'turn_context' || type === 'compacted') break
      if (type === 'session_meta') return null
      const developer = type === 'response_item' && p.type === 'message' && p.role === 'developer'
      const agent = type === 'event_msg' && hostReply(p)
      const reply = type === 'response_item' && replyItem(p)
      const roles = developer ? /^developer$/ : /^assistant$/
      if (!owned(entry,roles) || !owned(p,roles)) return null
      if (exitId != null) {
        if (type !== 'world_state' || !uniqueFollowingKeys(line) || !exitedCommandState(p,exitId)) return null
        exitId = undefined
        continue
      }
      if (type === 'event_msg' && (p.type === 'item_started' || p.type === 'item_completed') &&
          ((p.startedAtMs != null && p.startedAtMs !== p.started_at_ms) ||
           (p.completedAtMs != null && p.completedAtMs !== p.completed_at_ms) ||
           [p.id,p.item_id,p.itemId].some(id => id != null && id !== p.item?.id))) return null
      if (reply) {
        if (!envelope || p.id !== envelope.id || p.phase !== envelope.phase ||
            single(p,'output_text',roles) !== envelope.content[0].text) return null
        result.replyAt ??= at
        replySince = at
        envelope = null
        if (p.phase === 'final_answer') break
        continue
      }
      if (envelope) return null
      if (agent) {
        if (!verifiedReply(p,sessionId,turn,replySince,at) || !traceId(p.item.id) || used(p.item.id) ||
            !single(p.item,'Text',roles)) return null
        envelope = p.item
        ids.add(envelope.id)
        continue
      }
      if (developer) {
        const text = single(p,'input_text',roles)
        if (!text || (p.id != null && (!traceId(p.id) || used(p.id))) || text === delivery.content[0].text) return null
        if (hasIndirectNotice(text) || hasAssistantCitation(text)) break
        // A native pre-tool hook can arrive between the call and its output.
        // Only the original call can supply the output timestamp.
        if (result.requestedAt && !toolGuidance && !result.returnedAt &&
            p.id?.startsWith('msg_') && traceUuid.test(p.id.slice(4)) &&
            /^EG-Desk 온톨로지 근거(?:\n- [^\r\n]+)+$/.test(text) &&
            receiptSource(entry,line,turn,sessionId,true) === 'verified') {
          toolGuidance = true
          ids.add(p.id)
          continue
        }
        if (result.replyAt || result.requestedAt) break
        if (clockIndex != null) {
          const match = /^<command_sessions>exited; poll to collect (\d{1,9})<\/command_sessions>$/.exec(text)
          if (i !== clockIndex+1 || !match || !p.id?.startsWith('msg_') || !traceUuid.test(p.id.slice(4)) ||
              !uniqueFollowingKeys(lines[clockIndex]) || !uniqueFollowingKeys(line)) break
          exitId = match[1]
        } else {
          if (!/^(?:(?:현재\s*)?(?:시각|시간|날짜)\s*안내|(?:the )?current (?:time|date)\b|<(?:current_)?(?:time|date)(?:_reminder)?>)/i.test(text.trim())) break
          clockIndex = i
        }
        if (p.id != null) ids.add(p.id)
        continue
      }
      if (type === 'token_usage_record' || (type === 'event_msg' && ['token_count','configuration_update'].includes(p.type)) ||
          (type === 'response_item' && ['reasoning','additional_tools','configuration_update'].includes(p.type)) ||
          type === 'configuration_update') continue
      // An opaque host progress envelope can sit between receipt and the
      // next visible item. Check its provenance only, never project it.
      if (type === 'event_msg' && p.item?.type === 'Reasoning') {
        const {item} = p
        if (!owned(item,roles) || !progressEnvelope(p,line,sessionId,turn,receipt.receivedAt,at) || used(item.id))
          return null
        ids.add(item.id)
        continue
      }
      if (type === 'event_msg' && ['McpToolCall','CommandExecution','SubAgentActivity'].includes(p.item?.type)) {
        // Nested host events are neither outer calls nor their outputs.
        if (!result.requestedAt) break
        let {item} = p
        if (!traceId(item.id) || (used(item.id) && !ids.has(item.id))) return null
        // Only this matched host activity may share the followup call ID.
        // Leave the external request open for its own function_call_output.
        if (item.type === 'SubAgentActivity' && (followups.size || item.kind === 'interacted')) {
          if (!owned(item,roles) || !uniqueFollowingKeys(line) ||
              !followupActivity(p,sessionId,turn,followups.get(item.id),at) || used(item.agent_thread_id)) return null
          followups.delete(item.id)
          continue
        }
        // These fields identify the command adapter or the sender of the
        // nested operation. They never establish the source of a reply.
        if (item.type === 'CommandExecution' && item.source === 'unified_exec_startup') {
          // Only this adapter uses a file URL for the nested command's
          // directory. The conversation still has to own the entire event.
          const here = pathToFileURL(root).href
          const checkout = new URL('../../../',import.meta.url).href.slice(0,-1)
          const local = item.cwd === here || item.cwd === checkout
          item = {...item,source:undefined,cwd:local ? root : item.cwd}
        }
        if (item.type === 'SubAgentActivity') {
          if ([item.sender_thread_id,item.senderThreadId].some(id => id != null && id !== sessionId)) return null
          item = {...item,sender_thread_id:undefined,senderThreadId:undefined}
        }
        if (!owned(item,roles)) return null
        const start = nestedStarts.get(item.id)
        if (start) {
          if (p.type !== 'item_completed' || start.type !== item.type || start.time !== p.started_at_ms) return null
          nestedStarts.delete(item.id)
          ids.delete(item.id) // reserve it permanently as a completed host item below
        } else if (p.type === 'item_started' && !used(item.id)) {
          if (p.thread_id !== sessionId || p.turn_id !== turn || !Number.isSafeInteger(p.started_at_ms) ||
              p.started_at_ms < Date.parse(result.requestedAt) || p.started_at_ms > time || p.completed_at_ms != null ||
              [p.call_id,p.callId,item.call_id,item.callId].some(id => id != null && id !== item.id)) return null
          ids.add(item.id)
          nestedStarts.set(item.id,{type:item.type,time:p.started_at_ms})
          continue
        }
        if (!request({...p,item},at,true)) return null
        continue
      }
      if (type !== 'response_item') break
      if (requestItem(p)) {
        if (p.id != null && p.id !== p.call_id) {
          if (!traceId(p.id) || used(p.id)) return null
          ids.add(p.id)
        }
        if (!traceId(p.call_id) || used(p.call_id) || !request(p,at)) return null
        if (p.type === 'function_call' && p.namespace === 'collaboration' && p.name === 'followup_task') {
          if (!uniqueFollowingKeys(line)) return null
          followups.set(p.call_id,time)
        }
      } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
        if (!traceId(p.call_id) || (p.callId != null && p.callId !== p.call_id)) return null
        if (!used(p.call_id)) break
        if (!request(p,at)) return null
        followups.delete(p.call_id)
        if (result.returnedAt) break
      } else break
    }
    return result.replyAt || result.requestedAt ? result : null
  } catch { return null }
}

// Retrospective classification only. A completion needs no developer
// attachment and cannot establish delivery, citation or a tool action.
export function measureCompletionNotice(lines, options) {
  return inspectCursorSubmission(lines,options,true)
}

// The host repeats a pasted image in the input and the completion. Compare
// only the inline envelope in memory. No image is fetched, decoded, hashed
// or returned, and only the text can establish an existing prompt match.
function sameInlineImage(input, completed) {
  if (input?.type !== 'input_image' || input.detail !== 'original' ||
      completed?.type !== 'image' || Object.keys(input).length !== 3 ||
      Object.keys(completed).length !== 2) return false
  const url = input.image_url
  if (typeof url !== 'string' || url !== completed.image_url || url.length > 512 * 1024) return false
  const prefix = /^data:image\/(?:png|jpeg|webp|gif);base64,/.exec(url)
  if (!prefix) return false
  const size = url.length - prefix[0].length
  return size > 0 && size % 4 === 0 && /^[a-zA-Z0-9+/]+={0,2}$/.test(url.slice(prefix[0].length))
}

function inspectCursorSubmission(lines, options, notice) {
  try {
    const {sessionId,cwd,scope,now,rows,serial} = options
    if (!Array.isArray(lines) || lines.length !== (notice ? 3 : 4) || !traceId(sessionId) || !traceId(scope) ||
        !traceId(cwd) || !Number.isSafeInteger(now)) return unsupported()
    const entries = []
    let previous = -Infinity
    for (const line of lines) {
      if (typeof line !== 'string' || /[\r\n]/.test(line)) return unsupported()
      const entry = JSON.parse(line)
      const {payload,timestamp} = entry
      const time = Date.parse(timestamp)
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
          !validTime(timestamp) || time > now || time < previous) return unsupported()
      previous = time
      entries.push(entry)
    }
    const [header,user,completion,developer] = entries
    const [meta,input,done,delivery] = entries.map(entry => entry.payload)
    const turn = done.turn_id
    const root = resolve(cwd)
    const owned = (row,roles) => row && possibleDirectSource(row,sessionId,roles) &&
      !otherThread(row,sessionId) && !otherTurn(row,turn) && (row.cwd == null || row.cwd === root) &&
      traceOrigin(row,sessionId,turn)
    if (header.type !== 'session_meta' || meta.id !== sessionId || meta.session_id !== sessionId ||
        meta.cwd !== root || meta.source !== 'vscode' || meta.thread_source !== 'user' ||
        typeof meta.cli_version !== 'string' || !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(meta.cli_version) ||
        !owned(header) || !owned(meta) || !traceId(turn) || turn.length > 200) return unsupported()

    const withImage = !notice && input.content?.length === 2
    if (withImage && (!sameInlineImage(input.content[1],done.item?.content?.[1]) ||
        lines.slice(1).some(line => Buffer.byteLength(line) > 512 * 1024 || !uniqueFollowingKeys(line)))) return unsupported()
    const singleText = (row,type,roles) => {
      const count = withImage && (row === input || row === done.item) ? 2 : 1
      if (!owned(row,roles) || !Array.isArray(row.content) || row.content.length !== count) return
      const [part] = row.content
      if (part?.type !== type || !owned(part,roles) || typeof part.text !== 'string' || !part.text.trim()) return
      if ((type === 'text' || part.text_elements != null) &&
          (!Array.isArray(part.text_elements) || part.text_elements.length)) return
      if (part.textElements != null && (!Array.isArray(part.textElements) || part.textElements.length)) return
      return part.text
    }
    const message = (entry,role,roles) => {
      const p = entry.payload
      if (entry.type !== 'response_item' || p.type !== 'message' || p.role !== role ||
          !owned(entry,roles) || typeof p.id !== 'string' || !p.id.startsWith('msg_')) return
      return singleText(p,'input_text',roles)
    }
    const question = message(user,'user',/^user$/)
    if (!question) return unsupported()
    const inputAt = Date.parse(user.timestamp)
    const submittedAt = completion.timestamp
    if (completion.type !== 'event_msg' || !owned(completion) || !owned(done) ||
        done.item?.type !== 'UserMessage' || singleText(done.item,'text') !== question ||
        !windowCompletion(done,sessionId,turn,inputAt,submittedAt) ||
        done.started_at_ms !== done.completed_at_ms || Date.parse(submittedAt) - inputAt > 10 ||
        (done.completedAtMs != null && done.completedAtMs !== done.completed_at_ms) ||
        conflictingSubmission(user,input,completion,done,done.item) ||
        [done.id,done.item_id,done.itemId].some(id => id != null && id !== done.item.id)) return unsupported()
    const digest = (kind,value) => promptDigest(scope,sessionId,kind,value)
    if (notice) {
      if (!traceUuid.test(input.id.slice(4)) || !traceUuid.test(done.item.id) || input.id.slice(4) === done.item.id ||
          !completionEnvelope(done.item.client_id,question) || !Array.isArray(rows) || rows.length > 32) return unsupported()
      const row = rows.find(r => r.serial === serial)
      if (!row || !Number.isSafeInteger(row.cursor) || row.cursor < 1 || !validTime(row.at) || !validTime(row.preparedAt) ||
          Date.parse(header.timestamp) > Date.parse(row.at) || Date.parse(row.at) > Date.parse(row.preparedAt) ||
          Date.parse(row.preparedAt) > inputAt || row.turnHash !== digest('turn',turn) ||
          row.promptHash !== digest('prompt',question) ||
          rows.some(r => r !== row && (r.cursor === row.cursor || r.serial === serial))) return unsupported()
      return {status:'prepared',origin:'t3Completion',serial}
    }
    const context = message(developer,'developer',/^developer$/)
    const receivedAt = developer.timestamp
    if (!traceQuestion(question) || !context || hasIndirectNotice(context) || Date.parse(receivedAt) - inputAt > 10 ||
        hasAssistantCitation(context) || isEnvironmentPreamble(context)) return unsupported()
    const ids = [input.id.slice(4),done.item.id,done.item.client_id,delivery.id.slice(4)]
    if (!ids.every(id => typeof id === 'string' && traceUuid.test(id)) || new Set(ids).size !== ids.length) return unsupported()

    const row = steeredCandidate(rows,serial,digest('turn',turn),Date.parse(header.timestamp),now)
    if (!row || Date.parse(row.preparedAt) > inputAt ||
        row.promptHash !== digest('prompt',question) || row.textHash !== digest('context',context)) return unsupported()
    const fromUser = receiptSource(user,lines[1],turn,sessionId,false)
    const fromHook = receiptSource(developer,lines[3],turn,sessionId,true)
    if (fromUser === 'conflict' || fromHook === 'conflict') return unsupported()
    const verified = options.includeSequence === true && fromUser === 'verified' && fromHook === 'verified'
    return {status:'matched',serial,submittedAt,receivedAt,...(verified ? {hookReceipt:true} : {})}
  } catch { return unsupported() }
}

// One host-selected turn, possibly still open. Keep scanning after a match:
// another submission or a conflicting event invalidates the entire window.
function inspectPromptTrace(lines, hostOnly, { cwd = process.cwd(), now = Date.now(), sessionId, scope, rows, includeSequence } = {}) {
  let fromUser, image
  let meta, turn, started, userRoot, context, prepared, input, inputAt, question, request
  let previous, envelope, replySince, answer, complete, earlier = '', pages = []
  const ids = new Set()
  const result = { status:hostOnly ? 'host' : 'matched' }
  const digest = (kind,value) => promptDigest(scope,sessionId,kind,value)
  try {
    if (!traceId(sessionId) || !traceId(scope) || !traceId(cwd) || !Number.isFinite(now)) return unsupported()
    const root = resolve(cwd)
    const owned = (row, roles) => row && possibleDirectSource(row,sessionId,roles) &&
      !otherThread(row,sessionId) && !otherTurn(row,turn) && (row.cwd == null || row.cwd === root) &&
      traceOrigin(row,sessionId,turn)
    const textPart = (part, kind, roles) => {
      if (part?.type !== kind || !owned(part,roles) || typeof part.text !== 'string' || !part.text.trim()) return
      if (part.text_elements != null && (!Array.isArray(part.text_elements) || part.text_elements.length)) return
      return part.text
    }
    const speech = (row, kind, roles, count = 1) => {
      if (!owned(row,roles) || !Array.isArray(row.content) || row.content.length !== count) return
      return textPart(row.content[0],kind,roles)
    }
    const known = id => ids.has(id) || ids.has(id.startsWith('msg_') ? id.slice(4) : 'msg_' + id)
    for (const line of lines) {
      if (complete || typeof line !== 'string') return unsupported()
      const entry = JSON.parse(line)
      const { type, payload:p, timestamp:at } = entry
      const time = Date.parse(at)
      if (!p || typeof p !== 'object' || Array.isArray(p) || !validTime(at) || time > now || time < previous) return unsupported()
      previous = time
      if (!meta) {
        if (type !== 'session_meta' || p.id !== sessionId || p.cwd !== root || !owned(p) || !owned(entry) ||
            typeof p.cli_version !== 'string' || !/^\d{1,5}(?:\.\d{1,6}){2}$/.test(p.cli_version)) return unsupported()
        meta = p
        continue
      }
      if (!turn) {
        if (type !== 'event_msg' || p.type !== 'task_started' || !traceId(p.turn_id)) return unsupported()
        turn = p.turn_id
        if (!owned(entry) || !owned(p)) return unsupported()
        userRoot = traceUserRoot(meta,p)
        started = time
        if (hostOnly) {
          if (!userRoot) return unsupported()
        } else {
          prepared = traceCandidate(rows,digest('turn',turn),started,now)
          if (!prepared) return unsupported()
          result.serial = prepared.serial
        }
        request = traceRequests(result,ids,sessionId,turn)
        continue
      }
      const developer = type === 'response_item' && p.type === 'message' && p.role === 'developer'
      const assistant = (type === 'response_item' && replyItem(p)) || (type === 'event_msg' && hostReply(p))
      const role = developer ? /^developer$/ : assistant ? /^assistant$/ : undefined
      if (!owned(entry,role) || !owned(p,role)) return unsupported()

      if (input && !result.submittedAt) {
        if (type !== 'event_msg' || p.item?.type !== 'UserMessage' ||
            !windowCompletion(p,sessionId,turn,started,at) || p.completed_at_ms < inputAt ||
            conflictingSubmission(input,p) || !traceInputMatch(input,inputAt,p,time,userRoot) ||
            [p.id,p.item_id,p.itemId].some(id => id != null && id !== p.item.id) ||
            speech(p.item,'text',undefined,image ? 2 : 1) !== question ||
            (image && (Buffer.byteLength(line) > 512 * 1024 || !uniqueFollowingKeys(line) ||
              !sameInlineImage(image,p.item.content[1])))) return unsupported()
        ids.add(input.id)
        ids.add(p.item.id)
        if (p.item.client_id != null) ids.add(p.item.client_id)
        result.submittedAt = at
        continue
      }
      if (result.submittedAt && !result.receivedAt && !developer) return unsupported()
      if (envelope && !(type === 'response_item' && replyItem(p))) return unsupported()
      if (type === 'turn_context') {
        if (context || input || p.cwd !== root || p.turn_id !== turn ||
            (prepared && Date.parse(prepared.preparedAt) < time)) return unsupported()
        context = true
        continue
      }
      if (type === 'token_usage_record' || (type === 'event_msg' && p.type === 'token_count')) continue
      const kind = type === 'event_msg' || type === 'response_item' ? p.type : type
      if ((kind === 'world_state' && !input) || (kind === 'configuration_update' && result.receivedAt)) continue

      if (type === 'event_msg') {
        if (!result.receivedAt) return unsupported()
        if (p.type === 'task_complete') {
          if (!answer || p.turn_id !== turn || p.last_agent_message !== answer) return unsupported()
          complete = true
        } else if (p.item?.type === 'Reasoning') {
          if (answer || !progressEnvelope(p,line,sessionId,turn,result.receivedAt,at) || known(p.item.id)) return unsupported()
          ids.add(p.item.id)
        } else if (hostReply(p)) {
          if (answer || !verifiedReply(p,sessionId,turn,replySince,at) || known(p.item.id) ||
              !speech(p.item,'Text',role)) return unsupported()
          envelope = p.item
        } else if (hostMcp(p) || p.item?.type === 'CommandExecution') {
          if (answer || !request(p,at,true)) return unsupported()
        } else return unsupported()
        continue
      }
      if (type !== 'response_item' || answer) return unsupported()
      if (developer) {
        if (p.id != null) {
          if (!traceId(p.id) || known(p.id)) return unsupported()
          ids.add(p.id)
        }
        // Setup may arrive as multiple parts before turn_context. Keep them
        // as earlier sources only. Never assemble a receipt from fragments.
        if (!Array.isArray(p.content) || !p.content.length || (context && p.content.length !== 1)) return unsupported()
        for (const part of p.content) {
          const text = textPart(part,'input_text',role)
          if (!text) return unsupported()
          const same = hostOnly ? text.includes(questionHeader) : digest('context',text) === prepared.textHash
          if (result.submittedAt && !result.receivedAt) {
            if (!same) return unsupported()
            const fromHook = receiptSource(entry,line,turn,sessionId,true)
            if (fromHook === 'conflict') return unsupported()
            if (!hostOnly && includeSequence === true && fromUser === 'verified' && fromHook === 'verified')
              result.hookReceipt = true
            replySince = result.receivedAt = at
            if (hostOnly) {
              pages = promptPages(text,earlier)
              if (!pages) return unsupported()
              result.visiblePages = pages.length
            } else if (prepared.included > 0) pages = headings(outsideExamples(text))
            pages = pages.filter(([,title]) => !earlier.includes(title))
            earlier = ''
          } else {
            if (same || hasIndirectNotice(text.trimStart().split('\n',1)[0])) return unsupported()
            if (!result.receivedAt) earlier += '\n' + text
            else pages = pages.filter(([,title]) => !text.includes(title))
          }
        }
      } else if (p.type === 'message' && p.role === 'user') {
        if (input || !context || !traceId(p.id) || known(p.id) ||
            (prepared && Date.parse(prepared.preparedAt) > time)) return unsupported()
        fromUser = receiptSource(entry,line,turn,sessionId,false)
        if (fromUser === 'conflict') return unsupported()
        if (!hostOnly && userRoot && p.content?.length === 2) {
          if (Buffer.byteLength(line) > 512 * 1024 || !uniqueFollowingKeys(line)) return unsupported()
          image = p.content[1]
        }
        question = speech(p,'input_text',undefined,image ? 2 : 1)
        if (!question || !traceQuestion(question) || (!hostOnly && digest('prompt',question) !== prepared.promptHash)) return unsupported()
        input = p
        inputAt = time
        earlier += '\n' + question
      } else if (replyItem(p)) {
        const text = speech(p,'output_text',role)
        if (!envelope || p.id !== envelope.id || p.phase !== envelope.phase || !text ||
            text !== envelope.content[0].text) return unsupported()
        ids.add(p.id)
        envelope = null
        replySince = at
        if (!result.citedAt && citedTitles(pages,'',text).size) result.citedAt = at
        if (p.phase === 'final_answer') answer = text
      } else if (!result.receivedAt || (!['reasoning','additional_tools'].includes(p.type) && !request(p,at))) {
        return unsupported()
      }
    }
    return result.receivedAt ? result : unsupported()
  } catch { return unsupported() }
}

const deliveryStagesOnly = args => args.length === 1 && args[0] === '--delivery-stages'
const beforeFirstTool = args => args.length === 1 && args[0] === '--before-first-tool'
const beforeFirstResponse = args => args.length === 1 && args[0] === '--before-first-response'
const inputLimit = 8 * 1024 * 1024

// A tool result can be much larger than the evidence being measured. Do not
// wait for the caller to close the pipe or collect the rest of the transcript.
async function readPrefix(input, beforeReply) {
  const measure = beforeReply ? measureBeforeFirstResponse : measureWikiBeforeFirstTool
  const lines = [], parts = []
  const decoder = new TextDecoder('utf-8', { fatal:true })
  let bytes = 0
  try {
    for await (const chunk of input) {
      let pos = 0
      while (pos < chunk.length) {
        const lf = chunk.indexOf(10, pos)
        const end = lf < 0 ? chunk.length : lf + 1
        bytes += end - pos
        if (bytes > inputLimit) return unsupported()
        parts.push(chunk.subarray(pos, end))
        pos = end
        if (lf < 0) break
        const line = decoder.decode(Buffer.concat(parts)).trimEnd()
        parts.length = 0
        if (!line) continue
        const { type, payload } = JSON.parse(line)
        lines.push(line)
        if ((type === 'response_item' && (requestItem(payload) || (beforeReply && replyItem(payload)))) ||
            (beforeReply && type === 'event_msg' && hostReply(payload))) {
          return measure(lines)
        }
        if (type === 'event_msg' && (hostMcp(payload) ||
            ['turn_aborted','task_aborted','task_complete'].includes(payload.type))) return unsupported()
      }
    }
    if (parts.length) lines.push(decoder.decode(Buffer.concat(parts)))
    return measure(lines)
  } catch { return unsupported() }
}

async function measureStdin(args) {
  if (beforeFirstTool(args) || beforeFirstResponse(args)) return readPrefix(process.stdin, beforeFirstResponse(args))
  const measure = !args.length ? measureFirstWikiTurn
    : deliveryStagesOnly(args) ? measureWikiDeliveryStages
    : args.length === 1 && args[0] === '--host-delegations' ? measureHostDelegations
    : args.length === 1 && args[0] === '--host-run-outcomes' ? measureHostRunOutcomes
    : args.length === 1 && args[0] === '--action-turn' ? measureActionTurn
    : args.length === 1 && args[0] === '--action-chain' ? measureActionChain
    : args.length === 1 && args[0] === '--action-window' ? measureActionWindow : null
  if (!measure) return unsupported()
  const chunks = []
  let bytes = 0
  for await (const chunk of process.stdin) {
    bytes += chunk.length
    if (bytes > inputLimit) return unsupported()
    chunks.push(chunk)
  }
  return measure(Buffer.concat(chunks).toString('utf8').split(/\r?\n/))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const result = await measureStdin(args)
  const { status, stages } = result
  const stagesOnly = deliveryStagesOnly(args) || beforeFirstTool(args) || beforeFirstResponse(args)
  const success = stagesOnly ? ['observed', 'assignment_observed', 'startup_only'].includes(status) : status === 'observed'
  // The in-process diagnostic also returns event times. Only expose its fixed flags here.
  console.log(JSON.stringify(stagesOnly ? { status, stages, records: [] } : result))
  if (!success) process.exitCode = 1
}
