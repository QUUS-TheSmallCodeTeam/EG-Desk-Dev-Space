// Local read-only MCP server exposing EG-Desk cards to Antigravity ACP sessions
// (behind default-off flag EGDESK_ENGINE_ANTIGRAVITY_MCP).
//
// Terms boundary (Antigravity Additional Terms §6, https://antigravity.google/terms):
//   Exposing local tools via official MCP servers passed in ACP `session/new` /
//   `session/load` (`mcpServers`) is an explicitly permitted extension path.
//
// Safety boundary (strictly read-only):
//   - Only two read-only tools are registered: `egdesk_list_cards` and
//     `egdesk_read_card`. No click, type, navigate, open, close, write, or
//     state-changing tool exists on this server.
//   - Loopback-only (`127.0.0.1`) HTTP listener with per-session random nonce
//     verification (timingSafeEqual) and strict Host check.
//   - Strips URL userinfo, blocks non-http(s) schemes and AI-service auth-opaque
//     pages (`isAuthOpaqueUrl`), never reads credentials, cookies, or secrets.
import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { publicText } from './codex-chat-values.mjs'
import { isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'
import {
  isSensitivePreviewUrl,
  previewThumbnailPolicy,
} from '../overlay/resources/EGDeskScreenshotMask.sys.mjs'

export const ANTIGRAVITY_CARD_MCP_SERVER_NAME = 'egdesk-cards'
export const ANTIGRAVITY_CARD_MCP_VERSION = '0.1.0'
export const ANTIGRAVITY_CARD_MCP_HEADER = 'X-EGDesk-Mcp-Nonce'
export const MCP_PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'])

export const ANTIGRAVITY_CARD_MCP_LIMITS = Object.freeze({
  maxCards: 60,
  maxLines: 120,
  maxLineChars: 240,
  maxTextChars: 12_000,
  maxTitleChars: 160,
  maxUrlChars: 2048,
  maxCardIdChars: 160,
  maxBodyBytes: 256 * 1024,
})

export const ANTIGRAVITY_CARD_MCP_TOOL_NAMES = Object.freeze([
  'egdesk_list_cards',
  'egdesk_read_card',
])

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
})

export const ANTIGRAVITY_CARD_MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: 'egdesk_list_cards',
    description: 'List open EG-Desk cards visible to this conversation (read-only). Returns each cardId, type, title, sanitized http(s) URL when applicable, and whether live visible text can be read.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      properties: Object.freeze({}),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }),
  Object.freeze({
    name: 'egdesk_read_card',
    description: 'Read one EG-Desk card by cardId (read-only). Returns its title, sanitized URL (for browser cards), and bounded visible text. Never clicks, types, navigates, or modifies any card.',
    inputSchema: Object.freeze({
      type: 'object',
      additionalProperties: false,
      required: Object.freeze(['cardId']),
      properties: Object.freeze({
        cardId: Object.freeze({
          type: 'string',
          description: 'Card ID returned by egdesk_list_cards.',
        }),
      }),
    }),
    annotations: READ_ONLY_ANNOTATIONS,
  }),
])

