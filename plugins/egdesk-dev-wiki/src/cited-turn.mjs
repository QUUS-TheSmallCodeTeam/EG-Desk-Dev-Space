// T3에서 답의 한 대목을 인용해 단 말을 읽는다. 손으로 '> 답' 아래에 적은 말과 같은 자료로 바로잡음인지 판정하고 이어지는 위키 글을 고른다.
// 중단, 재개, 권한, 작업자 수, 기한은 여기서 바꾸지 않고 저절로 기록하지도 않는다.
import { markAsked } from './asked-again.mjs'
import { changedEditions } from './changed-editions.mjs'
import { approvedLineIn } from './corrections.mjs'
import { contextLimit } from './context-delivery.mjs'
import { correctionCue, evaluateTurn, noteFor } from './feedback-tracker.mjs'
import { matchedPages, rememberTopic, topicFrame, topicNotice, topicPages } from './routing-events.mjs'
import { BROKEN, decisionSetting } from './selector-decision.mjs'
import { selectPages, withPending } from './selector.mjs'
import { conversationAround } from './t3-talk.mjs'

/**
 * said는 citedSpeech가 되돌린 글('> 인용한 대목' 아래에 댓글), route는 훅의 결정 모델 길이다.
 * 답은 { cue, note, attach }: 남길 것이 있는 말인지, 판정에 맞는 안내, 앞 안내(lead) 뒤에 고른 글을 붙이는 함수.
 */
export async function readCited(context, said, route, { limit }) {
  const { store, delivery, env, channel = 'common' } = context
  const { decider } = route
  const setting = decisionSetting(env, store)
  const topics = setting.enabled && setting.source === 'wiki'
  const talk = decider && conversationAround(context, { prompt: said, topics })
  const listed = store.listPages()
  const attached = decider ? delivery.pageIds() : []
  const [{ pages, by, reason }, turn] = await Promise.all([
    selectPages({ pages: listed, query: said, searchText: terms => store.searchText(terms),
      decide: decider && (({ pages, localPages, signal }) => decider.pick({ pages, talk, signal, calibrated: topics, groundedIds: localPages.map(page => page.id) })) }),
    decider?.readTurn({ talk }),
  ])
  route.finish(by)

  const result = turn ? evaluateTurn(turn, { asked: approvedLineIn(talk.previousAnswer) !== null }) : null
  const heard = correctionCue(said)
  const cue = !result ? heard : result.correction ? heard ?? { again: false } : null
  const broken = BROKEN.includes(reason)
  let note = ''
  if (turn || broken || cue) {
    try {
      const id = store.feedback.recordTurn({ sessionId: delivery.sessionId, result, attached, cause: broken ? 'machinery' : null, cue, prompt: said })
      if (result) note = noteFor(result.action, id, { cited: true })
    } catch { /* 세지 못해도 안내와 글은 보낸다. */ }
  }

  function attach(lead) {
    let selected = pages, frame, notice = ''
    if (!context.crossRoot && !talk?.externalBlocked) {
      const prior = store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt')
      const scoped = topicPages(selected, listed).map(page => page.id)
      frame = topicFrame(prior, talk?.topicText || said, talk?.topicMessages ?? [], turn?.topic, scoped, scoped[0] ?? selected[0]?.id)
      const returning = frame.topics.find(item => item.topic === frame.topic)
      if (returning) {
        const again = store.resumedPages(listed, new Set([...returning.pages, ...returning.pending]))
        selected = withPending([...new Map([...again, ...selected].map(page => [page.id, page])).values()], listed)
      }
      notice = topicNotice(prior, frame, listed, selected, store.deliveries(delivery.sessionId, delivery.agentKey))
      if (decider) frame = markAsked(frame, prior, talk, turn)
    }
    const changed = context.crossRoot ? { pages: [], notice: '' } : changedEditions(delivery, listed)
    selected = [...changed.pages, ...selected]
    const head = [lead, changed.notice, notice].filter(Boolean).join('\n\n')
    const max = contextLimit(context, 'prompt', limit) - (head ? head.length + 2 : 0) - delivery.reserveChanges()
    const wiki = delivery.pages(selected, { max, header: 'EG-Desk 개발 위키에서 이 질문과 이어지는 글이에요.', tests: false, priority: true, packet: context.packet, follow: true })
    if (frame) {
      const kept = topicPages(selected, listed).map(page => page.id)
      store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt', rememberTopic(frame, kept, delivery.deferredPages, delivery.pageIds(), matchedPages(pages, by)))
    }
    return [head, wiki].filter(Boolean).join('\n\n')
  }
  return { cue, note, attach }
}
