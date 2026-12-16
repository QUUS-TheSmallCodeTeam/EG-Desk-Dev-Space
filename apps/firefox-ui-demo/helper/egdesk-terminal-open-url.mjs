import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { closeSync, constants as fsConstants, fchmodSync, lstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hasSymlinkAncestorSync } from './egdesk-private-files.mjs'

// L1 c34 (owner: "Claude login must happen INSIDE EG-Desk, it is the browser"): URLs that a program in a Terminal card asks the system to open (the Claude CLI's
// `claude auth login` opens its sign-in page that way) open in an EG-Desk Browser card on the same Desk instead of the system's default browser.
// Default off: bridge flag EGDESK_TERMINAL_OPEN_URL=on. With the flag off the terminal's environment is byte-for-byte what it was.
//
// How: each terminal session of a flagged bridge starts with BROWSER=<opener>, a PATH that begins with a directory holding `open` and `xdg-open` shims, and three
// variables naming this one session (endpoint, session id, a random per-session token). The opener posts ONLY the URL to POST /terminal/open-url. The bridge keeps the
// URL in memory until the terminal card's own read takes it (read() returns it once as `openUrls`), and the card opens a Browser Card with it. A shim called with anything
// but an http(s) URL (`open .`, `open file.txt`) runs the system's own `open`; if the post fails the opener runs the system's own opener too: nothing is lost.
//
// What EG-Desk does NOT do (the rule of claude-engine-auth.mjs stays): it never reads, stores or relays the sign-in CODE or any token. The URL is the sign-in page's address
// (OAuth parameters in it are public ones: client id, redirect, PKCE challenge, state). The page that shows the code is only DISPLAYED in a Browser Card; the person copies the
// code into the terminal themselves. The bridge neither fetches those pages nor reads the card's page text for this (no page_text is sent anywhere by this feature).
// The URL is never logged. HOME and the credential files are untouched (only BROWSER, PATH and the three EGDESK_OPEN_URL_* variables are added).
export const OPEN_URL_FLAG = 'EGDESK_TERMINAL_OPEN_URL'
export const OPEN_URL_LIMITS = Object.freeze({ urlChars: 2048, perSession: 4, ttlMs: 60_000, sessions: 32 })

const METADATA_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata.goog', 'instance-data', 'instance-data.ec2.internal'])

function isPrivateOrReservedIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return false
  const [a, b] = [Number(m[1]), Number(m[2])]
  if ([a, b, Number(m[3]), Number(m[4])].some(n => n > 255)) return true
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127)
}

