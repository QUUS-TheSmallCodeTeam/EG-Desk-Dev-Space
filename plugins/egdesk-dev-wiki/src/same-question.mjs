// 같은 물음을 두 번 보내지 않는다. 한 대화에서 같은 글로 같은 것을 또 물으면 앞에 받은 답을 쓰고, 다른 훅이 지금 묻고 있으면 그 답을 기다린다.
// Antigravity는 한 차례 안에서도 훅을 다시 부르고, 되감은 말을 그대로 다시 보내는 일도 있다. 두 번째에 낱말로 고른 다른 글이 붙지도 않는다.
// 물음의 종류마다 마지막 하나만 둔다. 물음의 지문과 받은 확률만 적고, 말과 쪽의 글은 적지 않는다.
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

/** 답은 대개 1초 안에 온다. 사람이 멈춰 묻던 훅이 끝났으면 답이 오지 않으므로, 보낸 지 이만큼 지난 물음은 기다리지 않고 새로 묻는다. */
const ANSWER_MS = 2000
// 확률은 목차의 차례대로 온다. 쪽의 id를 되풀이해 적지 않게 묶음마다 첫 쪽의 자리와 확률만 적는다.
const packed = (ids, picks) => picks.map(({ none, pages }) => [ids.indexOf(Object.keys(pages)[0]), none, ...Object.values(pages)])
const unpacked = (ids, rows) => rows.map(([from, none, ...given]) => ({ none, pages: Object.fromEntries(given.map((p, i) => [ids[from + i], p])) }))

/** 이 대화의 이 물음. 대화를 모르거나 적을 수 없으면 null이다. */
export function sameQuestion({ store, delivery, channel = 'common' }, kind, body) {
  if (!delivery?.recording) return null
  const ids = (body.pages ?? []).map(page => page.id)
  const key = createHash('sha256').update(JSON.stringify([delivery.sessionId, delivery.agentKey, kind, body])).digest('hex')
  const slot = update => store.routingState(delivery.sessionId, delivery.agentKey, channel, 'question:' + kind, update)
  /** 앞에 받은 답. 없으면 null이다. */
  const answer = () => {
    try {
      const saved = slot()
      return saved?.key === key ? { ...saved.given, ...(saved.picks && { picks: unpacked(ids, saved.picks) }) } : null
    } catch { return null }
  }
  return {
    key, answer,
    keep({ picks, turn }) {
      try {
        const rows = picks && packed(ids, picks)
        if (turn || (rows && JSON.stringify(unpacked(ids, rows)) === JSON.stringify(picks))) slot({ key, given: { ok: true, ...(turn && { turn }) }, ...(rows && { picks: rows }) })
      } catch { /* 적지 못하면 다음에 다시 묻는다. */ }
    },
    /** 다른 훅이 같은 것을 묻고 있는 동안 기다린다. 그 답이 오지 않으면 null이다. */
    async wait(ledger, until, now) {
      while (now() < until && ledger.isOpen(key, ANSWER_MS)) {
        await sleep(40)
        const given = answer()
        if (given) return given
      }
      return answer()
    },
  }
}
