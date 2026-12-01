// Round m (L206, flag EGDESK_MEMBRAIN_SPLIT_BATCH, default off; only with EGDESK_MEMBRAIN_SPLIT): the pieces of a mixed message are judged by the same flow as before, but the
// questions each piece asks FIRST at every stage (transition, fact kind and target, create statement and subject, remember-prev) travel in ONE request. Every question name carries
// the piece number (membrain_fact_kind#2) and its instruction names the input it is about. Nothing here judges anything: the decision model answers every question; the follow-up
// questions (new thing, structure, time, ...) stay one call per piece and only for a piece whose own answers lead there.
// How: a dry run of each piece with a client that records its questions and answers none (so no stage is passed and nothing is proposed) gives the question sets the real flow
// asks; the merged request is sent once; each piece then runs its real flow through a client that returns its recorded questions' answers from that response (the same
// question and input, byte for byte) and sends every other request to the real client.

export const SPLIT_BATCH_HEADER = 'Several inputs follow, each under its own "### Input N" heading. Every question below says which input it is about; judge a question by that input alone, as if the other inputs were not there.'
export const splitBatchPrefix = k => `About Input ${k} only (the "Message" of this question is the one under "### Input ${k}"; do not use the other inputs). `
export const splitBatchName = (name, piece) => `${name}#${piece}`

/** A client that records every request and answers nothing usable: a flow run on it asks every first-stage question and proposes nothing. */
export function createProbeClient(recorded) {
  return { decide: async request => {
    recorded.push({ input: request.input, questions: request.questions })
    return { answers: Object.fromEntries(request.questions.map(question => [question.name, { type: 'missing' }])), model: 'probe', usage: null, latencyMs: 0 }
  } }
}

const keyOf = request => JSON.stringify([request.input, request.questions])

/**
 * buildSplitBatch(recorded) → { request: { input, questions }, entries: [{ piece, key, names: [[original, renamed]] }] } | null
 * recorded: per piece, the requests its dry run made. A request whose instructions are not plain text, or whose names collide inside the piece, stays out (it is asked by itself later).
 */
export function buildSplitBatch(recorded) {
  const blocks = [], questions = [], entries = []
  let inputNo = 0
  recorded.forEach((requests, pieceIndex) => {
    const piece = pieceIndex + 1, used = new Set(), numberOf = new Map()
    for (const request of requests) {
      if (!Array.isArray(request?.questions) || typeof request.input !== 'string') continue
      if (request.questions.some(q => typeof q?.instructions !== 'string' || used.has(q.name))) continue
      if (new Set(request.questions.map(q => q.name)).size !== request.questions.length) continue
      if (!numberOf.has(request.input)) { inputNo += 1; numberOf.set(request.input, inputNo); blocks.push(`### Input ${inputNo}\n${request.input}`) }
      const k = numberOf.get(request.input), names = []
      for (const q of request.questions) {
        used.add(q.name)
        const renamed = splitBatchName(q.name, piece)
        names.push([q.name, renamed])
        questions.push({ ...q, name: renamed, instructions: splitBatchPrefix(k) + q.instructions })
      }
      entries.push({ piece: pieceIndex, key: keyOf(request), names })
    }
  })
  if (!questions.length) return null
  return { request: { input: `${SPLIT_BATCH_HEADER}\n\n${blocks.join('\n\n')}`, questions }, entries }
}

const zeroUsage = usage => (usage && typeof usage === 'object' ? Object.fromEntries(Object.keys(usage).map(name => [name, 0])) : null)

/** The client one piece runs on: a request equal to a recorded one is answered from the batch response (once); anything else goes to the real client. A failed batch answers nothing from cache. */
export function createReplayClient({ client, built, result, index }) {
  const mine = new Map(built.entries.filter(entry => entry.piece === index).map(entry => [entry.key, entry]))
  return { decide: async request => {
    const entry = result ? mine.get(keyOf(request)) : null
    if (!entry) return client.decide(request)
    mine.delete(entry.key)
    const answers = Object.create(null)
    for (const [name, renamed] of entry.names) answers[name] = result.answers?.[renamed] ?? { type: 'missing' }
    // the batch's usage is shown once (on the first answer taken from it), never counted again for the others
    const first = !built.usageTaken
    built.usageTaken = true
    return { ...result, answers, usage: first ? result.usage : zeroUsage(result.usage) }
  } }
}
