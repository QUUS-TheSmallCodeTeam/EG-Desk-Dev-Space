import { DatabaseSync } from 'node:sqlite'
import { teamDirectory, teamSessionForThread, t3Thread } from './team-connection.mjs'
import { historyExists, openT3DecisionHistory, t3HistoryPath } from './t3-decision-source.mjs'
import { verifyCorrectionEvidence } from './corrections.mjs'
import { commandMemo, teamDigest } from './team-command-state.mjs'
import { teamPrivateText } from './team-decision.mjs'

/** T3가 아직 끝나지 않았다고 적는 상태. */
export const ACTIVE = "('pending', 'queued', 'preparing', 'starting', 'running', 'waiting')"

export function readT3Team(env, read) {
  if (!historyExists(env)) return null
  let db
  try {
    db = new DatabaseSync(t3HistoryPath(env), { readOnly: true, timeout: 25 })
    return read(db)
  } catch { return null }
  finally { db?.close() }
}

export function confirmedTakeover({ resource, quote }, { env, repo, now = Date.now() }) {
  const thread = t3Thread(env)
  if (!thread || !repo || teamPrivateText(quote) || quote.length > 160 || /[?？\n]/u.test(quote)) return null
  const emergency = /긴급|비상|급하(?:니|므로|다|게)|즉시|\b(?:urgent|emergency)\b/iu
  const takeover = /넘겨\s*받|인계\s*받|강제\s*(?:인계|로\s*잡)|\btake\s*over\b|\boverride\b/iu
  const name = resource === 'db' ? /(?:\bdb\b|데이터베이스)/iu : /(?:\bmain\b|병합|배포)/iu
  const indirect = /(?:[지면]\s*마[세요라]|받지\s*않|하지\s*않|아니|나중|가정|예시|인용|검토만|취소|다른\s*(?:기기|대화|작업자|PC)|(?:라고|달라고)\s*(?:말|했|하|전|들)|달라(?:고|는|고 했)|\b(?:not|never|example|pretend|if)\b)/iu
  if (!emergency.test(quote) || !takeover.test(quote) || !name.test(quote) || indirect.test(quote)) return null
  const latest = readT3Team(env, db => db.prepare(`SELECT message_id AS id FROM orchestration_v2_projection_messages
    WHERE thread_id=? AND role='user' ORDER BY created_at DESC, message_id DESC LIMIT 1`).get(thread))
  if (!latest) return null
  let history
  try {
    history = openT3DecisionHistory(env, repo, now)
    const message = history?.get(latest.id)
    if (message?.thread !== thread || now - Date.parse(message.at) > 10 * 60_000) return null
    // The authorization is an entire direct statement. An agreeing extract
    // from a conditional, quotation, question or later refusal is insufficient.
    if (indirect.test(message.text) || !message.text.split('\n').some(line => line.trim() === quote.trim()) ||
      !verifyCorrectionEvidence({ rawMessage: message.text, quote, fieldsToWrite: {} }).ok) return null
    return { reason: quote, requestId: 'urgent:' + teamDigest([thread, latest.id, resource]).slice(0, 40) }
  } catch { return null }
  finally { history?.close() }
}

/** 엔진 안의 하위 작업자는 T3에 따로 보이지 않고 온 글도 읽지 않는다. 그 주소를 훅이 이 맥에 적어 둔, 맡긴 대화의 주소로 바꾼다. */
export const parentTalk = (env, session) => String(session).startsWith('work:') ? commandMemo(teamDirectory(env), 'talk:' + session) ?? session : session

/** 공동 판의 주소로 사람이 T3에서 보는 대화 제목을 찾는 함수. 없거나 비공개로 보이는 제목은 빈 글이다. */
export function talkTitles(env) {
  let titles
  const read = () => new Map(readT3Team(env, db => db.prepare(`SELECT thread_id AS thread,title FROM orchestration_v2_projection_threads
    WHERE deleted_at IS NULL ORDER BY updated_at DESC LIMIT 256`).all())?.map(row => [teamSessionForThread(row.thread), row.title]))
  return session => {
    const title = (titles ??= read()).get(parentTalk(env, session))
    return title && !teamPrivateText(title) ? title.replace(/[\r\n]+/gu, ' ').slice(0, 40) : ''
  }
}

/** 공동 판의 주소를 글에 적을 말로 바꾸는 함수. here는 이 기기의 이름이다. */
export function talkNames(env, here = 'local') {
  const title = talkTitles(env)
  const thread = t3Thread(env)
  return ({ device, session }) => {
    if (device !== here) return device === 'local' ? '공동 판이 있는 맥의 대화' : device + ' 기기의 대화'
    const parent = parentTalk(env, session)
    if (parent !== session && thread && parent === teamSessionForThread(thread)) return '이 대화의 다른 작업자'
    const shown = title(parent)
    return shown ? '「' + shown + '」 대화' : '이 맥의 다른 대화'
  }
}
