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
import { extractErrorText } from './egdesk-error-text.mjs'
import { isAuthOpaqueUrl } from './egdesk-auth-opaque.mjs'
import { maskSecrets } from './egdesk-secret-mask.mjs'
import {
  isSensitivePreviewUrl,
  previewThumbnailPolicy,
} from '../overlay/resources/EGDeskScreenshotMask.sys.mjs'
import { TURN_READ_SPEC, TURN_READ_TOOL } from './egdesk-ontology-turn-read.mjs'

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

const TURN_ONTOLOGY_MCP_TOOL = Object.freeze({
  name: TURN_READ_TOOL,
  description: TURN_READ_SPEC.description,
  inputSchema: TURN_READ_SPEC.inputSchema,
  annotations: READ_ONLY_ANNOTATIONS,
})

const DEFAULT_STDIO_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'antigravity-card-mcp-stdio.mjs')
const JSONRPC = '2.0'
const PARSE_ERROR = -32700
const INVALID_REQUEST = -32600
const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602
const INTERNAL_ERROR = -32603
const MAX_JSON_DEPTH = 32
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const UTF8_STRICT = new TextDecoder('utf-8', { fatal: true })

const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const jsonRpcId = value => (typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value) ? value : undefined
const cleanLine = (value, max) => {
  if (typeof value !== 'string') return ''
  return publicText(value.toWellFormed().replace(/\s+/g, ' ').trim(), max)
}

function sanitizeRpcPayload(value, depth = 0) {
  if (depth > MAX_JSON_DEPTH) return { ok: false, value: null }
  if (typeof value === 'string') return { ok: true, value: value.isWellFormed() ? value : value.toWellFormed() }
  if (value === null || typeof value !== 'object') return { ok: true, value }
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) {
      const child = sanitizeRpcPayload(value[i], depth + 1)
      if (!child.ok) return child
      out[i] = child.value
    }
    return { ok: true, value: out }
  }
  const out = {}
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue
    const child = sanitizeRpcPayload(value[key], depth + 1)
    if (!child.ok) return child
    out[key] = child.value
  }
  return { ok: true, value: out }
}

const EXTRA_OPAQUE_AUTH_HOSTS = Object.freeze(['accounts.google.com'])
const SENSITIVE_QUERY_PARAM_TOKEN_RE = /(?:^|[_.-])(?:codes?|tokens?|auth|oauth|oauth2|saml|oidc|sessions?|sess|sid|states?|nonces?|otps?|totps?|pass|passwds?|passwords?|pwd|secrets?|apikeys?|keys?|jwts?|bearer|sig|signatures?|creds?|credentials?|cookies?|cards?|cvv|cvc|pins?|ssn|tickets?|grants?|assertions?|passkeys?)(?:$|[_.-])/
const EXTRA_SENSITIVE_PARAM_NAMES = new Set([
  'codes', 'tokens', 'access_tokens', 'id_tokens', 'refresh_tokens',
  'sessions', 'session_ids', 'jwts', 'client_secrets', 'states',
  'otps', 'totps', 'passwords', 'passwds', 'secrets', 'apikeys',
  'api_keys', 'keys', 'cards', 'cookie', 'cookies', 'credential',
  'credentials', 'passkey', 'passkeys', 'bearer', 'private_key', 'private_keys',
])
const EXTRA_SENSITIVE_PATH_RE = /\/(?:logins|token|api[-_]?key|api[-_]?keys|apikey|apikeys|credential|passwords|sessions|wallets|statements|transfers|secret|secrets|cookie|cookies|key|keys|ssh[-_]?keys|access[-_]?keys|vault|vaults|passkey|passkeys|grant|grants|cert|certs|certificate|certificates|taxes)(?:\/|$|\.[a-z0-9]{1,8}(?:\/|$))/i

function safeDecodeUrlSegment(raw) {
  let current = typeof raw === 'string' ? raw : ''
  for (let pass = 0; pass < 2; pass++) {
    let next
    try {
      next = decodeURIComponent(current)
    } catch {
      next = current.replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    }
    if (next === current) break
    current = next
  }
  return current
}

function isPrivateOrLoopbackIpv4(a, b, c) {
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // RFC 1918 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // RFC 6598 100.64.0.0/10
  if (a === 127) return true // Loopback 127.0.0.0/8
  if (a === 169 && b === 254) return true // Link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 168) return true // RFC 1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15
  if (a >= 224) return true // Multicast & reserved 224.0.0.0/4+
  return false
}

function parseIpv6Groups(raw) {
  const withoutZone = raw.split('%')[0]
  if (!withoutZone) return null
  const halves = withoutZone.split('::')
  if (halves.length > 2) return null
  const expandSide = side => {
    if (!side) return []
    const parts = side.split(':')
    const out = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (part.includes('.')) {
        if (i !== parts.length - 1) return null
        const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(part)
        if (!m) return null
        const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])]
        if (octets.some(n => n > 255)) return null
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(part)) return null
        out.push(parseInt(part, 16))
      }
    }
    return out
  }
  const left = expandSide(halves[0])
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = expandSide(halves[1])
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 1) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

