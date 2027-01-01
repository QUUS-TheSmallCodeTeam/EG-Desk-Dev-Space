// Claude에 예약해 둔 말(CronCreate, ScheduleWakeup, /loop)이 때가 되어 저절로 들어온 것인지 가린다.
// Claude Code는 그 글을 사람이 친 말과 똑같은 모양으로 훅에 준다. 알 수 있는 것은 답을 끝낼 때마다 주는 예약 목록(session_crons)뿐이다.
// 예약은 답이 끝나고 쉬는 동안에만 돌아, 그때 적어 두면 들어올 때 견줄 수 있다. 대화 기록은 읽지 않아 기록이 커도 느려지지 않는다.
// 사람이 똑같은 말을 칠 수도 있으므로 돌 때(next_fire_at)가 된 예약만 본다. 글은 적지 않고 지문, 길이, 돌 때만 적는다.
import { createHash } from 'node:crypto'

/** 요약으로 대화의 구간이 바뀌어도 남게, 작업자 이름 대신 이 이름으로 적는다. */
const OWNER = 'claude-schedules'
/** 목록의 글은 이 길이에서 잘리고, 남은 글자 수가 뒤에 붙는다. */
const SHOWN = 1000
const REST = /^\u2026 \[\+(\d+) chars\]$/
const MINUTE = 60_000

const saved = ({ store, delivery }, update) => store.routingState(delivery.sessionId, OWNER, 'claude', 'due', update)
const digest = text => createHash('sha256').update(text.slice(0, SHOWN)).digest('hex')
const listens = ({ channel, delivery }) => channel === 'claude' && delivery.recording && delivery.agentKey === 'main'

/** 예약 하나를 [글의 지문, 글의 길이, 돌 때, 되풀이하는지]로 적는다. 돌 때를 주지 않는 판이면 지금부터로 본다. */
function noted(cron, now) {
  const { prompt, next_fire_at: at, recurring } = cron ?? {}
  if (typeof prompt !== 'string' || !prompt) return []
  const rest = REST.exec(prompt.slice(SHOWN))
  return [[digest(prompt), rest ? SHOWN + Number(rest[1]) : prompt.length, Number.isFinite(at) ? Math.floor(at) : now, recurring !== false]]
}

/** 답을 끝낼 때, 이 대화에 걸려 있는 예약을 적어 둔다. 예약이 없으면 적어 둔 것만 지운다. */
export function keepSchedules(context, now = Date.now()) {
  const crons = context.payload.session_crons
  if (!listens(context) || !Array.isArray(crons)) return
  try {
    const due = crons.flatMap(cron => noted(cron, now))
    if (due.length || saved(context)) saved(context, due.length ? { due } : null)
  } catch { /* 적지 못하면 예약해 둔 말도 지금처럼 읽을 뿐이다. */ }
}

/** 글 전체가 예약 글로만 되어 있으면 그 예약들. 같은 때에 돈 예약은 줄바꿈 하나로 이어져 한 번에 온다. */
function madeOf(text, due) {
  const seen = new Set()
  for (const item of due) {
    const [hash, length] = item
    if (seen.has(hash + length) || text.length < length) continue
    seen.add(hash + length)
    if (digest(text.slice(0, length)) !== hash) continue
    if (text.length === length) return [item]
    const rest = text[length] === '\n' && madeOf(text.slice(length + 1), due.filter(other => other !== item))
    if (rest) return [item, ...rest]
  }
  return null
}

/**
 * 지금 들어온 말이 때가 된 예약의 글인지. 맞으면 그 예약은 다시 돌 때까지 지나간 것으로 적는다.
 * 훅 둘이 같은 말을 함께 받으므로 그 말의 번호(prompt_id)도 적어, 늦게 읽은 쪽도 같은 답을 얻게 한다.
 */
export function firedSchedule(context, now = Date.now()) {
  if (!listens(context)) return false
  try {
    const { due = [], prompt } = saved(context) ?? {}, id = context.payload.prompt_id
    if (prompt && prompt === id) return true
    const late = due.filter(([, , at]) => at <= now)
    const fired = late.length && (madeOf(context.hostPrompt, late) ?? madeOf(context.payload.prompt, late)) // 알림과 함께 왔으면 알림을 뗀 글로도 본다.
    if (!fired) return false
    // 되풀이하는 예약도 1분 안에 다시 돌지는 않는다. 답을 끝까지 마치면 다음에 돌 때를 새로 받는다.
    saved(context, { due: due.flatMap(item => !fired.includes(item) ? [item] : item[3] ? [item.with(2, now + MINUTE)] : []), prompt: id })
    return true
  } catch { return false }
}