const DEFAULT_STDIO_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'antigravity-card-mcp-stdio.mjs')
const JSONRPC = '2.0'
const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value => (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined
const cleanLine = (value, max) => {
  if (typeof value !== 'string') return ''
  return publicText(value.replace(/\s+/g, ' ').trim(), max)
}

const EXTRA_OPAQUE_AUTH_HOSTS = Object.freeze(['accounts.google.com'])
const SENSITIVE_QUERY_PARAM_TOKEN_RE = /(?:^|[_.-])(?:code|token|auth|oauth|oauth2|saml|oidc|session|sess|sid|state|nonce|otp|totp|pass|passwd|password|pwd|secret|apikey|key|jwt|bearer|sig|signature|cred|credential|credentials|cookie|card|cvv|cvc|pin|ssn|ticket|grant|assertion)(?:$|[_.-])/

function isSensitiveQueryParam(name) {
  if (typeof name !== 'string' || !name) return false
  const normalized = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  return SENSITIVE_QUERY_PARAM_TOKEN_RE.test(normalized)
}

export function isPrivateFlag(obj) {
  if (!plainObject(obj)) return false
  const pb = obj.privateBrowsing
  if (pb === true || pb === 1) return true
  if (typeof pb === 'string') {
    const norm = pb.trim().toLowerCase()
    if (norm === 'true' || norm === '1' || norm === 'yes') return true
  }
  if (Number(obj.privateBrowsingId) > 0) return true
  const oa = plainObject(obj.originAttributes) ? obj.originAttributes : null
  if (oa) {
    if (Number(oa.privateBrowsingId) > 0) return true
    if (oa.privateBrowsing === true || oa.privateBrowsing === 1) return true
    if (typeof oa.privateBrowsing === 'string') {
      const norm = oa.privateBrowsing.trim().toLowerCase()
      if (norm === 'true' || norm === '1' || norm === 'yes') return true
    }
  }
  return false
}

function cardSecurityPolicy(card, screen = null) {
  const rt = plainObject(card?.runtimeState) ? card.runtimeState : null
  const src = plainObject(card?.sourceRef) ? card.sourceRef : null
  const ident = plainObject(card?.browserToolIdentity) ? card.browserToolIdentity : null
  const cardBrowserIdent = plainObject(card?.browserIdentity) ? card.browserIdentity : null
  const rtBrowserIdent = plainObject(rt?.browserIdentity) ? rt.browserIdentity : null
  const screenBrowserIdent = plainObject(screen?.browserIdentity) ? screen.browserIdentity : null
  const privateBrowsing = [
    card, rt, src, ident, cardBrowserIdent, rtBrowserIdent, screen, screenBrowserIdent,
    screen?.browserToolIdentity, screen?.sourceRef,
  ].some(isPrivateFlag)
  const userExcluded = card?.userExcluded === true
    || rt?.userExcluded === true
    || src?.userExcluded === true
    || screen?.userExcluded === true
  const authRole = card?.authRole === true
    || card?.role === 'auth'
    || card?.codexRole === 'auth'
    || rt?.authRole === true
    || rt?.role === 'auth'
    || rt?.codexRole === 'auth'
    || screen?.authRole === true
    || screen?.role === 'auth'
    || screen?.codexRole === 'auth'
  return { privateBrowsing, userExcluded, authRole }
}

function hasOpaquePolicy(policy) {
  return Boolean(policy && (policy.privateBrowsing === true || policy.userExcluded === true || policy.authRole === true))
}

export function isOpaqueCardUrl(url, policy = null) {
  if (plainObject(policy)) {
    if (hasOpaquePolicy(policy)) return true
    if (typeof url === 'string' && url.trim()) {
      const checked = previewThumbnailPolicy({
        url,
        privateBrowsing: policy.privateBrowsing === true,
        userExcluded: policy.userExcluded === true,
        authRole: policy.authRole === true,
      })
      if (checked.sensitive === true) return true
    }
  }
  if (typeof url !== 'string' || !url.trim()) return false
  if (isAuthOpaqueUrl(url)) return true
  if (isSensitivePreviewUrl(url)) return true
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '')
    return EXTRA_OPAQUE_AUTH_HOSTS.some(h => host === h || host.endsWith(`.${h}`))
  } catch {
    return false
  }
}

function classifyCardUrl(raw, maxChars = ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars, policy = null) {
  if (hasOpaquePolicy(policy)) {
    return { url: null, host: null, path: null, opaque: true, nonHttp: false, present: true }
  }
  if (typeof raw !== 'string') return { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }
  const trimmed = raw.trim()
  if (!trimmed) return { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }
  if (trimmed.length > maxChars || /[\u0000-\u0020\u007f]/.test(trimmed)) {
    return { url: null, host: null, path: null, opaque: false, nonHttp: true, present: true }
  }
  let parsed
  try { parsed = new URL(trimmed) } catch { return { url: null, host: null, path: null, opaque: false, nonHttp: true, present: true } }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url: null, host: null, path: null, opaque: isSensitivePreviewUrl(trimmed), nonHttp: true, present: true }
  }
  parsed.username = ''
  parsed.password = ''
  if (isOpaqueCardUrl(parsed.href, policy)) {
    return { url: null, host: null, path: null, opaque: true, nonHttp: false, present: true }
  }
  // Strip fragment entirely and remove any sensitive query parameters so
  // OAuth codes, tokens, session IDs, or secrets never leak in URL metadata.
  parsed.hash = ''
  for (const key of [...parsed.searchParams.keys()]) {
    if (isSensitiveQueryParam(key)) parsed.searchParams.delete(key)
  }
  const cleanUrl = parsed.href
  return {
    url: cleanUrl.slice(0, maxChars),
    host: parsed.host.toLowerCase(),
    path: parsed.pathname || '/',
    opaque: false,
    nonHttp: false,
    present: true,
  }
}

/**
 * Returns true when a non-empty browser card URL (or card security policy) must
 * be blocked before live DOM observation: AI-service auth pages, sensitive
 * preview URLs (bank/SSO/OAuth/login/payment/secret params), private browsing,
 * user-excluded cards, authRole cards, non-http(s) schemes, or malformed URLs.
 */
export function isBlockedLiveCardUrl(raw, maxChars = ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars, policy = null) {
  const info = classifyCardUrl(raw, maxChars, policy)
  if (!info.present) return false
  return info.opaque || info.nonHttp || info.url === null
}

/**
 * Sanitizes a browser card URL: allows http(s) only, strips userinfo,
 * fragments, and sensitive query parameters, clamps length, and flags
 * auth-opaque / sensitive / policy-excluded URLs as opaque.
 */
export function sanitizeCardUrl(raw, maxChars = ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars, policy = null) {
  const info = classifyCardUrl(raw, maxChars, policy)
  return {
    url: info.url,
    host: info.host,
    path: info.path,
    opaque: info.opaque,
  }
}

