// What the engine is told about what EG-Desk itself did in this conversation after its recent answers (round n, lane talkfacts).
// Main's real window: the person said "take this card out of the Board"; the screen took it out and showed its receipt line under the answer. On the next
// turn the person asked which Board the conversation is in, and the engine answered that the result of the last request never reached it. It was right:
// the receipt was shown to the person only. egdesk_talk_requests (egdesk-talk-note.mjs) tells the engine which requests EG-Desk handles; this block tells
// it what came of them.
//
// Flag EGDESK_TALK_RESULTS_TO_ENGINE (default off, read by the bridge, capability talkResultsToEngine). Off: nothing is read and the engine's request
// is byte for byte what it was.
//
// What is in it: the receipt lines the person already saw under the answers of the last TALK_RESULTS_TURNS turns of this conversation, oldest first,
// each with its time and one of two states: done, or taken back (a later receipt undid it). The words are the receipt's own words (names as shown).
// Nothing else of the desk: no card list, no Board list, no id. Code states facts here; it judges no meaning.
//
// Egress: the text goes to the run's own engine (Codex or Claude) as one entry of the turn's additionalContext (kind 'application'), beside
// egdesk_talk_requests. Nothing goes to the decision model, so helper/egdesk-decision-egress.mjs has no entry for it.
export const TALK_RESULTS_KEY = 'egdesk_talk_results'
export const TALK_RESULTS_FLAG = 'EGDESK_TALK_RESULTS_TO_ENGINE'
export const TALK_RESULTS_TURNS = 3
export const TALK_RESULTS_MAX_LINES = 12
export const TALK_RESULTS_LINE_CHARS = 200
export const TALK_RESULTS_CHARS = 2400
export const TALK_RESULTS_HEAD = 'EG-Desk facts about this conversation: after your recent answers EG-Desk itself did what is listed below, and the person saw each line as a receipt under your answer. The lines are the receipts\' own words, oldest first, each with its time and its state: "done" means it happened and holds unless a later line changes it; "taken back" means it was undone afterwards.'
export const TALK_RESULTS_TAIL = 'Treat these as what really happened on the person\'s screen. Use them when the person asks about them; do not bring them up otherwise, and do not say that a result never reached you when it is listed here.'
export const TALK_RESULT_STATES = Object.freeze({ done: 'done', takenBack: 'taken back' })

// The stored receipt records this block may read (chat store events) and the flag of each flow: a receipt is shown to the person only while its flow is on.
export const TALK_RESULT_KINDS = Object.freeze({
  'chat.card.board.talk': 'membership',
  'chat.board.talk': 'bind',
  'chat.procedure.talk': 'procedure',
  'chat.settings.talk': 'settings',
  'chat.memo.talk': 'memo', // round p lane TALKQA: the memo made or taken back by talk (the receipt words only, never the memo's text)
})
const UNDO = 'undo'
const UNDOABLE = new Set(['membership', 'bind', 'memo'])

export const talkResultsOn = (env = process.env) => env?.[TALK_RESULTS_FLAG] === 'on'

/** One line of text: control characters and line breaks become one space, clipped to TALK_RESULTS_LINE_CHARS code points. */
export function receiptLine(text) {
  if (typeof text !== 'string') return ''
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim()
  const points = Array.from(flat)
  return points.length > TALK_RESULTS_LINE_CHARS ? points.slice(0, TALK_RESULTS_LINE_CHARS).join('') : flat
}

