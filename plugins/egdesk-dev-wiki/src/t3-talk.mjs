// 이번 말의 앞뒤를 T3의 대화 기록에서 읽는다.
// 엔진의 기록 파일에는 도구가 낸 글까지 쌓인다. 조금만 일해도 끝 1MiB에는 사람의 앞말과 직전 답이 남아 있지 않다.
// 누가 쓴 글인지는 T3가 적어 둔 대로 본다. 읽은 글은 어디에도 저장하지 않는다. 읽지 못하면 엔진의 기록 파일을 읽는다.
import { DatabaseSync } from 'node:sqlite'
import { readConversation, spokenMessage } from './conversation.mjs'
import { clip } from './sanitizer.mjs'
import { splitSpeechPieces } from './speech-pieces.mjs'
import { SHOWN, historyExists, t3HistoryPath } from './t3-decision-source.mjs'

export const DRIVERS = { common: 'codex', claude: 'claudeAgent', antigravity: 'antigravity' }
// 주제를 가를 때 앞말 20개를 보낸다. 이번 말과, 그 뒤에 줄 서 있는 말의 몫을 더 읽는다.
const PEOPLE = 24
const ANSWERS = 20
const LONGEST = 100_000
const field = name => `json_extract(m.payload_json, '$.${name}')`
// 알림, 예약, 다른 대화가 보낸 글은 사람의 자리에 있어도 사람의 말이 아니다.
export const PERSON = `m.role = 'user' AND ${field('createdBy')} = 'user'
  AND ${['notification', 'delegatedCompletion', 'scheduledTaskId', 'senderThreadId', 'workflowScript', 'idleCompaction'].map(name => `${field(name)} IS NULL`).join(' AND ')}`

// 답의 한 대목을 인용해 단 말은 기록에 링크 하나로 남는다. 인용한 대목은 짧게 줄이고 사람이 쓴 댓글은 그대로 되돌린다.
const CITED = /\[[^\]\n]*\]\((t3-citation:\/\/[^)\s]+)\)/g
export const spelledOut = text => text.replace(CITED, (_, link) => {
  try {
    const { searchParams: parts } = new URL(link)
    const quote = clip((parts.get('text') ?? '').replace(/\s+/g, ' ').trim(), 200)
    return `\n${quote && `> ${quote}\n`}${parts.get('comment')?.trim() ?? ''}\n`
  } catch { return '\n' }
}).trim()

// 엔진의 대화 번호로 찾은 T3 대화. 둘이면 어느 쪽인지 모른다.
const THREADS = `
  SELECT DISTINCT t.thread_id AS id FROM orchestration_v2_projection_provider_threads pt
  JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
  WHERE pt.driver = ? AND t.deleted_at IS NULL
    AND CASE WHEN json_valid(pt.payload_json) THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') END = ? LIMIT 2`
// 이 대화를 만들어 일을 맡긴 대화
export const ASSIGNER = "SELECT json_extract(payload_json, '$.lineage.parentThreadId') AS id FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL"

/** 같은 말인지 볼 글자. 인용은 자리마다 줄이는 길이가 달라 새로 쓴 글만 견준다. */
export const wordsOf = text => (splitSpeechPieces(text).ownText || text).replace(/\s+/g, '')

/**
 * 이번 말보다 앞에 화면에 보인 사람의 말과 AI의 답을 차례대로(rows), 그리고 기록에 남은 이번 말(recorded)을 준다.
 * 사람이 아닌 것이 보낸 글은 글 없이 자리(relay)만 준다. 그 뒤의 답은 읽던 답으로는 쓰고, 동의한 물음으로는 쓰지 않는다.
 * T3 대화가 아니거나 읽지 못하면 null이다. assigner면 이 대화를 만들어 일을 맡긴 대화를 읽는다.
 * asked면 prompt 대신, 지금 하는 일을 시킨 사람의 마지막 말을 이번 말로 본다. 맡겨진 대화에는 사람의 말이 없으므로 그 일을 받은 때까지의 말을 맡긴 대화에서 거슬러 찾는다.
 */
