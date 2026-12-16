// Display-only. No engine handle, retry timer, interrupt or sending capability.
const toolItems = new Set(['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'collabAgentToolCall', 'webSearch', 'imageView', 'imageGeneration'])
const MAX_TIMER_MS = 2_147_483_647
export function retryFact(params) {
  try {
    const error = params?.error
    if (!error || params.willRetry === false) return null
    const text = [typeof error === 'string' ? error : error.message, error.additionalDetails].filter(s => typeof s === 'string').map(s => s.slice(0, 3000)).join(' ')
    const info = error.codexErrorInfo
    const rate = info === 'rateLimitExceeded' || ['httpConnectionFailed','responseStreamConnectionFailed','responseStreamDisconnected','responseTooManyFailedAttempts'].some(k => info?.[k]?.httpStatusCode === 429)
    const reason = /\bmodel (?:is (?:currently )?)?at capacity\b/i.test(text) ? 'capacity' : rate || /\b(?:too many requests|rate[- ]limit(?:ed|ing| exceeded)?|(?:http(?: status)?|status code)\s*:?\s*429)\b/i.test(text) ? 'rateLimit' : null
    if (!reason) return null
    // Only durations explicitly tied to a retry, not unrelated numbers in a diagnostic.
    const cue = /\b(?:retry(?:ing)?|try again|reattempt)(?:\s+(?:in|after)|-after\s*:)\s*/i.exec(text)
    let seconds = null
    if (cue) {
      const rest = text.slice(cue.index + cue[0].length)
      const number = '(\\d{1,8}(?:\\.\\d+)?)'
      const units = new RegExp('^' + number + '\\s*(milliseconds?|ms|seconds?|secs?|s|minutes?|mins?|m)(?![a-z])', 'i')
      const first = units.exec(rest)
      if (first) {
        const scale = /^m(?:s|illi)/i.test(first[2]) ? .001 : /^m/i.test(first[2]) ? 60 : 1
        seconds = Number(first[1]) * scale
        const tail = rest.slice(first[0].length).trimStart()
        if (/^\d/.test(tail)) {
          const next = units.exec(tail)
          seconds = scale === 60 && next && /^s/i.test(next[2]) ? seconds + Number(next[1]) : null
        }
      } else if (/retry-after/i.test(cue[0]) && /^\d{1,8}(?:\s|$)/.test(rest)) seconds = Number.parseInt(rest, 10)
    }
    if (typeof error.retryAfterSeconds === 'number' && Number.isFinite(error.retryAfterSeconds) && error.retryAfterSeconds >= 0) seconds = error.retryAfterSeconds
    else if (typeof error.retryAfterMs === 'number' && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) seconds = error.retryAfterMs / 1000
    const retrySeconds = Number.isFinite(seconds) && seconds >= 0 ? (Math.ceil(seconds) || 0) : null
    return { reason, ...(retrySeconds !== null && Number.isSafeInteger(retrySeconds) ? { retrySeconds } : {}) }
  } catch { return null }
}
export function toolProgress(method, item) {
  return (method === 'item/started' || method === 'item/completed') && toolItems.has(item?.type) || ['item/commandExecution/outputDelta', 'item/fileChange/patchUpdated', 'dynamic', 'approval'].includes(method)
}
export function engineWaitOptionsFromEnv(env) {
  if (!env || typeof env !== 'object' || env.EGDESK_ENGINE_WAIT_STATUS !== 'on') return {}
  const raw = env.EGDESK_ENGINE_WAIT_STATUS_AFTER_MS
  const ms = typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN
  return Number.isSafeInteger(ms) && ms >= 1000 && ms <= 600000
    ? { engineWaitStatus: true, engineWaitStatusAfterMs: ms } : { engineWaitStatus: true }
}
export function waitMonitor(options = {}) {
  const { setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = handle => clearTimeout(handle), publish = () => {}, active = () => false, afterMs = 60000 } =
    options && typeof options === 'object' ? options : {}
  const entries = new WeakMap()
  const armed = new Set()
  let disposed = false
  const delayMs = typeof afterMs === 'number' && Number.isFinite(afterMs) && afterMs > 0 && afterMs <= MAX_TIMER_MS ? Math.trunc(afterMs) : 60000
  function cancel(entry) {
    armed.delete(entry)
    const timer = entry.timer
    entry.timer = null
    if (timer != null) { try { clearTimer(timer) } catch {} }
  }
  function show(run, fact) { run.engineWait = fact; try { publish(run, { wait: fact }) } catch {} }
  function dispose() {
    disposed = true
    for (const entry of [...armed]) cancel(entry)
    armed.clear()
  }
  return {
    accept(run) {
      if (disposed || !run || typeof run !== 'object') return
      const prev = entries.get(run)
      if (prev) cancel(prev)
      const e = { timer: null, answered: false }; entries.set(run, e)
      armed.add(e)
      e.timer = setTimer(() => {
        armed.delete(e)
        e.timer = null
        try { if (!disposed && entries.get(run) === e && !e.progress && !e.answered && active(run)) show(run, { reason: 'waiting' }) } catch {}
      }, delayMs)
      e.timer?.unref?.()
    },
    retry(run, fact) {
      if (disposed || !run || typeof run !== 'object') return
      const e = entries.get(run)
      let isLive = false
      try { isLive = Boolean(e && active(run)) } catch { isLive = false }
      if (!isLive) return
      cancel(e)
      if (!e.answered) show(run, fact); else { try { publish(run, { wait: null, retry: fact }) } catch {} }
    },
    progress(run, answer = false, ended = false) {
      if (!run || typeof run !== 'object') return
      const e = entries.get(run); if (!e) return
      cancel(e); e.progress = true; if (answer) e.answered = true
      if (ended) entries.delete(run)
      if (run.engineWait) { delete run.engineWait; try { publish(run, { wait: null }) } catch {} }
    },
    dispose,
    close: dispose,
  }
}
