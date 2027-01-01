// 앞서 한 말을 한 번 더 묻는다. 결정 모델이 답하지 못한 말은 바로잡는 말이었는지, 새 주제로 나눈 말은 앞말에 이어지는 말이었는지 본다.
// 다음 말을 물을 때 나란히 묻고, 그 말의 답이 다 오면 더 기다리지 않는다. 그래서 사람이 기다리는 시간은 늘지 않는다.
// 이미 지나간 답에 대한 반응은 세지 않는다. 주제는 합치기만 하고 다시 나누지 않는다. 물을 때마다 나뉘었다 합쳐지면 글도 붙었다 떨어진다.
import { approvedLineIn } from './corrections.mjs'
import { evaluateTurn } from './feedback-tracker.mjs'
import { joinTopics, messageKey } from './routing-events.mjs'

/** 결정 모델은 한 번에 여섯까지 받고, 이번 말에 셋을 묻는다. */
const AT_ONCE = 2
/** 다른 물음에는 답하면서 이 물음에만 답하지 못하면 그만 묻는다. */
const TRIES = 2

/** 이번 말을 적을 때, 다음 말에서 다시 물을 까닭을 함께 적는다. */
export function markAsked(frame, prior, talk, turn) {
  const why = turn ? turn.topic === 'new' && prior?.topic && 'split' : talk.speech.pieces.some(piece => piece.kind === 'own') && 'late'
  return why ? { ...frame, history: frame.history.with(-1, [...frame.history.at(-1).slice(0, 3), why, TRIES]) } : frame
}

/** 앞서 적어 둔 말을 다시 묻기 시작한다. 이번 말의 답이 모두 온 뒤에 stop을 부른다. */
export function askAgain({ store, delivery, channel = 'common' }, talk, decider) {
  const asking = new AbortController(), answers = new Map()
  let items = []
  try {
    const places = (talk.topicMessages ?? []).map(text => text && messageKey(text))
    items = (store.routingState(delivery.sessionId, delivery.agentKey, channel, 'prompt')?.history ?? [])
      .filter(([key, , , why]) => why && places.includes(key)).slice(-AT_ONCE)
      .map(([key, , at, why]) => ({ key, at, why, then: talk.asThen(places.lastIndexOf(key)) }))
      // 나눌 때는 몰랐던 것은 그 말에 한 답뿐이다. 답이 없으면 같은 것을 또 묻는 셈이다.
      .filter(({ why, then }) => why === 'late' || then.answered)
  } catch { /* 앞말을 읽지 못하면 이번 말만 묻는다. */ }
  for (const { key, why, then } of items) {
    const pieces = [...then.speech.pieces, ...(why === 'split' ? [{ kind: 'quote', text: then.answered }] : [])]
    decider.readTurn({ talk: { ...then, speech: { ...then.speech, pieces } }, signal: asking.signal, late: true })
      .then(turn => { if (turn && !asking.signal.aborted) answers.set(key, turn) }, () => {})
  }
  return {
    stop: () => asking.abort(),
    /** 답을 못 받았던 말이 바로잡는 말이었으면 남길 말로 적는다. 그 말을 짚어 알리는 것은 unkept-speech가 한다. */
    hear() {
      for (const { key, at, why, then } of items) {
        const turn = why === 'late' && answers.get(key)
        if (!turn || !evaluateTurn(turn, { asked: approvedLineIn(then.previousAnswer) !== null }).correction) continue
        try {
          if (!store.feedback.heard(then.said) && !store.feedback.hasKept(then.said)) store.feedback.recordTurn({ sessionId: delivery.sessionId, result: null, cue: { again: false }, prompt: then.said, at: new Date(at).toISOString() })
        } catch { /* 적지 못해도 이번 말의 글은 보낸다. */ }
      }
    },
    /** 앞 상태에 다시 물은 결과를 담는다. working은 이번 말의 물음에는 답이 왔는지다. */
    settled(prior, working) {
      let frame = prior
      for (const { key, why, then } of items) {
        const turn = answers.get(key)
        const own = frame.history?.findLast(([hash, , , mark]) => hash === key && mark)
        if (!own) continue
        const linked = why === 'split' && /^n\d+$/.test(turn?.topic ?? '') && then.topicMessages[Number(turn.topic.slice(1))]
        const into = linked && frame.history.findLast(([hash]) => hash === messageKey(linked))?.[1]
        const left = turn ? 0 : own[4] - (working ? 1 : 0)
        frame = { ...frame, history: frame.history.map(item => (item === own ? [...own.slice(0, 3), ...(left > 0 ? [why, left] : [])] : item)) }
        if (into) frame = joinTopics(frame, own[1], into)
      }
      return frame
    },
  }
}
