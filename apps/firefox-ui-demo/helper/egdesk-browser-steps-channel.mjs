// a1 (L1): the bridge's slot for Browser task step lines (display only).
//
// Developer flag EGDESK_BROWSER_STEPS_UI=on (default off). When on, /v1/state lists capabilities.browserSteps and the
// overlay shows the steps in Chat and frames the target on the Card; when off nothing is sent for them and the screen is
// as before.
//
// The runtime reports a step through decisionContext.browserSteps.publish({ threadId|clientThreadId, taskId, cardId,
// seq, op, target, valueName, ok, ms, by: 'decision'|'model', status?, reason? }) (or emits the same frame, type
// 'browser.task.step', through its emit callback; gate() below drops it while the flag is off). A chat event
// 'browserTask.step' on a run is not touched here: it is stored and numbered like any chat event, and the overlay reads it.
// Only the live frame may carry displayValue, classified at the observed field. Stored chat events do not consume it.
import { BROWSER_STEP_FRAME_TYPE, normalizeBrowserStep } from '../overlay/resources/EGDeskBrowserStepsView.sys.mjs'
import { takeBrowserTaskActivityId } from './egdesk-browser-task.mjs'

export { BROWSER_STEP_FRAME_TYPE }
export const BROWSER_STEPS_UI_FLAG = 'EGDESK_BROWSER_STEPS_UI'

export const browserStepsUiMode = (env = process.env) => (env?.[BROWSER_STEPS_UI_FLAG] === 'on' ? 'on' : 'off')

/** The frame the overlay receives for one step, or null when the step cannot be placed. */
export function browserStepFrame(step, { now = Date.now, runId = null } = {}) {
  let fallbackTs = Number.NaN
  if (!Number.isFinite(step?.ts)) {
    try { fallbackTs = typeof now === 'function' ? now() : Date.now() } catch { fallbackTs = Number.NaN }
  }
  const ts = Number.isFinite(step?.ts) ? step.ts : Number.isFinite(fallbackTs) ? fallbackTs : Date.now()
  const normalized = normalizeBrowserStep(step, { live: true, ts })
  if (!normalized) return null
  const { clientThreadId, ...rest } = normalized
  const frame = { type: BROWSER_STEP_FRAME_TYPE, v: 1, clientThreadId, ...rest }
  if (typeof runId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,299}$/.test(runId)) frame.runId = runId
  return frame
}

/**
 * createBrowserStepsChannel({ mode, broadcast, now? }) -> { enabled(), publish(step), gate(event) }
 *   mode(): 'on' | anything else (off). broadcast(frame): sends to the chat-protocol-2 clients.
 *   publish(step, runId?) -> true when a frame was sent. gate(event) -> the event to send: a step frame is checked again
 *   (null while off or when unusable); every other event passes unchanged.
 */
export function createBrowserStepsChannel({ mode = () => 'off', broadcast, now = Date.now } = {}) {
  if (typeof broadcast !== 'function') throw new TypeError('broadcast must be a function')
  // broadcast() gates a frame again. Only this channel's own immutable live frames
  // can carry the runtime id through that check; never trust a step payload's runId.
  const published = new WeakSet()
  const frameFor = (step, runId, source = null, gated = false) => {
    const frame = browserStepFrame(step, { now, runId })
    if (frame?.op === 'activity') {
      // A quiet finally may have lost its runId. Its pairing is independent of run authority.
      const id = gated ? step.activityId : takeBrowserTaskActivityId(source, frame, published)
      if (gated && id && step.previousActivityId) frame.previousActivityId = step.previousActivityId
      if (gated && id && step.activitySeries) frame.activitySeries = step.activitySeries
      if (gated && id && step.activityGeneration) frame.activityGeneration = step.activityGeneration
      if (id) frame.activityId = id
    }
    if (frame?.runId || frame?.activityId) published.add(Object.freeze(frame))
    return frame
  }
  const enabled = () => { try { return mode() === 'on' } catch { return false } }
  return {
    enabled,
    publish(step, runId = null, source = null) {
      if (!enabled()) return false
      const frame = frameFor(step, runId, source)
      if (!frame) return false
      try { broadcast(frame) } catch { return false }
      return true
    },
    gate(event) {
      if (event?.type !== BROWSER_STEP_FRAME_TYPE) return event
      if (!enabled()) return null
      const own = published.has(event)
      return frameFor(event, own ? event.runId : null, null, own)
    },
  }
}
