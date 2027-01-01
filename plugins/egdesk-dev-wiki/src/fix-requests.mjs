// 글을 더 적어도 되풀이될 놓침을 대화의 AI에게 고칠 일로 넘긴다. 붙어 있던 글이 거듭 지켜지지 않았거나 도구가 어긋난 경우다.
// 알려 주기만 한다. 새로 생긴 일은 다음 말에 한 번, 닫지 않은 일은 모두 합쳐 하루에 한 가지만 다시 알린다.
// 말의 글은 남기지 않는다. 넘긴 때와 닫은 결과만 그 말의 줄에 더한다.
import { ownCommand } from './install/paths.mjs'
import { transaction } from './schema.mjs'

const DAY = 86_400_000
export const FIX_RESULTS = Object.freeze(['done', 'dropped'])

const handoffOf = row => JSON.parse(row.flags_json).handoff ?? {}
const toldAt = row => Date.parse(handoffOf(row).told ?? '') || 0
const sameWork = one => other => other.cause === one.cause && other.cause_page === one.cause_page
const day = at => new Date(at).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' }).replace(/\.\s*/g, '/').replace(/\/$/, '')
export const fixClosed = row => FIX_RESULTS.includes(handoffOf(row).closed)
// 결정 모델이 답하지 못한 차례도 도구 탓으로 세지만 사람의 반응을 잰 말이 아니다. 그것은 doctor의 결정 모델 줄에서 본다.
export const needsFix = row => (row.cause === 'unheeded' ? row.proposed_fix === 1 : row.cause === 'machinery' && row.reaction_pct !== null) && !fixClosed(row)
/** 같은 쪽의 놓침 가운데 마지막으로 닫은 뒤의 것. 고친 뒤에 다시 어긋난 일만 새로 센다. */
export const sinceClosed = (rows, work) => {
  const same = rows.filter(sameWork(work))
  return same.slice(same.findLastIndex(fixClosed) + 1)
}

export function createFixRequests(db, now) {
  const read = () => db.prepare("SELECT rowid AS id, * FROM turn_feedback WHERE cause IN ('unheeded', 'machinery') ORDER BY rowid").all()
  const mark = (row, handoff) => db.prepare("UPDATE turn_feedback SET flags_json = json_set(flags_json, '$.handoff', json(?)) WHERE rowid = ?")
    .run(JSON.stringify({ ...handoffOf(row), ...handoff }), row.id)

  /** 이번에 넘길 고칠 일 하나. 같은 쪽의 놓침은 한 가지 일이고 가장 최근의 차례로 넘긴다. pageOf는 지금 살아 있는 쪽을 찾는다. */
  function takeFix(pageOf) {
    return transaction(db, () => {
      const rows = read()
      const works = Object.values(Object.groupBy(rows.filter(row => needsFix(row) && (!row.cause_page || pageOf(row.cause_page))), row => `${row.cause}\n${row.cause_page ?? ''}`))
        .map(group => ({ row: group.at(-1), told: Math.max(...group.map(toldAt)) })).sort((a, b) => a.told - b.told || a.row.id - b.row.id)
      const [next] = works
      if (!next || (next.told && works.at(-1).told > now() - DAY)) return null
      const { row } = next
      mark(row, { told: new Date(now()).toISOString() })
      const missed = sinceClosed(rows, row).filter(item => item.id <= row.id)
      return { turn: `${row.session_hash}:${row.turn_no}`, cause: row.cause, page: row.cause_page ? pageOf(row.cause_page) : null,
        times: missed.length, days: [...new Set([missed[0], row].map(item => day(item.recorded_at)))] }
    })
  }

  /** 넘긴 일을 닫는다. 같은 쪽의 열린 놓침을 함께 닫는다. */
  const closeFix = (work, fix) => { for (const row of read().filter(sameWork(work)).filter(needsFix)) mark(row, { closed: fix }) }

  return { takeFix, closeFix }
}

/** 넘기는 글. 무엇이 어긋났는지, 무엇으로 고치는지, 어떻게 닫는지. */
export function fixNote({ turn, cause, page, times, days }) {
  const when = days.join('~')
  const what = cause === 'unheeded'
    ? `위키 글 「${page.title}」[${page.id}]은 이미 붙어 있었는데 ${times > 1 ? `지켜지지 않은 일이 ${times}번 있었어요(${when})` : `지켜지지 않아 사용자가 세게 바로잡았어요(${when})`}. 글을 더 적어도 되풀이될 수 있으니, 그 일을 하기 직전에 알려 주는 훅이나 어긋난 것을 찾아내는 시험으로 고칠 수 있는지 살펴 주세요.`
    : `위키 글이 제때 오지 않은 까닭이 글이 아니라 도구에 있다고 적힌 일이 ${times}번 있었어요(${when}). ${ownCommand()} doctor에서 무엇이 어긋났는지 보고 고칠 수 있는지 살펴 주세요.`
  return `${what} 이번에 맡은 일이 먼저예요. 고쳤으면 fix에 done, 그럴 일이 아니면 dropped를 넣어 turn "${turn}", cause "${cause}"${page ? `, pageId "${page.id}"` : ''}와 함께 wiki_record_feedback에 남겨 주세요. 남길 때까지 하루에 한 번만 다시 알려요. 이 일로 사용자에게 묻지 않아요.`
}
