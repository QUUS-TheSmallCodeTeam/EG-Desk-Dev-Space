// 사용자가 이미 답한 것과 지금 떠 있는 질문 카드를 T3의 대화 기록에서 읽는다. 읽기만 하고, 읽은 글은 어디에도 저장하지 않는다.
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ownWords } from './conversation.mjs'
import { containsSecret, scrubPersonal } from './sanitizer.mjs'
import { sentCitations } from './speech-pieces.mjs'
import { SHOWN, historyExists, t3HistoryPath } from './t3-decision-source.mjs'
import { ASSIGNER, DRIVERS, PERSON } from './t3-talk.mjs'

const DAYS = 15 // 다른 대화의 카드는 보름 안의 것만 본다.
const CARD = `i.thread_id AS thread, i.status, i.updated_at AS at, json_extract(i.payload_json, '$.requestId') AS request,
  json_extract(i.payload_json, '$.startedAt') AS started, json_extract(i.payload_json, '$.questions') AS questions,
  json_extract(i.payload_json, '$.questionAnswer') AS answer`
const WAITING = `i.status = 'waiting' AND json_extract(t.payload_json, '$.archivedAt') IS NULL AND EXISTS (
  SELECT 1 FROM orchestration_v2_projection_runtime_requests q
  WHERE q.runtime_request_id = json_extract(i.payload_json, '$.requestId') AND q.status = 'pending')`

/** 비밀값이나 개인 정보가 든 말은 다른 대화로 옮기지 않는다. */
const shareable = (...texts) => texts.every(text => !containsSecret(text) && scrubPersonal(text) === text)
const titled = title => (typeof title === 'string' && title.trim() && shareable(title) ? title.trim() : undefined)

const labels = item => (Array.isArray(item?.options) ? item.options : []).map(option => option?.label ?? option).filter(option => typeof option === 'string').map(option => option.trim())

