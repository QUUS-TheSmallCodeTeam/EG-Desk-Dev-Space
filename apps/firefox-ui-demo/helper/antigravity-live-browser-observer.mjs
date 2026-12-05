// Read-only live Browser Card observer for Antigravity MCP sessions
// (behind default-off flag EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE, requiring
// EGDESK_ENGINE_ANTIGRAVITY=on and EGDESK_ENGINE_ANTIGRAVITY_MCP=on).
//
// Security & terms boundary:
//   - Strictly read-only: accepts ONLY user-selected `observe` Browser Cards
//     and dispatches ONLY `egdesk_browser_observe` (never click, fill, type,
//     scroll, press, navigate, open/close card, history, or execute).
//   - Pre-bind, pre-observe, and post-observe opaque URL blocking:
//     AI-service auth pages (`isAuthOpaqueUrl`), Google sign-in
//     (`accounts.google.com`), and non-http(s) schemes are blocked BEFORE any
//     live Firefox bind/observe call and refused with `BROWSER_CARD_OPAQUE`.
//   - Strips URL userinfo, never fabricates visible text on failure/timeout/
//     disconnect, and isolates live bindings per conversation/turn.
import { randomUUID as nodeRandomUUID } from 'node:crypto'
import { chatError } from './codex-chat-values.mjs'
import { classifyPublicToolError } from './codex-tool-errors.mjs'
import {
  ANTIGRAVITY_CARD_MCP_LIMITS,
  isBlockedLiveCardUrl,
  sanitizeCardUrl,
} from './antigravity-card-mcp-server.mjs'
import { ANTIGRAVITY_ENGINE_PROFILE_ID } from './antigravity-engine-auth.mjs'

export const ANTIGRAVITY_LIVE_OBSERVE_TIMEOUT_MS = 10_000
export const ANTIGRAVITY_LIVE_MAX_CARDS = 4

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const short = (value, max = 160) => typeof value === 'string' && value.length > 0 && value.length <= max
const safeErrorCode = code => (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'BROWSER_OBSERVATION_UNAVAILABLE')

function cleanTitle(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/g, ' ').trim().slice(0, ANTIGRAVITY_CARD_MCP_LIMITS.maxTitleChars)
}

function sourceSecurityPolicy(source) {
  const ident = plainObject(source?.browserToolIdentity) ? source.browserToolIdentity : null
  const ref = plainObject(source?.sourceRef) ? source.sourceRef : null
  const rt = plainObject(source?.runtimeState) ? source.runtimeState : null
  const srcBrowserIdent = plainObject(source?.browserIdentity) ? source.browserIdentity : null
  const rtBrowserIdent = plainObject(rt?.browserIdentity) ? rt.browserIdentity : null
  return {
    privateBrowsing: source?.privateBrowsing === true
      || rt?.privateBrowsing === true
      || srcBrowserIdent?.privateBrowsing === true
      || rtBrowserIdent?.privateBrowsing === true
      || Number(source?.privateBrowsingId) > 0
      || Number(rt?.privateBrowsingId) > 0
      || Number(ref?.privateBrowsingId) > 0
      || Number(ident?.privateBrowsingId) > 0
      || Number(srcBrowserIdent?.privateBrowsingId) > 0
      || Number(rtBrowserIdent?.privateBrowsingId) > 0,
    userExcluded: source?.userExcluded === true || rt?.userExcluded === true || ref?.userExcluded === true,
    authRole: source?.authRole === true || source?.role === 'auth' || source?.codexRole === 'auth'
      || rt?.authRole === true || rt?.role === 'auth' || rt?.codexRole === 'auth',
  }
}

function deskCardInfoFor(getDeskStore, cardId) {
  try {
    const store = typeof getDeskStore === 'function' ? getDeskStore() : getDeskStore
    const cards = store?.current?.()?.state?.cards
    if (!Array.isArray(cards)) return { uri: null, policy: null }
    const found = cards.find(item => plainObject(item) && item.type === 'browser' && item.id === cardId)
    if (!found) return { uri: null, policy: null }
    return {
      uri: found.runtimeState?.uri ?? found.sourceRef?.uri ?? null,
      policy: sourceSecurityPolicy(found),
    }
  } catch {
    return { uri: null, policy: null }
  }
}