/** Condenses raw visible text (string or string[]) into bounded lines. */
export function condenseVisibleText(raw, limits = ANTIGRAVITY_CARD_MCP_LIMITS) {
  const L = { ...ANTIGRAVITY_CARD_MCP_LIMITS, ...limits }
  const segments = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/\r?\n/)
      : []
  const lines = []
  let used = 0
  let truncated = false
  for (const seg of segments) {
    const line = cleanLine(seg, L.maxLineChars)
    if (!line) continue
    if (lines.length >= L.maxLines || used + line.length > L.maxTextChars) {
      truncated = true
      break
    }
    lines.push(line)
    used += line.length
  }
  return { lines, truncated }
}

function cardTitleFromDeskCard(card, limits) {
  const state = plainObject(card?.runtimeState) ? card.runtimeState : {}
  const source = plainObject(card?.sourceRef) ? card.sourceRef : {}
  const candidates = [
    card?.title,
    card?.label,
    card?.name,
    state.title,
    state.label,
    state.name,
    plainObject(state.root) ? state.root.name : null,
    source.title,
    source.label,
  ]
  for (const candidate of candidates) {
    const text = cleanLine(candidate, limits.maxTitleChars)
    if (text) return text
  }
  return ''
}

function deskCardText(card, state) {
  const rt = plainObject(card?.runtimeState) ? card.runtimeState : {}
  if (Array.isArray(rt.visibleText)) return rt.visibleText
  if (typeof rt.visibleText === 'string') return rt.visibleText
  if (Array.isArray(rt.text)) return rt.text
  if (typeof rt.text === 'string') return rt.text
  if (typeof rt.markdown === 'string') return rt.markdown
  if (typeof card?.text === 'string') return card.text
  if (card?.type === 'memo' && Array.isArray(state?.memos)) {
    const memo = state.memos.find(m => plainObject(m) && m.id === card.id)
    if (memo) {
      const parts = [typeof memo.text === 'string' ? memo.text : '']
      for (const reply of Array.isArray(memo.replies) ? memo.replies : []) {
        if (typeof reply?.text === 'string') parts.push(reply.text)
      }
      return parts.filter(Boolean)
    }
  }
  return null
}

/**
 * Builds a strictly read-only card reader backed by EG-Desk's live browser
 * observer hooks (when present), Desk store (`deskStore.current()`), and
 * optional screen snapshot (`screenSnapshotStore.get()`).
 */
