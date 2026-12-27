// 사람이 앞 답을 되묻거나 나무란 것을 세어, 위키와 훅의 어디를 보강할지 알려 준다. 알려 주기만 하고 스스로 고치지 않는다.
// 말, 인용, 직전 답은 받지도 저장하지도 않는다. 남기는 것은 확률 하나, 표지, 그때 붙어 있던 쪽의 id, 까닭뿐이다.
import { createHash } from 'node:crypto'
import { WikiError, transaction } from './schema.mjs'

/** 까닭: 위키에 없음, 있는데 안 붙음, 붙었는데 낡음, 붙었는데 안 지켜짐, 도구의 고장, 위키와 상관없음. */
export const CAUSES = Object.freeze(['absent', 'unattached', 'outdated', 'unheeded', 'machinery', 'unrelated'])
const PAGE_CAUSES = ['unattached', 'outdated', 'unheeded']
const FLOOR = { miss1: 0.6, fix: 0.6, miss2: 0.9, miss3: 0.8, change: 0.8, strong: 0.3, reactionPct: 50 }
const REACTIONS = ['correction', 'complaint', 'urging', 'unclear']
const TURN = /^([0-9a-f]{16}):([1-9]\d{0,6})$/

/**
 * 결정 모델의 확률로 이번 말을 어떻게 다룰지 정한다. 위에서부터 먼저 맞는 하나다.
 * approvedLine은 한 낱말 동의로 확인된 줄(코드가 글자로 견준다), asked는 직전 답이 위키에 적을지 물었는지다.
 */
export function evaluateTurn(turn, { approvedLine = null, asked = false } = {}) {
  const mass = turn.kind && REACTIONS.reduce((sum, name) => sum + (turn.kind[name] ?? 0), 0)
  const reactionPct = mass === null || turn.blame === null ? null : Math.round(((mass + turn.blame) / 2) * 100)
  const flags = { fix: turn.fix >= FLOOR.fix, miss1: turn.miss1 >= FLOOR.miss1, miss2: turn.miss2 >= FLOOR.miss2, miss3: turn.miss3 >= FLOOR.miss3, approval: approvedLine !== null }
  // 지시 변경 추정은 대조 안내에만 쓴다. 기록 확인에 대한 답은 제외하고 반응 합계와 저장 표지는 그대로 둔다.
  const change = turn.kind?.change
  const reviewChange = !asked && Number.isFinite(reactionPct) && Number.isFinite(change) && change >= FLOOR.change && change <= 1
  const action = flags.approval ? 'write_approved_line'
    : flags.miss1 && (!asked || flags.fix) ? 'miss_report'
      : flags.fix ? 'correction_flow'
        : !asked && (flags.miss2 || flags.miss3) ? 'count_only_confirm'
          : reactionPct >= FLOOR.reactionPct ? 'count_only_reaction'
            : reviewChange ? 'review_instruction_change' : 'none'
  return { action, correction: ['miss_report', 'correction_flow'].includes(action), reactionPct, strongly: (turn.strength?.strong ?? 0) >= FLOOR.strong, flags }
}

/** 이번 말을 받은 AI에게 붙일 한두 줄. id는 까닭을 남길 때 쓰는 턴 이름표다. */
export function noteFor(action, id) {
  const cause = `앞 답이 왜 어긋났는지 알면 wiki_record_feedback에 turn "${id}"와 까닭(${CAUSES.join(', ')})을 남겨 주세요.`
  const fix = `이 말은 바로잡음이거나 앞으로도 지킬 말로 보여요. 이 일이 끝난 뒤에도 남길 내용이면 wiki_record_correction으로 남겨 주세요(userMessage에 이번 말 전체, evidence.quote에 그 말의 한 구절).`
  return {
    write_approved_line: '사람이 직전 답에서 제안한 한 줄을 확인해 주었어요. wiki_record_correction의 note에 그 줄만 그대로 넣고, userMessage에 이번 말, previousAnswer에 직전 답을 넣어 남겨 주세요.',
    miss_report: `${fix}\n${cause}`,
    correction_flow: `${fix}\n${cause}`,
    count_only_confirm: '직전 답에 놓치거나 밀린 일이 드러나 있어요. 앞으로도 지킬 내용이면 바로 적지 말고, 답의 마지막 문단에 "[위키 기록 확인] <남길 한 줄>"을 적어 사람에게 확인받아 주세요.',
    count_only_reaction: `이 말은 앞 답에 대한 되묻기나 불만으로 보여요. 이것만으로 위키나 훅을 고치지 말아 주세요. ${cause}`,
    review_instruction_change: '같은 대상에 대한 앞선 지시와 이번 말의 목적·권한·기한을 대조해 바뀐 조건만 짚으세요. 어느 지시를 따를지 모호할 때만 실행 전에 충돌 내용을 알리세요. 추정만으로 지시를 기록·철회·실행하지 마세요.',
    none: '',
  }[action]
}

const BY_HAND = '사람이 보고 정한다. 자동으로 고치지 않는다'
const PROPOSALS = {
  unheeded: [1, 'hook_guard', '붙었는데 지켜지지 않았다. 파일을 고치기 직전에 붙는 규칙이나 점검 시험을 보강하는 변경'],
  machinery: [2, 'machinery', '도구가 고장 나 위키가 제대로 붙지 못했다. doctor의 결정 모델 줄과 앱의 상태 확인'],
  outdated: [3, 'page_body', '글이 낡았다. 원문을 읽고 wiki_record_correction으로 바로잡기'],
  unattached: [4, 'read_when', '있는데 붙지 않았다. 씨앗의 제목, 읽을 때, 별칭에 사람이 쓴 낱말 더하기'],
  absent: [5, 'new_page', '위키에 없다. 새 쪽 만들기'],
}

