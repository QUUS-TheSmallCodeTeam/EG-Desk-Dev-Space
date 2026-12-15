// Read-only live Browser Card observer for Antigravity MCP sessions
// (behind default-off flag EGDESK_ENGINE_ANTIGRAVITY_MCP_LIVE, requiring
// EGDESK_ENGINE_ANTIGRAVITY not opted out and EGDESK_ENGINE_ANTIGRAVITY_MCP=on).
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
  activeDeskBoardIdentifiers,
  expandBoardIdentifiers,
  isBlockedLiveCardUrl,
  isPrivateFlag,
  resolveAuthoritativeConversationBoardId,
  resolveCardBoardIdentifiers,
  resolveConversationBoardId,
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
  const identBrowserIdent = plainObject(ident?.browserIdentity) ? ident.browserIdentity : null
  const refBrowserIdent = plainObject(ref?.browserIdentity) ? ref.browserIdentity : null
  const srcOriginAttrs = plainObject(source?.originAttributes) ? source.originAttributes : null
  const rtOriginAttrs = plainObject(rt?.originAttributes) ? rt.originAttributes : null
  const identOriginAttrs = plainObject(ident?.originAttributes) ? ident.originAttributes : null
  const refOriginAttrs = plainObject(ref?.originAttributes) ? ref.originAttributes : null
  const identityObjs = [
    srcBrowserIdent, rtBrowserIdent, identBrowserIdent, refBrowserIdent,
    srcOriginAttrs, rtOriginAttrs, identOriginAttrs, refOriginAttrs,
  ].filter(Boolean)
  const unverifiedIdentity = identityObjs.some(obj => obj.privateBrowsingId !== 0)
  return {
    privateBrowsing: unverifiedIdentity || [
      source, rt, ref, ident,
      srcBrowserIdent, rtBrowserIdent, identBrowserIdent, refBrowserIdent,
      srcOriginAttrs, rtOriginAttrs, identOriginAttrs, refOriginAttrs,
    ].some(isPrivateFlag),
    userExcluded: source?.userExcluded === true || rt?.userExcluded === true || ref?.userExcluded === true,
    authRole: source?.authRole === true || source?.role === 'auth' || source?.codexRole === 'auth'
      || rt?.authRole === true || rt?.role === 'auth' || rt?.codexRole === 'auth',
  }
}

function hasVerifiedPublicPrivateBrowsingId(source, deskCard = null) {
  const ident = plainObject(source?.browserToolIdentity) ? source.browserToolIdentity : null
  const ref = plainObject(source?.sourceRef) ? source.sourceRef : null
  const rt = plainObject(source?.runtimeState) ? source.runtimeState : null
  const deskRt = plainObject(deskCard?.runtimeState) ? deskCard.runtimeState : null
  const objs = [
    source, rt, ref, ident,
    source?.browserIdentity, source?.originAttributes,
    ident?.browserIdentity, ident?.originAttributes,
    rt?.browserIdentity, rt?.originAttributes,
    ref?.browserIdentity, ref?.originAttributes,
    deskCard, deskRt,
    deskCard?.browserIdentity, deskCard?.originAttributes,
    deskRt?.browserIdentity, deskRt?.originAttributes,
  ].filter(plainObject)
  if (objs.some(isPrivateFlag)) return false
  const identityObjs = [
    source?.browserIdentity, source?.originAttributes,
    ident?.browserIdentity, ident?.originAttributes,
    rt?.browserIdentity, rt?.originAttributes,
    ref?.browserIdentity, ref?.originAttributes,
    deskCard?.browserIdentity, deskCard?.originAttributes,
    deskRt?.browserIdentity, deskRt?.originAttributes,
  ].filter(plainObject)
  if (identityObjs.some(obj => obj.privateBrowsingId !== 0)) return false
  return objs.some(obj => Object.hasOwn(obj, 'privateBrowsingId') && obj.privateBrowsingId === 0)
}

