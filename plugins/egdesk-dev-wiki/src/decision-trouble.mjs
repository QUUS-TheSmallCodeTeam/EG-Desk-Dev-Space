// 결정 모델이 결제나 열쇠 때문에 답하지 않는 까닭을 한 줄로 적는다. 훅은 이 맥의 낱말 고르기로 조용히 돌아가므로 적어 주지 않으면 아무도 모른다.
// 열쇠는 이 프로세스에 없고 장부에는 까닭의 이름만 있다. 다시 부르거나 설정을 바꾸지 않는다.
import { decisionSetting } from './selector-decision.mjs'

// 사람이 열쇠나 결제를 손봐야 풀리는 것만 든다. 저절로 풀리는 것(늦음, 잠깐 몰림)과 사람이 정한 것(우리 월 한도, 끔)은 말하지 않는다.
const REFUSED = {
  invalid_key: 'Gemini가 이지데스크에 저장된 열쇠를 받지 않음',
  no_credit: 'Gemini 크레딧이 남지 않음',
  spend_limit_reached: 'Gemini의 지출이나 사용 한도에 닿음',
  not_configured: '이지데스크에 저장된 Gemini 열쇠가 없음',
}
const two = part => String(part).padStart(2, '0')
export const when = iso => { const at = new Date(iso); return `${at.getMonth() + 1}/${at.getDate()} ${two(at.getHours())}:${two(at.getMinutes())}` }

/** `이지데스크 지금 상태`에 얹을 줄. 결정 모델을 끄고 있거나 마지막으로 물은 것에 답했으면 없다. */
export function decisionTrouble(store, env = process.env) {
  try {
    const refused = decisionSetting(env, store).switchOn && store.ledger.refused(Object.keys(REFUSED))
    return refused ? [`결정 모델이 ${when(refused.at)}부터 답하지 않음: ${REFUSED[refused.code]}. 그동안 대화에 붙는 위키 글은 이 맥에서 낱말로만 고름`] : []
  } catch { return [] }
}