export function t3Talk(env, session, channel, prompt, { assigner = false, asked = false } = {}) {
  const driver = DRIVERS[channel]
  if (!driver || !session || !historyExists(env)) return null
  let db
  try {
    db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50; BEGIN;')
    const threads = db.prepare(THREADS).all(driver, session)
    if (threads.length !== 1) return null
    const above = thread => db.prepare(ASSIGNER).get(thread)?.id
    let thread = assigner ? above(threads[0].id) : threads[0].id
    if (!thread) return null
    const read = (who, limit, before = '9') => db.prepare(`
      SELECT m.created_at AS at, m.rowid AS seq, ${field('text')} AS text, json_array_length(m.payload_json, '$.attachments') AS files
      FROM orchestration_v2_projection_messages m LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      WHERE m.thread_id = ? AND m.streaming = 0 AND m.created_at <= ? AND ${SHOWN} AND ${who}
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`).all(thread, before, limit).filter(row => typeof row.text === 'string' && row.text.trim())
    const spoken = before => read(PERSON, PEOPLE, before).map(row => ({ ...row, role: 'user', text: spelledOut(spokenMessage(row.text).text).slice(0, LONGEST) }))
    let people = spoken()
    for (let up = 0, given; asked && !people.length; up += 1) {
      given = read("m.role = 'user'", 1, given)[0]?.at ?? given
      thread = up < 4 && above(thread)
      if (!thread) return { rows: [] }
      people = spoken(given)
    }
    // 그림을 붙인 말은 뒤에 파일 자리가 붙어 오고, 밀린 말 여럿은 한 번에 온다.
    const said = wordsOf(spokenMessage(String(prompt ?? '')).text.slice(0, LONGEST))
    const now = row => {
      const words = row && wordsOf(row.text)
      return words && (words === said || ((words.length >= 8 || row.files) && said.includes(words)))
    }
    const last = asked ? 0 : people.slice(0, 4).findIndex(now)
    let first = last
    while (first >= 0 && now(people[first + 1]) && people[first + 1].text !== people[first].text) first += 1
    const current = people[first]
    const earlier = row => !current || row.at < current.at || (row.at === current.at && row.seq < current.seq)
    const answers = read("m.role = 'assistant'", ANSWERS, current?.at).map(row => ({ ...row, role: 'assistant', text: row.text.trim().slice(-LONGEST) }))
    const relays = read(`m.role = 'user' AND NOT coalesce(${PERSON}, 0)`, 1, current?.at).map(row => ({ ...row, role: 'unknown' }))
    const rows = [...people, ...relays, ...answers].filter(earlier).sort((a, b) => (a.at === b.at ? a.seq - b.seq : a.at < b.at ? -1 : 1))
    return { rows: rows.map(({ role, text }) => (role === 'unknown' ? { role, relay: true } : { role, text })), recorded: people[last]?.text }
  } catch { return null } finally { db?.close() }
}

/**
 * 사람이 되감아 이 대화에서 사라진 구간들. T3는 되감은 차례를 지우지 않고 rolled_back으로 적으며, 끝난 때를 되감은 때로 바꾼다.
 * 앞 차례가 도는 동안 줄 서 있던 말은 그 차례가 끝난 뒤에야 글을 받는다. T3 대화가 아니거나 읽지 못하면 null이다.
 */
export function t3Rewinds(env, session, channel) {
  const driver = DRIVERS[channel]
  if (!driver || !session || !historyExists(env)) return null
  let db
  try {
    db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50;')
    const threads = db.prepare(THREADS).all(driver, session)
    if (threads.length !== 1) return null
    return db.prepare(`SELECT r.requested_at AS asked, r.completed_at AS undone, (SELECT max(p.completed_at) FROM orchestration_v2_projection_runs p
        WHERE p.thread_id = r.thread_id AND p.ordinal < r.ordinal AND p.status <> 'rolled_back') AS before
      FROM orchestration_v2_projection_runs r WHERE r.thread_id = ? AND r.status = 'rolled_back'`).all(threads[0].id)
      .map(({ asked, undone, before }) => ({ from: Math.max(Date.parse(asked), Date.parse(before ?? asked)), until: Date.parse(undone) }))
      .filter(({ from, until }) => from < until)
  } catch { return null } finally { db?.close() }
}

/** 이번 말과 그 앞뒤. T3 대화면 T3의 기록에서, 아니면 엔진의 기록 파일 끝에서 읽는다. 답을 인용해 단 말은 인용을 푼 글을 prompt로 준다. */
export function conversationAround({ env, delivery, channel, payload }, { transcriptPath, topics, prompt = payload.prompt } = {}) {
  const talk = delivery.recording && t3Talk(env, delivery.sessionId, channel ?? 'common', prompt)
  return readConversation({ prompt, topics, ...(talk || { transcriptPath }) })
}

/**
 * 지금 맡기거나 하려는 일을 시킨 사람의 최근 말(said)과, 그 마지막 말을 할 때 읽고 있던 답(read). 일의 글에 이미 옮겨 적힌 말은 뺀다.
 * assigned는 T3가 새로 만든 작업자의 대화에서 부를 때다. T3 밖에서는 도는 중의 답과 가를 수 없어 read를 비운다.
 */
export function speechBehind({ env, delivery, channel }, work, { transcriptPath, assigned = false } = {}) {
  const talk = delivery.recording && t3Talk(env, delivery.sessionId, channel ?? 'common', '', { assigner: assigned, asked: true })
  if (!talk && (assigned || !transcriptPath)) return { said: [], read: '' }
  const { rows, recorded } = talk || {}
  const { earlierMessages } = readConversation({ prompt: work, ...(rows ? { rows: recorded ? [...rows, { role: 'user', text: recorded }] : rows } : { transcriptPath }) })
  return { said: earlierMessages.filter(text => !work.includes(text)), read: rows ? readConversation({ prompt: recorded || work, rows }).lastAnswer : '' }
}

/** 일을 맡긴 대화에서 사람이 최근에 한 말. 작업자는 대화를 못 보므로 읽던 답은 주지 않는다. */
export const recentSpeech = (...args) => speechBehind(...args).said