export function createEgdeskReadOnlyCardReader({
  getDeskStore = () => null,
  getScreenSnapshot = () => null,
  listLiveCards = null,
  observeLiveCard = null,
  onOpaqueLiveCardBlocked = null,
  limits = {},
} = {}) {
  const L = { ...ANTIGRAVITY_CARD_MCP_LIMITS, ...limits }

  function readDeskState() {
    try {
      const store = typeof getDeskStore === 'function' ? getDeskStore() : getDeskStore
      const current = store?.current?.()
      return plainObject(current?.state) ? current.state : null
    } catch {
      return null
    }
  }

  function readScreenWindows() {
    try {
      const snap = typeof getScreenSnapshot === 'function' ? getScreenSnapshot() : getScreenSnapshot
      return Array.isArray(snap?.windows) ? snap.windows.filter(plainObject) : []
    } catch {
      return []
    }
  }

  async function safeLiveCards(ctx) {
    if (typeof listLiveCards !== 'function') return []
    try {
      const items = await listLiveCards(ctx)
      return Array.isArray(items) ? items.filter(plainObject) : []
    } catch {
      return []
    }
  }

  return {
    async listCards(ctx = {}) {
      const byId = new Map()
      const screenById = new Map()
      for (const win of readScreenWindows()) {
        const id = cleanLine(win.id, L.maxCardIdChars)
        if (!id) continue
        const winPolicy = cardSecurityPolicy(win)
        screenById.set(id, {
          focused: win.focused === true,
          selected: win.selected === true,
          board: cleanLine(win.board, 80) || null,
          title: cleanLine(win.title, L.maxTitleChars) || null,
          kind: cleanLine(win.kind, 40) || null,
          opaque: win.opaque === true || hasOpaquePolicy(winPolicy),
          ...winPolicy,
        })
      }

      const state = readDeskState()
      const deskCards = Array.isArray(state?.cards) ? state.cards : []
      const deskCardById = new Map()
      for (const card of deskCards) {
        if (!plainObject(card)) continue
        const id = cleanLine(card.id, L.maxCardIdChars)
        if (!id || deskCardById.has(id)) continue
        deskCardById.set(id, card)
      }

      // 1. Live observable Browser Cards (if bound/provided), cross-checked
      //    against deskStore security policy and current runtimeState URI.
      for (const live of await safeLiveCards(ctx)) {
        const cardId = cleanLine(live.cardId ?? live.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const screen = screenById.get(cardId)
        const deskCard = deskCardById.get(cardId) || null
        const livePolicy = cardSecurityPolicy(live, screen)
        const deskPolicy = deskCard ? cardSecurityPolicy(deskCard, screen) : null
        const policy = {
          privateBrowsing: livePolicy.privateBrowsing || deskPolicy?.privateBrowsing === true,
          userExcluded: livePolicy.userExcluded || deskPolicy?.userExcluded === true,
          authRole: livePolicy.authRole || deskPolicy?.authRole === true,
        }
        const rawLiveUrl = live.url ?? live.lastObservedUrl ?? live.uri
        const urlInfo = classifyCardUrl(rawLiveUrl, L.maxUrlChars, policy)
        const deskType = deskCard ? (cleanLine(deskCard.type, 40) || 'card') : null
        const rawDeskUrl = deskType === 'browser' ? (deskCard.runtimeState?.uri ?? deskCard.sourceRef?.uri ?? null) : null
        const deskUrlInfo = rawDeskUrl != null
          ? classifyCardUrl(rawDeskUrl, L.maxUrlChars, policy)
          : { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }
        const isOpaque = live.opaque === true
          || screen?.opaque === true
          || hasOpaquePolicy(policy)
          || urlInfo.opaque
          || urlInfo.nonHttp
          || deskUrlInfo.opaque
          || deskUrlInfo.nonHttp
        byId.set(cardId, {
          cardId,
          type: cleanLine(live.type, 40) || 'browser',
          title: isOpaque ? '' : (cleanLine(live.title, L.maxTitleChars) || screen?.title || ''),
          url: isOpaque ? null : urlInfo.url,
          ...(isOpaque ? { opaque: true } : {}),
          liveReadable: !isOpaque && live.liveReadable !== false,
          ...(screen ? { focused: screen.focused, selected: screen.selected, ...(screen.board ? { board: screen.board } : {}) } : {}),
        })
        if (byId.size >= L.maxCards) break
      }

      // 2. Open Desk cards (read-only snapshot from deskStore).
      for (const card of deskCards) {
        if (byId.size >= L.maxCards) break
        if (!plainObject(card)) continue
        const cardId = cleanLine(card.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const type = cleanLine(card.type, 40) || 'card'
        const screen = screenById.get(cardId)
        const policy = cardSecurityPolicy(card, screen)
        const rawUrl = type === 'browser' ? (card.runtimeState?.uri ?? card.sourceRef?.uri ?? null) : null
        const urlInfo = type === 'browser'
          ? classifyCardUrl(rawUrl, L.maxUrlChars, policy)
          : { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }
        const isOpaque = screen?.opaque === true || hasOpaquePolicy(policy) || (type === 'browser' && (urlInfo.opaque || urlInfo.nonHttp))
        const title = isOpaque ? '' : (cardTitleFromDeskCard(card, L) || screen?.title || '')
        const hasDeskText = deskCardText(card, state) !== null
        byId.set(cardId, {
          cardId,
          type,
          title,
          url: isOpaque ? null : urlInfo.url,
          ...(isOpaque ? { opaque: true } : {}),
          // Only explicitly observe-bound live cards (handled in step 1 via
          // listLiveCards) are live-readable as Browser Cards; unselected Desk
          // browser cards expose metadata only until explicitly selected.
          liveReadable: !isOpaque && hasDeskText,
          ...(screen ? { focused: screen.focused, selected: screen.selected, ...(screen.board ? { board: screen.board } : {}) } : {}),
        })
      }

      // 3. Standalone Desk memos (when stored in state.memos without a matching card row).
      for (const memo of Array.isArray(state?.memos) ? state.memos : []) {
        if (byId.size >= L.maxCards) break
        if (!plainObject(memo)) continue
        const cardId = cleanLine(memo.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const screen = screenById.get(cardId)
        const policy = cardSecurityPolicy(memo, screen)
        const isOpaque = screen?.opaque === true || hasOpaquePolicy(policy)
        const firstLine = cleanLine(typeof memo.text === 'string' ? memo.text.split(/\r?\n/, 1)[0] : '', L.maxTitleChars)
        byId.set(cardId, {
          cardId,
          type: 'memo',
          title: isOpaque ? '' : (cleanLine(memo.title, L.maxTitleChars) || firstLine || 'Memo'),
          url: null,
          ...(isOpaque ? { opaque: true } : {}),
          liveReadable: !isOpaque,
        })
      }

      // 4. Screen windows not yet present in deskStore.
      for (const [cardId, screen] of screenById.entries()) {
        if (byId.size >= L.maxCards) break
        if (byId.has(cardId)) continue
        const isOpaque = screen.opaque === true || hasOpaquePolicy(screen)
        byId.set(cardId, {
          cardId,
          type: screen.kind || 'card',
          title: isOpaque ? '' : (screen.title || ''),
          url: null,
          ...(isOpaque ? { opaque: true } : {}),
          liveReadable: false,
          focused: screen.focused,
          selected: screen.selected,
          ...(screen.board ? { board: screen.board } : {}),
        })
      }

      const cards = [...byId.values()]
      return {
        status: 'ok',
        readOnly: true,
        count: cards.length,
        cards,
        truncated: deskCards.length > L.maxCards,
      }
    },

    async readCard(cardId, ctx = {}) {
      const id = cleanLine(cardId, L.maxCardIdChars)
      if (!id) {
        return { isError: true, body: { error: { code: 'INVALID_CARD_ID', message: 'cardId is required' } } }
      }

      const state = readDeskState()
      const screen = readScreenWindows().find(item => cleanLine(item.id, L.maxCardIdChars) === id) || null
      const card = Array.isArray(state?.cards)
        ? state.cards.find(item => plainObject(item) && cleanLine(item.id, L.maxCardIdChars) === id)
        : null
      const deskPolicy = cardSecurityPolicy(card, screen)
      const deskType = card ? (cleanLine(card.type, 40) || 'card') : null
      const deskRawUrl = deskType === 'browser' ? (card.runtimeState?.uri ?? card.sourceRef?.uri ?? null) : null
      const deskUrlInfo = deskType === 'browser'
        ? classifyCardUrl(deskRawUrl, L.maxUrlChars, deskPolicy)
        : { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }

      // Pre-call opaque/non-http block: always block sensitive/auth-opaque/policy-excluded
      // cards and non-http(s) browser URLs regardless of whether observeLiveCard is set.
      if (screen?.opaque === true || hasOpaquePolicy(deskPolicy) || (deskType === 'browser' && (deskUrlInfo.opaque || deskUrlInfo.nonHttp))) {
        if (typeof onOpaqueLiveCardBlocked === 'function') {
          try { onOpaqueLiveCardBlocked(id, ctx) } catch {}
        }
        return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
      }

      // 1. Live browser card observation (strictly read-only).
      let liveError = null
      if (typeof observeLiveCard === 'function') {
        let live = null
        try {
          live = await observeLiveCard(id, ctx)
        } catch (err) {
          if (err?.code === 'BROWSER_CARD_OPAQUE') {
            return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
          }
          const errCode = typeof err?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(err.code) ? err.code : 'BROWSER_OBSERVATION_UNAVAILABLE'
          liveError = { code: errCode, message: 'Live Browser observation failed' }
          live = null
        }
        if (plainObject(live)) {
          if (live.opaque === true || (live.status === 'refused' && live.code === 'BROWSER_CARD_OPAQUE')) {
            return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
          }
          if (plainObject(live.error) && typeof live.error.code === 'string') {
            const errCode = /^[A-Z0-9_]{1,64}$/.test(live.error.code) ? live.error.code : 'BROWSER_OBSERVATION_UNAVAILABLE'
            liveError = {
              code: errCode,
              message: cleanLine(live.error.message, 200) || 'Live Browser observation unavailable',
            }
          } else {
            const livePolicy = cardSecurityPolicy(live, screen)
            const rawLiveUrl = live.url ?? live.uri
            const urlInfo = classifyCardUrl(rawLiveUrl, L.maxUrlChars, livePolicy)
            if (hasOpaquePolicy(livePolicy) || urlInfo.opaque || urlInfo.nonHttp) {
              return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
            }
            const rawText = live.visibleText ?? live.text ?? live.lines ?? []
            const { lines, truncated } = condenseVisibleText(rawText, L)
            return {
              isError: false,
              body: {
                status: 'read',
                readOnly: true,
                source: 'live',
                cardId: id,
                type: cleanLine(live.type, 40) || 'browser',
                title: cleanLine(live.title ?? lines[0] ?? '', L.maxTitleChars),
                url: urlInfo.url,
                host: urlInfo.host,
                path: urlInfo.path,
                visibleText: lines,
                truncated: truncated || live.truncated === true,
              },
            }
          }
        }
      }

      // 2. Desk store card lookup (read-only).
      if (card) {
        const type = deskType
        const urlInfo = deskUrlInfo
        if (hasOpaquePolicy(deskPolicy) || (type === 'browser' && (urlInfo.opaque || urlInfo.nonHttp))) {
          return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
        }
        const title = cardTitleFromDeskCard(card, L)
        const rawText = liveError ? null : deskCardText(card, state)
        if (rawText !== null) {
          const { lines, truncated } = condenseVisibleText(rawText, L)
          return {
            isError: false,
            body: {
              status: 'read',
              readOnly: true,
              source: 'desk',
              cardId: id,
              type,
              title,
              url: urlInfo.url,
              host: urlInfo.host,
              path: urlInfo.path,
              visibleText: lines,
              truncated,
            },
          }
        }
        return {
          isError: false,
          body: {
            status: 'metadata_only',
            readOnly: true,
            source: 'desk',
            cardId: id,
            type,
            title,
            url: urlInfo.url,
            host: urlInfo.host,
            path: urlInfo.path,
            visibleText: [],
            truncated: false,
            ...(liveError ? { liveErrorCode: liveError.code } : {}),
          },
        }
      }

      // 3. Standalone Desk memo lookup.
      const memo = Array.isArray(state?.memos)
        ? state.memos.find(item => plainObject(item) && cleanLine(item.id, L.maxCardIdChars) === id)
        : null
      if (memo) {
        if (hasOpaquePolicy(cardSecurityPolicy(memo, screen))) {
          return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
        }
        const parts = [typeof memo.text === 'string' ? memo.text : '']
        for (const reply of Array.isArray(memo.replies) ? memo.replies : []) {
          if (typeof reply?.text === 'string') parts.push(reply.text)
        }
        const { lines, truncated } = condenseVisibleText(parts, L)
        return {
          isError: false,
          body: {
            status: 'read',
            readOnly: true,
            source: 'desk',
            cardId: id,
            type: 'memo',
            title: cleanLine(memo.title, L.maxTitleChars) || lines[0] || 'Memo',
            url: null,
            host: null,
            path: null,
            visibleText: lines,
            truncated,
          },
        }
      }

      // 4. Screen snapshot window metadata fallback.
      const win = screen
      if (win) {
        if (win.opaque === true || hasOpaquePolicy(cardSecurityPolicy(win))) {
          return { isError: false, body: { status: 'refused', code: 'BROWSER_CARD_OPAQUE', cardId: id, readOnly: true } }
        }
        return {
          isError: false,
          body: {
            status: 'metadata_only',
            readOnly: true,
            source: 'screen',
            cardId: id,
            type: cleanLine(win.kind, 40) || 'card',
            title: cleanLine(win.title, L.maxTitleChars),
            url: null,
            host: null,
            path: null,
            visibleText: [],
            truncated: false,
            ...(liveError ? { liveErrorCode: liveError.code } : {}),
          },
        }
      }

      if (liveError) {
        return {
          isError: true,
          body: { error: { code: liveError.code, message: liveError.message } },
        }
      }

      return {
        isError: true,
        body: { error: { code: 'CARD_NOT_FOUND', message: 'Card not found' } },
      }
    },
  }
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left, 'utf8')
  const b = Buffer.from(right, 'utf8')
  if (a.length !== b.length || a.length === 0) return false
  return timingSafeEqual(a, b)
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let done = false
    const fail = err => {
      if (done) return
      done = true
      reject(err)
    }
    req.on('data', chunk => {
      if (done) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')
      total += buf.length
      if (total > maxBytes) {
        fail(Object.assign(new Error('Request body too large'), { statusCode: 413 }))
        req.destroy()
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('aborted', () => {
      fail(Object.assign(new Error('Request aborted before completion'), { code: 'REQUEST_ABORTED' }))
    })
    req.on('close', () => {
      if (!done && !req.complete) {
        fail(Object.assign(new Error('Request connection closed before completion'), { code: 'REQUEST_ABORTED' }))
      }
    })
    req.on('error', fail)
  })
}

/**
 * Local loopback MCP server for Antigravity ACP sessions.
 * Supports both ACP `McpServerHttp` (direct loopback Streamable HTTP POST /mcp)
 * and ACP `McpServerStdio` (via `antigravity-card-mcp-stdio.mjs` forwarding to
 * the same loopback endpoint).
 */
export function createAntigravityCardMcpServer({
  cardReader = createEgdeskReadOnlyCardReader(),
  serverName = ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  serverVersion = ANTIGRAVITY_CARD_MCP_VERSION,
  host = '127.0.0.1',
  port = 0,
  nodePath = process.execPath,
  stdioScriptPath = DEFAULT_STDIO_SCRIPT,
  onEvent = null,
  limits = {},
} = {}) {
  if (host !== '127.0.0.1') {
    throw new TypeError('Antigravity card MCP server must bind to loopback 127.0.0.1 only')
  }
  const L = { ...ANTIGRAVITY_CARD_MCP_LIMITS, ...limits }
  const sessions = new Map() // nonce → { threadId, clientThreadId }
  const stats = {
    requests: 0,
    initialize: 0,
    toolsList: 0,
    toolsCall: 0,
    allowed: 0,
    toolCallsByName: { egdesk_list_cards: 0, egdesk_read_card: 0 },
    rejected: 0,
    unsupportedMethods: 0,
    authFailed: 0,
  }
  const notify = event => {
    if (typeof onEvent !== 'function') return
    try { onEvent(event) } catch {}
  }

  let httpServer = null
  let pendingServer = null
  let listeningPort = null
  let startPromise = null
  let rejectPendingStart = null
  let closePromise = null
  let closed = false

  const rpcOk = (id, result) => ({ jsonrpc: JSONRPC, id, result })
  const rpcErr = (id, code, message) => ({ jsonrpc: JSONRPC, id: id ?? null, error: { code, message } })

  function matchSession(nonceHeader) {
    if (typeof nonceHeader !== 'string' || !nonceHeader) return null
    for (const [nonce, session] of sessions.entries()) {
      if (safeEqual(nonce, nonceHeader)) return { nonce, session }
    }
    return null
  }

  async function handleRpc(message, sessionContext = {}) {
    stats.requests++
    if (!plainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      stats.rejected++
      return rpcErr(jsonRpcId(message?.id), INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request')
    }
    const id = jsonRpcId(message.id)
    const method = message.method

    // JSON-RPC notifications carry no `id` and expect no response payload.
    if (id === undefined) {
      return null
    }

    if (method === 'initialize') {
      stats.initialize++
      const asked = plainObject(message.params) ? message.params.protocolVersion : undefined
      return rpcOk(id, {
        protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[2],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: serverName, version: serverVersion },
      })
    }

    if (method === 'ping') {
      return rpcOk(id, {})
    }

    if (method === 'tools/list') {
      stats.toolsList++
      return rpcOk(id, { tools: structuredClone(ANTIGRAVITY_CARD_MCP_TOOLS) })
    }

    if (method === 'tools/call') {
      const params = plainObject(message.params) ? message.params : null
      const toolName = typeof params?.name === 'string' ? params.name : ''
      if (!ANTIGRAVITY_CARD_MCP_TOOL_NAMES.includes(toolName)) {
        stats.rejected++
        notify({ kind: 'tool_call', outcome: 'rejected', reason: 'unknown_tool' })
        return rpcErr(id, INVALID_PARAMS, `Unknown or non-read-only tool: ${publicText(toolName, 64)}`)
      }
      const args = params?.arguments === undefined ? {} : params.arguments
      if (!plainObject(args)) {
        stats.rejected++
        notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'invalid_args' })
        return rpcErr(id, INVALID_PARAMS, 'Tool arguments must be a JSON object')
      }
      stats.toolsCall++
      stats.toolCallsByName[toolName] = (stats.toolCallsByName[toolName] || 0) + 1

      try {
        if (toolName === 'egdesk_list_cards') {
          if (Object.keys(args).length > 0) {
            stats.rejected++
            notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'invalid_args' })
            return rpcErr(id, INVALID_PARAMS, 'egdesk_list_cards takes no arguments')
          }
          stats.allowed++
          notify({ kind: 'tool_call', outcome: 'allowed', tool: toolName })
          const listed = await cardReader.listCards(sessionContext)
          return rpcOk(id, {
            content: [{ type: 'text', text: JSON.stringify(listed) }],
          })
        }
        if (toolName === 'egdesk_read_card') {
          const keys = Object.keys(args)
          if (keys.some(k => k !== 'cardId') || typeof args.cardId !== 'string' || !args.cardId.trim() || args.cardId.length > L.maxCardIdChars) {
            stats.rejected++
            notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'invalid_args' })
            return rpcErr(id, INVALID_PARAMS, 'egdesk_read_card requires a valid cardId string')
          }
          stats.allowed++
          notify({ kind: 'tool_call', outcome: 'allowed', tool: toolName })
          const read = await cardReader.readCard(args.cardId, sessionContext)
          const body = read && Object.hasOwn(read, 'body') ? read.body : read
          const isError = read?.isError === true
          return rpcOk(id, {
            content: [{ type: 'text', text: JSON.stringify(body) }],
            ...(isError ? { isError: true } : {}),
          })
        }
      } catch {
        return rpcOk(id, {
          content: [{ type: 'text', text: JSON.stringify({ error: { code: 'CARD_READ_FAILED', message: 'Failed to read EG-Desk card' } }) }],
          isError: true,
        })
      }
    }

    // Optional/unsupported JSON-RPC methods (e.g. `resources/list`,
    // `prompts/list`) are tracked separately from rejected tool calls so
    // `runtime.mcp.rejected` reflects real policy/tool rejections only.
    stats.unsupportedMethods++
    notify({ kind: 'rpc', outcome: 'unsupported_method', reason: 'method_not_found' })
    return rpcErr(id, METHOD_NOT_FOUND, `Method not found: ${publicText(method, 64)}`)
  }

  async function ensureStarted() {
    if (closed) throw new Error('Antigravity card MCP server is closed')
    if (listeningPort !== null) return { host, port: listeningPort, url: `http://${host}:${listeningPort}/mcp` }
    if (startPromise) return startPromise
    startPromise = new Promise((resolve, reject) => {
      rejectPendingStart = reject
      const settleStart = (ok, value) => {
        if (rejectPendingStart === reject) rejectPendingStart = null
        if (ok) resolve(value)
        else reject(value)
      }
      const srv = createServer(async (req, res) => {
        const send = (statusCode, payload = null) => {
          if (res.writableEnded) return
          if (payload === null) {
            res.writeHead(statusCode)
            res.end()
            return
          }
          const body = JSON.stringify(payload)
          res.writeHead(statusCode, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          res.end(body)
        }
        try {
          const hostHeader = String(req.headers.host || '').toLowerCase()
          const allowedHosts = new Set([`127.0.0.1:${listeningPort}`, `localhost:${listeningPort}`])
          if (!allowedHosts.has(hostHeader)) {
            stats.authFailed++
            notify({ kind: 'auth', outcome: 'rejected', reason: 'forbidden_host' })
            send(403, { error: 'Forbidden host' })
            return
          }
          const pathname = new URL(req.url || '/', `http://${host}:${listeningPort}`).pathname
          if (pathname !== '/mcp') {
            send(404, { error: 'Not found' })
            return
          }
          const matched = matchSession(req.headers[ANTIGRAVITY_CARD_MCP_HEADER.toLowerCase()])
          if (!matched) {
            stats.authFailed++
            notify({ kind: 'auth', outcome: 'rejected', reason: 'invalid_session' })
            send(403, { error: 'Invalid or expired MCP session' })
            return
          }
          if (req.method === 'DELETE') {
            sessions.delete(matched.nonce)
            send(200, { closed: true })
            return
          }
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST, DELETE')
            send(405, { error: 'Method not allowed' })
            return
          }
          const raw = await readRequestBody(req, L.maxBodyBytes)
          let parsed
          try { parsed = JSON.parse(raw) } catch {
            stats.rejected++
            send(400, rpcErr(null, PARSE_ERROR, 'Invalid JSON'))
            return
          }
          const reply = await handleRpc(parsed, matched.session)
          if (reply === null) {
            send(202, null)
            return
          }
          send(200, reply)
        } catch (error) {
          if (error?.code === 'REQUEST_ABORTED' || res.destroyed || res.writableEnded) {
            return
          }
          if (error?.statusCode === 413) {
            send(413, rpcErr(null, INVALID_REQUEST, 'Payload too large'))
            return
          }
          send(500, rpcErr(null, INTERNAL_ERROR, 'Internal MCP server error'))
        }
      })
      pendingServer = srv
      srv.on('error', err => {
        if (pendingServer === srv) pendingServer = null
        startPromise = null
        settleStart(false, err)
      })
      srv.listen(port, host, () => {
        if (pendingServer === srv) pendingServer = null
        if (closed) {
          startPromise = null
          try { srv.close(() => {}) } catch {}
          try { srv.closeIdleConnections?.() } catch {}
          try { srv.closeAllConnections?.() } catch {}
          settleStart(false, new Error('Antigravity card MCP server is closed'))
          return
        }
        const addr = srv.address()
        httpServer = srv
        listeningPort = typeof addr === 'object' && addr ? addr.port : port
        srv.unref?.()
        settleStart(true, { host, port: listeningPort, url: `http://${host}:${listeningPort}/mcp` })
      })
    })
    return startPromise
  }

  function registerSession({ threadId = null, clientThreadId = null } = {}) {
    if (closed) throw new Error('Antigravity card MCP server is closed')
    const nonce = randomBytes(24).toString('hex')
    sessions.set(nonce, { threadId, clientThreadId })
    return nonce
  }

  function bindSessionThread(nonce, threadId) {
    const entry = sessions.get(nonce)
    if (entry && typeof threadId === 'string' && threadId) entry.threadId = threadId
  }

  function unregisterSession(nonce) {
    if (nonce) sessions.delete(nonce)
  }

  /**
   * Builds one ACP `McpServer` entry for `session/new.mcpServers` or
   * `session/load.mcpServers`:
   *   - `preferHttp: true`  → ACP `McpServerHttp` (`{ type: 'http', name, url, headers }`)
   *   - `preferHttp: false` → ACP `McpServerStdio` (`{ name, command, args, env }`)
   */
  function acpServerSpec(nonce, { preferHttp = false } = {}) {
    if (!sessions.has(nonce)) throw new Error('Unknown MCP session nonce')
    const url = listeningPort !== null ? `http://${host}:${listeningPort}/mcp` : null
    if (!url) throw new Error('Antigravity card MCP server has not been started')
    if (preferHttp) {
      return {
        type: 'http',
        name: serverName,
        url,
        headers: [{ name: ANTIGRAVITY_CARD_MCP_HEADER, value: nonce }],
      }
    }
    return {
      name: serverName,
      command: nodePath,
      args: [stdioScriptPath],
      env: [
        { name: 'EGDESK_CARD_MCP_URL', value: url },
        { name: 'EGDESK_CARD_MCP_NONCE', value: nonce },
      ],
    }
  }

  async function close() {
    if (closePromise) return closePromise
    closed = true
    sessions.clear()
    const rejectStart = rejectPendingStart
    rejectPendingStart = null
    const srv = httpServer || pendingServer
    httpServer = null
    pendingServer = null
    listeningPort = null
    startPromise = null
    if (rejectStart) {
      rejectStart(new Error('Antigravity card MCP server is closed'))
    }
    if (!srv) return
    closePromise = new Promise(resolve => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const fallback = setTimeout(finish, 2000)
      fallback.unref?.()
      try {
        srv.close(() => {
          clearTimeout(fallback)
          finish()
        })
        srv.closeIdleConnections?.()
        srv.closeAllConnections?.()
      } catch {
        clearTimeout(fallback)
        finish()
      }
    })
    return closePromise
  }

  return {
    serverName,
    ensureStarted,
    registerSession,
    bindSessionThread,
    unregisterSession,
    acpServerSpec,
    handleRpc,
    url: () => (listeningPort !== null ? `http://${host}:${listeningPort}/mcp` : null),
    activeSessions: () => sessions.size,
    stats: () => structuredClone(stats),
    close,
  }
}
