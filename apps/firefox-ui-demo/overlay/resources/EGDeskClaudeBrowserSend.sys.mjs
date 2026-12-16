// L8 u4 (owner direction U19: a conversation on Claude runs under EG-Desk's harness, browser control included). What a SEND of a Claude conversation does with Browser Cards the person granted.
// Until now the screen refused it for Claude ("Claude reads immutable captures only"). With the bridge capability 'claude-browser' (listed only when EGDESK_CLAUDE_HARNESS=on and EGDESK_PAGE_TOOLS=on) a Claude
// conversation may carry Browser Cards as LIVE selected sources, exactly as a Codex one does: the run is browserBounded, Claude gets EG-Desk's card tools through the MCP server (no built-in tools), the
// Card grant (⋯ menu "Chat 조작 허용"), the AI-service sign-in opacity, the action gate and the approval ledger are the runtime's own, unchanged.
//
// Why captures are left out of a live send: a bounded Claude process is launched without a Reader (egdesk-claude-bounded.mjs), and the immutable capture of a Card is what turns on the Reader for Claude.
// So a live Browser send carries ONLY Browser Cards; anything else that needs the Reader (a file, a canvas element, a briefing input, a picked context source) is refused with the screen's existing sentence,
// exactly as an interaction grant was refused before. Without the capability nothing changes: observe-only Cards stay immutable captures, an interaction grant is refused.
export const CLAUDE_BROWSER_CAPABILITY = 'claude-browser'
export const claudeBrowserCapable = capabilities => { try { return Array.isArray(capabilities) && capabilities.includes(CLAUDE_BROWSER_CAPABILITY) } catch { return false } }
// Round k (L85, flag EGDESK_CLAUDE_BROWSER_MIXED, default off): the bridge lists 'claude-browser-mixed' (only together with 'claude-browser'). A live Claude Browser send may then ALSO carry what the person
// picked as immutable captures (a file, a canvas element, a briefing input, an attached recommended source). They are read through the EG-Desk MCP tools egdesk_list_context / egdesk_read_source that a bounded
// Claude process already has (no built-in tool, dontAsk, EG-Desk server only): the same captures, scope check and per-run selection as an ordinary Claude conversation (B2). What is still refused: a recommendation
// that is checked but not attached (Claude has no resolver path for it, as in any Claude send). Without the capability everything below is exactly what it was.
export const CLAUDE_BROWSER_MIXED_CAPABILITY = 'claude-browser-mixed'
export const claudeBrowserMixedCapable = capabilities => { try { return Array.isArray(capabilities) && capabilities.includes(CLAUDE_BROWSER_MIXED_CAPABILITY) && capabilities.includes(CLAUDE_BROWSER_CAPABILITY) } catch { return false } }
// S10 (flag EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE, default off): /v1/state engines[] exposes
// runtime.mcp.live.enabled === true on the antigravity row only when ANTIGRAVITY=on, MCP=on, and MCP_LIVE=on.
export const ANTIGRAVITY_LIVE_OWNER_KEY = 'antigravity:local:antigravity-default'
export const antigravityLiveBrowserCapable = engines => {
  try {
    return Array.isArray(engines)
      && engines.some(row => row?.id === 'antigravity' && row?.runtime?.mcp?.live?.enabled === true)
  } catch {
    return false
  }
}
export function antigravityLiveRoomAccountKey(thread, codex) {
  try {
    if (thread?.engineId !== 'antigravity') return null
    if (!antigravityLiveBrowserCapable(codex?.engines)) return null
    const row = codex.engines.find(item => item?.id === 'antigravity')
    return row?.status === 'ready' ? ANTIGRAVITY_LIVE_OWNER_KEY : null
  } catch {
    return null
  }
}
export function isKnownAntigravityLiveAccountKey(key, codex) {
  try { return antigravityLiveBrowserCapable(codex?.engines) && key === ANTIGRAVITY_LIVE_OWNER_KEY } catch { return false }
}
const MAX_SEND_INPUTS = 500
const SAFE_BROWSER_SCHEMES = new Set(['http:', 'https:'])
function isSafeUrlString(value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\u0000-\u0020\u007f]/.test(value)) return false
  try {
    const parsed = new URL(value)
    return SAFE_BROWSER_SCHEMES.has(parsed.protocol) && !parsed.username && !parsed.password
  } catch {
    return false
  }
}
function hasSafeBrowserUrl(input) {
  if (!isBrowser(input)) return true
  const candidates = [input.url, input.uri, input.sourceRef?.url, input.sourceRef?.uri]
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue
    if (!isSafeUrlString(raw)) return false
  }
  return true
}
// a Browser Card the person selected for this conversation: it goes LIVE (its own binding and grant), never as a capture
const liveCard = input => isBrowser(input) && input.selectedByUser === true && ['observe', 'interact'].includes(input.browserToolPermission) && hasSafeBrowserUrl(input)
const observeCard = input => isBrowser(input) && input.selectedByUser === true && input.browserToolPermission === 'observe' && hasSafeBrowserUrl(input)
const isBrowser = input => input?.kind === 'browser'
const operates = input => isBrowser(input) && input.browserToolPermission === 'interact'

