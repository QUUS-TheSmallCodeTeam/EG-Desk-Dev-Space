// L1 c34 compliance (Anthropic's Claude Code terms, read 2026-11-25): a sign-in to Claude (or ChatGPT) must be completed by the person themselves through the provider's own flow; an
// app may not automate it, or collect, store or relay credentials or session tokens (the sign-in CODE page shows an authorization code = a credential). So, behind the same flag as the
// terminal opener (EGDESK_TERMINAL_OPEN_URL=on), a Browser Card that shows an AI provider's auth/account domain is OPAQUE to every EG-Desk model and tool: no observation (page text,
// snapshot, screenshot), no click/fill/navigation by an Agent, and no opening of such a page by an Agent. The person uses the card like any browser card.
// The host list is a proposal the owner may edit (suffix match on the host's labels).
export const AUTH_OPAQUE_FLAG = 'EGDESK_TERMINAL_OPEN_URL'
export const AUTH_OPAQUE_HOSTS = Object.freeze(['claude.ai', 'claude.com', 'anthropic.com', 'auth.openai.com', 'auth0.openai.com', 'platform.openai.com', 'chatgpt.com'])

export const authOpaqueOn = (env = process.env) => env?.[AUTH_OPAQUE_FLAG] === 'on'
const MAX_UNWRAP_DEPTH = 4
const MAX_DECODE_LAYERS = 16
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]/gu
const compact = text => text.normalize('NFKC').replace(INVISIBLE, '')
// URL 본문은 디코딩하지 않는다. 인코딩된 외피가 사라지는 지점에서 멈춘다.
function decodeEnvelope(text) {
  let current = text.normalize('NFKC')
  for (let i = 0; i <= MAX_DECODE_LAYERS; i++) {
    const probe = compact(current)
    if (/^(?:(?:https?|wss?):\/\/|\/\/|about:[^%?]*(?:\?|$)|(?:blob|jar|view-source):)/i.test(probe) || !/%[a-f\d]{2}/i.test(current)) return current
    if (i === MAX_DECODE_LAYERS) return null
    const before = current
    current = current.replace(/(?:%[a-f\d]{2})+/gi, bytes => {
      try { return decodeURIComponent(bytes) } catch { return bytes.replace(/%([0-7][a-f\d])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))) }
    }).normalize('NFKC')
    if (before === current) return current
  }
  return null
}
const MAX_REF_ALIAS_DEPTH = 8
const MAX_REF_PREFIX_PEELS = 16
const EDGE_IGNORABLE_RE = /^[\s\u0000-\u0020\u007f-\u009f\u200b\u200e\u200f\u2028-\u2029\u202f\u2060-\u2065\ufeff]+|[\s\u0000-\u0020\u007f-\u009f\u200b\u200e\u200f\u2028-\u2029\u202f\u2060-\u2065\ufeff]+$/g
const BIDI_OVERRIDE_RE = /[\u202a-\u202e\u2066-\u2069]/
// URL 본문(path/query/fragment)에서는 이모지 ZWJ(\u200d)·페르시아/인도계 ZWNJ(\u200c) 를 허용한다(R6-2).
const DISALLOWED_INTERNAL_CTRL_RE = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202f\u2060-\u206f\ufeff]/
// 호스트명·토큰 정규화에서는 ZWJ/ZWNJ 를 포함한 모든 보이지 않는 제어/포맷 문자를 차단한다.
const DISALLOWED_HOST_FORMAT_RE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/
const CTRL_TO_SPACE_RE = /[\u0000-\u001f\u007f-\u009f]/g
const ZERO_WIDTH_FORMAT_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/g
const WRAPPED_SCHEME_RE = /^(?:view-source|blob|jar)\s*:/i
const CANONICAL_NET_SCHEME_RE = /^(?:https?|wss?):\/\//i
const ERROR_PAGE_RE = /^(?:neterror|certerror|blocked|reader)$/i
const SAFE_ABOUT_PATH_RE = /^(?:blank|newtab|home)$/i
const NON_BROWSER_SAFE_URI_RE = /^(?:file|task|terminal|egdesk|canvas|memo|note):\/\//i
const NON_BROWSER_SAFE_CARD_KINDS = new Set([
  'file', 'task', 'terminal', 'egdesk', 'canvas', 'memo', 'note',
  'doc', 'document', 'markdown', 'code', 'text', 'chat', 'agent',
  'brief', 'wiki', 'widget', 'result', 'folder', 'pdf', 'image',
])
const REF_PREFIX_RE = /^(?:frame|card)\s*:/i

// 임시 이름 (hunt-bridge): 비브라우저 카드 허용 목록 판정(스냅샷·브리지·MCP 공용)
export function isNonBrowserCardKind(value) {
  const norm = normalizeTokenText(value)
  return Boolean(norm && NON_BROWSER_SAFE_CARD_KINDS.has(norm))
}

