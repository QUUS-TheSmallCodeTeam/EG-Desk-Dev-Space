// L49: a deleted room's POST /chat/conversation/forget, made reliable. The room leaves the screen at once; the bridge's forget is slow (history rows,
// backups, native engine threads, runs), so a burst of fire-and-forget requests left conversations stored. Here the ids go through one queue:
// one request at a time (awaited), retried with backoff on a network error or a 5xx/408/429, kept in a small pref until the bridge answers (so a
// restart resumes them), dropped on any other 4xx (the bridge says the id can never be forgotten). Forget is idempotent at the bridge. No UI, no text.
import { setSystemTimeout, clearSystemTimeout } from './EGDeskSystemTimer.sys.mjs'
export const FORGET_QUEUE_PREF = 'egdesk.pendingForgets.v1'
export const FORGET_QUEUE_MAX = 2000
export const FORGET_BACKOFF_MS = Object.freeze([1000, 2000, 4000, 8000, 15000, 30000])
const MAX_BACKOFF_MS = 2_147_483_647
const MAX_PENDING_JSON_CHARS = 1024 * 1024

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 300 && !/[\u0000-\u001f\u007f]/.test(id)

function normalizeBackoff(raw) {
  if (!Array.isArray(raw) || !raw.length) return FORGET_BACKOFF_MS
  const cleaned = []
  for (const entry of raw) {
    if (typeof entry === 'number' && Number.isFinite(entry) && entry >= 0) {
      cleaned.push(Math.min(MAX_BACKOFF_MS, Math.floor(entry)))
    }
  }
  return cleaned.length ? Object.freeze(cleaned) : FORGET_BACKOFF_MS
}

export function retryable(error) {
  let status
  try { status = error?.status } catch { return true }
  if (!Number.isInteger(status) || status < 100) return true // no response (no status, or 0): the bridge is down, restarting or the connection dropped
  return status >= 500 || status === 408 || status === 429
}

export function parsePending(text) {
  if (typeof text !== 'string' || !text || text.length > MAX_PENDING_JSON_CHARS) return []
  try {
    const list = JSON.parse(text)
    if (!Array.isArray(list)) return []
    return [...new Set(list.filter(validId))].slice(0, FORGET_QUEUE_MAX)
  } catch { return [] }
}

