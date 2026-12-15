// c33 + c34 fix (U13: a silent engine must not cost 180 s): the first-PROGRESS watchdog of an engine turn. (c34: check-29st showed the real shape: turn/started and the user message item came within 2 ms, then
// nothing for 180 s, so a plain "first event" rule was satisfied by the preamble and never fired. Progress = any event of the turn beyond that preamble: an assistant item or delta, reasoning, a tool call, an approval.)
// c33: the first-event watchdog of an engine turn. L3 found the 180 s hangs are engine-side "accepted, then silent": turn/start answers in under
// 60 ms and then no event ever comes for that turn (product state clean). A healthy turn sends events for its turn id (turn started, the user message item, reasoning, ...); this module only
// decides: how long to wait for the first one, and whether a retry is allowed. Behind EGDESK_ENGINE_STALL_FIRST_EVENT_MS (developer flag, default off).
// Retry rule (code): one retry only, and only when nothing ran: the wait is BEFORE the run exists, so no tool call, no approval and no item beyond the user message was seen for the turn.
export const ENGINE_STALL_LIMITS = Object.freeze({ minMs: 5_000, maxMs: 120_000, interruptMs: 3_000 })
export const ENGINE_STALL_FLAG = 'EGDESK_ENGINE_STALL_FIRST_EVENT_MS'

/** The milliseconds from the flag value, or null (off): an integer within the limits; anything else is off, never a guess. */
export function stallConfigFromEnv(env = {}) {
  const raw = env?.[ENGINE_STALL_FLAG]
  if (typeof raw !== 'string' || !/^[1-9]\d{3,5}$/.test(raw)) return null
  const ms = Number(raw)
  return ms >= ENGINE_STALL_LIMITS.minMs && ms <= ENGINE_STALL_LIMITS.maxMs ? { firstEventMs: ms } : null
}

/**
 * Is this engine message PROGRESS of its turn? The preamble the engine sends the moment it accepts a turn is not: turn/started and the item events of the user's own message. Every other
 * message that carries the turn id is (an assistant or reasoning item, a delta, a tool call, an approval request, the turn's completion). Thread-level messages carry no turn id and are not.
 */
export function isProgressEvent(message) {
  if (!eventTurnId(message)) return false
  const method = typeof message?.method === 'string' ? message.method : ''
  if (method === 'turn/started') return false
  if ((method === 'item/started' || method === 'item/completed') && message?.params?.item?.type === 'userMessage') return false
  return true
}

/** The turn id an engine message belongs to (null: a thread-level message). */
export function eventTurnId(message) {
  const p = message?.params ?? {}
  for (const v of [p.turnId, p.turn?.id, p.item?.turnId]) if (typeof v === 'string' && v) return v
  return null
}

const isArmedMs = value => Number.isFinite(value) && value > 0
const nonNegCount = value => (Number.isFinite(value) && value >= 0 ? value : 0)

/**
 * c36: what a conversation's record says about the watchdog. `log` is the runtime's list of stall facts (one per turn that stalled: stalls = interrupts of that turn, recovered true = the retry spoke).
 * { armed: ms | null, source: 'option' | 'script' | null, stalls, rescued, failed, interrupts, retries }
 */
export function stallRecord(options = {}) {
  const { armed = null, source = null, log = [] } = options && typeof options === 'object' ? options : {}
  const facts = Array.isArray(log) ? log.filter(f => f && typeof f === 'object') : []
  const rescued = facts.filter(f => f.recovered === true).length, failed = facts.length - rescued
  const armedMs = isArmedMs(armed) ? armed : null
  return { armed: armedMs, source: armedMs !== null ? source : null, stalls: facts.length, rescued, failed, interrupts: facts.reduce((n, f) => n + (Number.isSafeInteger(f.count) && f.count >= 0 ? f.count : 1), 0), retries: facts.filter(f => f.retried === true).length }
}

/** Two records of one conversation (the segments around a restart) as one. */
export function mergeStallRecords(a, b) {
  if (!a) return b ?? null
  if (!b) return a
  const armed = isArmedMs(a.armed) ? a.armed : isArmedMs(b.armed) ? b.armed : null
  const source = isArmedMs(a.armed) ? (a.source ?? null) : isArmedMs(b.armed) ? (b.source ?? null) : null
  return { armed, source, stalls: nonNegCount(a.stalls) + nonNegCount(b.stalls), rescued: nonNegCount(a.rescued) + nonNegCount(b.rescued), failed: nonNegCount(a.failed) + nonNegCount(b.failed), interrupts: nonNegCount(a.interrupts) + nonNegCount(b.interrupts), retries: nonNegCount(a.retries) + nonNegCount(b.retries) }
}

/** The run summary: { armed (conversations), stalls, rescued, failed, interrupts, retries } and its one line. */
export function stallTotals(records) {
  const list = (Array.isArray(records) ? records : []).map(r => r?.stallWatchdog).filter(s => s && typeof s === 'object')
  return list.reduce((t, s) => ({ armed: t.armed + (isArmedMs(s.armed) ? 1 : 0), stalls: t.stalls + nonNegCount(s.stalls), rescued: t.rescued + nonNegCount(s.rescued), failed: t.failed + nonNegCount(s.failed), interrupts: t.interrupts + nonNegCount(s.interrupts), retries: t.retries + nonNegCount(s.retries) }), { armed: 0, stalls: 0, rescued: 0, failed: 0, interrupts: 0, retries: 0 })
}
export const stallLine = totals => `stalls: ${totals.stalls}, rescued: ${totals.rescued}, failed: ${totals.failed}`

/** The closed fact kept for the heartbeat and the run: numbers and words only. */
export function stallFact(options = {}) {
  const { afterMs, stalls, recovered } = options && typeof options === 'object' ? options : {}
  const waitMs = Number.isFinite(afterMs) && afterMs >= 0 ? afterMs : 0
  const count = Number.isSafeInteger(stalls) && stalls >= 0 ? stalls : 0
  return Object.freeze({ stalled: true, afterMs: waitMs, count, retried: count >= 1 && recovered !== null && recovered !== undefined, recovered: recovered === true, outcome: recovered === true ? 'recovered' : 'failed' })
}
