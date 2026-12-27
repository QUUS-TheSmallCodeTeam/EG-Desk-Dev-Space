// '기록 없이 시작'한 대화에서 한 말과 답은 그 대화의 AI에게만 간다: 바깥 판단 모델에는 하나도 보내지 않는다.
//
// 판단 모델에 묻는 자리는 여럿이고 늘어난다. 자리마다 막으면 새 자리가 빠지므로 막는 곳은 하나다: 모든 물음이 지나는 createDecisionClient의 decide()가 inOneTimeTalk()이면 보내지 않는다.
// 지금 하는 일이 어느 대화의 것인지는 말이 들어오는 문에서 적는다(AsyncLocalStorage: 그 일이 뒤로 미뤄 둔 일까지 따라간다).
//   - 다리 안: oneTimeScope(기록 없는 대화인지, 할 일). 말을 보낼 때, AI가 보낸 것이 올 때, 명령을 돌려도 되는지 물을 때(codex-chat-runtime.mjs)
//   - 화면이 다리에 묻는 말: oneTimeRequest로 감싼 문에서, 몸통을 읽는 순간(readJsonBody의 noteTalkOf) 그 몸통이 가리키는 대화로 안다
// 문마다 늘 새로 적는다. 엔진 연결은 여러 대화가 함께 쓰므로, 연결을 연 대화의 것을 물려받으면 여느 대화가 막히거나 기록 없는 대화의 말이 샌다.
import { AsyncLocalStorage } from 'node:async_hooks'

const talk = new AsyncLocalStorage()

export const inOneTimeTalk = () => talk.getStore()?.once === true
export const oneTimeScope = (once, run) => talk.run({ once: once === true }, run)

/** isOneTime({ conversationId, clientThreadId }) → boolean. */
export const oneTimeRequest = (isOneTime, handle) => (...args) => talk.run({ once: false, isOneTime }, () => handle(...args))

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
/** 몸통의 맨 위와 한 겹 아래(turn, dto, thread, …)가 가리키는 대화. */
export function noteTalkOf(body) {
  const door = talk.getStore()
  if (!door?.isOneTime || door.once || !plain(body)) return
  for (const part of [body, ...Object.values(body).filter(plain)]) {
    const { conversationId, clientThreadId } = part
    if (part.stateless === true || part.startStateless === true || ((conversationId || clientThreadId) && door.isOneTime({ conversationId, clientThreadId }) === true)) { door.once = true; return }
  }
}
