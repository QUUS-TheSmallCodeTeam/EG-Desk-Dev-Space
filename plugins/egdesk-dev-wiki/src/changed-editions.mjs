// 열린 대화가 들고 있는 적용 기준과 사람의 결정이 그 사이 바뀌었는지 본다.
// 다른 대화에서 사람이 새로 정한 것을 모르면, 이 대화는 옛 결정대로 계속 일한다.
// 그래서 이번 말과 이어지지 않아도 알린다. 다른 참고 자료는 다시 골라질 때 새 판이 간다.
// 늘 지키라고 새로 정한 규칙은 이 대화를 시작할 때 없던 글이므로 받은 적이 없어도 한 번 붙인다.
import { alwaysAttached, hasContextAuthority } from './formatter.mjs'
import { withPending } from './selector.mjs'
import { WRITING_GUIDE } from './writing-request.mjs'

/** listed는 지금 유효한 쪽 전체다. pages는 다시 붙일 쪽, notice는 무엇이 바뀌었는지 알리는 글이다. */
export function changedEditions(delivery, listed) {
  const { store, sessionId, agentKey } = delivery
  if (!delivery.recording) return { pages: [], notice: '' }
  // 전문으로 받았거나 한 줄로 받은 가장 새 판. 글쓰기 안내의 요지는 세지 않는다. 글을 쓸 때 그때 판의 전문이 간다.
  const held = new Map()
  for (const { key, rev } of store.deliveries(sessionId, agentKey)) {
    if (key === `line:${WRITING_GUIDE}`) continue
    const id = key.replace(/^line:/, '')
    held.set(id, Math.max(rev, held.get(id) ?? 0))
  }
  const notes = []
  const pages = withPending(listed.filter(page => held.has(page.id) ? hasContextAuthority(page) : !page.pinned && alwaysAttached(page)), listed).filter(page => {
    if (held.get(page.id) === page.rev) return false
    const before = store.revisions(page.id).find(item => item.rev === held.get(page.id))
    // 별칭이나 읽을 때만 손질한 판은 글이 같으므로 다시 붙이지 않는다.
    if (before?.title === page.title && before.body === page.body) return false
    if (before) notes.push(`앞서 받은 「${before.title}」 글은 그 뒤에 바뀌었어요. 지금은 ${page.rev}판이에요.`)
    return true
  })
  const live = new Set(listed.map(page => page.id))
  for (const { id, title } of store.withdrawnDecisions([...held.keys()].filter(id => /^(?:note|fix)\//.test(id) && !live.has(id)))) {
    if (delivery.once(`line:withdrawn:${id}`)) notes.push(`앞서 받은 「${title}」 글은 그 뒤에 사람이 거뒀어요. 더는 따르지 않아요.`)
  }
  for (const id of store.hiddenAfterDelivery(sessionId, agentKey)) {
    if (delivery.once(`line:hidden:${id}`)) notes.push(`앞서 받은 [${id}] 글은 잘못 적혀 사람이 위키에서 가렸어요. ${live.has(id) ? '지금 붙는 글만 따라요.' : '더는 따르지 않아요.'}`)
  }
  for (const id of store.closedElsewhere(sessionId, agentKey)) {
    if (!live.has(id) && delivery.once(`line:closed:${id}`)) notes.push(`앞서 받은 [${id}] 글은 다른 컴퓨터에서 거뒀거나 다른 글에 합쳐 닫혔어요. 지금 붙는 글만 따라요.`)
  }
  return { pages, notice: notes.join('\n') }
}
