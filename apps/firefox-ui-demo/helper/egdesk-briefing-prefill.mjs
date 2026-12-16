// Cycle 45 (owner direction U13): the briefing's fill runs CONCURRENTLY with the answer turn. Behind EGDESK_BRIEFING_PREFILL=on (default off).
//
// Why: check-29br/29bh measured the briefing after the answer at 28 to 97 s (one fill turn 25 to 39 s) on top of an answer turn of 34 to 63 s, and the fill does not read the answer: its
// request is the design guide and the materials, nothing else (fillRequest). The guide is settled by the Decision model from the request and the turn's memory materials (about / fit /
// order), none of which needs the answer's body. So when the turn is accepted the runtime hands { run, request } to the board handler (runtime hook decisionContext.briefingPrefill),
// which runs the SAME flow up to the first fill with no answer text (the earlier placement path: several / one_sentence) and sends that fill turn at once.
//
// What stays as it was: nothing is published, proposed or drawn by a prefill. After the answer is posted the route runs the whole flow exactly as before (placement with the answer quoted,
// fit, order, fill check, coverage, the publish) and only ONE thing differs: when it asks the engine for a fill whose request is byte-identical (same hash) to the one already sent or
// received, the earlier reply is used instead of a new turn. A different request (the answer cited another material, a card appeared on the board, another viewport) is simply a miss: the
// engine is asked as before. A reply that was null (timeout, refusal) is never served. One reply is served once; an entry nobody claims is dropped (bounded count and age).
import { createHash } from 'node:crypto'

export const PREFILL_LIMITS = Object.freeze({ entries: 16, ttlMs: 10 * 60_000, replyMax: 16_000 })
function safeStringify(value) {
  try {
    return JSON.stringify(value ?? null) ?? 'null'
  } catch {
    const seen = new WeakSet()
    try {
      return JSON.stringify(value ?? null, (_k, v) => {
        if (typeof v === 'bigint') return v.toString()
        if (v && typeof v === 'object') {
          if (seen.has(v)) return '[Circular]'
          seen.add(v)
        }
        return v
      }) ?? 'null'
    } catch {
      return '"[Unserializable]"'
    }
  }
}
/** The identity of a fill request: the hash of its JSON (fillRequest builds the same keys in the same order every time). */
export const requestKey = want => createHash('sha256').update(safeStringify(want)).digest('hex')

