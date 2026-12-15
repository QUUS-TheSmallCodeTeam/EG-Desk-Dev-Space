// L1 c34 compliance (Anthropic's Claude Code terms, read 2026-11-25): a sign-in to Claude (or ChatGPT) must be completed by the person themselves through the provider's own flow; an
// app may not automate it, or collect, store or relay credentials or session tokens (the sign-in CODE page shows an authorization code = a credential). So, behind the same flag as the
// terminal opener (EGDESK_TERMINAL_OPEN_URL=on), a Browser Card that shows an AI provider's auth/account domain is OPAQUE to every EG-Desk model and tool: no observation (page text,
// snapshot, screenshot), no click/fill/navigation by an Agent, and no opening of such a page by an Agent. The person uses the card like any browser card.
// The host list is a proposal the owner may edit (suffix match on the host's labels).
export const AUTH_OPAQUE_FLAG = 'EGDESK_TERMINAL_OPEN_URL'
export const AUTH_OPAQUE_HOSTS = Object.freeze(['claude.ai', 'claude.com', 'anthropic.com', 'auth.openai.com', 'auth0.openai.com', 'platform.openai.com', 'chatgpt.com'])

export const authOpaqueOn = (env = process.env) => env?.[AUTH_OPAQUE_FLAG] === 'on'
const MAX_UNWRAP_DEPTH = 4
const WRAPPED_SCHEME_RE = /^(?:view-source|blob|jar):/i
const ERROR_PAGE_RE = /^(?:neterror|certerror|blocked)$/i

function rawUrlString(value) {
  if (typeof value === 'string') return value
  try {
    if (value && typeof value === 'object' && Object.prototype.toString.call(value) === '[object URL]' && typeof value.href === 'string') {
      return value.href
    }
  } catch { return null }
  return null
}

function hasEmptyDomainLabel(hostname) {
  if (!hostname || hostname.startsWith('[')) return false
  const stripped = hostname.replace(/\.$/, '')
  return !stripped || stripped.split('.').some(label => !label)
}

function checkOpaqueUrl(raw, depth) {
  if (depth > MAX_UNWRAP_DEPTH) return true
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (WRAPPED_SCHEME_RE.test(trimmed)) {
    return checkOpaqueUrl(trimmed.replace(WRAPPED_SCHEME_RE, ''), depth + 1)
  }
  let url
  try { url = new URL(trimmed) } catch { return false }
  if (url.protocol === 'about:' && ERROR_PAGE_RE.test(url.pathname)) {
    const original = url.searchParams.get('u')
    return typeof original === 'string' && original.length > 0 ? checkOpaqueUrl(original, depth + 1) : false
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  const rawHost = url.hostname.toLowerCase()
  if (!rawHost) return false
  // Aligned with RFC 1035 / BRA-08 / BUP-01: fail closed on empty DNS labels
  // (e.g. `claude.ai..`, `auth.openai.com..`, `victim..com`, `.claude.ai`).
  if (hasEmptyDomainLabel(rawHost)) return true
  const host = rawHost.replace(/\.$/, '')
  return AUTH_OPAQUE_HOSTS.some(h => host === h || host.endsWith(`.${h}`))
}

/** true when the address is on an AI provider's auth/account domain (host or any subdomain), wraps one via view-source:/blob:/jar:/about:neterror, or carries malformed empty DNS labels. Unparsable or non-http(s) addresses are not. */
export function isAuthOpaqueUrl(value) {
  const raw = rawUrlString(value)
  if (raw === null) return false
  return checkOpaqueUrl(raw, 0)
}

function isOpaqueSource(source) {
  if (!source || typeof source !== 'object') return false
  const ref = source.sourceRef
  return isAuthOpaqueUrl(ref?.uri) || isAuthOpaqueUrl(ref?.url) || isAuthOpaqueUrl(source.uri) || isAuthOpaqueUrl(source.url)
}

/** The request body without the Browser Cards that show an AI provider's sign-in page (flag on): they are never selected for an Agent, so no grant, host, title or page text of them is built. */
export function withoutAuthOpaqueSources(body, env = process.env) {
  if (!authOpaqueOn(env) || !Array.isArray(body?.selectedSources)) return body
  const kept = []
  let dropped = false
  for (const source of body.selectedSources) {
    if (isOpaqueSource(source)) dropped = true
    else kept.push(source)
  }
  return dropped ? { ...body, selectedSources: kept } : body
}