// 임시 이름 (hunt-bridge): 비브라우저 카드의 안전 로컬/내부 URI 허용 목록 판정(제어·bidi 차단 포함)
export function isSafeNonBrowserUri(value) {
  if (typeof value !== 'string') return false
  if (BIDI_OVERRIDE_RE.test(value)) return false
  const trimmed = stripEdgeIgnorable(value)
  if (!trimmed || DISALLOWED_INTERNAL_CTRL_RE.test(trimmed)) return false
  const nfkc = trimmed.normalize('NFKC')
  if (BIDI_OVERRIDE_RE.test(nfkc) || DISALLOWED_INTERNAL_CTRL_RE.test(nfkc)) return false
  return NON_BROWSER_SAFE_URI_RE.test(nfkc)
}

// 임시 이름 (hunt-bridge): 스냅샷·브리지·MCP 공용 단일 정규화·허용 목록 판정 함수군
export function stripEdgeIgnorable(raw) {
  return typeof raw === 'string' ? raw.replace(EDGE_IGNORABLE_RE, '') : ''
}

export function normalizeTokenText(value) {
  return typeof value === 'string' ? compact(value).toLowerCase() : ''
}

export function normalizeRefIdCanonical(value, maxLength = 160) {
  const cap = Number.isFinite(maxLength) && maxLength > 0 ? maxLength : Infinity
  if (typeof value === 'string') {
    const cleaned = value
      .replace(CTRL_TO_SPACE_RE, ' ')
      .replace(ZERO_WIDTH_FORMAT_RE, '')
      .trim()
    return cleaned ? cleaned.slice(0, cap) : ''
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value).slice(0, cap)
  }
  return ''
}

function isPlainRefObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

// 보드와 계정 등 공유 범위 ID는 카드의 동일성 근거가 아니다. 나머지 *Id는 컨테이너 이름과 무관하게 읽는다.
const sharedIds = /^(?:board|agenda|projection|thread|clientthread|clientbinding|conversation|privatebrowsing|usercontext|profile|account|workspace|project|room|session|container|devicecontext)id$/
export function collectRefAliases(raw, { maxLength = 160, maxDepth = MAX_REF_ALIAS_DEPTH, norm = normalizeRefIdCanonical, onIncomplete } = {}) {
  const ids = new Set()
  const seen = new WeakSet()
  let overflow = false, hasEffective = false, remaining = 16384
  const incomplete = () => { overflow = true; onIncomplete?.() }
  const visit = (value, depth, reference, shared = false) => {
    // 초과한 항목 자체는 숨겨도 교차 차단에 필요한 별칭은 계속 복구한다.
    if (depth > maxDepth) overflow = true
    if (--remaining < 0 || depth > 32) return incomplete()
    if (value == null) return
    if (value instanceof String) value = String.prototype.valueOf.call(value)
    if (typeof value !== 'object') {
      if (!reference) return
      const base = norm(value, maxLength)
      if (!base) return
      ids.add(base)
      const text = String(value).normalize('NFKC').trim()
      for (let cur of new Set([text, compact(text)])) {
        let peels = 0
        while (cur) {
          const id = norm(cur, maxLength)
          if (id) ids.add(id)
          if (!REF_PREFIX_RE.test(cur)) { if (id) hasEffective = true; break }
          if (++peels > MAX_REF_PREFIX_PEELS) overflow = true
          if (peels > 64) return incomplete()
          cur = cur.replace(REF_PREFIX_RE, '').trim()
        }
      }
      return
    }
    if (seen.has(value)) { overflow = true; return }
    if (value instanceof URL) return
    const array = Array.isArray(value)
    if (!array && !isPlainRefObject(value)) { overflow = true; return }
    seen.add(value)
    try {
      // 직접 참조를 먼저 모은다. 일반 배열의 숫자와 본문은 별칭 예산을 소비하지 않는다.
      const children = []
      for (const key of Object.keys(value)) {
        if (remaining <= 0) return incomplete()
        const name = array ? '' : normalizeTokenText(key).replace(/[-_]/g, '')
        // cardIds는 소속 관계다. 멤버를 같은 객체의 다른 이름으로 합치지 않는다.
        if (key === 'cardIds') continue
        const ref = array ? reference : name.endsWith('id') && !sharedIds.test(name) && !(shared && name === 'id')
        let child
        try { child = value[key] } catch { incomplete(); continue }
        if (ref) visit(child, depth + 1, true)
        else if (child && typeof child === 'object') {
          children.push([child, array ? shared : sharedIds.test(name + 'id') || sharedIds.test(name)])
        }
      }
      for (const [child, context] of children) {
        if (remaining <= 0) return incomplete()
        visit(child, depth + 1, false, context)
      }
    } finally { seen.delete(value) }
  }
  try { visit(raw, 0, true) } catch { incomplete() }
  return { ids: [...ids], overflow, hasEffective: hasEffective || overflow }
}

