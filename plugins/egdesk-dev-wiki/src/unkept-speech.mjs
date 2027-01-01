// 사람이 정했는데 위키에 남지 않은 말을 그 대화의 AI에게 다시 짚는다. 남기거나 남길 것이 없다고 적을 때까지 하루에 한 번이고, 알려 주기만 한다.
// 어느 말인지는 그때그때 T3의 대화 기록에서 찾아 보인다. 찾은 글은 어디에도 남기지 않는다.
import { DatabaseSync } from 'node:sqlite'
import { forModel, spokenMessage } from './conversation.mjs'
import { when } from './decision-trouble.mjs'
import { saidThis } from './feedback-tracker.mjs'
import { containsSecret } from './sanitizer.mjs'
import { SHOWN, historyExists, t3HistoryPath } from './t3-decision-source.mjs'
import { PERSON, spelledOut } from './t3-talk.mjs'

const AT_ONCE = 3
const LONGEST = 300

/** 이 대화에서 그때부터 사람이 한 말. 되감거나 거둔 말은 shown이 0이다. T3 대화가 아니거나 읽지 못하면 빈 목록이다. */
function spokenSince(env, session, at) {
  if (!historyExists(env)) return []
  let db
  try {
    db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 50 })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=50;')
    // 훅은 T3가 말을 적은 조금 뒤에 받는다.
    return db.prepare(`SELECT json_extract(m.payload_json, '$.text') AS text, ${SHOWN} AS shown
      FROM orchestration_v2_projection_provider_threads pt JOIN orchestration_v2_projection_messages m ON m.thread_id = pt.thread_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = m.run_id
      WHERE CASE WHEN json_valid(pt.payload_json) THEN json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') END = ?
        AND m.streaming = 0 AND m.created_at >= ? AND ${PERSON}`).all(session, new Date(Date.parse(at) - 600_000).toISOString())
      .filter(row => typeof row.text === 'string').map(row => ({ ...row, text: spelledOut(spokenMessage(row.text).text) }))
  } catch { return [] } finally { db?.close() }
}

/** 남지 않은 말이 있고 알릴 때가 됐으면 그 글, 아니면 빈 글. */
export function unkeptNote({ store, delivery, env }) {
  const left = store.feedback.takeUnkept(delivery.sessionId)
  if (!left.length) return ''
  const spoken = spokenSince(env, delivery.sessionId, left.at(-1).at)
  const lines = []
  for (const { turn, at, marks, tangled } of left) {
    const found = spoken.filter(row => saidThis(marks, row.text))
    const { text } = found.find(row => row.shown) ?? {}
    // 사람이 되감은 말은 남길 것도 없다.
    if (found.length && !text) store.feedback.nothingToKeep(turn)
    else lines.push(`- ${when(at)}에 하신 말 (turn "${turn}")${text && !containsSecret(text) ? `: ${forModel(text, LONGEST).replace(/\s+/g, ' ')}` : ''}`
      + (tangled ? ' [앱의 표가 섞여 사람이 쓴 부분을 가려내지 못했어요. 사람이 쓴 부분만 userMessage에 넣어 주세요.]' : ''))
  }
  if (!lines.length) return ''
  return `앞서 바로잡아 주신 말이 아직 위키에 남지 않았어요.
${lines.slice(0, AT_ONCE).join('\n')}
다음 대화에서도 지킬 내용이면 시킨 일을 하면서 그 말 전체를 userMessage로 wiki_record_correction에 남겨 주세요. 이번 한 번만의 부탁이었으면 wiki_record_feedback에 그 turn과 once: true를 넣어 주세요. 둘 가운데 하나를 할 때까지 하루에 한 번만 다시 알려요. 이 일로 사용자에게 묻거나 알리지 마세요.`
}