function readDeskStateOf(getDeskStore) {
  try {
    const store = typeof getDeskStore === 'function' ? getDeskStore() : getDeskStore
    const current = store?.current?.()
    return plainObject(current?.state) ? current.state : null
  } catch {
    return null
  }
}

function readChatStoreOf(getChatStore) {
  try {
    return typeof getChatStore === 'function' ? getChatStore() : getChatStore
  } catch {
    return null
  }
}

function collectClaimedBoardIds(boardId, roomScope) {
  const claimed = new Set()
  if (typeof boardId === 'string' && boardId.trim()) claimed.add(boardId.trim())
  if (typeof roomScope === 'string' && roomScope.trim() && roomScope.trim() !== 'active') {
    claimed.add(roomScope.trim())
  } else if (plainObject(roomScope)) {
    for (const candidate of [roomScope.boardId, roomScope.board, roomScope.boardIds, roomScope.allowedBoardIds, roomScope.boards]) {
      if (typeof candidate === 'string' && candidate.trim()) claimed.add(candidate.trim())
      else if (Array.isArray(candidate) || candidate instanceof Set) {
        for (const item of candidate) if (typeof item === 'string' && item.trim()) claimed.add(item.trim())
      }
    }
  }
  return claimed
}

function resolveAllowedBoardIds({ state, chatStore, clientThreadId = null, threadId = null, boardId = null, roomScope = null } = {}) {
  const authBoardId = resolveAuthoritativeConversationBoardId({ state, chatStore, clientThreadId, threadId })
  const claimed = collectClaimedBoardIds(boardId, roomScope)

  if (authBoardId) {
    const authExpanded = expandBoardIdentifiers(state, authBoardId)
    for (const candidate of claimed) {
      if (!authExpanded.has(candidate)) {
        return {
          boardId: authBoardId,
          roomScope: null,
          allowedBoards: new Set(),
          conflict: true,
        }
      }
    }
    return {
      boardId: authBoardId,
      roomScope: null,
      allowedBoards: authExpanded,
      conflict: false,
    }
  }

  const explicitBoardId = typeof boardId === 'string' && boardId.trim() ? boardId.trim() : null
  if (explicitBoardId) {
    const explicitExpanded = expandBoardIdentifiers(state, explicitBoardId)
    for (const candidate of claimed) {
      if (!explicitExpanded.has(candidate)) {
        return {
          boardId: explicitBoardId,
          roomScope: null,
          allowedBoards: new Set(),
          conflict: true,
        }
      }
    }
    return {
      boardId: explicitBoardId,
      roomScope: null,
      allowedBoards: explicitExpanded,
      conflict: false,
    }
  }

  const raw = new Set()
  for (const candidate of claimed) raw.add(candidate)
  if ((typeof roomScope === 'string' && roomScope.trim() === 'active') || (plainObject(roomScope) && roomScope.activeBoardOnly === true)) {
    for (const b of activeDeskBoardIdentifiers(state)) raw.add(b)
  }
  const resolvedBoardId = resolveConversationBoardId({ state, chatStore, clientThreadId, threadId })
  if (raw.size === 0 && resolvedBoardId) raw.add(resolvedBoardId)
  if (raw.size === 0) {
    for (const b of activeDeskBoardIdentifiers(state)) raw.add(b)
  }
  const allowedBoards = expandBoardIdentifiers(state, raw)
  return {
    boardId: resolvedBoardId,
    roomScope: null,
    allowedBoards,
    conflict: false,
  }
}

function isCardCrossBoard(state, cardId, deskCard, allowedBoards) {
  // Authoritative deskStore ownership ONLY: ignore any untrusted boardId / sourceRef.boardId on source/live items.
  const authCard = deskCard || (Array.isArray(state?.cards)
    ? state.cards.find(item => plainObject(item) && item.id === cardId) || null
    : null)
  const cardBoards = resolveCardBoardIdentifiers(state, cardId, authCard, null)
  if (cardBoards.size === 0) return false
  if (allowedBoards.size === 0) return true
  for (const b of cardBoards) if (allowedBoards.has(b)) return false
  return true
}