export function createFeedbackTracker(db, now = Date.now) {
  const iso = (at = now()) => new Date(at).toISOString()

  /** 턴 하나를 적고 이름표를 준다. result는 evaluateTurn의 답이고, 결정 모델이 답하지 못했으면 null이다. attached는 이 말을 듣기 전에 붙어 있던 쪽의 id다. */
  function recordTurn({ sessionId, result, attached = [], cause = null }) {
    const session = createHash('sha256').update(sessionId).digest('hex').slice(0, 16)
    return transaction(db, () => {
      const turnNo = (db.prepare('SELECT max(turn_no) AS last FROM turn_feedback WHERE session_hash = ?').get(session).last ?? 0) + 1
      db.prepare('INSERT INTO turn_feedback (session_hash, turn_no, recorded_at, reaction_pct, strongly, flags_json, attached_pages_json, cause) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(session, turnNo, iso(), result?.reactionPct ?? null, result?.strongly ? 1 : 0, JSON.stringify(result?.flags ?? {}), JSON.stringify(attached.slice(0, 100)), cause)
      return `${session}:${turnNo}`
    })
  }

  /** 까닭을 적는다. 지켜지지 않은 쪽은 마지막 제안 뒤로 두 번째이거나 반응이 거셌으면 제안으로 표시한다. */
  function recordCause({ turn, cause, pageId = null }) {
    const bad = message => { throw new WikiError('INVALID_INPUT', message) }
    const [, session, turnNo] = TURN.exec(turn) ?? bad('turn은 훅이 알려 준 턴 이름표여야 해요')
    if (!CAUSES.includes(cause)) bad(`cause는 ${CAUSES.join(', ')} 가운데 하나여야 해요`)
    const page = PAGE_CAUSES.includes(cause) ? pageId ?? bad(`${cause}이면 어느 쪽인지 pageId를 적어 주세요`) : null
    return transaction(db, () => {
      const row = db.prepare('SELECT rowid AS id, * FROM turn_feedback WHERE session_hash = ? AND turn_no = ?').get(session, Number(turnNo))
      if (!row) throw new WikiError('NOT_FOUND', '그 턴의 기록이 없어요')
      if (row.cause === cause && row.cause_page === page) return { turn, cause, proposed: false, duplicate: true }
      const { last } = db.prepare("SELECT coalesce(max(rowid), 0) AS last FROM turn_feedback WHERE cause = 'unheeded' AND cause_page = ? AND proposed_fix = 1 AND rowid != ?").get(page, row.id)
      const { n } = db.prepare("SELECT count(*) AS n FROM turn_feedback WHERE cause = 'unheeded' AND cause_page = ? AND rowid > ? AND rowid != ?").get(page, last, row.id)
      const proposed = cause === 'unheeded' && (n >= 1 || row.strongly === 1)
      db.prepare('UPDATE turn_feedback SET cause = ?, cause_page = ?, proposed_fix = ? WHERE rowid = ?').run(cause, page, proposed ? 1 : 0, row.id)
      return { turn, cause, ...(page ? { pageId: page } : {}), proposed }
    })
  }

  function summary(days = 14) {
    const rows = db.prepare('SELECT rowid AS id, * FROM turn_feedback WHERE recorded_at >= ? ORDER BY rowid').all(iso(now() - days * 86_400_000))
    const measured = rows.filter(row => row.reaction_pct !== null)
    const reactions = measured.filter(row => row.reaction_pct >= FLOOR.reactionPct)
    const groups = Object.groupBy(rows.filter(row => row.cause && row.cause !== 'unrelated'), row => `${row.cause}\n${row.cause_page ?? ''}`)
    const proposals = Object.values(groups).flatMap(group => {
      const { cause, cause_page: pageId } = group[0]
      const marked = group.findLast(row => row.proposed_fix === 1)
      if (cause === 'unheeded' && !marked) return []
      const [priority, kind, what] = PROPOSALS[cause]
      return [{ priority, kind, cause, pageId, count: cause === 'unheeded' ? group.filter(row => row.id <= marked.id).length : group.length, action: `${what} (${BY_HAND})` }]
    })
    return {
      windowDays: days, measuredTurns: measured.length, reactionTurns: reactions.length, reactionRatePct: measured.length ? Math.round((reactions.length / measured.length) * 1000) / 10 : 0,
      strongTurns: measured.filter(row => row.strongly === 1).length, unclassifiedReactionTurns: reactions.filter(row => !row.cause).length,
      byCause: Object.fromEntries(CAUSES.map(cause => [cause, rows.filter(row => row.cause === cause).length])),
      proposals: proposals.sort((a, b) => a.priority - b.priority || b.count - a.count || (String(a.pageId) < String(b.pageId) ? -1 : 1)).slice(0, 10),
    }
  }

  const prune = (days = 180) => db.prepare('DELETE FROM turn_feedback WHERE recorded_at < ?').run(iso(now() - days * 86_400_000))

  return { recordTurn, recordCause, summary, prune }
}
