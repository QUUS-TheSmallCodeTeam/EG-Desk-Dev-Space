// 다른 대화나 작업자에게서 맡은 일의 글을 읽는다. 어떤 위키 글이 맞는지 고를 때만 쓰고, 지시나 권한으로 읽지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { hookConversation } from './team-conversation.mjs'
import { t3Thread } from './team-connection.mjs'
import { readT3Team } from './team-direct-input.mjs'

/** 맡기는 글마다 앞에 붙는 머리말 세 줄. 누가 읽고 어떻게 말할지만 있어 무슨 일인지는 알 수 없다. */
const PREFACE = /^\[(?:받는 쪽|말하기|참고)\][^\n]*(?:\n|$)/gm
export const withoutPreface = text => text.replace(PREFACE, '').trim() || text.trim()

const ITEM = /^[ \t]{0,3}(?:(\d{1,2})[.)]|\((\d{1,2})\)|([①-⑳]))[ \t]+(?=\S)/u
const numberOf = ([, plain, round, circled]) => (circled ? circled.codePointAt(0) - 0x245F : Number(plain ?? round))
/** 번호를 매겨 적은 일이 둘 이상이면 그 글들, 아니면 빈 목록이다. 한 일의 글은 다음 번호나, 빈 줄 뒤에 들여 쓰지 않은 줄이 나올 때까지다. */
export function tasksIn(text) {
  const lists = []
  let item = null, blank = false
  for (const line of text.split('\n')) {
    const found = ITEM.exec(line), no = found && numberOf(found)
    if (no === 1 || (found && no === lists.at(-1)?.length + 1)) {
      if (no === 1) lists.push([])
      lists.at(-1).push(item = [line.slice(found[0].length)])
    } else if (!line.trim()) blank = true
    else if (item && blank && !/^[ \t]/.test(line)) item = null
    else item?.push(line)
    if (line.trim()) blank = false
  }
  return lists.filter(list => list.length >= 2).flat().map(lines => lines.join('\n').trim())
}

const WORKER = '(?:하위\\s*(?:작업자?|에이전트|위임)|서브\\s*에이전트|에이전트|작업자|재?위임|새\\s*대화)'
const NOT = '지\\s*(?:않|말|마|못)'
const START = `(?:만들|띄우|부르|쓰|사용하|시작하|생성하|호출하|맡기|(?<![가-힣])하)${NOT}`
const ALL = '(?:\\s*(?:모두|전부|일체|일절|절대|전혀|따로|스스로|더))*'
const DONE_ALONE = [
  new RegExp(`${WORKER}(?:\\s*(?:부르기|만들기))?(?:[을를은는도])?${ALL}\\s*(?:${START}|하${NOT})`, 'u'),
  new RegExp(`${WORKER}(?:이?나|\\s*[·,/])\\s*[^.!?\\n]{1,40}?${START}`, 'u'),
  new RegExp(`${WORKER}(?:\\s*(?:생성|호출|사용|시작|요청|부르기|띄우기|만들기))?(?:[을를은는도])?${ALL}\\s*금지`, 'u'),
  new RegExp(`${WORKER}(?:\\s*(?:생성|호출|사용|시작|요청))?\\s*[·,/]\\s*[^.!?\\n]{1,60}?금지`, 'u'),
  /\b(?:no|without)\s+(?:new\s+)?sub-?agents?\b|\b(?:do\s+not|don't|never)\s+(?:\w+\s+){0,4}?(?:sub-?agents?|delegate|spawn)\b/iu,
]
const saysAlone = text => DONE_ALONE.some(rule => rule.test(text))

const BRIEF = /(?<![\w./-])\/(?:[\w.@%+-]+\/)+[\w.@%+-]+\.(?:md|txt)\b/g
const BRIEFS = 6, BRIEF_BYTES = 200_000
/** 글이 가리키는 지시문 파일의 글. 이 컴퓨터에서 읽기만 하고 어디에도 보내거나 적지 않는다. */
function briefsIn(text, seen, folder) {
  const found = []
  for (const file of text.match(BRIEF) ?? []) {
    if (seen.has(file) || seen.size >= BRIEFS || (folder && path.dirname(file) !== folder)) continue
    seen.add(file)
    try {
      const stat = fs.statSync(file)
      if (stat.isFile() && stat.size <= BRIEF_BYTES) found.push({ file, text: fs.readFileSync(file, 'utf8') })
    } catch { /* 지워진 지시문은 읽지 않는다. */ }
  }
  return found
}

/** 다시 맡기지 말고 스스로 하라는 말이 든 일인지. 지시문을 파일로 넘겼으면 그 파일과, 그 파일이 가리키는 같은 폴더의 지시문까지 본다. */
export function isDoneAlone(work) {
  if (typeof work !== 'string' || !work) return false
  if (saysAlone(work)) return true
  const seen = new Set()
  return briefsIn(work, seen).some(brief => saysAlone(brief.text) || briefsIn(brief.text, seen, path.dirname(brief.file)).some(next => saysAlone(next.text)))
}

const ASSIGNING = /(?:작업자|에이전트|하위\s*작업)(?:에게|한테|를|을)?[^.\n]{0,24}?(?:맡[기길]|나[누눌]|넘[기길]|고[르를]|띄[우울])|(?:작업|일)을?\s*맡[기길]|위임/u
/** 일을 나누어 맡기는 쪽이 읽을 글인지. 제품의 맡기기 기능을 적은 저장소 글은 아니다. */
const isForAssigners = page => page.authoredBy !== 'repo_doc' && ASSIGNING.test(page.readWhen ?? '')
/** 맡은 일에 붙일 수 있는 글. 다시 맡기지 말라고 한 일이면 맡기는 쪽이 읽을 글을 뺀다. */
export const pagesForWork = (pages, work) => (isDoneAlone(work) ? pages.filter(page => !isForAssigners(page)) : pages)

/** 대화를 열 때 둘 글. 다른 대화가 맡긴 대화는 그 일에 맞는 글을 맡은 글과 함께 고르므로, 여는 글에는 일을 다시 나누어 맡길 때 읽을 것만 둔다. */
export const pagesAtStart = (pages, work) => (work ? pagesForWork(pages, work).filter(isForAssigners) : pages)

/** 다른 T3 대화가 이 대화에 처음 맡긴 글. 맡은 대화가 아니거나 알 수 없으면 빈 글이다. */
export function assignedWork({ env, delivery, channel }) {
  if (!delivery.sessionId || delivery.agentKey !== 'main') return ''
  try {
    const talk = hookConversation(env, delivery.sessionId, { codex: !channel }), thread = talk.own && t3Thread(talk.env)
    return (thread && readT3Team(env, db => db.prepare(`SELECT json_extract(m.payload_json, '$.text') AS text
      FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_messages m ON m.thread_id = t.thread_id
      WHERE t.thread_id = ? AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NOT NULL
        AND m.role = 'user' AND json_extract(m.payload_json, '$.createdBy') = 'agent' ORDER BY m.created_at, m.rowid LIMIT 1`).get(thread))?.text) || ''
  } catch { return '' }
}
