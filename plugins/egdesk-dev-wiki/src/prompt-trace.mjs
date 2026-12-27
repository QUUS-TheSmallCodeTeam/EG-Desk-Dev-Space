// A preparation is local to one opted-in conversation and pinned checkout.
// This is not a receipt. Only the host can supply the matching message.
import { createHash } from 'node:crypto'

export function promptDigest(scope, sessionId, kind, value) {
  return createHash('sha256').update(JSON.stringify([scope, sessionId, kind, value])).digest('hex')
}

// Take a copy at selection time. Late callbacks (for example a timeout)
// cannot change what the hook observed before composing its response.
export function tracePreparation({ scope, sessionId, serial, turnId, prompt, stages, route, selected, cursor }) {
  if (!scope || !Number.isSafeInteger(serial) || serial < 1 || turnId === undefined) return null
  const promptHash = promptDigest(scope, sessionId, 'prompt', prompt)
  const observed = { serial, turnId, promptHash, route, ...stages, selected,
    ...(cursor === undefined ? {} : { cursor }) }
  return (store, text, included) => {
    const textHash = text ? promptDigest(scope, sessionId, 'context', text) : null
    store.recordPromptTrace(sessionId, scope, { ...observed, textHash, included })
  }
}
