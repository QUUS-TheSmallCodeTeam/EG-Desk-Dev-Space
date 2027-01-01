// 훅이 온 T3 대화를 찾는다. T3의 Codex 대화는 한 프로세스를 함께 써서 훅의 환경변수에 대화 번호가 없거나
// 그 프로세스를 처음 띄운 다른 대화의 것이 남아 있다. 엔진이 준 자기 대화 번호를 T3의 기록과 대조한다.
import { t3Thread } from './team-connection.mjs'
import { readT3Team } from './team-direct-input.mjs'
import { historyExists } from './t3-decision-source.mjs'

const nativeId = "json_extract(payload_json, '$.nativeThreadRef.nativeId')"

function recorded(env, native, named) {
  return readT3Team(env, db => {
    const row = db.prepare(`SELECT thread_id AS thread FROM orchestration_v2_projection_provider_threads
      WHERE ${nativeId}=? LIMIT 1`).get(native)
    if (row || !named) return { thread: row?.thread ?? null, running: null }
    const running = db.prepare(`SELECT ${nativeId} AS native FROM orchestration_v2_projection_provider_threads
      WHERE provider_thread_id=(SELECT provider_thread_id FROM orchestration_v2_projection_runs
        WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1)`).get(named)?.native
    return { thread: null, running: running ?? null }
  })
}

const WORKING = 5 * 60_000

/** 이 대화가 일하는 중이면 깨우지 않고 둔다. 다음 도구 결과가 첫 줄과 함께 전한다. 도구를 오래 쓰지 않으면 그대로 깨운다. */
export const stillWorking = (env, { at, pending }) => at - pending.sentAt < WORKING && readT3Team(env, db =>
  db.prepare('SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=? ORDER BY ordinal DESC LIMIT 1').get(t3Thread(env)))?.status === 'running'

/**
 * 이 훅이 어느 대화의 것인지 바로잡은 환경변수와, 그 대화 자신의 것인지(own).
 * own이 거짓이면 대화 안에서 명령으로 따로 띄운 실행(codex exec, claude -p)이다. 그런 실행이 부모 대화에 온
 * 알림을 먼저 가져가면 정작 물음을 받은 대화는 모른다.
 */
export function hookConversation(env, native, { codex = false } = {}) {
  const named = t3Thread(env)
  // 환경변수로 공동 판의 자리를 직접 정한 대화는 T3 기록에 없어도 그대로 믿는다.
  const placed = !named && env.EGDESK_DEV_WIKI_TEAM_SESSION !== undefined
  if (!historyExists(env)) return { env, own: true }
  const found = recorded(env, native, named)
  if (!found) return { env, own: placed || !codex }
  const thread = t3Thread({ T3CODE_THREAD_ID: found.thread })
  if (thread) return { env: thread === named ? env : { ...env, T3CODE_THREAD_ID: thread }, own: true }
  // T3는 새 대화의 엔진 번호를 조금 늦게 적는다. 그 대화에서 다른 번호가 돌고 있을 때만 안쪽 실행으로 본다.
  // Codex의 환경변수는 남의 것일 수 있어 기록에 적힐 때까지 기다린다.
  return { env, own: placed || (!!named && !codex && !found.running) }
}