function isPrivateOrLoopbackHost(hostname) {
  if (typeof hostname !== 'string') return true
  const lower = hostname.trim().toLowerCase()
  if (!lower || lower.includes('..')) return true
  const host = lower.replace(/\.+$/, '')
  if (!host) return true
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (!bare) return true

  // IPv6 literal
  if (bare.includes(':')) {
    const groups = parseIpv6Groups(bare)
    if (!groups) return true // fail-closed on malformed IPv6
    const allZeroPrefix6 = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0
    const allZeroPrefix7 = allZeroPrefix6 && groups[6] === 0
    if (allZeroPrefix7 && (groups[7] === 0 || groups[7] === 1)) return true // :: and ::1
    if ((groups[0] & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
    if ((groups[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
    if ((groups[0] & 0xffc0) === 0xfec0) return true // fec0::/10 site-local
    if ((groups[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true // 100::/64
    // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::a.b.c.d)
    const isV4Mapped = groups[0] === 0 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0xffff
    const isNat64 = groups[0] === 0x0064 && groups[1] === 0xff9b && groups[2] === 0 && groups[3] === 0 && groups[4] === 0 && groups[5] === 0
    if (isV4Mapped || allZeroPrefix6 || isNat64) {
      const a = (groups[6] >> 8) & 0xff
      const b = groups[6] & 0xff
      const c = (groups[7] >> 8) & 0xff
      if (isPrivateOrLoopbackIpv4(a, b, c)) return true
    }
    return false
  }

  // IPv4 dotted-quad (URL parser already canonicalizes hex/octal/short IPv4)
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare)
  if (v4) {
    const octets = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])]
    if (octets.some(n => n > 255)) return true
    return isPrivateOrLoopbackIpv4(octets[0], octets[1], octets[2])
  }

  // Localhost, local/internal domains, and single-label internal hostnames
  if (
    bare === 'localhost'
    || bare.endsWith('.localhost')
    || bare === 'localdomain'
    || bare.endsWith('.localdomain')
    || bare.endsWith('.local')
    || bare.endsWith('.internal')
    || !bare.includes('.')
  ) {
    return true
  }
  return false
}

function hasExtraSensitiveParams(rawQuery) {
  if (!rawQuery) return false
  try {
    const params = new URLSearchParams(rawQuery)
    for (const key of params.keys()) {
      const normalized = safeDecodeUrlSegment(key).trim().toLowerCase()
      if (EXTRA_SENSITIVE_PARAM_NAMES.has(normalized)) return true
    }
  } catch {}
  return false
}

function isSensitiveQueryParam(name) {
  if (typeof name !== 'string' || !name) return false
  const normalized = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  return SENSITIVE_QUERY_PARAM_TOKEN_RE.test(normalized)
}

function isPrivateBrowsingIdFlag(value) {
  if (value === undefined) return false
  if (value === 0) return false
  if (typeof value === 'string' && value.trim() === '0') return false
  return true
}

function isPrivateBoolFlag(value) {
  if (value === undefined) return false
  if (value === false || value === 0) return false
  if (typeof value === 'string') {
    const norm = value.trim().toLowerCase()
    if (norm === '' || norm === 'false' || norm === '0' || norm === 'no') return false
  }
  return true
}

function hasPrivateFields(target) {
  if (!plainObject(target)) return false
  if (target.usePrivateBrowsing === true) return true
  if (isPrivateBoolFlag(target.privateBrowsing)) return true
  if (isPrivateBrowsingIdFlag(target.privateBrowsingId)) return true
  return false
}

export function isPrivateFlag(obj) {
  if (!plainObject(obj)) return false
  if (hasPrivateFields(obj)) return true
  const oa = plainObject(obj.originAttributes) ? obj.originAttributes : null
  if (oa && hasPrivateFields(oa)) return true
  const bi = plainObject(obj.browserIdentity) ? obj.browserIdentity : null
  if (bi) {
    if (hasPrivateFields(bi)) return true
    const bioa = plainObject(bi.originAttributes) ? bi.originAttributes : null
    if (bioa && hasPrivateFields(bioa)) return true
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
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    if (isPrivateOrLoopbackHost(parsed.hostname)) return true
    if (EXTRA_OPAQUE_AUTH_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return true
    const rawPath = parsed.pathname || '/'
    if (EXTRA_SENSITIVE_PATH_RE.test(rawPath) || EXTRA_SENSITIVE_PATH_RE.test(safeDecodeUrlSegment(rawPath))) return true
    if (hasExtraSensitiveParams(parsed.search ? parsed.search.slice(1) : '')) return true
    if (parsed.hash && parsed.hash.length > 1) {
      const rawHash = parsed.hash.slice(1)
      const qIdx = rawHash.indexOf('?')
      const hashRoute = (qIdx >= 0 ? rawHash.slice(0, qIdx) : rawHash).replace(/^!+/, '')
      if (hashRoute) {
        const normalizedRoute = hashRoute.startsWith('/') ? hashRoute : `/${hashRoute}`
        if (EXTRA_SENSITIVE_PATH_RE.test(normalizedRoute) || EXTRA_SENSITIVE_PATH_RE.test(safeDecodeUrlSegment(normalizedRoute))) return true
      }
      const hashQuery = qIdx >= 0 ? rawHash.slice(qIdx + 1) : rawHash
      if (hasExtraSensitiveParams(hashQuery)) return true
    }
    return false
  } catch {
    return false
  }
}

function emptyUrlInfo() {
  return { url: null, host: null, path: null, opaque: false, nonHttp: false, present: false }
}

function classifyCardUrl(raw, maxChars = ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars, policy = null) {
  if (hasOpaquePolicy(policy)) {
    return { url: null, host: null, path: null, opaque: true, nonHttp: false, present: true }
  }
  if (typeof raw !== 'string') return emptyUrlInfo()
  const trimmed = raw.trim()
  if (!trimmed) return emptyUrlInfo()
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
  const resolvedMaxChars = plainObject(maxChars) ? ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars : maxChars
  const resolvedPolicy = plainObject(maxChars) ? maxChars : policy
  const info = classifyCardUrl(raw, resolvedMaxChars, resolvedPolicy)
  if (!info.present) return false
  return info.opaque || info.nonHttp || info.url === null
}

/**
 * Sanitizes a browser card URL: allows http(s) only, strips userinfo,
 * fragments, and sensitive query parameters, clamps length, and flags
 * auth-opaque / sensitive / policy-excluded URLs as opaque.
 */
export function sanitizeCardUrl(raw, maxChars = ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars, policy = null) {
  const resolvedMaxChars = plainObject(maxChars) ? ANTIGRAVITY_CARD_MCP_LIMITS.maxUrlChars : maxChars
  const resolvedPolicy = plainObject(maxChars) ? maxChars : policy
  const info = classifyCardUrl(raw, resolvedMaxChars, resolvedPolicy)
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

function collectMemoTextParts(memo) {
  const parts = [typeof memo.text === 'string' ? memo.text : '']
  for (const reply of Array.isArray(memo.replies) ? memo.replies : []) {
    if (typeof reply?.text === 'string') parts.push(reply.text)
  }
  return parts.filter(Boolean)
}

// 그림·표 카드에서 사람이 화면으로 읽는 글이 든 칸(EGDeskVisualWidgets 가 글자로 그리는 것). 색·식별자·좌표는 여기 없다.
const WIDGET_TEXT_KEYS = Object.freeze([
  'step', 'eyebrow', 'time', 'heading', 'key', 'label', 'title', 'value', 'valueText', 'unit', 'delta', 'text', 'sublabel', 'subtitle',
  'summary', 'detail', 'caption', 'verdict', 'consequence', 'badge', 'xLabel', 'yLabel', 'footer',
])

/** 한 칸의 글은 한 줄로 잇고, 안에 든 칸은 다음 줄로 읽는다. */
function widgetTextLines(node) {
  if (typeof node === 'string') return [node]
  if (Array.isArray(node)) return node.flatMap(widgetTextLines)
  if (!plainObject(node)) return []
  const own = WIDGET_TEXT_KEYS.map(key => node[key]).filter(value => typeof value === 'string' && value.trim())
  const inner = Object.entries(node).filter(([key, value]) => key !== 'attrs' && value && typeof value === 'object').flatMap(([, value]) => widgetTextLines(value))
  return [own.join(' · '), ...inner].filter(Boolean)
}

/** 허락 카드는 사람이 무엇이라고 답했는지부터 읽고, 무엇을 물었는지를 잇는다. */
function approvalLines({ status, decidedAt, reason, headline, targetLabel, rejectMode, cancelLabel }) {
  const said = status === 'approved' ? '승인' : status === 'cancelled' ? (rejectMode === true || String(cancelLabel || '').includes('반려') ? '반려' : '취소') : ''
  const at = said && Number.isFinite(decidedAt) && decidedAt > 0 ? new Date(decidedAt) : null, two = n => String(n).padStart(2, '0')
  const answer = at ? `사용자의 답: ${said} (${at.getMonth() + 1}월 ${at.getDate()}일 ${two(at.getHours())}:${two(at.getMinutes())})` : `카드에 적힌 상태: ${said}` // 누른 때가 없으면 사람이 눌렀다고 하지 않는다
  return [said ? answer : '승인 대기: 사용자가 아직 답하지 않음', said && reason ? `까닭: ${reason}` : '', headline || '', targetLabel ? `대상: ${targetLabel}` : ''].filter(Boolean)
}

function deskCardText(card, state) {
  const rt = plainObject(card?.runtimeState) ? card.runtimeState : {}
  if (Array.isArray(rt.visibleText)) return rt.visibleText
  if (typeof rt.visibleText === 'string') return rt.visibleText
  if (card?.type === 'widget') return [...(rt.widgetType === 'approval' ? approvalLines(rt) : []), ...widgetTextLines({ ...rt, title: '' })]
  if (Array.isArray(rt.text)) return rt.text
  if (typeof rt.text === 'string') return rt.text
  if (typeof rt.markdown === 'string') return rt.markdown
  if (typeof card?.text === 'string') return card.text
  if (card?.type === 'memo' && Array.isArray(state?.memos)) {
    const memo = state.memos.find(m => plainObject(m) && m.id === card.id)
    if (memo) return collectMemoTextParts(memo)
  }
  return null
}

function collectBoardNames(value, out) {
  if (typeof value === 'string') {
    const clean = cleanLine(value, 160)
    if (clean) out.add(clean)
    return
  }
  if (Array.isArray(value) || value instanceof Set) {
    for (const item of value) {
      if (typeof item === 'string') {
        const clean = cleanLine(item, 160)
        if (clean) out.add(clean)
      }
    }
  }
}

function collectCardIds(value, out) {
  if (Array.isArray(value) || value instanceof Set) {
    for (const item of value) {
      if (typeof item === 'string') {
        const clean = cleanLine(item, ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars)
        if (clean) out.add(clean)
      }
    }
  }
}

function projectionsOf(state) {
  if (plainObject(state?.boardProjections?.projections)) return state.boardProjections.projections
  if (plainObject(state?.boards?.projections)) return state.boards.projections
  return null
}

function collectProjectionBoardIds(proj, projKey, out) {
  if (!plainObject(proj)) return
  collectBoardNames(proj.boardId, out)
  collectBoardNames(proj.id || projKey, out)
  if (typeof projKey === 'string' && projKey && projKey !== proj.id) {
    collectBoardNames(projKey, out)
  }
}

function projectionMatchesCardId(proj, cardId) {
  if (!plainObject(proj) || !cardId) return false
  if (Array.isArray(proj.members)) {
    for (const member of proj.members) {
      if (!plainObject(member)) continue
      if (
        member.viewId === cardId
        || member.sourceId === cardId
        || member.id === cardId
        || member.record?.id === cardId
      ) {
        return true
      }
    }
  }
  if (plainObject(proj.idMap)) {
    for (const [srcId, viewId] of Object.entries(proj.idMap)) {
      if (viewId === cardId || srcId === cardId) return true
    }
  }
  if (Array.isArray(proj.memberIds) && proj.memberIds.includes(cardId)) return true
  if (Array.isArray(proj.cardIds) && proj.cardIds.includes(cardId)) return true
  return false
}

export function expandBoardIdentifiers(state, boards) {
  const expanded = new Set()
  if (boards) collectBoardNames(boards, expanded)
  const projections = projectionsOf(state)
  if (!projections || expanded.size === 0) return expanded
  for (const [projKey, proj] of Object.entries(projections)) {
    if (!plainObject(proj)) continue
    const projIds = new Set()
    collectProjectionBoardIds(proj, projKey, projIds)
    let matched = false
    for (const id of projIds) {
      if (expanded.has(id)) { matched = true; break }
    }
    if (matched) {
      for (const id of projIds) expanded.add(id)
    }
  }
  return expanded
}

export function resolveCardBoardIdentifiers(state, cardId, item = null, screen = null) {
  const boards = new Set()
  const projections = projectionsOf(state)
  const addProjection = projId => {
    if (typeof projId !== 'string' || !projId || !projections) return
    const proj = projections[projId]
    if (!plainObject(proj)) return
    collectProjectionBoardIds(proj, projId, boards)
  }
  if (plainObject(item)) {
    collectBoardNames(item.boardId, boards)
    collectBoardNames(item.board, boards)
    collectBoardNames(item.sourceRef?.boardId, boards)
    collectBoardNames(item.runtimeState?.boardId, boards)
    collectBoardNames(item.runtimeState?.board, boards)
    addProjection(item.projectionId)
    addProjection(item.dataset?.projectionId)
    addProjection(item.runtimeState?.projectionId)
    addProjection(item.sourceRef?.projectionId)
  }
  if (plainObject(screen)) {
    collectBoardNames(screen.boardId, boards)
    collectBoardNames(screen.board, boards)
    addProjection(screen.projectionId)
  }
  const resolvedId = cleanLine(
    cardId ?? item?.cardId ?? item?.id ?? item?.sourceRef?.viewId,
    ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars,
  )
  if (resolvedId && projections) {
    for (const [projKey, proj] of Object.entries(projections)) {
      if (projectionMatchesCardId(proj, resolvedId)) {
        collectProjectionBoardIds(proj, projKey, boards)
      }
    }
  }
  return expandBoardIdentifiers(state, boards)
}

function itemBoardIdentifiers(item, state, screen = null, cardId = null) {
  return resolveCardBoardIdentifiers(state, cardId, item, screen)
}

export function activeDeskBoardIdentifiers(state) {
  const boards = new Set()
  if (!plainObject(state)) return boards
  collectBoardNames(state.activeBoardId, boards)
  const bp = plainObject(state.boardProjections) ? state.boardProjections : (plainObject(state.boards) ? state.boards : null)
  if (bp) {
    collectBoardNames(bp.activeBoardId, boards)
    const activeProjId = bp.activeProjectionId
    const projections = plainObject(bp.projections) ? bp.projections : null
    if (typeof activeProjId === 'string' && activeProjId && projections && plainObject(projections[activeProjId])) {
      collectProjectionBoardIds(projections[activeProjId], activeProjId, boards)
    }
  }
  return expandBoardIdentifiers(state, boards)
}

function collectRequestedScopeBoards(scopeObj, out) {
  if (typeof scopeObj === 'string' && scopeObj.trim()) {
    if (scopeObj.trim() !== 'active') collectBoardNames(scopeObj, out)
    return
  }
  if (!plainObject(scopeObj)) return
  collectBoardNames(scopeObj.boardId, out)
  collectBoardNames(scopeObj.boardIds, out)
  collectBoardNames(scopeObj.allowedBoardIds, out)
  collectBoardNames(scopeObj.board, out)
  collectBoardNames(scopeObj.boards, out)
}

export function resolveAuthoritativeConversationBoardId({
  state = null,
  chatStore = null,
  clientThreadId = null,
  threadId = null,
} = {}) {
  const cid = cleanLine(clientThreadId, 160)
  const tid = cleanLine(threadId, 160)
  if (cid && typeof chatStore?.getRoomBoard === 'function') {
    try {
      const bound = cleanLine(chatStore.getRoomBoard(cid), 160)
      if (bound) return bound
    } catch {}
  }
  if (!plainObject(state)) return null

  // 1. Check serialized chat thread metadata in deskStore for explicit boardId
  const threads = Array.isArray(state.chat?.threads) ? state.chat.threads : []
  for (const thread of threads) {
    if (!plainObject(thread)) continue
    const matches = (cid && (thread.clientBindingId === cid || thread.clientThreadId === cid || thread.id === cid))
      || (tid && thread.conversationId === tid)
    if (!matches) continue
    const threadBoard = cleanLine(thread.boardId, 160)
    if (threadBoard) return threadBoard
  }

  // 2. Check boardProjections.projections[*].members for exact chat-card thread binding
  const projections = projectionsOf(state)
  if (!projections || !cid) return null
  for (const [projKey, proj] of Object.entries(projections)) {
    if (!plainObject(proj)) continue
    const projBoardId = cleanLine(proj.boardId, 160) || cleanLine(proj.id || projKey, 160)
    if (!projBoardId) continue
    if (Array.isArray(proj.members)) {
      for (const member of proj.members) {
        if (!plainObject(member)) continue
        const boundCid = cleanLine(member.record?.runtimeState?.threadBinding?.clientThreadId, 160)
        if (boundCid && boundCid === cid) return projBoardId
      }
    }
  }
  return null
}

export function resolveConversationBoardId({
  state = null,
  chatStore = null,
  clientThreadId = null,
  threadId = null,
  boardId = null,
} = {}) {
  const authoritative = resolveAuthoritativeConversationBoardId({
    state,
    chatStore,
    clientThreadId,
    threadId,
  })
  if (authoritative) return authoritative

  const explicit = cleanLine(boardId, 160)
  if (explicit) return explicit

  if (!plainObject(state)) return null

  // Fallback: infer from boardProjections chat card membership when neither
  // authoritative room binding nor explicit boardId is available.
  const projections = projectionsOf(state)
  if (!projections) return null
  const chatCardIds = new Set()
  for (const card of Array.isArray(state.cards) ? state.cards : []) {
    if (!plainObject(card) || card.type !== 'chat') continue
    const id = cleanLine(card.id, ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars)
    if (id) chatCardIds.add(id)
  }

  const chatHits = []
  for (const [projKey, proj] of Object.entries(projections)) {
    if (!plainObject(proj)) continue
    const projBoardId = cleanLine(proj.boardId, 160) || cleanLine(proj.id || projKey, 160)
    if (!projBoardId) continue
    const projId = cleanLine(proj.id || projKey, 160)
    if (Array.isArray(proj.members)) {
      for (const member of proj.members) {
        if (!plainObject(member)) continue
        const memberViewId = cleanLine(member.viewId, ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars)
        const isChatMember = member.record?.type === 'chat' || (memberViewId && chatCardIds.has(memberViewId))
        if (isChatMember) {
          chatHits.push({ boardId: projBoardId, projId, viewId: memberViewId || null })
        }
      }
    }
    if (plainObject(proj.idMap)) {
      for (const viewId of Object.values(proj.idMap)) {
        const cleanViewId = cleanLine(viewId, ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars)
        if (cleanViewId && chatCardIds.has(cleanViewId)) {
          chatHits.push({ boardId: projBoardId, projId, viewId: cleanViewId })
        }
      }
    }
  }

  if (chatHits.length === 0) return null
  const activeCardId = cleanLine(state.desk?.activeCardId, ANTIGRAVITY_CARD_MCP_LIMITS.maxCardIdChars)
  if (activeCardId) {
    const activeHit = chatHits.find(hit => hit.viewId === activeCardId)
    if (activeHit) return activeHit.boardId
  }
  const activeProjId = cleanLine(state.boardProjections?.activeProjectionId ?? state.boards?.activeProjectionId, 160)
  if (activeProjId) {
    const activeProjHit = chatHits.find(hit => hit.projId === activeProjId)
    if (activeProjHit) return activeProjHit.boardId
  }
  const uniqueBoards = new Set(chatHits.map(hit => hit.boardId))
  if (uniqueBoards.size === 1) return [...uniqueBoards][0]
  return null
}

function hasBoardOverlap(itemBoards, allowedBoards) {
  for (const b of itemBoards) if (allowedBoards.has(b)) return true
  return false
}

function conflictScope() {
  return { mode: 'strict', allowedBoards: new Set(), explicitCardIds: new Set(), liveCardIds: new Set(), includeUnscoped: false, conflict: true }
}

function resolveCardScope(ctx, state, liveCardIds, resolveScopeFn = null) {
  if (ctx?.scopeConflict === true) return conflictScope()
  let resolved = null
  if (typeof resolveScopeFn === 'function') {
    try {
      const extra = resolveScopeFn(ctx)
      if (plainObject(extra)) resolved = extra
    } catch {
      return conflictScope()
    }
  }
  if (resolved?.scopeConflict === true) return conflictScope()
  // When resolveScopeFn returns an authoritative scope (backed by chatStore/deskStore),
  // it completely replaces untrusted boardId/boardIds/roomScope/allowedCardIds on ctx.
  const merged = resolved?.authoritative === true
    ? {
        ...(plainObject(ctx) ? { threadId: ctx.threadId, clientThreadId: ctx.clientThreadId } : {}),
        ...resolved,
      }
    : (resolved ? { ...(plainObject(ctx) ? ctx : {}), ...resolved } : (plainObject(ctx) ? ctx : {}))
  const allowedBoards = new Set()
  const explicitCardIds = new Set()
  let explicitScopeProvided = false
  let includeUnscoped = false

  const primaryBoards = new Set()
  if (merged.boardId !== undefined && merged.boardId !== null && merged.boardId !== '') {
    explicitScopeProvided = true
    collectBoardNames(merged.boardId, primaryBoards)
  }
  if (merged.boardIds !== undefined && merged.boardIds !== null) {
    explicitScopeProvided = true
    collectBoardNames(merged.boardIds, primaryBoards)
  }
  if (merged.allowedCardIds !== undefined && merged.allowedCardIds !== null) {
    explicitScopeProvided = true
    collectCardIds(merged.allowedCardIds, explicitCardIds)
  }
  if (merged.selectedCardIds !== undefined && merged.selectedCardIds !== null) {
    explicitScopeProvided = true
    collectCardIds(merged.selectedCardIds, explicitCardIds)
  }
  if (merged.cardIds !== undefined && merged.cardIds !== null) {
    explicitScopeProvided = true
    collectCardIds(merged.cardIds, explicitCardIds)
  }

  const roomScopeBoards = new Set()
  const rs = merged.roomScope
  if (typeof rs === 'string' && rs.trim()) {
    explicitScopeProvided = true
    if (rs.trim() === 'active') {
      for (const b of activeDeskBoardIdentifiers(state)) roomScopeBoards.add(b)
    } else {
      collectBoardNames(rs, roomScopeBoards)
    }
  } else if (plainObject(rs)) {
    explicitScopeProvided = true
    collectRequestedScopeBoards(rs, roomScopeBoards)
    collectCardIds(rs.allowedCardIds, explicitCardIds)
    collectCardIds(rs.selectedCardIds, explicitCardIds)
    collectCardIds(rs.cardIds, explicitCardIds)
    if (rs.activeBoardOnly === true) {
      for (const b of activeDeskBoardIdentifiers(state)) roomScopeBoards.add(b)
    }
    if (rs.includeUnscoped === true) includeUnscoped = true
  }

  if (primaryBoards.size > 0 && roomScopeBoards.size > 0) {
    const expandedPrimary = expandBoardIdentifiers(state, primaryBoards)
    for (const b of roomScopeBoards) {
      if (!expandedPrimary.has(b)) return conflictScope()
    }
    for (const b of expandedPrimary) allowedBoards.add(b)
  } else {
    for (const b of primaryBoards) allowedBoards.add(b)
    for (const b of roomScopeBoards) allowedBoards.add(b)
  }

  const expandedAllowed = expandBoardIdentifiers(state, allowedBoards)
  if (explicitScopeProvided) {
    return { mode: 'strict', allowedBoards: expandedAllowed, explicitCardIds, liveCardIds, includeUnscoped }
  }

  const inferredBoards = activeDeskBoardIdentifiers(state)
  if (inferredBoards.size > 0) {
    return { mode: 'inferred', allowedBoards: inferredBoards, explicitCardIds, liveCardIds, includeUnscoped: true }
  }
  return { mode: 'unscoped', allowedBoards: expandedAllowed, explicitCardIds, liveCardIds, includeUnscoped: true }
}

function isItemInScope(cardId, itemBoards, scope, { deskBoards = itemBoards } = {}) {
  if (scope?.conflict === true) return false
  // Hard cross-board boundary: a card owned by another board is NEVER allowed
  // in a conversation scoped to a different board (attached or unattached).
  if (scope.allowedBoards.size > 0 && itemBoards.size > 0) {
    return hasBoardOverlap(itemBoards, scope.allowedBoards)
  }
  if (scope.mode === 'strict') {
    if (itemBoards.size > 0) {
      return scope.allowedBoards.size === 0 && scope.explicitCardIds.has(cardId)
    }
    return scope.explicitCardIds.has(cardId) || scope.liveCardIds.has(cardId) || scope.includeUnscoped === true
  }
  if (scope.mode === 'inferred') {
    return true
  }
  // Unscoped session (no board scope on session at all):
  // - Desk/projection board-owned cards are blocked unless explicitly granted.
  // - Live cards with only a screen display label (no deskStore board ownership)
  //   stay accessible for backward compatibility.
  if (deskBoards.size > 0) {
    return scope.explicitCardIds.has(cardId)
  }
  if (itemBoards.size > 0) {
    return scope.explicitCardIds.has(cardId) || scope.liveCardIds.has(cardId)
  }
  return true
}

function resolveScopedItemBoards(item, state, screen, cardId, { preferDeskBoards = true } = {}) {
  const deskBoards = itemBoardIdentifiers(item, state, null, cardId)
  const allBoards = preferDeskBoards && deskBoards.size > 0
    ? deskBoards
    : itemBoardIdentifiers(null, state, screen, cardId)
  return { deskBoards, allBoards }
}

function isScopedItemAllowed(item, state, screen, cardId, scope, options) {
  const { deskBoards, allBoards } = resolveScopedItemBoards(item, state, screen, cardId, options)
  return isItemInScope(cardId, allBoards, scope, { deskBoards })
}

function refusedCard(cardId, code) {
  return { isError: false, body: { status: 'refused', code, cardId, readOnly: true } }
}

function cardReadOk({ status = 'read', source, cardId, type, title, urlInfo = null, visibleText = [], truncated = false, liveError = null }) {
  return {
    isError: false,
    body: {
      status, readOnly: true, source, cardId, type, title,
      url: urlInfo ? urlInfo.url : null,
      host: urlInfo ? urlInfo.host : null,
      path: urlInfo ? urlInfo.path : null,
      visibleText, truncated,
      ...(liveError ? { liveErrorCode: liveError.code } : {}),
    },
  }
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
  resolveScope = null,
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
          boardId: cleanLine(win.boardId, 160) || null,
          projectionId: cleanLine(win.projectionId, 160) || null,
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

      const liveItems = await safeLiveCards(ctx)
      const liveCardIds = new Set()
      for (const live of liveItems) {
        const cardId = cleanLine(live.cardId ?? live.id, L.maxCardIdChars)
        if (!cardId) continue
        liveCardIds.add(cardId)
      }
      const scope = resolveCardScope(ctx, state, liveCardIds, resolveScope)
      let truncated = false

      const hasBlockedCardUrl = (candidates, policy) => {
        for (const candidate of candidates) {
          if (candidate == null) continue
          const info = classifyCardUrl(candidate, L.maxUrlChars, policy)
          if (info.opaque || info.nonHttp) return true
        }
        return false
      }
      const deskCardCandidates = (c) => [c?.runtimeState?.uri, c?.sourceRef?.uri]
      const liveCardCandidates = (c) => [c?.url, c?.lastObservedUrl, c?.uri, c?.runtimeState?.uri, c?.sourceRef?.uri]

      // 1. Live observable Browser Cards (if bound/provided), cross-checked
      //    against board scope, deskStore security policy, and runtimeState URI.
      for (const live of liveItems) {
        const cardId = cleanLine(live.cardId ?? live.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const screen = screenById.get(cardId)
        const deskCard = deskCardById.get(cardId) || null
        // Use authoritative deskStore ownership only (ignore untrusted live.boardId / sourceRef.boardId).
        if (!isScopedItemAllowed(deskCard, state, screen, cardId, scope)) continue
        if (byId.size >= L.maxCards) {
          truncated = true
          break
        }
        const livePolicy = cardSecurityPolicy(live, screen)
        const deskPolicy = deskCard ? cardSecurityPolicy(deskCard, screen) : null
        const policy = {
          privateBrowsing: livePolicy.privateBrowsing || deskPolicy?.privateBrowsing === true,
          userExcluded: livePolicy.userExcluded || deskPolicy?.userExcluded === true,
          authRole: livePolicy.authRole || deskPolicy?.authRole === true,
        }
        const rawLivePrimary = live.url ?? live.lastObservedUrl ?? live.uri ?? null
        const urlInfo = rawLivePrimary != null ? classifyCardUrl(rawLivePrimary, L.maxUrlChars, policy) : emptyUrlInfo()
        const liveUrlBlocked = urlInfo.opaque || urlInfo.nonHttp || hasBlockedCardUrl(liveCardCandidates(live), policy)
        const deskType = deskCard ? (cleanLine(deskCard.type, 40) || 'card') : null
        const rawDeskUrl = deskType === 'browser' ? (deskCard.runtimeState?.uri ?? deskCard.sourceRef?.uri ?? null) : null
        const deskUrlInfo = rawDeskUrl != null
          ? classifyCardUrl(rawDeskUrl, L.maxUrlChars, policy)
          : emptyUrlInfo()
        const deskUrlBlocked = deskType === 'browser' && (
          deskUrlInfo.opaque || deskUrlInfo.nonHttp || hasBlockedCardUrl(deskCardCandidates(deskCard), policy)
        )
        const isOpaque = live.opaque === true
          || screen?.opaque === true
          || hasOpaquePolicy(policy)
          || liveUrlBlocked
          || deskUrlBlocked
        byId.set(cardId, {
          cardId,
          type: cleanLine(live.type, 40) || 'browser',
          title: isOpaque ? '' : (cleanLine(live.title, L.maxTitleChars) || screen?.title || ''),
          url: isOpaque ? null : urlInfo.url,
          ...(isOpaque ? { opaque: true } : {}),
          liveReadable: !isOpaque && live.liveReadable !== false,
          ...(screen ? { focused: screen.focused, selected: screen.selected, ...(screen.board ? { board: screen.board } : {}) } : {}),
        })
      }

      // 2. Open Desk cards (read-only snapshot from deskStore, scoped to board/room).
      for (const card of deskCards) {
        if (!plainObject(card)) continue
        const cardId = cleanLine(card.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const screen = screenById.get(cardId)
        if (!isScopedItemAllowed(card, state, screen, cardId, scope)) continue
        if (byId.size >= L.maxCards) {
          truncated = true
          break
        }
        const type = cleanLine(card.type, 40) || 'card'
        const policy = cardSecurityPolicy(card, screen)
        const rawUrl = type === 'browser' ? (card.runtimeState?.uri ?? card.sourceRef?.uri ?? null) : null
        const urlInfo = type === 'browser'
          ? classifyCardUrl(rawUrl, L.maxUrlChars, policy)
          : emptyUrlInfo()
        const cardUrlBlocked = type === 'browser' && (
          urlInfo.opaque || urlInfo.nonHttp || hasBlockedCardUrl(deskCardCandidates(card), policy)
        )
        const isOpaque = screen?.opaque === true || hasOpaquePolicy(policy) || cardUrlBlocked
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
        if (!plainObject(memo)) continue
        const cardId = cleanLine(memo.id, L.maxCardIdChars)
        if (!cardId || byId.has(cardId)) continue
        const screen = screenById.get(cardId)
        if (!isScopedItemAllowed(memo, state, screen, cardId, scope)) continue
        if (byId.size >= L.maxCards) {
          truncated = true
          break
        }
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
        if (byId.has(cardId)) continue
        if (!isScopedItemAllowed(null, state, screen, cardId, scope, { preferDeskBoards: false })) continue
        if (byId.size >= L.maxCards) {
          truncated = true
          break
        }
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
        truncated,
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
      const memo = Array.isArray(state?.memos)
        ? state.memos.find(item => plainObject(item) && cleanLine(item.id, L.maxCardIdChars) === id)
        : null

      const liveItems = await safeLiveCards(ctx)
      const liveCardIds = new Set()
      let liveItem = null
      for (const live of liveItems) {
        const cid = cleanLine(live.cardId ?? live.id, L.maxCardIdChars)
        if (!cid) continue
        liveCardIds.add(cid)
        if (cid === id && !liveItem) liveItem = live
      }
      const scope = resolveCardScope(ctx, state, liveCardIds, resolveScope)

      // Use authoritative deskStore ownership only (never union untrusted liveItem.boardId).
      const { deskBoards, allBoards } = resolveScopedItemBoards(card || memo, state, screen, id)
      const knownItem = card || memo || screen || liveItem || allBoards.size > 0
      if ((knownItem || scope.conflict === true) && !isItemInScope(id, allBoards, scope, { deskBoards })) {
        return refusedCard(id, 'CARD_OUT_OF_SCOPE')
      }

      const hasBlockedCardUrl = (candidates, policy) => {
        for (const candidate of candidates) {
          if (candidate == null) continue
          const info = classifyCardUrl(candidate, L.maxUrlChars, policy)
          if (info.opaque || info.nonHttp) return true
        }
        return false
      }
      const deskPolicy = cardSecurityPolicy(card, screen)
      const deskType = card ? (cleanLine(card.type, 40) || 'card') : null
      const deskRawUrl = deskType === 'browser' ? (card.runtimeState?.uri ?? card.sourceRef?.uri ?? null) : null
      const deskUrlInfo = deskType === 'browser'
        ? classifyCardUrl(deskRawUrl, L.maxUrlChars, deskPolicy)
        : emptyUrlInfo()
      const deskUrlBlocked = deskType === 'browser' && (
        deskUrlInfo.opaque || deskUrlInfo.nonHttp || hasBlockedCardUrl([card?.runtimeState?.uri, card?.sourceRef?.uri], deskPolicy)
      )
      const liveItemPolicy = liveItem ? cardSecurityPolicy(liveItem, screen) : null
      const liveItemUrlBlocked = liveItem
        ? hasBlockedCardUrl([liveItem.url, liveItem.lastObservedUrl, liveItem.uri, liveItem.runtimeState?.uri, liveItem.sourceRef?.uri], liveItemPolicy)
        : false
      const liveItemOpaque = Boolean(
        liveItem && (
          liveItem.opaque === true
          || hasOpaquePolicy(liveItemPolicy)
          || liveItemUrlBlocked
        ),
      )
      const shouldPreBlockLiveItem = liveItemOpaque && (
        typeof onOpaqueLiveCardBlocked === 'function'
        || hasOpaquePolicy(liveItemPolicy)
        || liveItemUrlBlocked
      )

      // Pre-call opaque/non-http block: always block sensitive/auth-opaque/policy-excluded
      // cards and non-http(s) browser URLs regardless of whether observeLiveCard is set.
      if (screen?.opaque === true || hasOpaquePolicy(deskPolicy) || shouldPreBlockLiveItem || deskUrlBlocked) {
        if (typeof onOpaqueLiveCardBlocked === 'function') {
          try { onOpaqueLiveCardBlocked(id, ctx) } catch {}
        }
        return refusedCard(id, 'BROWSER_CARD_OPAQUE')
      }

      // 1. Live browser card observation (strictly read-only).
      let liveError = null
      if (typeof observeLiveCard === 'function') {
        let live = null
        try {
          live = await observeLiveCard(id, ctx)
        } catch (err) {
          if (err?.code === 'BROWSER_CARD_OPAQUE') return refusedCard(id, 'BROWSER_CARD_OPAQUE')
          const errCode = typeof err?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(err.code) ? err.code : 'BROWSER_OBSERVATION_UNAVAILABLE'
          liveError = { code: errCode, message: 'Live Browser observation failed' }
          live = null
        }
        if (plainObject(live)) {
          if (live.outOfScope === true || (live.status === 'refused' && live.code === 'CARD_OUT_OF_SCOPE')) {
            return refusedCard(id, 'CARD_OUT_OF_SCOPE')
          }
          if (live.opaque === true || (live.status === 'refused' && live.code === 'BROWSER_CARD_OPAQUE')) {
            return refusedCard(id, 'BROWSER_CARD_OPAQUE')
          }
          if (plainObject(live.error) && typeof live.error.code === 'string') {
            const errCode = /^[A-Z0-9_]{1,64}$/.test(live.error.code) ? live.error.code : 'BROWSER_OBSERVATION_UNAVAILABLE'
            liveError = {
              code: errCode,
              message: cleanLine(maskSecrets(extractErrorText(live.error.message)), 200) || 'Live Browser observation unavailable',
            }
          } else {
            const livePolicy = cardSecurityPolicy(live, screen)
            const rawLiveUrl = live.url ?? live.lastObservedUrl ?? live.uri
            const urlInfo = classifyCardUrl(rawLiveUrl, L.maxUrlChars, livePolicy)
            const observedUrlBlocked = urlInfo.opaque || urlInfo.nonHttp || hasBlockedCardUrl(
              [live.url, live.lastObservedUrl, live.uri, live.runtimeState?.uri, live.sourceRef?.uri],
              livePolicy,
            )
            if (liveItemOpaque || hasOpaquePolicy(livePolicy) || observedUrlBlocked) {
              if (typeof onOpaqueLiveCardBlocked === 'function') {
                try { onOpaqueLiveCardBlocked(id, ctx) } catch {}
              }
              return refusedCard(id, 'BROWSER_CARD_OPAQUE')
            }
            const rawText = live.visibleText ?? live.text ?? live.lines ?? []
            const { lines, truncated } = condenseVisibleText(rawText, L)
            return cardReadOk({
              source: 'live',
              cardId: id,
              type: cleanLine(live.type, 40) || 'browser',
              title: cleanLine(live.title ?? lines[0] ?? '', L.maxTitleChars),
              urlInfo,
              visibleText: lines,
              truncated: truncated || live.truncated === true,
            })
          }
        }
      }
      if (liveItemOpaque) {
        if (typeof onOpaqueLiveCardBlocked === 'function') {
          try { onOpaqueLiveCardBlocked(id, ctx) } catch {}
        }
        return refusedCard(id, 'BROWSER_CARD_OPAQUE')
      }

      // 2. Desk store card lookup (read-only).
      if (card) {
        const type = deskType
        const urlInfo = deskUrlInfo
        if (hasOpaquePolicy(deskPolicy) || (type === 'browser' && (urlInfo.opaque || urlInfo.nonHttp))) {
          return refusedCard(id, 'BROWSER_CARD_OPAQUE')
        }
        const title = cardTitleFromDeskCard(card, L)
        const rawText = liveError ? null : deskCardText(card, state)
        if (rawText !== null) {
          const { lines, truncated } = condenseVisibleText(rawText, L)
          return cardReadOk({ source: 'desk', cardId: id, type, title, urlInfo, visibleText: lines, truncated })
        }
        return cardReadOk({ status: 'metadata_only', source: 'desk', cardId: id, type, title, urlInfo, liveError })
      }

      // 3. Standalone Desk memo lookup.
      if (memo) {
        if (hasOpaquePolicy(cardSecurityPolicy(memo, screen))) {
          return refusedCard(id, 'BROWSER_CARD_OPAQUE')
        }
        const { lines, truncated } = condenseVisibleText(collectMemoTextParts(memo), L)
        return cardReadOk({
          source: 'desk',
          cardId: id,
          type: 'memo',
          title: cleanLine(memo.title, L.maxTitleChars) || lines[0] || 'Memo',
          visibleText: lines,
          truncated,
        })
      }

      // 4. Screen snapshot window metadata fallback.
      const win = screen
      if (win) {
        if (win.opaque === true || hasOpaquePolicy(cardSecurityPolicy(win))) {
          return refusedCard(id, 'BROWSER_CARD_OPAQUE')
        }
        return cardReadOk({
          status: 'metadata_only',
          source: 'screen',
          cardId: id,
          type: cleanLine(win.kind, 40) || 'card',
          title: cleanLine(win.title, L.maxTitleChars),
          liveError,
        })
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
        chunks.length = 0
        fail(Object.assign(new Error('Request body too large'), { statusCode: 413 }))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (done) return
      done = true
      try {
        resolve(UTF8_STRICT.decode(Buffer.concat(chunks)))
      } catch {
        reject(Object.assign(new Error('Invalid UTF-8 request body'), { statusCode: 400, code: 'INVALID_UTF8' }))
      }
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
  cardToolsEnabled = true,
  readTurnOntology = null,
  serverName = ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  serverVersion = ANTIGRAVITY_CARD_MCP_VERSION,
  host = '127.0.0.1',
  port = 0,
  nodePath = process.execPath,
  stdioScriptPath = DEFAULT_STDIO_SCRIPT,
  onEvent = null,
  rpcWrapper = null, // 임시 이름: 단일 도구 MCP 래퍼 훅
  onSessionClosed = null, // 임시 이름: 세션 종료 정리 훅
  redactToolResult = null, // 임시 이름: EGDESK_LEGACY_TOOL_REDACT(기본 꺼짐) 켜짐 시 카드 도구 결과 가림 훅
  limits = {},
} = {}) {
  if (host !== '127.0.0.1') {
    throw new TypeError('Antigravity card MCP server must bind to loopback 127.0.0.1 only')
  }
  const L = { ...ANTIGRAVITY_CARD_MCP_LIMITS, ...limits }
  const sessions = new Map() // nonce → { threadId, clientThreadId }
  const sessionTurns = new Map() // nonce → active turnId (host-only, kept off cardReader ctx)
  const turnOntologyEnabled = () => {
    if (!readTurnOntology) return false
    if (typeof readTurnOntology === 'function') return true
    return typeof readTurnOntology.call === 'function'
      && (typeof readTurnOntology.enabled !== 'function' || readTurnOntology.enabled() === true)
  }
  const callTurnOntology = (args, sessionContext) => (
    typeof readTurnOntology === 'function'
      ? readTurnOntology(args, sessionContext)
      : readTurnOntology.call(args, sessionContext)
  )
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

  async function innerHandleRpc(rawMessage, sessionContext = {}, sessionNonce = null) {
    stats.requests++
    const sanitized = sanitizeRpcPayload(rawMessage)
    if (!sanitized.ok) {
      stats.rejected++
      return rpcErr(jsonRpcId(rawMessage?.id), INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request: nesting depth limit exceeded')
    }
    const message = sanitized.value
    if (!plainObject(message) || message.jsonrpc !== JSONRPC || typeof message.method !== 'string') {
      stats.rejected++
      return rpcErr(jsonRpcId(message?.id), INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request')
    }
    const hasId = Object.hasOwn(message, 'id') && message.id !== undefined
    const id = jsonRpcId(message.id)
    const method = message.method

    // JSON-RPC notifications carry no `id` and expect no response payload.
    if (!hasId) {
      return null
    }
    if (id === undefined) {
      stats.rejected++
      return rpcErr(null, INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request id')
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
      const tools = cardToolsEnabled ? structuredClone(ANTIGRAVITY_CARD_MCP_TOOLS) : []
      if (turnOntologyEnabled()) tools.push(structuredClone(TURN_ONTOLOGY_MCP_TOOL))
      return rpcOk(id, { tools })
    }

    if (method === 'tools/call') {
      const params = plainObject(message.params) ? message.params : null
      const toolName = typeof params?.name === 'string' ? params.name : ''
      const isCardTool = cardToolsEnabled && ANTIGRAVITY_CARD_MCP_TOOL_NAMES.includes(toolName)
      const isTurnOntologyTool = toolName === TURN_READ_TOOL && turnOntologyEnabled()
      if (!isCardTool && !isTurnOntologyTool) {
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
        if (isTurnOntologyTool) {
          const turnId = (sessionNonce !== null ? sessionTurns.get(sessionNonce) : sessionContext?.turnId) ?? null
          const response = callTurnOntology(args, { ...sessionContext, turnId })
          if (response?.success === true && Array.isArray(response.contentItems)) {
            const content = response.contentItems
              .filter(item => item?.type === 'inputText' && typeof item.text === 'string')
              .map(item => ({ type: 'text', text: item.text }))
            if (content.length > 0) {
              stats.allowed++
              notify({ kind: 'tool_call', outcome: 'allowed', tool: toolName })
              return rpcOk(id, { content })
            }
          }
          stats.rejected++
          notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'denied' })
          return rpcOk(id, { content: [], isError: true })
        }
        if (toolName === 'egdesk_list_cards') {
          if (Object.keys(args).length > 0) {
            stats.rejected++
            notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'invalid_args' })
            return rpcErr(id, INVALID_PARAMS, 'egdesk_list_cards takes no arguments')
          }
          stats.allowed++
          notify({ kind: 'tool_call', outcome: 'allowed', tool: toolName })
          const listed = await cardReader.listCards(sessionContext)
          const result = {
            content: [{ type: 'text', text: JSON.stringify(listed) }],
          }
          return rpcOk(
            id,
            typeof redactToolResult === 'function'
              ? await redactToolResult(toolName, result, sessionContext)
              : result,
          )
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
          const result = {
            content: [{ type: 'text', text: JSON.stringify(body) }],
            ...(isError ? { isError: true } : {}),
          }
          return rpcOk(
            id,
            typeof redactToolResult === 'function'
              ? await redactToolResult(toolName, result, sessionContext)
              : result,
          )
        }
      } catch {
        if (isTurnOntologyTool) {
          stats.rejected++
          notify({ kind: 'tool_call', outcome: 'rejected', tool: toolName, reason: 'denied' })
          return rpcOk(id, { content: [], isError: true })
        }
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

  function handleRpc(message, sessionContext = {}, sessionNonce = null) {
    if (typeof rpcWrapper === 'function') {
      return rpcWrapper(message, sessionContext, sessionNonce, innerHandleRpc)
    }
    return innerHandleRpc(message, sessionContext, sessionNonce)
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
          if (req.headers.origin !== undefined) {
            const originHeader = String(req.headers.origin || '').trim().toLowerCase()
            const allowedOrigins = new Set([`http://127.0.0.1:${listeningPort}`, `http://localhost:${listeningPort}`])
            if (!allowedOrigins.has(originHeader)) {
              stats.authFailed++
              notify({ kind: 'auth', outcome: 'rejected', reason: 'forbidden_origin' })
              send(403, { error: 'Forbidden origin' })
              return
            }
          }
          let pathname
          try {
            pathname = new URL(req.url || '/', `http://${host}:${listeningPort}`).pathname
          } catch {
            send(400, { error: 'Invalid request URL' })
            return
          }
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
            sessionTurns.delete(matched.nonce)
            try { onSessionClosed?.(matched.nonce) } catch {}
            send(200, { closed: true })
            return
          }
          if (req.method !== 'POST') {
            res.setHeader('Allow', 'POST, DELETE')
            send(405, { error: 'Method not allowed' })
            return
          }
          const declaredLen = Number(req.headers['content-length'])
          if (Number.isFinite(declaredLen) && declaredLen > L.maxBodyBytes) {
            res.setHeader('Connection', 'close')
            send(413, rpcErr(null, INVALID_REQUEST, 'Payload too large'))
            req.resume()
            return
          }
          const raw = await readRequestBody(req, L.maxBodyBytes)
          if (closed || !sessions.has(matched.nonce)) {
            stats.authFailed++
            notify({ kind: 'auth', outcome: 'rejected', reason: 'invalid_session' })
            send(403, { error: 'Invalid or expired MCP session' })
            return
          }
          let parsed
          try { parsed = JSON.parse(raw) } catch {
            stats.rejected++
            send(400, rpcErr(null, PARSE_ERROR, 'Invalid JSON'))
            return
          }
          const reply = await handleRpc(parsed, matched.session, matched.nonce)
          if (closed || !sessions.has(matched.nonce)) {
            stats.authFailed++
            notify({ kind: 'auth', outcome: 'rejected', reason: 'invalid_session' })
            send(403, { error: 'Invalid or expired MCP session' })
            return
          }
          if (reply === null) {
            send(202, null)
            return
          }
          send(200, reply)
        } catch (error) {
          if (error?.code === 'REQUEST_ABORTED' || res.destroyed || res.writableEnded) {
            return
          }
          if (error?.statusCode === 400 && error?.code === 'INVALID_UTF8') {
            stats.rejected++
            send(400, rpcErr(null, PARSE_ERROR, 'Invalid UTF-8'))
            return
          }
          if (error?.statusCode === 413) {
            res.setHeader('Connection', 'close')
            send(413, rpcErr(null, INVALID_REQUEST, 'Payload too large'))
            req.resume()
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

  function registerSession({ threadId = null, clientThreadId = null, boardId = null, roomScope = null, allowedCardIds = null } = {}) {
    if (closed) throw new Error('Antigravity card MCP server is closed')
    const nonce = randomBytes(24).toString('hex')
    sessions.set(nonce, {
      threadId,
      clientThreadId,
      ...(boardId != null ? { boardId } : {}),
      ...(roomScope != null ? { roomScope } : {}),
      ...(allowedCardIds != null ? { allowedCardIds } : {}),
    })
    return nonce
  }

  function bindSessionThread(nonce, threadId) {
    const entry = sessions.get(nonce)
    if (entry && typeof threadId === 'string' && threadId) entry.threadId = threadId
  }

  function bindSessionScope(nonce, { boardId = undefined, roomScope = undefined, clientThreadId = undefined, allowedCardIds = undefined } = {}) {
    const entry = sessions.get(nonce)
    if (!entry) return
    if (typeof clientThreadId === 'string' && clientThreadId.trim() && !entry.clientThreadId) {
      entry.clientThreadId = clientThreadId.trim()
    }
    const nextBoardId = typeof boardId === 'string' && boardId.trim() ? boardId.trim() : null
    if (entry.boardId) {
      // Locked session boardId cannot be overwritten or cleared.
      if (nextBoardId && nextBoardId !== entry.boardId) {
        entry.scopeConflict = true
        return
      }
      if (roomScope !== undefined && roomScope !== null) {
        const rsBoards = new Set()
        collectRequestedScopeBoards(roomScope, rsBoards)
        for (const b of rsBoards) {
          if (b !== entry.boardId) {
            entry.scopeConflict = true
            return
          }
        }
      }
      return
    }
    if (nextBoardId) entry.boardId = nextBoardId
    if (roomScope !== undefined && roomScope !== null && !entry.roomScope) {
      entry.roomScope = roomScope
    }
    if (allowedCardIds !== undefined && allowedCardIds !== null && !entry.allowedCardIds) {
      entry.allowedCardIds = allowedCardIds
    }
  }

  function bindSessionTurn(nonce, turnId) {
    if (nonce && sessions.has(nonce) && typeof turnId === 'string' && turnId) {
      sessionTurns.set(nonce, turnId)
    }
  }

  function clearSessionTurn(nonce, turnId = null) {
    if (!nonce) return
    if (!turnId || sessionTurns.get(nonce) === turnId) {
      sessionTurns.delete(nonce)
    }
  }

  function unregisterSession(nonce) {
    if (nonce) {
      sessions.delete(nonce)
      sessionTurns.delete(nonce)
      try { onSessionClosed?.(nonce) } catch {}
    }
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
    const activeNonces = [...sessions.keys()]
    sessions.clear()
    sessionTurns.clear()
    for (const nonce of activeNonces) {
      try { onSessionClosed?.(nonce) } catch {}
    }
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
    cardToolsEnabled: cardToolsEnabled === true,
    ...(typeof rpcWrapper === 'function' ? { singleToolMode: true } : {}),
    ...(readTurnOntology ? { turnOntologyEnabled } : {}),
    ensureStarted,
    registerSession,
    bindSessionThread,
    bindSessionScope,
    bindSessionTurn,
    clearSessionTurn,
    unregisterSession,
    acpServerSpec,
    handleRpc,
    url: () => (listeningPort !== null ? `http://${host}:${listeningPort}/mcp` : null),
    activeSessions: () => sessions.size,
    stats: () => structuredClone(stats),
    close,
  }
}