/**
 * claudeBrowserSendPlan({ engineId, capable, mixed, antigravityLive, selectedInputs, threadInputs, contextPicked, briefingInputs })
 *   -> { refuse: boolean, live: boolean, captureInputs: [...] }
 * refuse: the send is refused with the existing CLAUDE_CONTEXT_UNSUPPORTED sentence. live: Browser Cards go as live selected sources (and not as captures).
 * captureInputs: what is captured as immutable context (the Reader's input). Codex also sends explicit operate selections only through its live binding.
 */
export function claudeBrowserSendPlan(options = {}) {
  try {
    const { engineId, capable = false, mixed = false, antigravityLive = false, selectedInputs = [], threadInputs = [], contextPicked = 0, briefingInputs = 0 } = options && typeof options === 'object' ? options : {}
    const rawInputs = Array.isArray(selectedInputs) ? selectedInputs : []
    const rawThreads = Array.isArray(threadInputs) ? threadInputs : []
    if (rawInputs.length > MAX_SEND_INPUTS || rawThreads.length > MAX_SEND_INPUTS) {
      return Object.freeze({ refuse: engineId === 'claude', live: false, captureInputs: Object.freeze([]) })
    }
    const inputs = Object.freeze([...rawInputs])
    // An operate chip targets a live Card, not the page at the URL where the person granted it.
    // The send validates and refreshes selectedSources separately; never turn an expired grant into a capture.
    if (engineId === 'codex') return Object.freeze({ refuse: false, live: false,
      captureInputs: Object.freeze(inputs.filter(input => !(operates(input) && input.selectedByUser === true))) })
    if (engineId === 'antigravity') {
      if (antigravityLive === true && Number.isFinite(contextPicked) && contextPicked === 0 &&
          Number.isFinite(briefingInputs) && briefingInputs === 0 && inputs.length > 0 && inputs.every(observeCard)) {
        return Object.freeze({ refuse: false, live: true, captureInputs: Object.freeze([]) })
      }
      return Object.freeze({ refuse: false, live: false, captureInputs: inputs })
    }
    if (engineId !== 'claude') return Object.freeze({ refuse: false, live: false, captureInputs: inputs })
    const operating = rawThreads.some(input => input?.browserToolPermission === 'interact') || inputs.some(operates)
    // today's refusal, unchanged: a picked context source, or a Browser Card granted to operate (as the screen read thread.inputSources)
    if (!Number.isFinite(contextPicked) || contextPicked !== 0) return Object.freeze({ refuse: true, live: false, captureInputs: inputs })
    if (inputs.some(input => isBrowser(input) && !hasSafeBrowserUrl(input))) return Object.freeze({ refuse: true, live: false, captureInputs: inputs })
    if (!operating) return Object.freeze({ refuse: false, live: false, captureInputs: inputs })
    if (capable !== true) return Object.freeze({ refuse: true, live: false, captureInputs: inputs })
    // L85: with the mixed capability the other selected inputs ride along as captures (read by the MCP context tools); only the live Cards are left out of the capture
    if (mixed === true && Number.isFinite(briefingInputs) && briefingInputs >= 0 && inputs.some(operates)) {
      return Object.freeze({ refuse: false, live: true, captureInputs: Object.freeze(inputs.filter(input => !liveCard(input))) })
    }
    // live: only Browser Cards, no briefing input (those need the Reader a bounded Claude process does not have)
    if (!Number.isFinite(briefingInputs) || briefingInputs !== 0 || inputs.some(input => !isBrowser(input)) || !inputs.some(operates)) return Object.freeze({ refuse: true, live: false, captureInputs: inputs })
    return Object.freeze({ refuse: false, live: true, captureInputs: Object.freeze([]) })
  } catch {
    return Object.freeze({ refuse: true, live: false, captureInputs: Object.freeze([]) })
  }
}

/**
 * u7 (D20): what a Claude conversation keeps in its input row after a LIVE send was accepted. A Claude send spends everything it carried (captures are one-shot) EXCEPT the Browser Cards the person
 * granted to operate: that grant lasts for the conversation until the card menu's 조작 허용 해제 ends it (as it does for a Codex conversation, which never cleared them), so the next turn carries the
 * same Card again with a fresh token from the standing grant. Not live (no capability, or no operate grant): nothing is kept, exactly as before.
 */
export const claudeKeptInputs = (live, inputs) => {
  try {
    if (live !== true || !Array.isArray(inputs)) return []
    return inputs.slice(0, MAX_SEND_INPUTS).filter(input => input?.kind === 'browser' && input.selectedByUser === true && operates(input) && hasSafeBrowserUrl(input))
  } catch {
    return []
  }
}
