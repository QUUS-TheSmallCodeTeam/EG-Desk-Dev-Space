// 사람이 했다고 받은 말이 T3나 엔진의 대화 기록에 사람의 말로 남아 있는지 찾는다. 다른 AI가 맡긴 글이나 요약에서 옮긴 말은 여기서 드러난다.
// 읽기만 하고 찾은 글은 어디에도 남기지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { clientDirectories } from './antigravity-trace.mjs'
import { spokenHistory, spokenMessage } from './conversation.mjs'
import { approvedLineIn, isAgreement } from './corrections.mjs'
import { SHOWN, historyExists, t3HistoryPath } from './t3-decision-source.mjs'
import { PERSON, spelledOut, wordsOf } from './t3-talk.mjs'

const DAYS = 90
const flat = text => text.normalize('NFC').replace(/\s+/g, '')
const spoken = text => wordsOf(spelledOut(spokenMessage(text.normalize('NFC')).text))

/** 받은 말과 같은 말인지 가리는 함수와, 한 낱말 동의면 바로 앞 답에 있어야 할 한 줄. */
function sought({ userMessage, quote, previousAnswer }) {
  const given = spoken(userMessage), part = flat(quote)
  return {
    line: isAgreement(quote) ? flat(approvedLineIn(previousAnswer) ?? '') : '',
    same: text => { const own = typeof text === 'string' && spoken(text); return Boolean(own && own.includes(part) && (own.includes(given) || given.includes(own))) },
  }
}

/** 같은 말을 여러 번 했으면 받은 때와 가장 가까운 것, 때를 모르면 마지막 것이다. */
function nearest(found, saidAt, now) {
  const wanted = Date.parse(saidAt ?? '') || now, away = ({ at }) => Math.abs(Date.parse(at) - wanted)
  return new Date(found.sort((a, b) => away(a) - away(b))[0].at).toISOString()
}

function openT3(env) {
  const db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50; BEGIN;')
  return db
}

/**
 * { at }은 그 말을 한 때다. { missing: true }는 T3 대화에서 불렀는데 기록에 그런 말이 없다는 뜻이고, T3 대화인지 모르거나 읽지 못하면 null이다.
 * 여러 말을 한 번에 받았으면 인용이 든 말 하나를 찾는다. 한 낱말 동의는 바로 앞 답이 그 한 줄을 물었을 때만 그 말로 본다.
 */
export function saidInT3(env, input, now = Date.now()) {
  if (typeof input.userMessage !== 'string' || typeof input.quote !== 'string' || !input.quote.trim() || !historyExists(env)) return null
  let db
  try {
    const { line, same } = sought(input)
    db = openT3(env)
    const answerBefore = db.prepare(`SELECT json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE thread_id = ? AND created_at < ? AND role = 'assistant' AND streaming = 0 ORDER BY created_at DESC, message_id DESC LIMIT 1`)
    const matched = rows => rows.filter(({ thread, at, text }) => same(text) && (!line || flat(answerBefore.get(thread, at)?.text ?? '').includes(line)))
    const since = new Date(now - DAYS * 86_400_000).toISOString()
    // 앱이 만든 글 가운데 차례가 있는 것은 질문 카드의 물음과 답을 이은 글이다. 물음은 AI의 말이라, 답은 카드에서 읽는다.
    const typed = () => matched(db.prepare(`
      SELECT m.thread_id AS thread, m.created_at AS at, json_extract(m.payload_json, '$.text') AS text
      FROM orchestration_v2_projection_messages m LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      WHERE m.streaming = 0 AND m.created_at >= ? AND ${SHOWN} AND ${PERSON}
        AND NOT (m.run_id IS NOT NULL AND coalesce(json_extract(m.payload_json, '$.creationSource'), '') = 'server')`).all(since))
    const answered = () => matched(db.prepare(`
      SELECT i.thread_id AS thread, i.updated_at AS at, json_extract(i.payload_json, '$.questionAnswer.answers') AS answers
      FROM orchestration_v2_projection_threads t CROSS JOIN orchestration_v2_projection_turn_items i ON i.thread_id = t.thread_id
      WHERE i.type = 'user_input_request' AND i.updated_at >= ?`).all(since)
      .flatMap(({ answers, ...row }) => Object.values(JSON.parse(answers) ?? {}).flat().map(text => ({ ...row, text }))))
    const first = typed(), found = first.length ? first : answered()
    if (!found.length) return env.T3CODE_THREAD_ID ? { missing: true } : null
    return { at: nearest(found, input.saidAt, now) }
  } catch { return null } finally { db?.close() }
}