/**
 * Bridges EG-Desk's existing `BrowserToolTransport` + `browserToolService`
 * (`egdesk_browser_observe` only) to the Antigravity read-only card MCP
 * server's `listLiveCards` / `observeLiveCard` hooks.
 */
export function createAntigravityLiveBrowserObserver({
  browserTransport = null,
  browserToolService = null,
  getOwnerKey = () => null,
  ownerKeyFor = null,
  getDeskStore = () => null,
  observeTimeoutMs = ANTIGRAVITY_LIVE_OBSERVE_TIMEOUT_MS,
  onEvent = null,
  randomUUID = nodeRandomUUID,
  setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer },
  clearTimer = timer => clearTimeout(timer),
} = {}) {
  const timeoutMs = Number.isSafeInteger(observeTimeoutMs) && observeTimeoutMs >= 100 && observeTimeoutMs <= 60_000
    ? observeTimeoutMs
    : ANTIGRAVITY_LIVE_OBSERVE_TIMEOUT_MS

  const activeByRunId = new Map()
  const activeByClientThread = new Map()
  const activeByThread = new Map()
  let disposed = false

  const stats = {
    observed: 0,
    opaqueBlocked: 0,
    failed: 0,
  }

  const notify = event => {
    if (typeof onEvent !== 'function') return
    try { onEvent(event) } catch {}
  }

  const resolveOwnerKey = engineProfileId => {
    const profileId = short(engineProfileId) ? engineProfileId : ANTIGRAVITY_ENGINE_PROFILE_ID
    try {
      if (typeof ownerKeyFor === 'function') return ownerKeyFor(profileId)
      if (typeof getOwnerKey === 'function') return getOwnerKey()
      return null
    } catch {
      return null
    }
  }

  function validateObserveSources(selectedSources, clientThreadId) {
    if (!Array.isArray(selectedSources) || selectedSources.length === 0) return null
    if (selectedSources.length > ANTIGRAVITY_LIVE_MAX_CARDS) {
      throw chatError('INVALID_BROWSER_SELECTION', 'Select at most four Browser Cards for live observation', 400)
    }
    for (const source of selectedSources) {
      if (!plainObject(source) || source.kind !== 'browser' || source.selectedByUser !== true) {
        throw chatError('INVALID_BROWSER_SELECTION', 'Antigravity live card MCP accepts only user-selected Browser Cards', 400)
      }
      if (source.browserToolPermission !== 'observe') {
        throw chatError('BROWSER_INTERACTION_NOT_GRANTED', 'Antigravity live card MCP permits read-only observation only', 403)
      }
      if (!short(source.id) || !plainObject(source.sourceRef) || !short(source.sourceRef.viewId) ||
          !plainObject(source.browserToolSelection) || !short(source.browserToolSelection.token) ||
          !short(source.browserToolSelection.threadId) ||
          (short(clientThreadId) && source.browserToolSelection.threadId !== clientThreadId)) {
        throw chatError('INVALID_BROWSER_SELECTION', 'Browser selection must retain its one-time source token and exact Chat binding', 400)
      }
    }
    return selectedSources
  }

  function prepareTurn({ clientThreadId = null, selectedSources = [], browserTransportId = null, engineProfileId = null } = {}) {
    if (disposed) throw chatError('BROWSER_UI_UNAVAILABLE', 'Antigravity live browser observer is closed', 409)
    const validated = validateObserveSources(selectedSources, clientThreadId)
    if (!validated) return null
    const resolvedThreadId = short(clientThreadId) ? clientThreadId : validated[0].browserToolSelection.threadId
    const resolvedProfileId = short(engineProfileId) ? engineProfileId : ANTIGRAVITY_ENGINE_PROFILE_ID

    const opaqueCards = []
    const observableSources = []
    for (const source of validated) {
      const cardId = source.sourceRef.viewId
      const rawUri = source.sourceRef.uri
      const srcPolicy = sourceSecurityPolicy(source)
      const deskInfo = deskCardInfoFor(getDeskStore, cardId)
      const policy = {
        privateBrowsing: srcPolicy.privateBrowsing || deskInfo.policy?.privateBrowsing === true,
        userExcluded: srcPolicy.userExcluded || deskInfo.policy?.userExcluded === true,
        authRole: srcPolicy.authRole || deskInfo.policy?.authRole === true,
      }
      if (
        isBlockedLiveCardUrl(rawUri, undefined, policy)
        || sanitizeCardUrl(rawUri, undefined, policy).url === null
        || isBlockedLiveCardUrl(deskInfo.uri, undefined, deskInfo.policy)
      ) {
        opaqueCards.push({ cardId, title: '', opaque: true })
      } else {
        observableSources.push(source)
      }
    }

    let preparedSelection = null
    let ownerKey = null
    if (observableSources.length > 0) {
      if (!browserTransport || typeof browserTransport.hasClient !== 'function' || !browserToolService || typeof browserToolService.prepare !== 'function') {
        throw chatError('BROWSER_UI_UNAVAILABLE', 'Live Browser observation transport is unavailable', 409)
      }
      if (!browserTransport.hasClient(browserTransportId)) {
        throw chatError('BROWSER_UI_UNAVAILABLE', 'The selected Browser UI stream is unavailable', 409)
      }
      ownerKey = resolveOwnerKey(resolvedProfileId)
      try {
        preparedSelection = browserToolService.prepare({
          selectedSources: observableSources,
          ownerKey,
          engineProfileId: resolvedProfileId,
        })
      } catch (error) {
        const failure = classifyPublicToolError(error, { browser: true })
        throw chatError(failure.code, failure.message, 400)
      }
    }

    return {
      clientThreadId: resolvedThreadId,
      transportId: browserTransportId,
      engineProfileId: resolvedProfileId,
      ownerKey,
      preparedSelection,
      observableSources,
      opaqueCards,
    }
  }

  async function releaseEntry(entry) {
    if (!entry || entry.closed) return
    entry.closed = true
    entry.run.status = 'completed'
    activeByRunId.delete(entry.liveRunId)
    if (activeByClientThread.get(entry.clientThreadId) === entry) {
      activeByClientThread.delete(entry.clientThreadId)
    }
    if (entry.threadId && activeByThread.get(entry.threadId) === entry) {
      activeByThread.delete(entry.threadId)
    }
    if (entry.boundInService) {
      entry.boundInService = false
      try { await browserToolService?.cancelRun?.(entry.run) } catch {}
      try { browserTransport?.unbindRun?.(entry.liveRunId) } catch {}
    }
  }

  async function bindTurn(prepared, { threadId = null } = {}) {
    if (!prepared) return null
    if (disposed) throw chatError('BROWSER_UI_UNAVAILABLE', 'Antigravity live browser observer is closed', 409)

    const liveRunId = `agy-live-${String(randomUUID())}`
    const run = {
      runId: liveRunId,
      answerId: liveRunId,
      clientThreadId: prepared.clientThreadId,
      status: 'inProgress',
    }
    const cards = new Map()
    for (const opaqueCard of prepared.opaqueCards) {
      cards.set(opaqueCard.cardId, {
        cardId: opaqueCard.cardId,
        title: '',
        url: null,
        lastObservedUrl: null,
        opaque: true,
        bound: false,
      })
    }

    const entry = {
      liveRunId,
      run,
      clientThreadId: prepared.clientThreadId,
      threadId: short(threadId) ? threadId : null,
      transportId: prepared.transportId,
      engineProfileId: prepared.engineProfileId,
      cards,
      boundInService: false,
      closed: false,
    }

    if (prepared.preparedSelection) {
      browserTransport.bindRun(liveRunId, prepared.clientThreadId, prepared.transportId, prepared.engineProfileId ?? undefined)
      let receipt
      try {
        receipt = await browserToolService.bind(run, prepared.preparedSelection)
        entry.boundInService = true
      } catch (error) {
        try { browserTransport.unbindRun(liveRunId) } catch {}
        const failure = classifyPublicToolError(error, { browser: true })
        throw chatError(failure.code, failure.message, 409)
      }
      if (disposed) {
        await releaseEntry(entry)
        throw chatError('BROWSER_UI_UNAVAILABLE', 'Antigravity live browser observer is closed', 409)
      }
      const sourceByCard = new Map(prepared.observableSources.map(src => [src.sourceRef.viewId, src]))
      for (const boundCard of Array.isArray(receipt?.cards) ? receipt.cards : []) {
        const src = sourceByCard.get(boundCard.cardId)
        const cleanUrl = sanitizeCardUrl(src?.sourceRef?.uri).url
        cards.set(boundCard.cardId, {
          cardId: boundCard.cardId,
          title: cleanTitle(src?.title ?? src?.label ?? ''),
          url: cleanUrl,
          lastObservedUrl: cleanUrl,
          opaque: false,
          bound: true,
        })
      }
    }

    // Replace any stale binding for the same conversation cleanly.
    const priorClient = activeByClientThread.get(entry.clientThreadId)
    if (priorClient && priorClient !== entry) await releaseEntry(priorClient)
    if (entry.threadId) {
      const priorThread = activeByThread.get(entry.threadId)
      if (priorThread && priorThread !== entry) await releaseEntry(priorThread)
    }

    if (disposed) {
      await releaseEntry(entry)
      throw chatError('BROWSER_UI_UNAVAILABLE', 'Antigravity live browser observer is closed', 409)
    }

    activeByRunId.set(liveRunId, entry)
    activeByClientThread.set(entry.clientThreadId, entry)
    if (entry.threadId) activeByThread.set(entry.threadId, entry)

    return {
      liveRunId,
      setThreadId(nextThreadId) {
        if (disposed || entry.closed || !short(nextThreadId)) return
        if (entry.threadId && activeByThread.get(entry.threadId) === entry) {
          activeByThread.delete(entry.threadId)
        }
        entry.threadId = nextThreadId
        activeByThread.set(nextThreadId, entry)
      },
      release: () => releaseEntry(entry),
    }
  }

  function resolveEntry(sessionContext = {}) {
    if (disposed || !plainObject(sessionContext)) return null
    let entry = null
    if (short(sessionContext.threadId)) {
      entry = activeByThread.get(sessionContext.threadId) || null
    }
    if (!entry && short(sessionContext.clientThreadId)) {
      entry = activeByClientThread.get(sessionContext.clientThreadId) || null
    }
    if (!entry || entry.closed || entry.run.status !== 'inProgress') return null
    return entry
  }

  function listLiveCards(sessionContext = {}) {
    const entry = resolveEntry(sessionContext)
    if (!entry) return []
    const connected = !entry.boundInService || Boolean(browserTransport?.hasClient?.(entry.transportId))
    return [...entry.cards.values()].map(card => ({
      cardId: card.cardId,
      type: 'browser',
      title: card.opaque ? '' : card.title,
      url: card.opaque ? null : (card.lastObservedUrl || card.url),
      ...(card.opaque ? { opaque: true } : {}),
      liveReadable: !card.opaque && card.bound && connected,
    }))
  }

  async function observeLiveCard(cardId, sessionContext = {}) {
    if (!short(cardId)) return null
    const entry = resolveEntry(sessionContext)
    if (!entry) return null
    const card = entry.cards.get(cardId)
    if (!card) return null

    // Pre-call opaque & non-http(s) guards: never touch Firefox for auth-opaque,
    // policy-excluded, or non-http(s) cards.
    const deskInfo = deskCardInfoFor(getDeskStore, cardId)
    if (card.opaque === true || isBlockedLiveCardUrl(card.lastObservedUrl || card.url) || isBlockedLiveCardUrl(deskInfo.uri, undefined, deskInfo.policy)) {
      card.opaque = true
      card.title = ''
      card.url = null
      card.lastObservedUrl = null
      stats.opaqueBlocked++
      notify({ kind: 'live_observe', outcome: 'blocked', reason: 'opaque_url' })
      return { opaque: true }
    }

    if (!card.bound || !entry.boundInService || !browserToolService || typeof browserToolService.dispatch !== 'function') {
      stats.failed++
      notify({ kind: 'live_observe', outcome: 'failed', reason: 'not_bound' })
      return { error: { code: 'BROWSER_OBSERVATION_UNAVAILABLE', message: 'Browser Card is not bound for live observation' } }
    }

    if (!browserTransport || typeof browserTransport.hasClient !== 'function' || !browserTransport.hasClient(entry.transportId)) {
      stats.failed++
      notify({ kind: 'live_observe', outcome: 'failed', reason: 'ui_disconnected' })
      return { error: { code: 'BROWSER_UI_DISCONNECTED', message: 'Live Browser UI stream is not connected' } }
    }

    let timer = null
    const dispatchPromise = Promise.resolve().then(() => browserToolService.dispatch(entry.run, {
      tool: 'egdesk_browser_observe',
      arguments: { cardId },
    }))
    // Prevent unhandled rejection if timeout fires first.
    dispatchPromise.catch(() => {})

    try {
      const result = await Promise.race([
        dispatchPromise,
        new Promise((_, rejectTimeout) => {
          timer = setTimer(() => {
            rejectTimeout(Object.assign(new Error('Live Browser observation timed out'), { code: 'BROWSER_UI_TIMEOUT' }))
          }, timeoutMs)
        }),
      ])
      const snapshot = result?.snapshot
      if (!plainObject(snapshot)) {
        stats.failed++
        notify({ kind: 'live_observe', outcome: 'failed', reason: 'invalid_snapshot' })
        return { error: { code: 'BROWSER_OBSERVATION_UNAVAILABLE', message: 'Live Browser Card did not return a snapshot' } }
      }
      // Post-call opaque & non-http(s) guard: catches redirects to login/opaque
      // pages that occurred after initial bind.
      if (isBlockedLiveCardUrl(snapshot.url) || sanitizeCardUrl(snapshot.url).url === null) {
        card.opaque = true
        card.title = ''
        card.url = null
        card.lastObservedUrl = null
        stats.opaqueBlocked++
        notify({ kind: 'live_observe', outcome: 'blocked', reason: 'opaque_url_post_observe' })
        return { opaque: true }
      }
      const cleanUrl = sanitizeCardUrl(snapshot.url).url
      card.lastObservedUrl = cleanUrl
      const title = cleanTitle(snapshot.title ?? '') || card.title
      if (title) card.title = title
      stats.observed++
      notify({ kind: 'live_observe', outcome: 'observed' })
      return {
        type: 'browser',
        title,
        url: cleanUrl,
        visibleText: Array.isArray(snapshot.text) ? snapshot.text : [],
      }
    } catch (error) {
      if (error?.code === 'BROWSER_CARD_OPAQUE') {
        card.opaque = true
        card.title = ''
        card.url = null
        card.lastObservedUrl = null
        stats.opaqueBlocked++
        notify({ kind: 'live_observe', outcome: 'blocked', reason: 'opaque_url' })
        return { opaque: true }
      }
      stats.failed++
      const code = safeErrorCode(error?.code)
      notify({ kind: 'live_observe', outcome: 'failed', reason: code.toLowerCase() })
      return { error: { code, message: 'Live Browser observation unavailable' } }
    } finally {
      if (timer) clearTimer(timer)
    }
  }

  function recordOpaqueBlock(cardId, sessionContext = {}) {
    if (!short(cardId)) return false
    const entry = resolveEntry(sessionContext)
    if (!entry) return false
    const card = entry.cards.get(cardId)
    if (!card) return false
    card.opaque = true
    card.title = ''
    card.url = null
    card.lastObservedUrl = null
    stats.opaqueBlocked++
    notify({ kind: 'live_observe', outcome: 'blocked', reason: 'opaque_url' })
    return true
  }

  async function dispose() {
    if (disposed) return
    disposed = true
    const entries = [...activeByRunId.values()]
    await Promise.allSettled(entries.map(entry => releaseEntry(entry)))
    activeByRunId.clear()
    activeByClientThread.clear()
    activeByThread.clear()
  }

  return {
    prepareTurn,
    bindTurn,
    listLiveCards,
    observeLiveCard,
    recordOpaqueBlock,
    dispose,
    activeBindings: () => activeByRunId.size,
    stats: () => ({
      enabled: true,
      observed: stats.observed,
      opaqueBlocked: stats.opaqueBlocked,
      failed: stats.failed,
      activeBindings: activeByRunId.size,
    }),
  }
}