/** 카드 하나에서 물음마다 사용자가 고르거나 적은 답과 그때의 보기. 답 없이 닫은 물음은 뺀다. */
function answersOn({ questions, answer }) {
  const asked = JSON.parse(questions ?? '[]')
  const { questionTextById = {}, answers = {} } = JSON.parse(answer ?? 'null') ?? {}
  return Object.entries(answers ?? {}).flatMap(([id, value]) => {
    const text = [value].flat().filter(item => typeof item === 'string').join(', ').trim()
    const item = asked.find((item, i) => item.id === id || String(i) === id), question = questionTextById?.[id] ?? item?.question
    return text && !/^\[User did not answer/i.test(text) && typeof question === 'string' && question.trim() ? [{ question: question.trim(), text, options: labels(item) }] : []
  })
}

function open(env) {
  const db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50; BEGIN;')
  return db
}

const threadsOf = (db, session, channel) => db.prepare(`
  SELECT DISTINCT t.thread_id AS id FROM orchestration_v2_projection_provider_threads pt
  JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
  WHERE pt.driver = ? AND t.deleted_at IS NULL
    AND CASE WHEN json_valid(pt.payload_json) THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') END = ? LIMIT 2`).all(DRIVERS[channel], session)

/** 같은 프로젝트의 다른 대화가 요즘 카드로 받은 답과, 아직 답을 기다리는 카드. */
function otherCards(db, repo, mine, now) {
  const since = new Date(now - DAYS * 86_400_000).toISOString()
  const rows = db.prepare(`
    SELECT ${CARD}, t.title, ${WAITING} AS waiting
    FROM projection_projects p JOIN orchestration_v2_projection_threads t ON t.project_id = p.project_id
    CROSS JOIN orchestration_v2_projection_turn_items i ON i.thread_id = t.thread_id
    WHERE (p.workspace_root = ? OR p.workspace_root = ?) AND p.deleted_at IS NULL AND t.deleted_at IS NULL AND t.updated_at >= ?
      AND json_extract(t.payload_json, '$.lineage.sideChat') IS NULL AND json_extract(t.payload_json, '$.handoff.state') IS NOT 'departed'
      AND i.type = 'user_input_request' AND i.updated_at >= ?
    ORDER BY i.updated_at DESC LIMIT 60`).all(repo.root, repo.commonDir ? path.dirname(repo.commonDir) : repo.root, since, since)
  return {
    elsewhere: rows.filter(row => !mine.includes(row.thread)).flatMap(row => answersOn(row).filter(({ question, text }) => shareable(question, text))
      .map(({ question, text, options }) => ({ at: row.at, text, asked: question, options, from: 'card', title: titled(row.title) }))),
    waiting: rows.filter(row => row.waiting).flatMap(row => JSON.parse(row.questions ?? '[]').flatMap(({ question, options }) =>
      typeof question === 'string' && question.trim() && shareable(question) ? [{ at: row.started ?? row.at, question: question.trim(),
        options: labels({ options }).filter(option => shareable(option)),
        ...(mine.includes(row.thread) ? { here: true } : { title: titled(row.title) }), thread: row.thread, request: row.request }] : [])),
  }
}

/** 다른 대화가 요즘 카드로 받은 답만. 이 대화의 말은 읽지 않으므로 말을 받을 때마다 불러도 가볍다. T3 대화가 아니거나 읽지 못하면 빈 목록이다. */
export function cardsElsewhere(env, { session, channel = 'common', repo, now = Date.now() }) {
  if (!DRIVERS[channel] || !session || !repo || !historyExists(env)) return []
  let db
  try {
    db = open(env)
    const threads = threadsOf(db, session, channel)
    return threads.length === 1 ? otherCards(db, repo, [threads[0].id], now).elsewhere : []
  } catch { return [] } finally { db?.close() }
}

/**
 * 이 대화에서 사람이 한 말과 카드에서 고른 답(said), 같은 프로젝트의 다른 대화가 요즘 카드로 받은 답(elsewhere), 지금 떠 있는 카드(waiting). 모두 나중 것부터다.
 * 맡겨진 대화에는 사람의 말이 없으므로 그 일을 맡긴 대화의 말까지 읽는다. T3 대화가 아니거나 읽지 못하면 null이다.
 */
export function t3Answers(env, { session, channel = 'common', repo, now = Date.now() }) {
  if (!DRIVERS[channel] || !session || !historyExists(env)) return null
  let db
  try {
    db = open(env)
    const threads = threadsOf(db, session, channel)
    if (threads.length !== 1) return null
    const typed = db.prepare(`
      SELECT m.created_at AS at, json_extract(m.payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages m LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      WHERE m.thread_id = ? AND m.streaming = 0 AND ${SHOWN} AND ${PERSON} AND m.message_id NOT LIKE 'async-answer:%'
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 200`)
    const cards = thread => db.prepare(`SELECT ${CARD} FROM orchestration_v2_projection_turn_items i
      WHERE i.thread_id = ? AND i.type = 'user_input_request' ORDER BY i.updated_at DESC LIMIT 60`).all(thread)
    const said = [], mine = []
    for (let thread = threads[0].id; thread && mine.length < 5; thread = db.prepare(ASSIGNER).get(thread)?.id) {
      const from = mine.length ? 'assigner' : 'here'
      mine.push(thread)
      const words = typed.all(thread).flatMap(({ at, text }) => { const own = ownWords(sentCitations(text ?? '')); return own ? [{ at, text: own, from }] : [] })
      let answered = []
      try { answered = cards(thread) } catch { /* 카드의 칸이 다른 판이면 말만 쓴다. */ }
      said.push(...words, ...answered.flatMap(row => answersOn(row).map(({ question, text }) => ({ at: row.at, text, asked: question, from }))))
      if (words.length) break
    }
    const usable = said.filter(one => !containsSecret(one.text) && !containsSecret(one.asked ?? '') && (one.from === 'here' || shareable(one.text, one.asked ?? '')))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    let others = { elsewhere: [], waiting: [] }
    try { if (repo) others = otherCards(db, repo, mine, now) } catch { /* 이 대화의 말만 쓴다. */ }
    return { said: usable, ...others }
  } catch { return null } finally { db?.close() }
}