const namesIn = (dir, options) => { try { return fs.readdirSync(dir, options) } catch { return [] } }
const writtenAt = file => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0

/**
 * 세 엔진이 하루 안에 적은 대화 기록 파일을 나중에 적은 것부터. 위키 도구를 부른 대화는 방금 적힌 파일이다. Claude는 places에서 연 대화만 본다.
 * 대화 번호로 고르지 않는다. 위키 도구는 번호를 받지 못하기도 하고, 받았어도 /clear로 대화를 새로 열면 앞 대화의 번호를 그대로 들고 있다.
 */
function recentFiles(env, places, now) {
  const home = env.HOME || env.USERPROFILE
  if (!home || !path.isAbsolute(home)) return []
  const projects = path.join(env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects')
  const sessions = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'sessions')
  const folders = new Set(places.filter(Boolean).map(place => path.join(projects, place.replace(/[^a-zA-Z0-9]/g, '-'))))
  return [
    ...[...folders].flatMap(dir => namesIn(dir).map(name => path.join(dir, name))),
    ...namesIn(sessions, { recursive: true }).filter(name => path.basename(name).startsWith('rollout-')).map(name => path.join(sessions, name)),
    ...[...clientDirectories(home)].flatMap(client => namesIn(path.join(client, 'brain')).map(session => ['transcript_full.jsonl', 'transcript.jsonl']
      .map(name => path.join(client, 'brain', session, '.system_generated', 'logs', name)).find(writtenAt) ?? '')),
  ].filter(file => file.endsWith('.jsonl')).map(file => ({ file, at: writtenAt(file) }))
    .filter(({ at }) => at >= now - 86_400_000).sort((a, b) => b.at - a.at).map(({ file }) => file)
}

/** T3가 연 대화의 파일(이나 엔진의 대화 번호)인지. 다른 AI가 맡긴 글도 파일에는 사람의 말로 적히므로, 누가 한 말인지는 T3 기록을 따른다. */
export function openedByT3(env, file) {
  if (!historyExists(env)) return false
  let db
  try {
    db = openT3(env)
    return db.prepare(`SELECT 1 FROM orchestration_v2_projection_provider_threads
      WHERE CASE WHEN json_valid(payload_json) THEN instr(?, nullif(json_extract(payload_json, '$.nativeThreadRef.nativeId'), '')) END LIMIT 1`).get(file) !== undefined
  } catch { return false } finally { db?.close() }
}

/**
 * T3 밖에서 연 대화의 말을 엔진이 남긴 파일에서 찾는다. 돌려주는 값은 saidInT3와 같고, 사람의 말이 적힌 파일이 하나도 없으면 null이다.
 * AI가 claude -p나 codex exec로 맡긴 글에만 있으면 handed도 단다. 그 대화의 훅이 받아 둔 말도 사람의 말이 아니다.
 */
export function saidInFiles(env, input, places, now = Date.now()) {
  if (typeof input.userMessage !== 'string' || typeof input.quote !== 'string' || !input.quote.trim()) return null
  const { line, same } = sought(input), files = recentFiles(env, places, now), until = Date.now() + 5000
  let read = false, handed = false
  for (const file of files) {
    if (Date.now() >= until) break
    const said = spokenHistory(file, { most: Infinity, until, whole: true, answers: Boolean(line), env })
    read ||= said.length > 0
    const found = said.filter(({ text, above }) => same(text) && (!line || flat(above ?? '').includes(line)))
    if (!found.length || openedByT3(env, file)) continue
    const own = found.filter(({ program }) => !program), dated = own.filter(({ at }) => Date.parse(at))
    if (!own.length) { handed = true; continue }
    return { ...(dated.length && { at: nearest(dated, input.saidAt, now) }), file: true }
  }
  return handed ? { missing: true, handed } : read ? { missing: true } : null
}

/** 사람이 했다고 받은 말을 T3 기록에서, T3 밖에서 연 대화면 엔진의 대화 기록 파일에서도 찾는다. */
export const saidByPerson = (env, input, places) => saidInT3(env, input) ?? (env.T3CODE_THREAD_ID ? null : saidInFiles(env, input, places))
