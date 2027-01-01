// 공동 판으로 묻거나 답한 글을 받는 대화가 지금 쉬고 있는지. 쉬는 Codex와 Antigravity 대화에는 깨우는 훅이 없고, 쉬는 Claude 대화도
// 깨우기를 기다리는 프로세스가 있을 때만 깨어난다. 모르면 보낸 쪽은 곧 답이 올 줄 알고 기다린다.
import { t3Thread, teamSessionForThread } from './team-connection.mjs'
import { ACTIVE, readT3Team } from './team-direct-input.mjs'
import { lockTeamWake } from './team-wake.mjs'

/** 이 기기의 주소가 가리키는 T3 대화가 쉬고 있으면 그 번호. 일하는 중이거나 지워졌거나 찾지 못하면 빈 글이다. */
function restingThread(env, session) {
  return readT3Team(env, db => {
    let thread
    // 주소는 대화 번호의 지문이라 거꾸로 풀 수 없다. 번호만 색인에서 읽어 맞춰 본다(실제 대화 940개에 1ms쯤).
    for (const { id } of db.prepare('SELECT thread_id AS id FROM orchestration_v2_projection_threads').iterate()) {
      if (teamSessionForThread(id) === session) { thread = id; break }
    }
    return thread && db.prepare(`SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ? AND status IN ${ACTIVE})`).get(thread, thread) && thread
  }) || ''
}

/** 그 대화를 깨우려고 기다리는 프로세스가 있는지. Claude의 깨우기 훅과 team watch가 도는 동안 쥐는 잠금을 본다. */
const waited = target => ['claude', 'watch'].some(kind => {
  const unlock = lockTeamWake(target, kind)
  unlock?.()
  return !unlock
})

/** 답을 바라고 보낸 글을 받는 대화가 곧 보지 못하면, 바로 깨우는 길을 한 줄로 준다. T3의 도구가 없는 곳과 다른 기기의 대화에는 주지 않는다. */
export function restingNote(env, settings, { id, ask, device, session }) {
  try {
    const thread = t3Thread(env) && device === settings.device && session && restingThread(env, session)
    if (!thread || waited({ ...settings, session })) return ''
    return '받는 대화는 지금 쉬고 있어 다음에 사람이 말을 걸 때에야 이 글을 봐요. ' +
      `바로 깨우려면 t3_thread_send에 threadId “${thread}”, clientRequestId “wiki-team-${id}”, message “공동 판 알림 ${id}번을 읽${ask ? '고 답해' : '어'} 주세요”를 넣어 부르세요.`
  } catch { return '' }
}