function deskCardInfoFor(getDeskStore, cardId) {
  try {
    const state = readDeskStateOf(getDeskStore)
    const cards = state?.cards
    if (!Array.isArray(cards)) return { uri: null, policy: null, card: null, found: false, state }
    const found = cards.find(item => plainObject(item) && item.type === 'browser' && item.id === cardId)
    if (!found) return { uri: null, policy: null, card: null, found: false, state }
    return {
      uri: found.runtimeState?.uri ?? found.sourceRef?.uri ?? null,
      policy: sourceSecurityPolicy(found),
      card: found,
      found: true,
      state,
    }
  } catch {
    return { uri: null, policy: null, card: null, found: false, state: null }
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
  getChatStore = () => null,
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
    const seenIds = new Set()
    const seenViewIds = new Set()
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
      if (seenIds.has(source.id) || seenViewIds.has(source.sourceRef.viewId)) {
        throw chatError('INVALID_BROWSER_SELECTION', 'Duplicate Browser Card selections are not allowed', 400)
      }
      seenIds.add(source.id)
      seenViewIds.add(source.sourceRef.viewId)
    }
    return selectedSources
  }

  function prepareTurn({ clientThreadId = null, selectedSources = [], browserTransportId = null, engineProfileId = null, boardId = null, roomScope = null } = {}) {
    if (disposed) throw chatError('BROWSER_UI_UNAVAILABLE', 'Antigravity live browser observer is closed', 409)
    const validated = validateObserveSources(selectedSources, clientThreadId)
    if (!validated) return null
    const resolvedThreadId = short(clientThreadId) ? clientThreadId : validated[0].browserToolSelection.threadId
    const resolvedProfileId = short(engineProfileId) ? engineProfileId : ANTIGRAVITY_ENGINE_PROFILE_ID
    const deskState = readDeskStateOf(getDeskStore)
    const turnScope = resolveAllowedBoardIds({
      state: deskState,
      chatStore: readChatStoreOf(getChatStore),
      clientThreadId: resolvedThreadId,
      boardId,
      roomScope,
    })
    if (turnScope.conflict) {
      notify({ kind: 'live_observe', outcome: 'blocked', reason: 'board_scope_mismatch' })
      throw chatError('BOARD_SCOPE_MISMATCH', 'Requested board scope does not match this conversation Board', 403)
    }

    const opaqueCards = []
    const outOfScopeCards = []
    const observableSources = []
    for (const source of validated) {
      const cardId = source.sourceRef.viewId
      const rawUri = source.sourceRef.uri
      const srcPolicy = sourceSecurityPolicy(source)
      const deskInfo = deskCardInfoFor(getDeskStore, cardId)
      if (isCardCrossBoard(deskState, cardId, deskInfo.card, turnScope.allowedBoards)) {
        outOfScopeCards.push({ cardId })
        notify({ kind: 'live_observe', outcome: 'blocked', reason: 'out_of_scope' })
        continue
      }
      const verifiedNonPrivate = hasVerifiedPublicPrivateBrowsingId(source, deskInfo.card)
      const policy = {
        privateBrowsing: srcPolicy.privateBrowsing || deskInfo.policy?.privateBrowsing === true || !verifiedNonPrivate,
        userExcluded: srcPolicy.userExcluded || deskInfo.policy?.userExcluded === true,
        authRole: srcPolicy.authRole || deskInfo.policy?.authRole === true,
      }
      if (
        policy.privateBrowsing
        || policy.userExcluded
        || policy.authRole
        || isBlockedLiveCardUrl(rawUri, policy)
        || sanitizeCardUrl(rawUri, policy).url === null
        || isBlockedLiveCardUrl(deskInfo.uri, policy)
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
      boardId: turnScope.boardId,
      roomScope: turnScope.roomScope,
      ownerKey,
      preparedSelection,
      observableSources,
      opaqueCards,
      outOfScopeCards,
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

    const outOfScopeCardIds = new Set(
      (Array.isArray(prepared.outOfScopeCards) ? prepared.outOfScopeCards : [])
        .map(item => item?.cardId)
        .filter(id => short(id)),
    )

    const entry = {
      liveRunId,
      run,
      clientThreadId: prepared.clientThreadId,
      threadId: short(threadId) ? threadId : null,
      transportId: prepared.transportId,
      engineProfileId: prepared.engineProfileId,
      boardId: short(prepared.boardId) ? prepared.boardId : null,
      roomScope: prepared.roomScope ?? null,
      cards,
      outOfScopeCardIds,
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
        const policies = [boundCard, boundCard?.binding, boundCard?.ui].filter(plainObject).map(sourceSecurityPolicy)
        const boundPolicy = {
          privateBrowsing: policies.some(p => p.privateBrowsing),
          userExcluded: policies.some(p => p.userExcluded),
          authRole: policies.some(p => p.authRole),
        }
        const cleanUrl = sanitizeCardUrl(src?.sourceRef?.uri, boundPolicy).url
        const boundBlocked = boundPolicy.privateBrowsing || boundPolicy.userExcluded || boundPolicy.authRole || cleanUrl === null
        const boardId = short(src?.sourceRef?.boardId) ? src.sourceRef.boardId : null
        cards.set(boundCard.cardId, {
          cardId: boundCard.cardId,
          title: boundBlocked ? '' : cleanTitle(src?.title ?? src?.label ?? ''),
          url: boundBlocked ? null : cleanUrl,
          lastObservedUrl: boundBlocked ? null : cleanUrl,
          opaque: boundBlocked,
          bound: !boundBlocked,
          boardId,
          policy: boundPolicy,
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
        const prior = activeByThread.get(nextThreadId)
        if (prior && prior !== entry) void releaseEntry(prior)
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
      ...(card.boardId ? { boardId: card.boardId } : {}),
      ...(card.opaque ? { opaque: true } : {}),
      liveReadable: !card.opaque && card.bound && connected,
    }))
  }

  function scopeFor(sessionContext = {}) {
    const entry = resolveEntry(sessionContext)
    if (!entry) return null
    if (!entry.boardId && entry.roomScope == null) return null
    return {
      ...(entry.boardId ? { boardId: entry.boardId } : {}),
      ...(entry.roomScope != null ? { roomScope: entry.roomScope } : {}),
    }
  }

  async function observeLiveCard(cardId, sessionContext = {}) {
    if (!short(cardId)) return null
    const entry = resolveEntry(sessionContext)
    if (!entry) return null
    if (entry.outOfScopeCardIds?.has(cardId)) {
      notify({ kind: 'live_observe', outcome: 'blocked', reason: 'out_of_scope' })
      return { status: 'refused', code: 'CARD_OUT_OF_SCOPE', outOfScope: true }
    }
    const card = entry.cards.get(cardId)
    if (!card) return null

    // Pre-call board scope + opaque & non-http(s) guards: never touch Firefox
    // for cross-board, auth-opaque, policy-excluded, or non-http(s) cards.
    const deskInfo = deskCardInfoFor(getDeskStore, cardId)
    const preScope = resolveAllowedBoardIds({
      state: deskInfo.state,
      chatStore: readChatStoreOf(getChatStore),
      clientThreadId: entry.clientThreadId,
      threadId: entry.threadId,
      boardId: sessionContext?.boardId ?? entry.boardId,
      roomScope: sessionContext?.roomScope ?? entry.roomScope,
    })
    if (preScope.conflict || isCardCrossBoard(deskInfo.state, cardId, deskInfo.card, preScope.allowedBoards)) {
      entry.outOfScopeCardIds?.add(cardId)
      entry.cards.delete(cardId)
      notify({ kind: 'live_observe', outcome: 'blocked', reason: 'out_of_scope' })
      return { status: 'refused', code: 'CARD_OUT_OF_SCOPE', outOfScope: true }
    }
    const prePolicy = {
      privateBrowsing: card.policy?.privateBrowsing === true || deskInfo.policy?.privateBrowsing === true,
      userExcluded: card.policy?.userExcluded === true || deskInfo.policy?.userExcluded === true,
      authRole: card.policy?.authRole === true || deskInfo.policy?.authRole === true,
    }
    if (
      card.opaque === true
      || prePolicy.privateBrowsing
      || prePolicy.userExcluded
      || prePolicy.authRole
      || isBlockedLiveCardUrl(card.lastObservedUrl || card.url, prePolicy)
      || isBlockedLiveCardUrl(deskInfo.uri, prePolicy)
    ) {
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
      if (disposed || entry.closed || entry.run.status !== 'inProgress') return null
      const snapshot = result?.snapshot
      if (!plainObject(snapshot)) {
        stats.failed++
        notify({ kind: 'live_observe', outcome: 'failed', reason: 'invalid_snapshot' })
        return { error: { code: 'BROWSER_OBSERVATION_UNAVAILABLE', message: 'Live Browser Card did not return a snapshot' } }
      }
      // Post-call opaque, policy & deskStore re-validation guard: catches
      // redirects to login/opaque/private/local URLs and mid-flight policy or
      // deskStore flag changes that occurred while observation was in flight.
      const postDeskInfo = deskCardInfoFor(getDeskStore, cardId)
      const postScope = resolveAllowedBoardIds({
        state: postDeskInfo.state,
        chatStore: readChatStoreOf(getChatStore),
        clientThreadId: entry.clientThreadId,
        threadId: entry.threadId,
        boardId: sessionContext?.boardId ?? entry.boardId,
        roomScope: sessionContext?.roomScope ?? entry.roomScope,
      })
      if (postScope.conflict || isCardCrossBoard(postDeskInfo.state, cardId, postDeskInfo.card, postScope.allowedBoards)) {
        entry.outOfScopeCardIds?.add(cardId)
        entry.cards.delete(cardId)
        notify({ kind: 'live_observe', outcome: 'blocked', reason: 'out_of_scope_post_observe' })
        return { status: 'refused', code: 'CARD_OUT_OF_SCOPE', outOfScope: true }
      }
      const snapshotPolicy = sourceSecurityPolicy(snapshot)
      const postPolicy = {
        privateBrowsing: snapshotPolicy.privateBrowsing === true
          || postDeskInfo.policy?.privateBrowsing === true
          || card.policy?.privateBrowsing === true,
        userExcluded: snapshotPolicy.userExcluded === true
          || postDeskInfo.policy?.userExcluded === true
          || card.policy?.userExcluded === true,
        authRole: snapshotPolicy.authRole === true
          || postDeskInfo.policy?.authRole === true
          || card.policy?.authRole === true,
      }
      const postSanitized = sanitizeCardUrl(snapshot.url, postPolicy)
      if (
        postPolicy.privateBrowsing
        || postPolicy.userExcluded
        || postPolicy.authRole
        || isBlockedLiveCardUrl(snapshot.url, postPolicy)
        || postSanitized.url === null
        || isBlockedLiveCardUrl(postDeskInfo.uri, postPolicy)
      ) {
        card.opaque = true
        card.title = ''
        card.url = null
        card.lastObservedUrl = null
        stats.opaqueBlocked++
        notify({ kind: 'live_observe', outcome: 'blocked', reason: 'opaque_url_post_observe' })
        return { opaque: true }
      }
      const cleanUrl = postSanitized.url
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
      if (disposed || entry.closed || entry.run.status !== 'inProgress') return null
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
    scopeFor,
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