function rawUrlString(value) {
  if (typeof value === 'string') return value
  try {
    if (value instanceof String) return String.prototype.valueOf.call(value)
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

function isPublicHostname(hostname) {
  if (typeof hostname !== 'string' || !hostname) return false
  if (BIDI_OVERRIDE_RE.test(hostname) || DISALLOWED_HOST_FORMAT_RE.test(hostname)) return false
  const lower = hostname.toLowerCase()
  if (hasEmptyDomainLabel(lower)) return false
  const host = lower.replace(/\.$/, '')
  return !AUTH_OPAQUE_HOSTS.some(h => host === h || host.endsWith(`.${h}`))
}

function unwrapAboutTargetCandidates(url) {
  const candidates = []
  for (const [key, value] of url.searchParams) {
    const normalized = decodeEnvelope(key)
    if (normalized == null) return { candidates, invalidEncoding: true }
    if (!/^(?:u|url)$/i.test(compact(normalized))) continue
    const target = decodeEnvelope(value)
    if (!target || candidates.length >= 128) return { candidates, invalidEncoding: true }
    candidates.push(target)
  }
  return { candidates, invalidEncoding: false }
}

// 임시 이름 (hunt-bridge): 호스트 허용 목록 판정. 비어 있거나 명시적으로 공개 도메인·로컬호스트 형식으로 확인된 경우만 true.
export function isExplicitlyPublicHost(value) {
  if (value == null) return true
  if (typeof value !== 'string') return false
  if (BIDI_OVERRIDE_RE.test(value)) return false
  const trimmed = stripEdgeIgnorable(value)
  if (!trimmed) return true
  if (DISALLOWED_HOST_FORMAT_RE.test(trimmed) || /[\s/@?#\\]/.test(trimmed)) return false
  const nfkc = trimmed.normalize('NFKC')
  if (BIDI_OVERRIDE_RE.test(nfkc) || DISALLOWED_HOST_FORMAT_RE.test(nfkc) || /[\s/@?#\\]/.test(nfkc)) return false
  try {
    const parsed = new URL(`https://${nfkc}/`)
    return isPublicHostname(parsed.hostname)
  } catch {
    return false
  }
}

export function isAuthOpaqueOrInvalidHost(value) {
  return !isExplicitlyPublicHost(value)
}

// 임시 이름 (hunt-bridge): 스냅샷·브리지 출력 URL 허용 목록 판정(fail-closed).
// 명시적으로 공개로 확인된 형태만 true:
//   (1) 빈 값 / null / undefined
//   (2) exact about:blank | about:newtab | about:home (쿼리·해시 없음)
//   (3) about:(neterror|certerror|blocked|reader) 의 모든 u/url 파라미터(대소문자 무관, 다중 인코딩 포함)가 공개 URL
//   (4) canonical (http|https|ws|wss)://... 로 파싱되며 호스트가 공개 허용 조건 통과 (무슬래시 wss: 등은 차단)
//   (5) view-source:/blob:/jar:/(//...) 래퍼(깊이 상한 내)를 벗긴 내부 URL 이 공개 URL
export function isExplicitlyPublicCanvasUrl(value, depth = 0) {
  if (depth > MAX_UNWRAP_DEPTH) return false
  if (value == null) return depth === 0
  const raw = rawUrlString(value)
  if (raw === null) return false
  if (BIDI_OVERRIDE_RE.test(raw)) return false
  const trimmed = stripEdgeIgnorable(raw)
  if (!trimmed) return depth === 0
  if (DISALLOWED_INTERNAL_CTRL_RE.test(trimmed)) return false
  const nfkc = decodeEnvelope(trimmed)
  if (!nfkc || BIDI_OVERRIDE_RE.test(nfkc) || DISALLOWED_INTERNAL_CTRL_RE.test(nfkc)) return false
  if (WRAPPED_SCHEME_RE.test(nfkc)) {
    return isExplicitlyPublicCanvasUrl(nfkc.replace(WRAPPED_SCHEME_RE, ''), depth + 1)
  }
  if (nfkc.startsWith('//')) {
    return isExplicitlyPublicCanvasUrl(`https:${nfkc}`, depth + 1)
  }
  if (/^about:/i.test(nfkc)) {
    let url
    try { url = new URL(nfkc) } catch { return false }
    if (url.protocol !== 'about:') return false
    if (SAFE_ABOUT_PATH_RE.test(url.pathname) && !url.search && !url.hash) return true
    if (ERROR_PAGE_RE.test(url.pathname)) {
      if (url.hash) return false
      const { candidates, invalidEncoding } = unwrapAboutTargetCandidates(url)
      if (invalidEncoding) return false
      return candidates.every(candidate => isExplicitlyPublicCanvasUrl(candidate, depth + 1))
    }
    return false
  }
  if (!CANONICAL_NET_SCHEME_RE.test(nfkc)) return false
  let url
  try { url = new URL(nfkc) } catch { return false }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'ws:' && url.protocol !== 'wss:') {
    return false
  }
  return isPublicHostname(url.hostname)
}

// VPC의 일반 문자열 검사에도 들어오는 "이름: 설명"과 한 줄 주석. 실제 권한부와 혼동하지 않는다.
const isTextLabel = text => /^(?:[a-z][a-z\d+.\-]*:|\/\/)\s+[^\s/\\]/i.test(text.trimStart())

// 임시 이름 (hunt-bridge): isExplicitlyPublicCanvasUrl 의 역(true = 가림/차단 대상).
export function isAuthOpaqueOrInvalidUrl(value, depth = 0, { metadata = false, local = false } = {}) {
  const raw = rawUrlString(value)
  if (local && metadata !== 'text' && isSafeNonBrowserUri(raw)) return false
  if (metadata && raw != null) {
    const decoded = decodeEnvelope(raw)
    if (decoded == null) return true
    // 공백을 제거하기 전에 문구와 주소를 구별한다. "HTTP: 안내"와 URL 전용 필드는 서로 다른 계약이다.
    const text = decoded.trim()
    if ((metadata === 'text' && (/\s/u.test(text) || /[:([{"'<“‘]\/\//.test(text))) || isTextLabel(text)) {
      // 로컬 URI나 공개 주소로 시작해도 뒤의 주소는 별도로 검사한다. 래퍼 안의 URL 본문은 다시 풀지 않는다.
      for (const part of text.split(/\s+/u)) {
        const token = part.includes('%') ? decodeEnvelope(part) : part
        if (token == null) return true
        let candidate = token.replace(/^[^:/]*[([{"'<“‘]/, '').replace(/[)\]}"'>”’,;.!?]+$/, '')
        // 실제 스킴과 래퍼는 제거하지 않는다. 라벨 뒤에 괄호가 붙은 상대 주소도 분리한다.
        if (!/^(?:https?|wss?|about|blob|jar|view-source|file|data|javascript|chrome|resource|moz-extension|filesystem|mailto|ftp|task|terminal|egdesk|canvas|memo|note):/i.test(candidate)) {
          candidate = candidate.replace(/^[\p{L}\d_-]+:(?:[([{"'<“‘]+(?=(?:https?:)?\/\/)|(?=https?:\/\/))/iu, '')
        }
        if (!candidate.includes('://') && !/^\/\/[^/]/.test(candidate)) continue
        if (local && isSafeNonBrowserUri(candidate)) continue
        if (!isExplicitlyPublicCanvasUrl(candidate, depth)) return true
      }
      return false
    }
    if (metadata === 'text' && /^(?:note|task|file|terminal|egdesk|canvas|memo):(?![/\\]{2})/i.test(text)) return false
    const probe = compact(decoded)
    // 일반 제목, card:/frame: 참조, 좌표 및 출처 표시는 주소가 아니다.
    if (!/^(?:[a-z][a-z\d+.\-]*:[/\\]{2}|[/\\]{2}|(?:https?|wss?|about|blob|jar|view-source|file|data|javascript|chrome|resource|moz-extension|filesystem|mailto|ftp|task|terminal|egdesk|canvas|memo|note):)/i.test(probe)) {
      return BIDI_OVERRIDE_RE.test(decoded) && probe.includes(':')
    }
  }
  return !isExplicitlyPublicCanvasUrl(value, depth)
}

// 기존 호출자의 비네트워크 주소 계약은 유지하되 네트워크·래퍼는 동일 허용 목록으로 판정한다.
function checkOpaqueUrl(raw, depth) {
  const decoded = decodeEnvelope(raw)
  if (decoded == null) return true
  if (isTextLabel(decoded)) return isAuthOpaqueOrInvalidUrl(decoded, depth, { metadata: 'text' })
  const probe = compact(decoded)
  if (/^(?:https?:|wss?:|\/\/|view-source:|blob:|jar:|about:(?:neterror|certerror|blocked|reader))/i.test(probe)) {
    return !isExplicitlyPublicCanvasUrl(decoded, depth)
  }
  return BIDI_OVERRIDE_RE.test(raw) || DISALLOWED_INTERNAL_CTRL_RE.test(stripEdgeIgnorable(raw))
}

/** true when the address is on an AI provider's auth/account domain (http(s)/ws(s), including slashless ws(s):), wraps one via view-source:/blob:/jar:/about:neterror/about:reader, or carries malformed empty DNS labels/control chars. Unparsable or non-network addresses stay false for legacy callers. */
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