function mappedIpv4FromIpv6(host) {
  const m = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/i.exec(host)
  if (m) {
    const hi = parseInt(m[1], 16), lo = parseInt(m[2], 16)
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  const m2 = /^\[::ffff:(\d{1,3}(?:\.\d{1,3}){3})\]$/i.exec(host)
  return m2 ? m2[1] : null
}

function isBlockedOpenUrlHost(rawHostname) {
  const host = String(rawHostname || '').toLowerCase().replace(/\.$/, '')
  if (!host) return true
  if (host.startsWith('[')) {
    const mapped = mappedIpv4FromIpv6(host)
    if (mapped) return isPrivateOrReservedIpv4(mapped)
    const inner = host.slice(1, -1)
    if (inner === '::' || inner === '::1' || /^(?:0+:){0,7}0*1?$/.test(inner)) return true
    if (/^(?:fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):/i.test(inner)) return true
    return false
  }
  if (host.split('.').some(label => !label)) return true
  if (METADATA_HOSTS.has(host) || host.endsWith('.localhost') || host.endsWith('.local')) return true
  return isPrivateOrReservedIpv4(host)
}

function validPort(value) {
  const resolved = typeof value === 'function' ? value() : value
  if (!Number.isSafeInteger(resolved) || resolved < 1 || resolved > 65535) {
    throw new TypeError('createTerminalOpenUrl needs a valid TCP port')
  }
  return resolved
}

/** The URL a card may open: absolute public http(s), no credentials, no whitespace/control/bidi/surrogates, no private/metadata hosts, bounded. Returns the normalized href or null. */
export function normalizeOpenUrl(value) {
  if (typeof value !== 'string' || !value || value.length > OPEN_URL_LIMITS.urlChars
    || !value.isWellFormed()
    || /[\u0000-\u0020\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
    || !url.hostname || isBlockedOpenUrlHost(url.hostname)
    || url.href.length > OPEN_URL_LIMITS.urlChars) return null
  return url.href
}

const sha = text => createHash('sha256').update(String(text)).digest()
const same = (a, b) => timingSafeEqual(sha(a), sha(b))
const shellQuote = value => `'${String(value).replace(/'/g, "'\\''")}'`

// The one script. Arguments: whatever the caller passes to a browser or to `open`: the first http(s) argument is the URL. Anything else, or any failure, runs the system's opener.
export const OPENER_SCRIPT = `#!/bin/sh
# EG-Desk terminal opener (flag EGDESK_TERMINAL_OPEN_URL): posts an http(s) URL to this EG-Desk's bridge; otherwise the system's own opener runs.
url=""
for arg in "$@"; do
  case "$arg" in http://*|https://*) url="$arg"; break ;; esac
done
if [ -n "$url" ] && [ -n "$EGDESK_OPEN_URL_ENDPOINT" ] && [ -n "$EGDESK_OPEN_URL_SESSION" ] && [ -n "$EGDESK_OPEN_URL_TOKEN" ]; then
  case "\${url}\${EGDESK_OPEN_URL_SESSION}\${EGDESK_OPEN_URL_TOKEN}" in
    *'"'*|*\\\\*|*[[:space:]]*|*[[:cntrl:]]*) ;;
    *) /usr/bin/curl -fsS -m 3 -o /dev/null -X POST -H 'Content-Type: application/json' \\
         --data-raw "{\\"sessionId\\":\\"$EGDESK_OPEN_URL_SESSION\\",\\"token\\":\\"$EGDESK_OPEN_URL_TOKEN\\",\\"url\\":\\"$url\\"}" -- "$EGDESK_OPEN_URL_ENDPOINT" >/dev/null 2>&1 && exit 0 ;;
  esac
fi
if [ -n "$EGDESK_REAL_OPEN" ]; then exec "$EGDESK_REAL_OPEN" "$@"; fi # tests only: a stand-in for the system opener
if [ "$(uname)" = "Darwin" ]; then exec /usr/bin/open "$@"; fi
exec /usr/bin/xdg-open "$@"
`

function writeOwnerExecutable(file, content) {
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_TRUNC | (fsConstants.O_NOFOLLOW ?? 0)
  const fd = openSync(file, flags, 0o700)
  try {
    writeFileSync(fd, content, 'utf8')
    if (typeof fchmodSync === 'function') fchmodSync(fd, 0o700)
  } finally {
    closeSync(fd)
  }
}

/**
 * createTerminalOpenUrl({ dir, port, now, newToken, write })
 *   install() -> writes the opener and the shims under dir (idempotent), returns the paths
 *   envFor(sessionId) -> the environment additions of one terminal session (and registers its token)
 *   accept({ sessionId, token, url }) -> { ok: true } or throws { code, httpStatus }
 *   take(sessionId) -> the URLs waiting for that session's card, once
 *   forget(sessionId)
 */
export function createTerminalOpenUrl({ dir, port, now = Date.now, newToken = () => randomBytes(24).toString('hex'), write = true, basePath = process.env.PATH ?? '' } = {}) {
  if (typeof dir !== 'string' || !dir || !path.isAbsolute(dir) || dir.includes('\0')) throw new TypeError('createTerminalOpenUrl needs an absolute directory')
  if (typeof port !== 'function') validPort(port)
  const cleanDir = path.resolve(dir)
  const opener = path.join(cleanDir, 'egdesk-open-url'), shims = path.join(cleanDir, 'bin')
  const sessions = new Map() // id -> { token, urls: [{ url, at }] }
  const safeNow = () => { try { const t = now(); return typeof t === 'number' && Number.isFinite(t) ? t : Date.now() } catch { return Date.now() } }
  const fail = (code, httpStatus, message) => Object.assign(new Error(message), { code, httpStatus })
  const install = () => {
    if (write) {
      if (hasSymlinkAncestorSync(cleanDir)) throw new Error('terminal opener directory must not have a symlink ancestor')
      let existingDir = null
      try { existingDir = lstatSync(cleanDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (existingDir && (!existingDir.isDirectory() || existingDir.isSymbolicLink())) throw new Error('terminal opener directory must not be a symlink')
      let existingShims = null
      try { existingShims = lstatSync(shims) } catch (error) { if (error?.code !== 'ENOENT') throw error }
      if (existingShims && (!existingShims.isDirectory() || existingShims.isSymbolicLink())) throw new Error('terminal opener bin directory must not be a symlink')
      if (!existingShims) mkdirSync(shims, { recursive: true, mode: 0o700 })
      if (hasSymlinkAncestorSync(shims)) throw new Error('terminal opener bin directory must not have a symlink ancestor')
      const dirStat = lstatSync(cleanDir)
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error('terminal opener directory must not be a symlink')
      const shimsStat = lstatSync(shims)
      if (!shimsStat.isDirectory() || shimsStat.isSymbolicLink()) throw new Error('terminal opener bin directory must not be a symlink')
      writeOwnerExecutable(opener, OPENER_SCRIPT)
      const shimBody = `#!/bin/sh\nexec ${shellQuote(opener)} "$@"\n`
      for (const name of ['open', 'xdg-open']) writeOwnerExecutable(path.join(shims, name), shimBody)
    }
    return { opener, shims }
  }
  const prune = () => {
    const current = safeNow()
    for (const [id, entry] of sessions) entry.urls = entry.urls.filter(item => current - item.at <= OPEN_URL_LIMITS.ttlMs)
    while (sessions.size > OPEN_URL_LIMITS.sessions) sessions.delete(sessions.keys().next().value)
  }
  return {
    install,
    envFor(sessionId) {
      if (typeof sessionId !== 'string' || !sessionId || !sessionId.isWellFormed() || /[\u0000-\u001f\u007f]/.test(sessionId)) throw new TypeError('createTerminalOpenUrl needs a valid sessionId')
      const resolvedPort = validPort(port)
      const token = newToken()
      sessions.set(sessionId, { token, urls: [] }); prune()
      return { BROWSER: opener, PATH: `${shims}${path.delimiter}${basePath}`, EGDESK_OPEN_URL_ENDPOINT: `http://127.0.0.1:${resolvedPort}/terminal/open-url`,
        EGDESK_OPEN_URL_SESSION: sessionId, EGDESK_OPEN_URL_TOKEN: token }
    },
    accept(payload) {
      const { sessionId, token, url } = payload && typeof payload === 'object' ? payload : {}
      const entry = typeof sessionId === 'string' ? sessions.get(sessionId) : null
      if (!entry || typeof token !== 'string' || !same(token, entry.token)) throw fail('OPEN_URL_REFUSED', 403, 'This terminal session cannot open a card')
      const href = normalizeOpenUrl(url)
      if (!href) throw fail('OPEN_URL_INVALID', 400, 'Only an http(s) address can be opened')
      prune()
      if (entry.urls.some(item => item.url === href)) return { ok: true, duplicate: true }
      if (entry.urls.length >= OPEN_URL_LIMITS.perSession) throw fail('OPEN_URL_BUSY', 429, 'Too many addresses are waiting')
      entry.urls.push({ url: href, at: safeNow() })
      return { ok: true }
    },
    take(sessionId) {
      const entry = sessions.get(sessionId)
      if (!entry || !entry.urls.length) return []
      prune()
      const urls = entry.urls.map(item => item.url); entry.urls = []
      return urls
    },
    forget(sessionId) { sessions.delete(sessionId) },
    size: () => sessions.size,
  }
}
