// Test-only virtual clock for in-process fake-engine tests (no product code changes).
// Synchronizes Date.now(), performance.now(), setTimeout/clearTimeout, and
// setInterval/clearInterval on one deterministic monotonic timeline: real elapsed
// time flows normally during active work (preserving genuine event ordering such
// as Decision calls before engine start), while idle waits until scheduled timers
// fast-forward via virtualOffset after yielding to Node's event loop.

const origSetTimeout = globalThis.setTimeout
const origClearTimeout = globalThis.clearTimeout
const origSetInterval = globalThis.setInterval
const origClearInterval = globalThis.clearInterval
const origSetImmediate = globalThis.setImmediate
const origClearImmediate = globalThis.clearImmediate
const origDateNow = Date.now
const origPerf = globalThis.performance
const origPerfNow = origPerf.now.bind(origPerf)
const origPerfDesc = Object.getOwnPropertyDescriptor(origPerf, 'now')
const PROMISIFY_CUSTOM = Symbol.for('nodejs.util.promisify.custom')

// Transient libuv threadpool / async I/O request types that only exist while real
// async OS work (e.g. fs.promises in egdesk_edit_file / egdesk_read_file) is in-flight.
// Long-lived handles (PipeWrap, TTYWrap, TCPServerWrap, etc.) are intentionally excluded.
const PENDING_REAL_IO_RESOURCES = new Set([
  'FSReqPromise',
  'FSReqCallback',
  'FileHandleCloseReq',
  'CloseReq', // FileHandle.close() in process.getActiveResourcesInfo(), including implicit readFile/writeFile closes.
  'GetAddrInfoReqWrap',
  'RandomBytesRequest',
  'ScryptRequest',
  'Zlib',
])

const hasPendingRealIo = () => {
  if (typeof process.getActiveResourcesInfo !== 'function') return false
  const resources = process.getActiveResourcesInfo()
  for (let i = 0; i < resources.length; i++) {
    if (PENDING_REAL_IO_RESOURCES.has(resources[i])) return true
  }
  return false
}

let active = null