export function createForgetQueue(options = {}) {
  const { send, load = () => [], save = () => {}, setTimer = setSystemTimeout, clearTimer = clearSystemTimeout, backoff = FORGET_BACKOFF_MS } =
    options && typeof options === 'object' ? options : {}
  if (typeof send !== 'function') throw new TypeError('send is required')
  const schedule = normalizeBackoff(backoff)
  const cancelTimer = () => {
    if (timer === null) return
    const handle = timer
    timer = null
    try { clearTimer(handle) } catch {}
  }
  // A load callback can expose only a startup snapshot. Keep our writes while
  // that snapshot stays unchanged; a changed pref always takes precedence.
  let snapshot, written
  function read() {
    try {
      const ids = load()
      if (!Array.isArray(ids)) return null
      const text = JSON.stringify(ids)
      if (text !== snapshot) {
        snapshot = text
        written = parsePending(text)
      }
      return new Set(written)
    } catch { return null } // do not overwrite an unreadable pref
  }
  // Keep our own FIFO. Other windows' additions belong in the pref, not in our send loop.
  let pending = Array.from(read() ?? [], id => ({ id, stored: true }))
  let running = false, timer = null, attempt = 0, stopped = false
  // A failed ACK write is still owed. Only remove our own confirmed ids; a
  // later read that no longer contains one has already settled it elsewhere.
  const acknowledged = new Set()
  // A save may throw after committing and its immediate read may fail. Confirm
  // a replacement only from a changed FIFO prefix, not the stale ACK id alone.
  // Peers can settle older entries or append more before the next good read.
  let unconfirmed
  function checkReplacement(latest) {
    if (!unconfirmed || !latest) return
    const { ids, previous, replacements } = unconfirmed
    unconfirmed = null
    const before = previous.filter(id => latest.has(id))
    const prefix = ids.filter(id => latest.has(id))
    if (!prefix.some((id, i) => before[i] !== id) || !prefix.every((id, i) => written[i] === id)) return
    // Never take ownership of a peer's tail observed only after a read outage.
    const live = new Set(pending)
    for (const item of replacements) {
      if (live.has(item) && latest.has(item.id)) { item.stored = true; acknowledged.delete(item.id) }
    }
  }
  function refresh() {
    const latest = read()
    checkReplacement(latest)
    if (latest) {
      pending = pending.filter(item => !item.stored || latest.has(item.id))
      for (const id of acknowledged) if (!latest.delete(id)) acknowledged.delete(id)
    }
    return latest
  }
  // A pref observer can enqueue while save is still on the stack. Finish that
  // write, then merge the newly admitted items into a fresh read, not its input.
  let saving = false, saveAgain = false
  function persist(latest) {
    if (saving) { saveAgain = true; return }
    saving = true
    try {
      do {
        saveAgain = false
        flush(latest)
        if (saveAgain) latest = refresh()
      } while (saveAgain)
    } finally { saving = false }
  }
  function flush(latest) {
    if (!latest) return
    const local = pending.filter(item => !item.stored && !latest.has(item.id))
    if (!local.length && !acknowledged.size) return
    for (const item of local) if (latest.size < FORGET_QUEUE_MAX) latest.add(item.id)
    const ids = [...latest], previous = written
    let committed = false
    try {
      save([...ids])
      committed = true
      // A synchronous pref observer may already have read or saved a newer list.
      if (written === previous) written = ids
    } catch {
      const replacements = local.filter(item => acknowledged.has(item.id) && latest.has(item.id))
      if (replacements.length) unconfirmed = { ids, previous, replacements }
    }
    const saved = read() ?? (committed ? latest : null)
    checkReplacement(saved)
    for (const item of local) {
      // A failed replacement can still read the old, acknowledged id. It is
      // not proof that this new queue entry was saved. Keep it in the next flush.
      if (!committed && acknowledged.has(item.id)) continue
      if (latest.has(item.id) && saved?.has(item.id)) item.stored = true
    }
    for (const id of acknowledged) if (committed || (saved && !saved.has(id))) acknowledged.delete(id)
  }
  async function drain(resuming = false) {
    if (running || stopped || saving || timer !== null) return
    running = true
    try {
      const initial = refresh()
      if (resuming) persist(initial)
      while (pending.length && !stopped) {
        const head = pending[0]
        // A send may wait (the room's last writes) before its request leaves. An entry not saved because a
        // peer's same id already covered it is lost if that peer's ACK clears the id meanwhile: save it again
        // right before the request (temporary name: beforeRequest).
        const beforeRequest = () => { if (!stopped && pending[0] === head && !head.stored) persist(refresh()) }
        try { await send(head.id, beforeRequest) } catch (error) {
          if (retryable(error)) {
            if (stopped) return
            if (acknowledged.size || pending.some(item => !item.stored)) persist(refresh())
            const delay = schedule[Math.min(attempt, schedule.length - 1)]
            attempt++
            cancelTimer()
            try {
              const handle = setTimer(() => { timer = null; void drain() }, delay)
              if (stopped) {
                if (handle != null) { try { clearTimer(handle) } catch {} }
              } else {
                timer = handle ?? null
              }
            } catch {
              timer = null
            }
            return
          }
        }
        attempt = 0
        // A sibling may have settled this request or appended others during the await.
        const latest = refresh()
        if (pending[0] === head) {
          pending.shift()
          // A memory-only send does not own a later write of the same id.
          if (head.stored) { acknowledged.add(head.id); latest?.delete(head.id) }
        }
        // Even if a peer settled the head, save our unsaved tail before sending it.
        persist(latest)
      }
    } finally { running = false }
  }
  return {
    enqueue(id) {
      if (stopped || !validId(id)) return false
      const latest = refresh()
      // Never suppress local enqueue solely because another window left id in the shared pref
      // (e.g. after a failed ACK clear); without a local pending owner, the sibling's later
      // stale-ACK cleanup would erase this window's new delete intent before it is ever sent.
      if (!pending.some(item => item.id === id)) {
        // Never evict an in-flight request or an unsent successor to make room.
        const occupied = new Set(latest)
        for (const item of pending) occupied.add(item.id)
        if (!occupied.has(id) && occupied.size >= FORGET_QUEUE_MAX) return false
        pending.push({ id, stored: false })
        persist(latest)
      }
      void drain()
      return true
    },
    // Start (or restart) the queue: after a start, or once the bridge is reachable again; a waiting retry is brought forward.
    resume() {
      cancelTimer()
      attempt = 0
      return drain(true)
    },
    stop() { stopped = true; cancelTimer() },
    pending: () => pending.map(item => item.id),
    idle: () => !running && timer === null,
  }
}