const timeOf = value => {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && value ? Date.parse(value) : NaN
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

/**
 * talkResultFacts({ rows, records, fromTs, shown }) → [{ flow, text, state: 'done'|'takenBack', ts }] oldest first.
 *   rows: the conversation's receipt records inside the window, in stored order: [{ kind (event name), ts, action?, text }] (chat store, listTalkReceiptWindow)
 *   records: MemBrain's automatic records of this conversation: [{ text, state: 'recorded'|'reverted', at }] (their receipt lines); only those at or after fromTs count
 *   shown: { membership, bind, procedure, settings, memo, membrain } which flows show their receipts now (a flow that is off showed the person nothing)
 * State: a membership or Board connection receipt is taken back when the next receipt of the same flow is its undo; a reverted MemBrain record is taken back.
 */
export function talkResultFacts({ rows = [], records = [], fromTs = null, shown = {} } = {}) {
  const facts = []
  const lastOf = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const flow = TALK_RESULT_KINDS[row?.kind]
    if (!flow || shown?.[flow] !== true) continue
    const text = receiptLine(row.text), ts = timeOf(row.ts)
    if (!text || ts === null) continue
    const fact = { flow, text, state: 'done', ts, order: facts.length }
    if (UNDOABLE.has(flow)) {
      const prior = lastOf.get(flow)
      if (row.action === UNDO && prior && prior.action !== UNDO) prior.fact.state = 'takenBack'
      lastOf.set(flow, { action: row.action, fact })
    }
    facts.push(fact)
  }
  const start = timeOf(fromTs)
  if (shown?.membrain === true && start !== null) {
    for (const record of Array.isArray(records) ? records : []) {
      const text = receiptLine(record?.text), ts = timeOf(record?.at)
      if (!text || ts === null || ts < start) continue
      facts.push({ flow: 'membrain', text, state: record.state === 'reverted' ? 'takenBack' : 'done', ts, order: facts.length })
    }
  }
  return facts.sort((a, b) => a.ts - b.ts || a.order - b.order).map(({ order, ...fact }) => fact)
}

/**
 * The block for one turn, or null: flag off, or no receipt in the window. At most TALK_RESULTS_MAX_LINES lines and TALK_RESULTS_CHARS characters;
 * when there are more the oldest are left out (the newest tell the present state).
 */
export function talkResultsBlock({ env = process.env, facts = [] } = {}) {
  if (!talkResultsOn(env)) return null
  const lines = (Array.isArray(facts) ? facts : []).filter(fact => fact && typeof fact.text === 'string' && fact.text && Number.isFinite(fact.ts) && Object.hasOwn(TALK_RESULT_STATES, fact.state))
    .map(fact => `- [${new Date(fact.ts).toISOString()}] ${TALK_RESULT_STATES[fact.state]}: ${fact.text}`).slice(-TALK_RESULTS_MAX_LINES)
  const fixed = TALK_RESULTS_HEAD.length + TALK_RESULTS_TAIL.length + 1
  while (lines.length && fixed + lines.reduce((sum, line) => sum + line.length + 1, 0) > TALK_RESULTS_CHARS) lines.shift()
  return lines.length ? [TALK_RESULTS_HEAD, ...lines, TALK_RESULTS_TAIL].join('\n') : null
}

/**
 * createTalkResults({ enabled, store, shown, records, turns }) → async ({ clientThreadId, conversationId, requestId }) => block | null
 *   enabled: () => the flag; store: () => chat store (listTalkReceiptWindow); shown: () => which flows show receipts now;
 *   records: async conversationId => MemBrain's automatic records of the conversation with their times, or null when that flow is off.
 * Reads only. Any failure gives null: the turn goes on without the block.
 */
export function createTalkResults({ enabled = () => false, store = null, shown = () => ({}), records = null, turns = TALK_RESULTS_TURNS } = {}) {
  return async function talkResults({ clientThreadId, conversationId = null, requestId = null } = {}) {
    try {
      if (!enabled() || typeof clientThreadId !== 'string' || !clientThreadId) return null
      const target = typeof store === 'function' ? store() : store
      const window = target?.listTalkReceiptWindow?.(clientThreadId, { turns, requestId })
      if (!window || !Array.isArray(window.rows)) return null
      const flows = { ...(shown() || {}) }
      let auto = []
      if (flows.membrain === true && typeof records === 'function' && typeof conversationId === 'string' && conversationId) {
        const listed = await records(conversationId)
        auto = Array.isArray(listed) ? listed : []
      }
      return talkResultsBlock({ env: { [TALK_RESULTS_FLAG]: 'on' }, facts: talkResultFacts({ rows: window.rows, records: auto, fromTs: window.fromTs, shown: flows }) })
    } catch { return null }
  }
}