/** createPrefillStore({ now, limits }) -> { begin(key), claim(key), has(key), size } ; an entry: { speculate(engine, want), serve(want), stats() } */
export function createPrefillStore({ now = Date.now, limits = {} } = {}) {
  const L = {
    entries: Number.isSafeInteger(limits?.entries) && limits.entries >= 1 ? limits.entries : PREFILL_LIMITS.entries,
    ttlMs: Number.isFinite(limits?.ttlMs) && limits.ttlMs >= 0 ? limits.ttlMs : PREFILL_LIMITS.ttlMs,
    replyMax: Number.isSafeInteger(limits?.replyMax) && limits.replyMax >= 1 ? limits.replyMax : PREFILL_LIMITS.replyMax,
  }
  const readNow = () => { try { const t = now(); return Number.isFinite(t) ? t : NaN } catch { return NaN } }
  const validKey = key => typeof key === 'string' && key.length > 0 && key.length <= 512
  const fitsReplyMax = reply => {
    try {
      const json = JSON.stringify(reply)
      return typeof json === 'string' && Buffer.byteLength(json, 'utf8') <= L.replyMax
    } catch { return false }
  }
  const entries = new Map()
  const drop = () => {
    const cur = readNow()
    if (!Number.isFinite(cur)) {
      for (const [k, entry] of [...entries]) { entries.delete(k); try { entry._drop?.() } catch {} }
      return
    }
    for (const [k, e] of entries) if (!Number.isFinite(e.at) || cur < e.at || cur - e.at > L.ttlMs) { entries.delete(k); try { e._drop?.() } catch {} }
    while (entries.size > L.entries) { const k = entries.keys().next().value; const e = entries.get(k); entries.delete(k); try { e?._drop?.() } catch {} }
  }
  return {
    get size() { drop(); return entries.size },
    has: key => { drop(); return validKey(key) && entries.has(key) },
    begin(key) {
      drop()
      const at = readNow()
      if (!validKey(key) || !Number.isFinite(at) || entries.has(key)) return null
      const replies = new Map(), counts = { sent: 0, served: 0, missed: 0, nullReplies: 0 }
      // The board handler runs one Decision request at a time (a second one is answered 'manual'): the prefill's own judge requests are counted here so the flow after the answer can wait for them
      // (idle()) instead of colliding with one still in flight. judgesDone is set when the prefill reaches its fill (no judge request follows it) or ends.
      let judging = 0, judgesDone = false, waiters = []
      const wake = () => { if (judging === 0 && judgesDone) { const w = waiters; waiters = []; for (const r of w) r() } }
      const entry = { at, claimed: false, counts,
        judging: delta => { judging = Math.max(0, judging + (Number.isFinite(delta) ? delta : 0)); wake() }, judgesFinished: () => { judgesDone = true; wake() },
        idle: (maxMs = 15_000, { signal = null } = {}) => {
          if ((judging === 0 && judgesDone) || signal?.aborted) return Promise.resolve()
          const waitMs = Number.isFinite(maxMs) && maxMs >= 0 ? maxMs : 15_000
          return new Promise(resolve => {
            const done = () => { clearTimeout(t); signal?.removeEventListener?.('abort', onAbort); resolve() }
            const onAbort = () => { waiters = waiters.filter(w => w !== done); done() }
            const t = setTimeout(() => { waiters = waiters.filter(w => w !== done); signal?.removeEventListener?.('abort', onAbort); resolve() }, waitMs)
            t.unref?.()
            signal?.addEventListener?.('abort', onAbort, { once: true })
            waiters.push(done)
          })
        },
        /** send the engine request now (the engine is a private-turn function; it never throws, it answers null) and remember its reply by the request's hash */
        speculate(engine, want) {
          const k = requestKey(want)
          entry.judgesFinished()
          if (replies.has(k)) return replies.get(k).promise
          counts.sent++
          const slot = { failure: null, promise: null }
          slot.promise = Promise.resolve().then(() => engine(want)).then(reply => {
            if (reply === null || reply === undefined || !fitsReplyMax(reply)) {
              counts.nullReplies++
              slot.failure = typeof engine.lastFailure === 'function' ? engine.lastFailure() : null
              return null
            }
            return reply
          }, () => { counts.nullReplies++; return null })
          replies.set(k, slot)
          return slot.promise
        },
        /** the reply of an identical earlier request (waiting for it when it is still in flight), or undefined (a miss: nothing was asked, or it gave nothing) */
        async serve(want) {
          const k = requestKey(want), slot = replies.get(k)
          if (!slot) { counts.missed++; return undefined }
          replies.delete(k)
          const reply = await slot.promise
          if (reply === null || !fitsReplyMax(reply)) { counts.missed++; return undefined }
          let cloned
          try { cloned = structuredClone(reply) } catch { counts.missed++; return undefined }
          counts.served++
          return cloned
        },
        _drop() {
          replies.clear()
          judging = 0
          entry.judgesFinished()
        } }
      entries.set(key, entry); drop()
      return entry
    },
    /** the entry of this answer, once: the route that claims it owns its replies */
    claim(key) { drop(); if (!validKey(key)) return null; const e = entries.get(key); if (!e || e.claimed) return null; e.claimed = true; return e },
    /** drop all cached prefill entries belonging to a deleted conversation */
    forgetConversation(conversationId) {
      if (typeof conversationId !== 'string' || !conversationId) return 0
      const prefix = `${conversationId}/`
      let dropped = 0
      for (const [k, entry] of [...entries]) {
        if (k === conversationId || k.startsWith(prefix)) {
          entries.delete(k)
          try { entry._drop?.() } catch {}
          dropped += 1
        }
      }
      return dropped
    },
    clear() {
      const n = entries.size
      for (const [k, entry] of [...entries]) {
        entries.delete(k)
        try { entry._drop?.() } catch {}
      }
      return n
    },
  }
}

/** cachingFill(engine, entry) -> a fill function for the post-answer flow: an identical request already asked is served from the entry, any other goes to the engine. */
export function cachingFill(engine, entry) {
  if (!entry) return engine
  let last = null
  const fill = async want => {
    last = null
    if (want?.kind === 'briefing_fill') { const hit = await entry.serve(want); if (hit !== undefined) { last = 'prefilled'; return hit } }
    return engine(want)
  }
  fill.lastFailure = () => (last === 'prefilled' ? null : typeof engine.lastFailure === 'function' ? engine.lastFailure() : null)
  fill.stats = () => (typeof engine.stats === 'function' ? engine.stats() : null)
  fill.prefill = () => ({ ...entry.counts })
  return fill
}