function installClock({ yieldEveryTicks = 64, yieldEveryVirtualMs = 1000, maxRealStepMs = 4 } = {}) {
  const baseDate = origDateNow()
  const basePerf = origPerfNow()
  let lastRealPerf = basePerf
  let realAccum = 0
  let virtualOffset = 0
  let nextId = 1
  const timers = new Map()
  let pumping = false
  let pumpKind = null // 'micro' | 'imm' | 'to'
  let pumpHandle = null
  let pumpGen = 0
  let immChainLeft = 0
  let ticksSinceRealYield = 0
  let virtualAtLastRealYield = 0
  let disposed = false

  // Clamp each wall-clock sample so CPU preemption or synchronous SQLite fsync stalls
  // under heavy load do not inject multi-second jumps into virtual timers/deadlines,
  // while short active-work intervals (< maxRealStepMs) still preserve exact ordering.
  const sampleReal = () => {
    const cur = origPerfNow()
    const raw = cur - lastRealPerf
    lastRealPerf = cur
    if (raw > 0) realAccum += Math.min(raw, maxRealStepMs)
    return realAccum
  }
  const elapsedMs = () => sampleReal() + virtualOffset

  const cancelPump = () => {
    if (!pumping) return
    pumping = false
    pumpGen += 1
    if (pumpKind === 'imm') origClearImmediate(pumpHandle)
    else if (pumpKind === 'to') origClearTimeout(pumpHandle)
    pumpHandle = null
    pumpKind = null
  }

  const hasRefTimer = () => {
    for (const entry of timers.values()) {
      if (!entry.cleared && entry.ref) return true
    }
    return false
  }

  const nextEntry = () => {
    let best = null
    for (const entry of timers.values()) {
      if (entry.cleared) continue
      if (!best || entry.fireAt < best.fireAt || (entry.fireAt === best.fireAt && entry.id < best.id)) {
        best = entry
      }
    }
    return best
  }

  // State-based barrier: while real libuv async I/O (such as fs.promises) is in-flight,
  // yield to Node's real event loop without advancing virtualOffset or wall-clock drift.
  const yieldForRealIo = () => {
    if (disposed || pumping) return
    lastRealPerf = origPerfNow()
    pumping = true
    pumpKind = 'to'
    const gen = ++pumpGen
    pumpHandle = origSetTimeout(() => {
      if (disposed || gen !== pumpGen) return
      pumping = false
      pumpHandle = null
      pumpKind = null
      lastRealPerf = origPerfNow()
      if (hasPendingRealIo()) {
        yieldForRealIo()
        return
      }
      ticksSinceRealYield = 0
      virtualAtLastRealYield = elapsedMs()
      step()
    }, 1)
  }

  const schedulePump = () => {
    if (disposed || pumping) return
    if (!hasRefTimer()) return
    pumping = true
    pumpKind = 'micro'
    const gen = ++pumpGen
    // Defer the yield decision past microtasks so `await sleep(10)` loops re-register their
    // next short timer before we inspect `nextEntry()` (avoiding spurious real-timer yields).
    queueMicrotask(() => {
      if (disposed || gen !== pumpGen) return
      if (!hasRefTimer()) { pumping = false; pumpKind = null; return }
      const soonest = nextEntry()
      if (!soonest) { pumping = false; pumpKind = null; return }
      const now = elapsedMs()
      const needsRealYield = ticksSinceRealYield >= yieldEveryTicks
        || (soonest.fireAt - virtualAtLastRealYield) >= yieldEveryVirtualMs
      if (needsRealYield) {
        pumpKind = 'to'
        pumpHandle = origSetTimeout(() => {
          if (disposed || gen !== pumpGen) return
          pumping = false
          pumpHandle = null
          pumpKind = null
          if (hasPendingRealIo()) {
            yieldForRealIo()
            return
          }
          ticksSinceRealYield = 0
          virtualAtLastRealYield = elapsedMs()
          step()
        }, 0)
      } else {
        // Yield setImmediate turns when advancing virtual time so nested setImmediate chains
        // (fake runnerSpawn, silentPreamble) and PassThrough/readline streams settle first.
        immChainLeft = soonest.fireAt <= now ? 1 : 4
        const tickImm = () => {
          if (disposed || gen !== pumpGen) return
          immChainLeft -= 1
          if (immChainLeft > 0) {
            pumpHandle = origSetImmediate(tickImm)
            return
          }
          pumping = false
          pumpHandle = null
          pumpKind = null
          step()
        }
        pumpKind = 'imm'
        pumpHandle = origSetImmediate(tickImm)
      }
    })
  }

  const step = () => {
    if (disposed || !hasRefTimer()) return
    if (hasPendingRealIo()) {
      yieldForRealIo()
      return
    }
    const entry = nextEntry()
    if (!entry) return
    let now = elapsedMs()
    if (entry.fireAt > now) {
      const target = entry.fireAt
      const cap = now + yieldEveryVirtualMs
      const nextNow = target <= cap ? target : cap
      virtualOffset += (nextNow - now)
      now = nextNow
      if (now < target) {
        ticksSinceRealYield = yieldEveryTicks
        schedulePump()
        return
      }
    }
    ticksSinceRealYield += 1
    const due = []
    for (const item of timers.values()) {
      if (!item.cleared && item.fireAt <= now) due.push(item)
    }
    due.sort((a, b) => (a.fireAt - b.fireAt) || (a.id - b.id))
    try {
      for (const item of due) {
        if (item.cleared || disposed) continue
        if (item.intervalMs != null) {
          item.fireAt = now + item.intervalMs
        } else {
          item.cleared = true
          timers.delete(item.id)
        }
        item.fn(...item.args)
      }
    } finally {
      if (!disposed) schedulePump()
    }
  }

  const makeHandle = entry => ({
    [Symbol.toPrimitive]() { return entry.id },
    unref() { entry.ref = false; if (!hasRefTimer()) cancelPump(); return this },
    ref() { entry.ref = true; schedulePump(); return this },
    hasRef() { return entry.ref },
    refresh() {
      if (!entry.cleared) {
        entry.fireAt = elapsedMs() + (entry.intervalMs ?? entry.delay)
        schedulePump()
      }
      return this
    },
  })

  const createTimer = (fn, delay, args, isInterval) => {
    if (typeof fn !== 'function') throw new TypeError('Timer callback must be a function')
    const d = Number.isFinite(Number(delay)) ? Math.max(0, Number(delay)) : 0
    const stepMs = isInterval ? Math.max(1, d) : null
    const id = nextId++
    const entry = { id, delay: d, fireAt: elapsedMs() + (stepMs ?? d), fn, args, intervalMs: stepMs, ref: true, cleared: false }
    timers.set(id, entry)
    schedulePump()
    return makeHandle(entry)
  }

  const clearTimer = handle => {
    if (handle == null) return
    const id = typeof handle === 'number' ? handle : Number(handle)
    const entry = timers.get(id)
    if (!entry) return
    entry.cleared = true
    timers.delete(id)
    if (!hasRefTimer()) cancelPump()
  }

  const wrappedSetTimeout = (fn, delay = 0, ...args) => createTimer(fn, delay, args, false)
  wrappedSetTimeout[PROMISIFY_CUSTOM] = (delay = 0, value = undefined) => new Promise(resolve => wrappedSetTimeout(() => resolve(value), delay))

  globalThis.setTimeout = wrappedSetTimeout
  globalThis.clearTimeout = clearTimer
  globalThis.setInterval = (fn, delay = 0, ...args) => createTimer(fn, delay, args, true)
  globalThis.clearInterval = clearTimer
  Date.now = () => Math.floor(baseDate + elapsedMs())
  Object.defineProperty(origPerf, 'now', {
    configurable: true,
    writable: true,
    value: () => basePerf + elapsedMs(),
  })

  return {
    depth: 1,
    restore() {
      if (disposed) return
      disposed = true
      cancelPump()
      timers.clear()
      globalThis.setTimeout = origSetTimeout
      globalThis.clearTimeout = origClearTimeout
      globalThis.setInterval = origSetInterval
      globalThis.clearInterval = origClearInterval
      Date.now = origDateNow
      if (origPerfDesc) Object.defineProperty(origPerf, 'now', origPerfDesc)
      else delete origPerf.now
    },
  }
}

/**
 * Install a re-entrant virtual clock for the duration of a test (restored in t.after).
 * Safe to call multiple times within one test (e.g. multiple world(t) setups).
 */
export function useVirtualClock(t, opts = {}) {
  if (!active) active = installClock(opts)
  else active.depth += 1
  let released = false
  const release = () => {
    if (released) return
    released = true
    if (!active) return
    active.depth -= 1
    if (active.depth <= 0) {
      const cur = active
      active = null
      cur.restore()
    }
  }
  if (t && typeof t.after === 'function') t.after(release)
  return release
}
