import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openAgentWikiStore } from './egdesk-wiki-adapter.mjs'
import { guardBridgeRequest } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'
import { hasSymlinkAncestorSync, isPrivateSqliteFile } from './egdesk-private-files.mjs'

const AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const OWNERSHIP_SET = new Set(['personal', 'org'])
const ITEM_TYPE_SET = new Set(['page', 'event'])
// Only during synchronous publication: peers in this module read committed bytes.
const metadataBeforeCommit = new Map()
const META_LOCK_WAIT_BUF = new Int32Array(new SharedArrayBuffer(4))
const TECHNICAL_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bsk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}(?![A-Za-z0-9])/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])/,
  /\bglpat-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
  /\bnpm_[A-Za-z0-9]{20,}(?![A-Za-z0-9])/,
  /\bAIza[0-9A-Za-z_-]{20,}(?![0-9A-Za-z_-])/,
  /\bya29\.[A-Za-z0-9._-]{16,}(?![A-Za-z0-9._-])/,
  /(?<![A-Za-z0-9_./-])1\/\/0[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}={0,2}(?![A-Za-z0-9_=-])/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*(?=\s|$|["'`,;)\]}])/i,
  /(?:^|[\s;"'({[,])(?:set-)?cookie[ \t]*:[ \t]*\S+/i,
  /\b(?:aws_secret_access_key|xox[baprs]-|password\s*[:=]\s*\S{8,})/i,
  /(?<![0-9](?:[kKmM]|만|천|백|억)?)(?:비밀번호|패스워드|비번|암호|인증번호|토큰|인증키|인증 키|API키|API 키|api키|api 키|(?:공인|공동|금융)인증서\s*암호)[ \t]{0,4}[:=][ \t]{0,4}\S{4,}/,
])

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cleanAgentId(raw, fallback = 'agent-main') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim()
  if (!AGENT_ID_RE.test(s)) {
    throw Object.assign(new Error('Invalid agentId'), { code: 'AGENT_WIKI_INVALID_AGENT', httpStatus: 400 })
  }
  return s
}

function cleanOwnership(raw, fallback = 'personal') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (!OWNERSHIP_SET.has(s)) {
    throw Object.assign(new Error('ownership must be personal or org'), { code: 'AGENT_WIKI_INVALID_OWNERSHIP', httpStatus: 400 })
  }
  return s
}

function cleanItemType(raw, fallback = 'page') {
  if (raw === undefined || raw === null || raw === '') return fallback
  const s = String(raw).trim().toLowerCase()
  if (!ITEM_TYPE_SET.has(s)) {
    throw Object.assign(new Error('itemType must be page or event'), { code: 'AGENT_WIKI_INVALID_INPUT', httpStatus: 400 })
  }
  return s
}

/**
 * Philosophy #10 technical secret boundary:
 * Passwords, private keys, and API keys live exclusively in OS/hardware Vault
 * and must NEVER enter Agent Wiki memory (0 bytes stored).
 */
export function containsTechnicalSecret(value, _seen = null, _depth = 0) {
  if (_depth > 32) return false
  if (typeof value === 'string') {
    const normalized = NON_ASCII_RE.test(value) ? fastNfc(value) : value
    return TECHNICAL_SECRET_PATTERNS.some(re => re.test(normalized))
  }
  if (value !== null && typeof value === 'object') {
    const seen = _seen ?? new WeakSet()
    if (seen.has(value)) return false
    seen.add(value)
    if (Array.isArray(value)) {
      return value.some(item => containsTechnicalSecret(item, seen, _depth + 1))
    }
    if (isPlainObject(value)) {
      for (const [k, v] of Object.entries(value)) {
        if (containsTechnicalSecret(k, seen, _depth + 1)) return true
        if (containsTechnicalSecret(v, seen, _depth + 1)) return true
        if (typeof v === 'string' && v.trim() && containsTechnicalSecret(`${k}=${v}`, seen, _depth + 1)) return true
      }
    }
  }
  return false
}

function assertNoTechnicalSecret(payload, context = 'agent-wiki') {
  if (containsTechnicalSecret(payload)) {
    throw Object.assign(
      new Error(`Technical secrets cannot be stored in ${context}; store them in OS Vault instead`),
      { code: 'SECRET_POLICY_VIOLATION', httpStatus: 400 },
    )
  }
}

function readMetadataBytes(filePath) {
  const prior = metadataBeforeCommit.get(path.resolve(filePath))
  if (prior !== undefined) return prior
  try { return fs.readFileSync(filePath) } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

function readJsonFileSafe(filePath, fallback) {
  try {
    const bytes = readMetadataBytes(filePath)
    return bytes === null ? fallback : JSON.parse(bytes)
  } catch {
    return fallback
  }
}

function checkPublicationFile(current, written) {
  if (current.dev !== written.dev || current.ino !== written.ino || current.nlink !== 1n) {
    throw new Error('Agent Wiki metadata changed during rollback')
  }
}

function unlinkPublicationFile(file, written) {
  function remove() {
    checkPublicationFile(fs.lstatSync(file, { bigint: true }), written)
    fs.unlinkSync(file)
  }
  try { remove() } catch (err) {
    if (err.code !== 'EBUSY') throw err
    remove()
  }
}

function safeSlice(text, limit) {
  const s = String(text ?? '')
  if (s.length <= limit) return s
  let end = limit
  if (end > 0 && end < s.length) {
    const hi = s.charCodeAt(end - 1)
    const lo = s.charCodeAt(end)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) end -= 1
  }
  return s.slice(0, end)
}

function writeJsonFileAtomic(filePath, data) {
  const parentDir = path.dirname(path.resolve(filePath))
  if (hasSymlinkAncestorSync(parentDir)) {
    throw new Error('Agent Wiki directory must not be a symbolic link')
  }
  let existingParent = null
  try { existingParent = fs.lstatSync(parentDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existingParent && (existingParent.isSymbolicLink() || !existingParent.isDirectory())) {
    throw new Error('Agent Wiki directory must not be a symbolic link')
  }
  if (!existingParent) {
    fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(parentDir)) {
      throw new Error('Agent Wiki directory must not be a symbolic link')
    }
  }
  const tmpPath = filePath + '.' + randomUUID() + '.tmp'
  const fd = fs.openSync(tmpPath, 'wx', 0o600)
  let written
  try {
    try {
      written = fs.fstatSync(fd, { bigint: true })
      fs.writeFileSync(fd, JSON.stringify(data, null, 2) + '\n')
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(tmpPath, filePath)
    return written
  } catch (error) {
    if (written) {
      try { unlinkPublicationFile(tmpPath, written) } catch (cleanup) {
        // A busy failed publish must not retain IDs that could be forgotten later.
        if (cleanup.code !== 'ENOENT') restoreMetadata({ file: tmpPath, prior: Buffer.alloc(0), written })
      }
    }
    throw error
  }
}

// Recovery does not depend on a second allocation or rename. Verify the inode
// before restoring so a replacement from another writer is left alone.
function restoreMetadata({ file, prior, written, empty }) {
  let removalError
  if (prior === null) {
    try { return unlinkPublicationFile(file, written) } catch (err) {
      if (err.code === 'ENOENT') return
      // Even if an originally absent file cannot be removed, do not leave a
      // false audit or promotion behind. Report incomplete recovery below.
      removalError = err
      prior = Buffer.from(empty)
    }
  }
  const fd = fs.openSync(file, fs.constants.O_RDWR | fs.constants.O_NOFOLLOW)
  try {
    checkPublicationFile(fs.fstatSync(fd, { bigint: true }), written)
    if (prior.length) fs.writeFileSync(fd, prior)
    fs.ftruncateSync(fd, prior.length)
  } finally { fs.closeSync(fd) }
  if (removalError) throw removalError
}

function normalizeSourceRefString(sourceRef) {
  if (typeof sourceRef === 'string') return sourceRef.trim()
  if (!isPlainObject(sourceRef)) return ''
  return String(sourceRef.uri || sourceRef.path || sourceRef.ref || sourceRef.id || '').trim()
}

const MAX_OPEN_WIKI_STORES = 16
const NON_ASCII_RE = /[^\x00-\x7F]/
const LONG_COMBINING_RUN_RE = /\p{Mn}{129,}/gu
const cccPairCache = new Map()
const cccNonZeroCache = new Map()
const nfdExpandCache = new Map()
const nfcKnownNormalizedSet = new Set()

function getNfdExpanded(ch) {
  let exp = nfdExpandCache.get(ch)
  if (exp !== undefined) return exp
  exp = [...ch.normalize('NFD')]
  if (nfdExpandCache.size > 2048) nfdExpandCache.clear()
  nfdExpandCache.set(ch, exp)
  return exp
}

function hasNonZeroCcc(ch) {
  let v = cccNonZeroCache.get(ch)
  if (v !== undefined) return v
  // U+0345 has CCC=240 (the maximum non-zero CCC in Unicode): any NFD singleton ch has CCC > 0 iff
  // ch === '\u0345' or ICU swaps U+0345 past ch under NFD! CCC===0 starters act as ordering barriers.
  v = ch === '\u0345' || (`\u0345${ch}`).normalize('NFD') === `${ch}\u0345`
  if (cccNonZeroCache.size > 2048) cccNonZeroCache.clear()
  cccNonZeroCache.set(ch, v)
  return v
}

function cmpCccPair(a, b) {
  if (a === b) return 0
  const key = a + b
  let v = cccPairCache.get(key)
  if (v !== undefined) return v
  if (key.normalize('NFD') === b + a) v = 1
  else v = (b + a).normalize('NFD') === key ? -1 : 0
  if (cccPairCache.size > 4096) cccPairCache.clear()
  cccPairCache.set(key, v)
  return v
}

function fastNfc(s) {
  if (!NON_ASCII_RE.test(s)) return s
  if (s.length > 128 && nfcKnownNormalizedSet.has(s)) return s
  let pre = s
  // Pre-order pathological >128-mark combining runs in O(K log K) stable TimSort (respecting CCC=0 starter barriers),
  // with O(K) zero-alloc charCode fast-skip so already-ordered runs (e.g. \u0323*8000\u0301*8000) return in ~0.02ms!
  if (s.length > 128 && LONG_COMBINING_RUN_RE.test(s)) {
    LONG_COMBINING_RUN_RE.lastIndex = 0
    pre = s.replace(LONG_COMBINING_RUN_RE, (run) => {
      const rLen = run.length
      let prevCode = -1
      let prevC = null
      let needsWork = false
      for (let i = 0; i < rLen; i += 1) {
        const cc = run.charCodeAt(i)
        if (cc === prevCode) continue
        if (cc >= 0xD800 && cc <= 0xDFFF) { needsWork = true; break }
        prevCode = cc
        const ch = run[i]
        const exp = getNfdExpanded(ch)
        if (exp.length !== 1 || exp[0] !== ch) { needsWork = true; break }
        if (hasNonZeroCcc(ch)) {
          if (prevC !== null && cmpCccPair(prevC, ch) > 0) { needsWork = true; break }
          prevC = ch
        } else {
          prevC = null
        }
      }
      if (!needsWork) return run
      let out = ''
      let seg = []
      for (const ch of run) {
        const exp = getNfdExpanded(ch)
        for (let i = 0; i < exp.length; i += 1) {
          const c = exp[i]
          if (hasNonZeroCcc(c)) {
            seg.push(c)
          } else {
            if (seg.length > 1) seg.sort(cmpCccPair)
            if (seg.length > 0) {
              out += seg.join('')
              seg = []
            }
            out += c
          }
        }
      }
      if (seg.length > 1) seg.sort(cmpCccPair)
      if (seg.length > 0) out += seg.join('')
      return out
    })
  }
  const res = pre.normalize('NFC')
  if (res.length > 128) {
    if (nfcKnownNormalizedSet.size >= 64) nfcKnownNormalizedSet.clear()
    nfcKnownNormalizedSet.add(res)
  }
  return res
}

function trimAsciiC0AndSpace(raw) {
  const s = String(raw || '')
  let start = 0
  let end = s.length
  while (start < end && s.charCodeAt(start) <= 0x20) start += 1
  while (end > start && s.charCodeAt(end - 1) <= 0x20) end -= 1
  return s.slice(start, end)
}

function stripTrailingDots(raw) {
  const s = String(raw || '')
  let end = s.length
  while (end > 0 && s.charCodeAt(end - 1) === 46) end -= 1
  return end === s.length ? s : s.slice(0, end)
}

function normalizeMailtoRecipient(raw, hostCache = null) {
  const cleaned = trimAsciiC0AndSpace(String(raw || '').replace(/[\t\r\n]/g, '')).toLowerCase()
  const atIdx = cleaned.lastIndexOf('@')
  if (atIdx < 0) return cleaned
  const local = cleaned.slice(0, atIdx)
  const rawDomain = cleaned.slice(atIdx + 1)
  const domain = rawDomain ? normalizeAclHost(rawDomain, 'mailto-domain', hostCache) : ''
  return `${local}@${domain}`
}

function escapeMailtoStructuralDelims(str, includeComma = false) {
  let out = String(str || '')
    .replace(/#/g, '%23')
    .replace(/\?/g, '%3f')
    .replace(/&/g, '%26')
    .replace(/=/g, '%3d')
  if (includeComma) out = out.replace(/,/g, '%2c')
  return out
}

function splitMailtoCommaList(str) {
  // Exact RFC 5322 quoted-local-part aware comma splitter:
  // Keeps commas intact ONLY inside a syntactically valid RFC 5322 quoted local-part
  // ("..."@domain with no unescaped '"' in the domain before the next ','/EOF).
  // Any malformed, unclosed, or misplaced quote (odd OR even count, e.g. bob@x",alice@y,carol@z"
  // or "bob@x,alice@y,"foo,bar"@z,"w) falls back to literal ',' splitting for that token ONLY,
  // never swallowing subsequent recipients and never retroactively corrupting earlier valid tokens!
  const out = []
  const n = str.length
  let start = 0
  while (start <= n) {
    let tokStart = start
    while (tokStart < n && (str.charCodeAt(tokStart) === 32 || str.charCodeAt(tokStart) === 9)) {
      tokStart += 1
    }
    if (tokStart < n && str.charCodeAt(tokStart) === 34) {
      // Scan for matching unescaped closing '"'
      let closeIdx = -1
      let escaped = false
      for (let i = tokStart + 1; i < n; i += 1) {
        const c = str.charCodeAt(i)
        if (escaped) { escaped = false; continue }
        if (c === 92) { escaped = true; continue }
        if (c === 34) { closeIdx = i; break }
      }
      if (closeIdx > tokStart && closeIdx + 1 < n && str.charCodeAt(closeIdx + 1) === 64) {
        const nextComma = str.indexOf(',', closeIdx + 2)
        const end = nextComma < 0 ? n : nextComma
        const domainPart = str.slice(closeIdx + 2, end)
        if (domainPart.length > 0 && !domainPart.includes('"')) {
          out.push(str.slice(start, end))
          if (nextComma < 0) break
          start = nextComma + 1
          continue
        }
      }
    }
    const nextComma = str.indexOf(',', start)
    if (nextComma < 0) {
      out.push(str.slice(start))
      break
    }
    out.push(str.slice(start, nextComma))
    start = nextComma + 1
  }
  return out
}

function decodeMailtoValue(raw, { cleanCtrl, skipDecode = false, stripInvalidPercent = false, stripControls = false }) {
  const s = String(raw || '')
  if (stripInvalidPercent && s.includes('%')) {
    const { tokens } = analyzePercentDecodeDepths(s, { stripInvalidPercent: true, stripControls })
    let out = ''
    for (let i = 0; i < tokens.length; i += 1) out += tokens[i].ch
    return cleanCtrl(fastNfc(out))
  }
  // Opaque mailto: URIs always decode with metaMode='decode-all' (path slash/backslash preservation does not apply,
  // so RFC 5322 escaped quotes %5c" decode cleanly to \" inside quoted local-parts!).
  return cleanCtrl(skipDecode ? fastNfc(s) : safeDecodeUriSegment(s, { metaMode: 'decode-all', stripControls }))
}

function normalizeMailtoBody(rawBody, { cleanCtrl, skipDecode = false, stripInvalidPercent = false, stripControls = false, hostCache = null }) {
  const cache = hostCache || new Map()
  const decodeVal = (s) => decodeMailtoValue(s, { cleanCtrl, skipDecode, stripInvalidPercent, stripControls })
  // Split strictly on RAW RFC 6068 structural delimiters (#, ?, &, =) BEFORE percent-decoding
  // so encoded %23/%3F/%26/%3D inside recipients or ?subject= never truncate headers or synthesize fake cc=,
  // while splitting comma-delimited address lists AFTER percent-decoding so %2C multi-recipients (URLSearchParams) are caught.
  const hIdx = rawBody.indexOf('#')
  const beforeHash = hIdx >= 0 ? rawBody.slice(0, hIdx) : rawBody
  const rawFrag = hIdx >= 0 ? rawBody.slice(hIdx + 1) : null
  const qIdx = beforeHash.indexOf('?')
  const rawAddrPart = qIdx >= 0 ? beforeHash.slice(0, qIdx) : beforeHash
  const rawQueryPart = qIdx >= 0 ? beforeHash.slice(qIdx + 1) : null

  const normAddrs = splitMailtoCommaList(decodeVal(rawAddrPart))
    .map(part => escapeMailtoStructuralDelims(normalizeMailtoRecipient(part, cache), true))
    .join(',')

  let queryOut = ''
  if (rawQueryPart !== null) {
    const pairs = rawQueryPart.split('&').map(pair => {
      const eqIdx = pair.indexOf('=')
      if (eqIdx < 0) return escapeMailtoStructuralDelims(decodeVal(pair).toLowerCase(), false)
      const rawKey = pair.slice(0, eqIdx)
      const rawVal = pair.slice(eqIdx + 1)
      const key = trimAsciiC0AndSpace(decodeVal(rawKey)).toLowerCase()
      const safeKey = escapeMailtoStructuralDelims(key, false)
      if (key === 'to' || key === 'cc' || key === 'bcc') {
        const vals = splitMailtoCommaList(decodeVal(rawVal))
          .map(v => escapeMailtoStructuralDelims(normalizeMailtoRecipient(v, cache), true))
          .join(',')
        return `${safeKey}=${vals}`
      }
      return `${safeKey}=${escapeMailtoStructuralDelims(decodeVal(rawVal).toLowerCase(), false)}`
    })
    queryOut = `?${pairs.join('&')}`
  }

  const fragOut = rawFrag !== null ? `#${decodeVal(rawFrag).toLowerCase()}` : ''
  return `${normAddrs}${queryOut}${fragOut}`
}

function isGuardedMetaHex(hexLower, metaMode) {
  if (metaMode === 'decode-all') return false
  if (hexLower === '2e') return true
  if (metaMode === 'preserve-all') return hexLower === '2f' || hexLower === '5c'
  if (metaMode === 'preserve-slash-decode-backslash') return hexLower === '2f'
  if (metaMode === 'preserve-backslash-decode-slash') return hexLower === '5c'
  return false
}

function hexDigitValue(c) {
  if (c >= 48 && c <= 57) return c - 48
  if (c >= 65 && c <= 70) return c - 55
  if (c >= 97 && c <= 102) return c - 87
  return -1
}

function isHexDigitCode(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102)
}

function isPercentHexAt(str, i) {
  return i + 2 < str.length
    && str.charCodeAt(i) === 37
    && isHexDigitCode(str.charCodeAt(i + 1))
    && isHexDigitCode(str.charCodeAt(i + 2))
}

/**
 * Exact RFC 3629 single-codepoint UTF-8 percent decoder at index i.
 * Inspects the leading byte to determine exact expected UTF-8 byte length (1..4),
 * making greedy multi-ASCII swallowing (e.g. %74%2f%2e%2e -> 't/..') impossible.
 */
function decodeSingleUtf8At(str, i) {
  if (i + 2 >= str.length || str.charCodeAt(i) !== 37) return { ok: false, span: 1, b0: -1 }
  const h1 = hexDigitValue(str.charCodeAt(i + 1))
  const h2 = hexDigitValue(str.charCodeAt(i + 2))
  if (h1 < 0 || h2 < 0) return { ok: false, span: 1, b0: -1 }
  const b0 = (h1 << 4) | h2
  // Fast-path single-byte ASCII (0x00..0x7F): zero slice/parseInt/decodeURIComponent overhead!
  if (b0 < 0x80) return { ok: true, ch: String.fromCharCode(b0), span: 3, byteLen: 1, b0 }
  let expectedLen = 0
  if (b0 >= 0xC2 && b0 <= 0xDF) expectedLen = 2
  else if (b0 >= 0xE0 && b0 <= 0xEF) expectedLen = 3
  else if (b0 >= 0xF0 && b0 <= 0xF4) expectedLen = 4
  else return { ok: false, span: 3, b0 }

  const span = expectedLen * 3
  if (i + span > str.length) return { ok: false, span: 3, b0 }
  for (let k = 1; k < expectedLen; k += 1) {
    const pos = i + k * 3
    if (!isPercentHexAt(str, pos)) return { ok: false, span: 3, b0 }
    const bk = parseInt(str.slice(pos + 1, pos + 3), 16)
    if (bk < 0x80 || bk > 0xBF) return { ok: false, span: 3, b0 }
  }
  const slice = str.slice(i, i + span)
  try {
    const ch = decodeURIComponent(slice)
    if (Array.from(ch).length === 1) {
      return { ok: true, ch, span, byteLen: expectedLen, b0 }
    }
  } catch {}
  return { ok: false, span: 3, b0 }
}

function isSingleHexChar(tok) {
  return typeof tok === 'string' && tok.length === 1 && isHexDigitCode(tok.charCodeAt(0))
}

/**
 * Exact O(N) single-pass right-to-left pushdown-automaton percent fixpoint decoder.
 * Mathematically provable O(N) worst-case time & space (every reduction strictly shrinks the stack):
 * - Eliminates cascading-hex DoS ('%'*P + '3'*(P+1), '%66', '%44') and arbitrary-depth %25 chains
 * - Exact RFC 3629 1..4-byte UTF-8 dispatch (zero greedy multi-byte smash)
 * - Supports all 5 path-meta guard modes ('preserve-all', 'preserve-dots',
 *   'preserve-slash-decode-backslash', 'preserve-backslash-decode-slash', 'decode-all')
 * - Decodes standalone %25 before non-hex (including separate %2f/%2e) to literal '%'
 */
function safeDecodeUriSegment(raw, { metaMode = 'decode-all', stripControls = false } = {}) {
  const str = String(raw || '')
  if (!str) return ''
  if (!str.includes('%')) return fastNfc(stripControls ? str.replace(/[\t\r\n]/g, '') : str)
  const guarded = metaMode !== 'decode-all'
  const decodeBackslash = metaMode === 'preserve-dots' || metaMode === 'preserve-slash-decode-backslash'
  // Stack holds tokens in reverse order (top of stack === next char to the right in the string)
  const stack = []

  const tryReducePercentOnStack = () => {
    // Reduces a newly encountered '%' against top of `stack` in O(1) amortized time (zero-alloc integer hex decode)
    while (true) {
      const len = stack.length
      if (len < 2) { stack.push('%'); return }
      const s1 = stack[len - 1]
      const s2 = stack[len - 2]
      if (s1.length !== 1 || s2.length !== 1) { stack.push('%'); return }
      const v1 = hexDigitValue(s1.charCodeAt(0))
      const v2 = hexDigitValue(s2.charCodeAt(0))
      if (v1 < 0 || v2 < 0) { stack.push('%'); return }
      const b0 = (v1 << 4) | v2
      if (guarded && (b0 === 0x2E || (b0 === 0x2F && (metaMode === 'preserve-all' || metaMode === 'preserve-slash-decode-backslash')) || (b0 === 0x5C && (metaMode === 'preserve-all' || metaMode === 'preserve-backslash-decode-slash')))) {
        const h1 = stack.pop()
        const h2 = stack.pop()
        // Push as single opaque multi-char guarded token so standalone %25 before it decodes to '%'
        stack.push(`%${h1}${h2}`)
        return
      }
      if (b0 === 0x25) {
        // Scan down consecutive ('2','5') single-char pairs on stack (each char is popped or merged once -> O(N) total)
        let cursor = len - 2
        while (cursor >= 2 && stack[cursor - 1] === '2' && stack[cursor - 2] === '5') {
          cursor -= 2
        }
        let hasTwoHexAfter = false
        let tailByte = -1
        if (cursor >= 2 && stack[cursor - 1].length === 1 && stack[cursor - 2].length === 1) {
          const tv1 = hexDigitValue(stack[cursor - 1].charCodeAt(0))
          const tv2 = hexDigitValue(stack[cursor - 2].charCodeAt(0))
          if (tv1 >= 0 && tv2 >= 0) {
            hasTwoHexAfter = true
            tailByte = (tv1 << 4) | tv2
          }
        }
        // Genuine %25+meta chains ALWAYS have raw single hex chars at cursor; opaque '%2f' on stack is a separate escape!
        const precedesGuarded = guarded && hasTwoHexAfter && (
          tailByte === 0x2E
          || (tailByte === 0x2F && (metaMode === 'preserve-all' || metaMode === 'preserve-slash-decode-backslash'))
          || (tailByte === 0x5C && (metaMode === 'preserve-all' || metaMode === 'preserve-backslash-decode-slash'))
        )
        if (precedesGuarded) {
          let combined = '%'
          while (stack.length > cursor) combined += stack.pop()
          combined += stack.pop() + stack.pop()
          stack.push(combined)
          return
        }
        if (hasTwoHexAfter) {
          // Non-meta %25...XX -> drop all intermediate '2','5' pairs and re-reduce '%' against XX!
          stack.length = cursor
          continue
        }
        // Standalone %25 (or %2525...) before non-hex (including separate %2f/%2e) -> emit literal '%'
        stack.length = cursor
        stack.push('%')
        return
      }
      // Decode single RFC 3629 UTF-8 codepoint starting at b0
      if (b0 < 0x80) {
        stack.pop()
        stack.pop()
        if (stripControls && (b0 === 0x09 || b0 === 0x0A || b0 === 0x0D)) {
          // Single-pass O(N) fixpoint control removal: drop decoded \t/\r/\n immediately on stack!
          return
        }
        stack.push((decodeBackslash && b0 === 0x5C) ? '/' : String.fromCharCode(b0))
        return
      }
      let expectedLen = 0
      if (b0 >= 0xC2 && b0 <= 0xDF) expectedLen = 2
      else if (b0 >= 0xE0 && b0 <= 0xEF) expectedLen = 3
      else if (b0 >= 0xF0 && b0 <= 0xF4) expectedLen = 4
      else {
        // Invalid UTF-8 lead byte (e.g. %C0, %FF, %80) -> keep literal '%'
        stack.push('%')
        return
      }
      // Multibyte UTF-8 (2..4 bytes): verify (expectedLen - 1) continuation '%HH' triples directly below h1, h2
      const neededStack = 2 + (expectedLen - 1) * 3
      if (len < neededStack) {
        stack.push('%')
        return
      }
      let slice = `%${stack[len - 1]}${stack[len - 2]}`
      let ok = true
      for (let k = 1; k < expectedLen; k += 1) {
        const baseIdx = len - 2 - k * 3
        const pTok = stack[baseIdx + 2]
        const k1 = stack[baseIdx + 1]
        const k2 = stack[baseIdx]
        if (pTok !== '%' || !isSingleHexChar(k1) || !isSingleHexChar(k2)) {
          ok = false
          break
        }
        const bk = parseInt(`${k1}${k2}`, 16)
        if (bk < 0x80 || bk > 0xBF) {
          ok = false
          break
        }
        slice += `%${k1}${k2}`
      }
      if (!ok) {
        stack.push('%')
        return
      }
      let decoded = null
      try {
        const candidate = decodeURIComponent(slice)
        if (Array.from(candidate).length === 1) decoded = candidate
      } catch {}
      if (decoded === null) {
        stack.push('%')
        return
      }
      stack.length = len - neededStack
      stack.push(decoded)
      return
    }
  }

  const lastPct = str.lastIndexOf('%')
  // Scan past ALL trailing hex digits (and raw controls when stripControls=true!) after lastPct
  let tailStart = lastPct + 1
  while (tailStart < str.length) {
    const tc = str.charCodeAt(tailStart)
    if (hexDigitValue(tc) >= 0 || (stripControls && (tc === 9 || tc === 10 || tc === 13))) {
      tailStart += 1
    } else {
      break
    }
  }
  let trailingLiteral = tailStart < str.length ? str.slice(tailStart) : ''
  if (stripControls && trailingLiteral) trailingLiteral = trailingLiteral.replace(/[\t\r\n]/g, '')
  for (let i = tailStart - 1; i >= 0; i -= 1) {
    const ch = str[i]
    if (stripControls && (ch === '\t' || ch === '\r' || ch === '\n')) continue
    if (ch === '%') {
      tryReducePercentOnStack()
    } else {
      stack.push(ch)
    }
  }

  let out = ''
  for (let i = stack.length - 1; i >= 0; i -= 1) out += stack[i]
  if (trailingLiteral) out += trailingLiteral
  return fastNfc(out)
}

/**
 * Pure O(N) char-code invalid-percent stripper (zero regex calls, layer-invariant):
 * removes only invalid UTF-8 percent bytes (%FF, %C0, %80, overlong %E0%80%AF, lone %C3)
 * while keeping all valid %HH escapes (%25, %2f, %5c, %2e, UTF-8) untouched.
 */
function stripInvalidPercentFast(str) {
  if (!str) return { text: str, strippedAny: false }
  const firstPct = str.indexOf('%')
  if (firstPct < 0) return { text: str, strippedAny: false }
  let out = firstPct > 0 ? str.slice(0, firstPct) : ''
  let i = firstPct
  let strippedAny = false
  const n = str.length
  while (i < n) {
    if (str.charCodeAt(i) !== 37) {
      const nextPct = str.indexOf('%', i)
      if (nextPct < 0) {
        out += str.slice(i)
        break
      }
      out += str.slice(i, nextPct)
      i = nextPct
      continue
    }
    if (isPercentHexAt(str, i)) {
      const res = decodeSingleUtf8At(str, i)
      if (res.ok) {
        out += str.slice(i, i + res.span)
        i += res.span
      } else {
        strippedAny = true
        i += res.span
      }
      continue
    }
    out += '%'
    i += 1
  }
  return { text: out, strippedAny }
}

const DEPTH_TRACKED_META_HEX = new Map([
  ['/', '2f'],
  ['\\', '5c'],
  ['.', '2e'],
  ['\t', '09'],
  ['\n', '0a'],
  ['\r', '0d'],
  [':', '3a'],
  ['?', '3f'],
  ['#', '23'],
  ['@', '40'],
  ['|', '7c'],
])

const PRESERVE_AFTER_WHATWG_HEX = new Set([
  '25', '2f', '5c', '2e', '09', '0a', '0d', '3a', '3f', '23', '40', '7c',
])

/**
 * Single-pass O(N) decoder for skipDecode=true AFTER WHATWG new URL():
 * decodes ONLY non-meta percent-encodings re-introduced by new URL() (UTF-8 Korean/Unicode,
 * spaces %20, quotes %22, etc.) while preserving %25 and all 11 DEPTH_TRACKED_META_HEX escapes.
 */
function decodeWhatwgReencodedOnly(str) {
  if (!str) return ''
  const firstPct = str.indexOf('%')
  if (firstPct < 0) return fastNfc(str)
  let out = firstPct > 0 ? str.slice(0, firstPct) : ''
  let i = firstPct
  const n = str.length
  while (i < n) {
    if (str.charCodeAt(i) !== 37) {
      const nextPct = str.indexOf('%', i)
      if (nextPct < 0) {
        out += str.slice(i)
        break
      }
      out += str.slice(i, nextPct)
      i = nextPct
      continue
    }
    if (isPercentHexAt(str, i)) {
      const hexLower = str.slice(i + 1, i + 3).toLowerCase()
      if (PRESERVE_AFTER_WHATWG_HEX.has(hexLower)) {
        out += str.slice(i, i + 3)
        i += 3
        continue
      }
      const res = decodeSingleUtf8At(str, i)
      if (res.ok) {
        out += res.ch
        i += res.span
        continue
      }
    }
    out += '%'
    i += 1
  }
  return fastNfc(out)
}

/**
 * Exact O(N) Depth-Tracked Right-to-Left Pushdown Automaton:
 * - Computes each final reduced token along with its exact reverse-proxy unlock depth `d`
 * - In stripInvalidPercent=true mode, strips unconsumable orphan UTF-8 continuation triples
 *   (%80..%BF) immediately in O(1) amortized stack time (Case A: % + orphanCont, Case B: % + hex + orphanCont),
 *   eliminating ANY round cap for arbitrarily nested %258...0 payloads while keeping valid UTF-8 intact.
 * - Sets hadInvalid=true ONLY when genuine invalid bytes or unconsumed orphanCont tokens remain
 *   (so valid percent-encoded Korean/Unicode/emoji URLs never trigger a redundant second pass!).
 */
function isRfc3986UnreservedNonDotByte(b) {
  return (b >= 0x41 && b <= 0x5A) // A-Z
    || (b >= 0x61 && b <= 0x7A)   // a-z
    || (b >= 0x30 && b <= 0x39)   // 0-9
    || b === 0x2D || b === 0x5F || b === 0x7E // - _ ~
}

function analyzePercentDecodeDepths(raw, { stripInvalidPercent = false, stripControls = false } = {}) {
  const str = String(raw || '')
  let hadInvalid = false
  let decodedNonAscii = false
  let droppedAnyCtrl = false
  const stack = [] // { ch: string, d: number, h: number, m: string, orphanCont?: boolean }

  const reducePercent = (initDepth) => {
    let pDepth = initDepth
    let pHops = initDepth
    while (true) {
      const len = stack.length
      // O(1) amortized orphanCont elimination in stripInvalidPercent mode:
      // Case A: '%' directly precedes an orphanCont triple (%80..%BF) -> cannot be a valid UTF-8 lead byte -> pop triple!
      if (stripInvalidPercent && len >= 3 && stack[len - 1].orphanCont) {
        hadInvalid = true
        stack.length = len - 3
        continue
      }
      // Case B: '%' + single hex char + orphanCont triple (e.g. %8%800 or %7%802) -> lead byte needs 2 hex digits -> pop triple!
      if (stripInvalidPercent && len >= 4 && isSingleHexChar(stack[len - 1].ch) && stack[len - 2].orphanCont) {
        hadInvalid = true
        const savedHex = stack[len - 1]
        stack.length = len - 4
        stack.push(savedHex)
        continue
      }
      if (len < 2 || !isSingleHexChar(stack[len - 1].ch) || !isSingleHexChar(stack[len - 2].ch)) {
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '' })
        return
      }
      const t1 = stack[len - 1]
      const t2 = stack[len - 2]
      const hexLower = `${t1.ch}${t2.ch}`.toLowerCase()
      if (hexLower === '25') {
        stack.pop()
        stack.pop()
        pDepth = Math.max(pDepth, t1.d, t2.d) + 1
        pHops = Math.max(pHops, t1.h, t2.h) + 1
        continue
      }
      const b0 = parseInt(hexLower, 16)
      let expectedLen = 0
      if (b0 < 0x80) expectedLen = 1
      else if (b0 >= 0xC2 && b0 <= 0xDF) expectedLen = 2
      else if (b0 >= 0xE0 && b0 <= 0xEF) expectedLen = 3
      else if (b0 >= 0xF0 && b0 <= 0xF4) expectedLen = 4
      else if (b0 >= 0x80 && b0 <= 0xBF) {
        // Keep UTF-8 continuation bytes on stack until a valid lead byte to the left may consume them;
        // do NOT set hadInvalid yet (valid %C3%A9 / %EA%B8%B0%EB%B0%80 will consume this triple cleanly!).
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '', orphanCont: true })
        return
      } else {
        hadInvalid = true
        if (stripInvalidPercent) {
          stack.pop()
          stack.pop()
          return
        }
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '' })
        return
      }
      if (expectedLen === 1) {
        stack.pop()
        stack.pop()
        if (stripControls && (b0 === 0x09 || b0 === 0x0A || b0 === 0x0D)) {
          droppedAnyCtrl = true
          return
        }
        const ch = String.fromCharCode(b0)
        const nextD = Math.max(pDepth, t1.d, t2.d) + 1
        // RFC 3986 Sec 6.2.2.2 unreserved chars (e.g. %65='e', %32='2', %35='5') decode at hop 0 without adding a %25 hop!
        const nextH = isRfc3986UnreservedNonDotByte(b0)
          ? Math.max(pHops, t1.h, t2.h)
          : Math.max(pHops, t1.h, t2.h) + 1
        const m = DEPTH_TRACKED_META_HEX.get(ch) || ''
        stack.push({ ch, d: nextD, h: nextH, m })
        return
      }
      const neededStack = 2 + (expectedLen - 1) * 3
      if (len < neededStack) {
        hadInvalid = true
        if (stripInvalidPercent) {
          stack.pop()
          stack.pop()
          return
        }
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '' })
        return
      }
      let slice = `%${t1.ch}${t2.ch}`
      let maxD = Math.max(pDepth, t1.d, t2.d)
      let maxH = Math.max(pHops, t1.h, t2.h)
      let ok = true
      for (let k = 1; k < expectedLen; k += 1) {
        const baseIdx = len - 2 - k * 3
        const pTok = stack[baseIdx + 2]
        const k1 = stack[baseIdx + 1]
        const k2 = stack[baseIdx]
        if (pTok.ch !== '%' || !isSingleHexChar(k1.ch) || !isSingleHexChar(k2.ch)) {
          ok = false
          break
        }
        const bk = parseInt(`${k1.ch}${k2.ch}`, 16)
        if (bk < 0x80 || bk > 0xBF) {
          ok = false
          break
        }
        if (pTok.d > maxD) maxD = pTok.d
        if (k1.d > maxD) maxD = k1.d
        if (k2.d > maxD) maxD = k2.d
        if (pTok.h > maxH) maxH = pTok.h
        if (k1.h > maxH) maxH = k1.h
        if (k2.h > maxH) maxH = k2.h
        slice += `%${k1.ch}${k2.ch}`
      }
      if (!ok) {
        hadInvalid = true
        if (stripInvalidPercent) {
          stack.pop()
          stack.pop()
          return
        }
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '' })
        return
      }
      let decoded = null
      try {
        const candidate = decodeURIComponent(slice)
        if (Array.from(candidate).length === 1) decoded = candidate
      } catch {}
      if (decoded === null) {
        hadInvalid = true
        if (stripInvalidPercent) {
          stack.pop()
          stack.pop()
          return
        }
        stack.push({ ch: '%', d: pDepth, h: pHops, m: '' })
        return
      }
      stack.length = len - neededStack
      decodedNonAscii = true
      stack.push({ ch: decoded, d: maxD + 1, h: maxH + 1, m: '' })
      return
    }
  }

  for (let i = str.length - 1; i >= 0; i -= 1) {
    const ch = str[i]
    if (stripControls && (ch === '\t' || ch === '\r' || ch === '\n')) {
      droppedAnyCtrl = true
      continue
    }
    if (ch === '%') {
      reducePercent(0)
    } else {
      stack.push({ ch, d: 0, h: 0, m: '' })
    }
  }
  stack.reverse()

  // Check if any unconsumed orphanCont triple survived after the full scan
  let hasUnconsumedOrphan = false
  for (let i = 0; i < stack.length; i += 1) {
    if (stack[i].orphanCont) {
      hasUnconsumedOrphan = true
      hadInvalid = true
      break
    }
  }

  if (stripInvalidPercent && hasUnconsumedOrphan) {
    const cleaned = []
    for (let i = 0; i < stack.length; i += 1) {
      if (stack[i].orphanCont && i + 2 < stack.length) {
        i += 2
        continue
      }
      cleaned.push(stack[i])
    }
    return { tokens: cleaned, hadInvalid, decodedNonAscii, droppedAnyCtrl }
  }
  return { tokens: stack, hadInvalid, decodedNonAscii, droppedAnyCtrl }
}

const CLEAN_ASCII_DNS_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/
// WHATWG URL Section 3.5: a domain ending in a numeric or 0x[0-9a-f]* label invokes the IPv4 parser
const ENDS_IN_IPV4_LABEL_RE = /(?:^|\.)(?:\d+|0x[0-9a-f]*)$/
// Strictly WHATWG forbidden domain code points (keeps valid host chars like '{', '}', '`', '"' so IDNA/UTS#46 still runs!)
const INVALID_NON_IPV6_HOST_RE = /[\x00-\x20#%/:<>?@[\\\]^|\x7f]/
// UTS#46 / IDNA disallowed non-ASCII code points (controls, surrogates, private-use, unassigned like U+FF00,
// Unicode spaces like U+00A0/U+3000, and fullwidth forbidden ASCII domain delimiters) - zero TypeError storms!
const INVALID_NON_ASCII_HOST_RE = /[\p{Cc}\p{Cs}\p{Co}\p{Cn}\p{Zs}\uFF03\uFF05\uFF0F\uFF1A\uFF1C\uFF1E\uFF1F\uFF20\uFF3B\uFF3C\uFF3D\uFF3E\uFF5C]/u

/**
 * Zero-throw WHATWG Section 3.5 IPv4 canonicalizer:
 * - Handles decimal, octal, hex, empty '0x' (= 0), and 1..4-part shorthand (127.0x.0x.1 -> 127.0.0.1, 0x -> 0.0.0.0).
 * - Rejects invalid octal (080..084999) and >32-bit overflow WITHOUT throwing V8 TypeErrors!
 */
function parseWhatwgIpv4Fast(host) {
  const parts = host.split('.')
  if (parts.length === 0 || parts.length > 4) return null
  const nums = []
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (!part) return null
    let val = 0
    if (part.startsWith('0x')) {
      const hex = part.slice(2)
      if (hex.length > 0) {
        if (!/^[0-9a-f]+$/.test(hex)) return null
        val = Number.parseInt(hex, 16)
      }
    } else if (part.length > 1 && part.charCodeAt(0) === 48) {
      if (!/^[0-7]+$/.test(part)) return null
      val = Number.parseInt(part, 8)
    } else {
      if (!/^[0-9]+$/.test(part)) return null
      val = Number.parseInt(part, 10)
    }
    if (!Number.isSafeInteger(val) || val < 0) return null
    nums.push(val)
  }
  const lastLimit = 256 ** (5 - nums.length)
  if (nums[nums.length - 1] >= lastLimit) return null
  for (let i = 0; i < nums.length - 1; i += 1) {
    if (nums[i] >= 256) return null
  }
  let ipv4 = nums[nums.length - 1]
  for (let i = 0; i < nums.length - 1; i += 1) {
    ipv4 += nums[i] * (256 ** (3 - i))
  }
  return `${(ipv4 >>> 24) & 255}.${(ipv4 >>> 16) & 255}.${(ipv4 >>> 8) & 255}.${ipv4 & 255}`
}

/**
 * Zero-throw WHATWG Section 3.6 IPv6 parser & RFC 5952 serializer:
 * eliminates ALL V8 TypeError exception storms on invalid IPv6 literals like [:0]..[:1323]!
 */
function parseWhatwgIpv6Fast(host) {
  if (host.length < 4 || host.charCodeAt(0) !== 91 || host.charCodeAt(host.length - 1) !== 93) return null
  const body = host.slice(1, -1)
  const n = body.length
  const pieces = new Uint16Array(8)
  let pieceIndex = 0
  let compress = null
  let pointer = 0

  if (pointer < n && body.charCodeAt(pointer) === 58) {
    if (pointer + 1 >= n || body.charCodeAt(pointer + 1) !== 58) return null
    pointer += 2
    pieceIndex += 1
    compress = pieceIndex
  }

  while (pointer < n) {
    if (pieceIndex === 8) return null
    if (body.charCodeAt(pointer) === 58) {
      if (compress !== null) return null
      pointer += 1
      pieceIndex += 1
      compress = pieceIndex
      continue
    }
    let value = 0
    let length = 0
    while (length < 4 && pointer < n) {
      const hv = hexDigitValue(body.charCodeAt(pointer))
      if (hv < 0) break
      value = (value << 4) | hv
      pointer += 1
      length += 1
    }
    if (pointer < n && body.charCodeAt(pointer) === 46) {
      if (length === 0) return null
      pointer -= length
      if (pieceIndex > 6) return null
      let numbersSeen = 0
      while (pointer < n) {
        let ipv4Piece = null
        if (numbersSeen > 0) {
          if (body.charCodeAt(pointer) === 46 && numbersSeen < 4) pointer += 1
          else return null
        }
        if (pointer >= n) return null
        const c0 = body.charCodeAt(pointer)
        if (c0 < 48 || c0 > 57) return null
        while (pointer < n) {
          const cd = body.charCodeAt(pointer)
          if (cd < 48 || cd > 57) break
          const num = cd - 48
          if (ipv4Piece === null) ipv4Piece = num
          else if (ipv4Piece === 0) return null // WHATWG rejects leading zero in IPv6 embedded IPv4
          else ipv4Piece = ipv4Piece * 10 + num
          if (ipv4Piece > 255) return null
          pointer += 1
        }
        pieces[pieceIndex] = (pieces[pieceIndex] << 8) | ipv4Piece
        numbersSeen += 1
        if (numbersSeen === 2 || numbersSeen === 4) pieceIndex += 1
      }
      if (numbersSeen !== 4) return null
      break
    } else if (pointer < n && body.charCodeAt(pointer) === 58) {
      pointer += 1
      if (pointer >= n) return null
    } else if (pointer < n) {
      return null
    }
    pieces[pieceIndex] = value
    pieceIndex += 1
  }

  if (compress !== null) {
    let swaps = pieceIndex - compress
    pieceIndex = 7
    while (pieceIndex !== 0 && swaps > 0) {
      const tmp = pieces[pieceIndex]
      pieces[pieceIndex] = pieces[compress + swaps - 1]
      pieces[compress + swaps - 1] = tmp
      pieceIndex -= 1
      swaps -= 1
    }
  } else if (pieceIndex !== 8) {
    return null
  }

  // RFC 5952 / WHATWG IPv6 serializer: compress the longest run of >= 2 consecutive 0 pieces
  let bestStart = -1
  let bestLen = 1
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < 8; i += 1) {
    if (pieces[i] === 0) {
      if (curStart < 0) { curStart = i; curLen = 1 } else { curLen += 1 }
      if (curLen > bestLen) { bestStart = curStart; bestLen = curLen }
    } else {
      curStart = -1
      curLen = 0
    }
  }

  let out = '['
  let ignore0 = false
  for (let i = 0; i < 8; i += 1) {
    if (ignore0 && pieces[i] === 0) continue
    if (ignore0) ignore0 = false
    if (bestStart === i) {
      out += i === 0 ? '::' : ':'
      ignore0 = true
      continue
    }
    out += pieces[i].toString(16)
    if (i !== 7) out += ':'
  }
  return `${out}]`
}

// Complete 294 ICU UTS#46 ignored code points empirically verified stripped to "" by Node v24.22.1 WHATWG new URL()
const UTS46_STRIPPED_IGNORABLES_RE = /[\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u2060-\u2064\u206A-\u206F\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{1BCA0}-\u{1BCA3}\u{1D173}-\u{1D17A}\u{E0100}-\u{E01EF}]/gu

function stripUts46IgnorablesForHost(host) {
  return NON_ASCII_RE.test(host) ? host.replace(UTS46_STRIPPED_IGNORABLES_RE, '') : host
}

function normalizeAclHost(rawHost, scheme = 'http', hostCache = null) {
  const cacheKey = hostCache ? `${scheme}|${rawHost}` : ''
  if (hostCache && hostCache.has(cacheKey)) return hostCache.get(cacheKey)
  let host = safeDecodeUriSegment(rawHost || '', { metaMode: 'decode-all' })
    .replace(/[\t\r\n]/g, '')
    .toLowerCase()
  if (!host) {
    if (hostCache) hostCache.set(cacheKey, '')
    return ''
  }
  if (!host.startsWith('[')) {
    host = stripTrailingDots(host)
  }
  if (!host) {
    if (hostCache) hostCache.set(cacheKey, '')
    return ''
  }
  // Canonicalize IPv6 on ALL schemes (including non-special schemes like drive://[::1]:80 per WHATWG URL!)
  // and IPv4 shorthand/hex/empty-0x/octal, UTS#46 fullwidth/IDNA dots, and Punycode on special/mailto schemes.
  if (host.startsWith('[')) {
    const parsedIpv6 = parseWhatwgIpv6Fast(host)
    if (parsedIpv6) host = parsedIpv6
  } else {
    const useWhatwgHost = ['http', 'https', 'ws', 'wss', 'ftp', 'file', 'mailto-domain'].includes(scheme)
    if (useWhatwgHost && !INVALID_NON_IPV6_HOST_RE.test(host)) {
      const strippedHost = stripUts46IgnorablesForHost(host)
      const isAsciiOnly = !NON_ASCII_RE.test(strippedHost)
      if (isAsciiOnly && ENDS_IN_IPV4_LABEL_RE.test(strippedHost)) {
        const parsedIpv4 = parseWhatwgIpv4Fast(strippedHost)
        if (parsedIpv4) host = parsedIpv4
      } else {
        const isCleanDns = isAsciiOnly && !strippedHost.includes('xn--') && CLEAN_ASCII_DNS_RE.test(strippedHost)
        const isInvalidNonAscii = !isAsciiOnly && INVALID_NON_ASCII_HOST_RE.test(strippedHost)
        // strippedHost already removed ALL 294 ICU UTS#46 ignored code points; no other code point shrinks to "" in ICU!
        const exceedsDnsBound = strippedHost.length > 512
        if (isCleanDns) {
          host = strippedHost
        } else if (!isInvalidNonAscii && !exceedsDnsBound) {
          try {
            const probeScheme = ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme) ? scheme : 'http'
            const canonical = new URL(`${probeScheme}://${strippedHost}`).hostname
            if (canonical) host = canonical.toLowerCase()
          } catch {}
          if (host && !host.startsWith('[')) {
            host = stripTrailingDots(host)
          }
        }
      }
    }
  }
  // Check file://localhost AFTER WHATWG IDNA/fullwidth & trailing-dot canonicalization
  if (scheme === 'file' && host === 'localhost') host = ''
  if (hostCache) hostCache.set(cacheKey, host)
  return host
}

function normalizeDriveOrSchemePath(decodedPath, scheme) {
  const withSlash = decodedPath.startsWith('/') ? decodedPath : `/${decodedPath}`
  if (scheme === 'file') {
    // Collapse leading multi-slashes (file:////c:/..., file:///%2fc:/...) and support WHATWG '|' Windows drive syntax
    let leadEnd = 0
    while (leadEnd < withSlash.length && withSlash.charCodeAt(leadEnd) === 47) leadEnd += 1
    const collapsedLead = leadEnd > 1 ? `/${withSlash.slice(leadEnd)}` : withSlash
    if (/^\/[A-Za-z][:|](?:\/|$)/.test(collapsedLead)) {
      const drive = collapsedLead[1].toUpperCase()
      const rest = collapsedLead.length > 3 ? collapsedLead.slice(3) : '/'
      const sub = rest.startsWith('/') ? rest : `/${rest}`
      const hadTrailingSlash = sub.endsWith('/') && sub.length > 1
      let normSub = path.posix.normalize(sub)
      if (hadTrailingSlash && !normSub.endsWith('/')) normSub += '/'
      return `/${drive}:${normSub}`
    }
  }
  const hadTrailingSlash = withSlash.endsWith('/') && withSlash.length > 1
  let normPath = path.posix.normalize(withSlash)
  if (hadTrailingSlash && !normPath.endsWith('/')) normPath += '/'
  if (scheme === 'file' && /^\/[A-Za-z][:|](?:\/|$)/.test(normPath)) {
    const drive = normPath[1].toUpperCase()
    const rest = normPath.length > 3 ? normPath.slice(3) : '/'
    return `/${drive}:${rest.startsWith('/') ? rest : `/${rest}`}`
  }
  return normPath
}

/**
 * Strictly O(N) char-code scan (zero regex backtracking) preventing WHATWG new URL()
 * from dropping Windows drive letters on 0/1/3/4+ slashes, file:///%2fc:, file:/%2fc:, file:%2fc:,
 * file://localhost//C:/, file://localhost/%2fc:/, file://localhost/%5cc:/, and IDNA/fullwidth localhost.
 */
function canonicalizeFileWindowsDrivePrefix(baseInput, hostCache = null) {
  if (!/^file:/i.test(baseInput)) return baseInput
  const n = baseInput.length
  let pos = 5
  let slashCount = 0
  while (pos < n && (baseInput.charCodeAt(pos) === 47 || baseInput.charCodeAt(pos) === 92)) {
    slashCount += 1
    pos += 1
  }
  if (slashCount === 2) {
    let hostEnd = pos
    while (hostEnd < n) {
      const c = baseInput.charCodeAt(hostEnd)
      if (c === 47 || c === 92 || c === 63 || c === 35) break
      hostEnd += 1
    }
    if (hostEnd === pos || hostEnd >= n) return baseInput
    const cSep = baseInput.charCodeAt(hostEnd)
    if (cSep !== 47 && cSep !== 92) return baseInput
    const rawHost = stripUts46IgnorablesForHost(baseInput.slice(pos, hostEnd))
    if (normalizeAclHost(rawHost, 'file', hostCache) !== '') return baseInput
    pos = hostEnd
  }
  let cur = pos
  while (cur < n) {
    const c = baseInput.charCodeAt(cur)
    if (c === 47 || c === 92) {
      cur += 1
      continue
    }
    if (c === 37 && cur + 2 < n) {
      let j = cur + 1
      while (j + 1 < n && baseInput.charCodeAt(j) === 50 && baseInput.charCodeAt(j + 1) === 53) {
        j += 2
      }
      if (j + 1 < n) {
        const h = baseInput.slice(j, j + 2).toLowerCase()
        if (h === '2f' || h === '5c') {
          cur = j + 2
          continue
        }
      }
    }
    break
  }
  // Only canonicalize LITERAL [A-Za-z][:|] drive prefixes here so 0-hop WHATWG file:///%43:/../secret/doc
  // preserves exact WHATWG semantics (file:///secret/doc), while decoded drive clamping runs in fileDriveSnap!
  if (cur + 1 < n) {
    const d = baseInput.charCodeAt(cur)
    const isAlpha = (d >= 65 && d <= 90) || (d >= 97 && d <= 122)
    const sep = baseInput.charCodeAt(cur + 1)
    const isDriveSep = sep === 58 || sep === 124
    const nextC = cur + 2 < n ? baseInput.charCodeAt(cur + 2) : -1
    const afterOk = cur + 2 === n || nextC === 47 || nextC === 92 || nextC === 63 || nextC === 35
    if (isAlpha && isDriveSep && afterOk) {
      return `file:///${baseInput.slice(cur)}`
    }
  }
  return baseInput
}

/**
 * Exact O(N) zero-split RFC 3986 / WHATWG segment resolver:
 * - Preserves empty segment counts before '..' (/secret//../payroll.pdf -> /secret/payroll.pdf)
 *   using O(1) run-length counters instead of allocating 25,000 empty strings for 25k slashes!
 * - Collapses residual internal empty segments AFTER '..' resolution and clamps '..' at file:///C:/.
 */
function normalizeWhatwgPath(rawPath, scheme) {
  let p = rawPath.startsWith('/') ? rawPath : `/${rawPath}`
  let drivePrefix = ''
  if (scheme === 'file') {
    let leadEnd = 0
    while (leadEnd < p.length && p.charCodeAt(leadEnd) === 47) leadEnd += 1
    const collapsed = leadEnd > 1 ? `/${p.slice(leadEnd)}` : p
    if (/^\/[A-Za-z][:|](?:\/|$)/.test(collapsed)) {
      drivePrefix = `/${collapsed[1].toUpperCase()}:`
      p = collapsed.length > 3 ? collapsed.slice(3) : '/'
      if (!p.startsWith('/')) p = `/${p}`
    }
  }
  const n = p.length
  const stack = [] // string | positive integer (count of consecutive empty segments)
  let pos = 1
  let trailingSlash = false

  while (pos <= n) {
    let slashIdx = p.indexOf('/', pos)
    const isLast = slashIdx < 0
    if (isLast) slashIdx = n
    const segLen = slashIdx - pos
    if (segLen === 0) {
      if (isLast) {
        trailingSlash = true
        break
      }
      // Run-length compress consecutive '/' without allocating thousands of empty strings!
      let run = 1
      let nextPos = slashIdx + 1
      while (nextPos < n && p.charCodeAt(nextPos) === 47) {
        run += 1
        nextPos += 1
      }
      if (nextPos === n) {
        trailingSlash = true
        if (stack.length > 0 && typeof stack[stack.length - 1] === 'number') {
          stack[stack.length - 1] += run
        } else {
          stack.push(run)
        }
        break
      }
      if (stack.length > 0 && typeof stack[stack.length - 1] === 'number') {
        stack[stack.length - 1] += run
      } else {
        stack.push(run)
      }
      pos = nextPos
      continue
    }
    if (segLen === 1 && p.charCodeAt(pos) === 46) {
      if (isLast) trailingSlash = true
    } else if (segLen === 2 && p.charCodeAt(pos) === 46 && p.charCodeAt(pos + 1) === 46) {
      if (stack.length > 0) {
        // Per WHATWG file: URL spec, '..' never pops a Windows drive letter at root (e.g. file:///a/../c:/../secret)
        if (scheme === 'file' && !drivePrefix && stack.length === 1 && typeof stack[0] === 'string' && /^[A-Za-z][:|]$/.test(stack[0])) {
          // clamp at drive root
        } else {
          const top = stack[stack.length - 1]
          if (typeof top === 'number') {
            if (top > 1) stack[stack.length - 1] = top - 1
            else stack.pop()
          } else {
            stack.pop()
          }
        }
      }
      if (isLast) trailingSlash = true
    } else {
      stack.push(p.slice(pos, slashIdx))
    }
    pos = slashIdx + 1
  }

  const outSegs = []
  for (let i = 0; i < stack.length; i += 1) {
    if (typeof stack[i] === 'string') outSegs.push(stack[i])
  }
  if (scheme === 'file' && !drivePrefix && outSegs.length > 0 && /^[A-Za-z][:|]$/.test(outSegs[0])) {
    drivePrefix = `/${outSegs[0][0].toUpperCase()}:`
    outSegs.shift()
  }
  if (outSegs.length === 0) return `${drivePrefix}/`
  return `${drivePrefix}/${outSegs.join('/')}${trailingSlash ? '/' : ''}`
}

function trimTrailingAsciiC0AndSpace(str) {
  let end = str.length
  while (end > 0 && str.charCodeAt(end - 1) <= 0x20) end -= 1
  return end === str.length ? str : str.slice(0, end)
}

function shieldEncodedDotsForWhatwgUrl(urlStr) {
  // Shield single-encoded %2e in path/query so WHATWG new URL() does not collapse /secret/%2e%2e/public to /public.
  // Pigeonhole selection guarantees O(N) time, O(log N) sentinel length, zero MAX_SAFE_INTEGER overflow, zero collision.
  const schemeEnd = urlStr.indexOf(':')
  if (schemeEnd < 0) return { shielded: urlStr, hasShield: false, sentinel: '' }
  const schemeLower = urlStr.slice(0, schemeEnd).toLowerCase()
  const afterScheme = urlStr.slice(schemeEnd + 1)
  const slashPrefix = /^[\\/]*/.exec(afterScheme)?.[0] || ''
  const afterSlashes = afterScheme.slice(slashPrefix.length)
  const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(schemeLower)
  let head
  if ((schemeLower === 'file' && slashPrefix.length !== 2) || (!isSpecialNonFile && schemeLower !== 'file' && slashPrefix.length >= 3)) {
    // Empty host for file: (slash count !== 2) AND 3+-slash non-special schemes (e.g. drive:///%2e%2e/...):
    // segment 0 immediately after slashPrefix is already path!
    head = urlStr.slice(0, schemeEnd + 1 + slashPrefix.length)
  } else {
    const pathStartRel = afterSlashes.search(/[\\/?#]/)
    if (pathStartRel < 0) return { shielded: urlStr, hasShield: false, sentinel: '' }
    head = urlStr.slice(0, schemeEnd + 1 + slashPrefix.length + pathStartRel)
  }
  const tail = urlStr.slice(head.length)
  if (!/%2e/i.test(tail)) return { shielded: urlStr, hasShield: false, sentinel: '' }
  let sentinel = '~EGD2E~'
  if (urlStr.includes(sentinel)) {
    const usedIds = new Set()
    // Every ~EGD2E<d>~ match is >= 9 chars, so at most floor(N/9) matches exist;
    // by Pigeonhole Principle at least one integer k in 1 .. cap is absent from urlStr.
    const cap = Math.floor(urlStr.length / 8) + 2
    for (const m of urlStr.matchAll(/~EGD2E(\d+)~/g)) {
      if (m[1].length <= 10) {
        const n = Number(m[1])
        if (n >= 1 && n <= cap) usedIds.add(n)
      }
    }
    let k = 1
    while (usedIds.has(k)) k += 1
    sentinel = `~EGD2E${k}~`
  }
  return { shielded: head + tail.replace(/%2e/gi, sentinel), hasShield: true, sentinel }
}

function stripLastAtUserinfo(authority) {
  const idx = authority.lastIndexOf('@')
  return idx >= 0 ? authority.slice(idx + 1) : authority
}

function normalizeUriForAclMatch(raw, {
  metaMode = 'decode-all',
  allowWildcard = false,
  stripControls = false,
  stripPreControls = false,
  stripPostControls = false,
  skipDecode = false,
  stripInvalidPercent = false,
  outState = null,
  hostCache = null,
} = {}) {
  // Strip leading/trailing ASCII C0 controls and whitespace per WHATWG URL spec (O(N), zero regex backtracking)
  const s = fastNfc(trimAsciiC0AndSpace(raw))
  if (!s) return ''
  // Only strip trailing '*' when normalizing ACL policy patterns, NEVER on sourceRef candidates (RFC 3986 literal '*')
  const trailingWildcard = allowWildcard && s.endsWith('*')
  const core = trailingWildcard ? s.slice(0, -1) : s
  // Decoupled control-char semantics:
  // - stripPreControls: WHATWG browser raw \t/\r/\n removal before URL parsing (leaving %09/%0A/%0D intact!)
  // - stripPostControls: strip decoded \t/\r/\n to fixpoint inside O(N) PDA (WHATWG reparse after decode)
  const preStrip = stripPreControls || stripControls
  const postStrip = stripPostControls || stripControls
  let coreWork = preStrip ? core.replace(/[\t\r\n]/g, '') : core
  const cleanCtrl = (str) => (postStrip ? str.replace(/[\t\r\n]/g, '') : str)
  const decodePart = (str) => {
    const dec = skipDecode
      ? fastNfc(String(str || ''))
      : safeDecodeUriSegment(str, { metaMode, stripControls: postStrip })
    if (outState) {
      if (!outState.decodedCtrl && /[\t\r\n]/.test(dec)) outState.decodedCtrl = true
      if (!outState.decodedBackslash && (dec.includes('\\') || /%5c/i.test(dec))) outState.decodedBackslash = true
    }
    return dec
  }
  const preserveDots = metaMode !== 'decode-all'
  const preserveBackslash = metaMode === 'preserve-all' || metaMode === 'preserve-backslash-decode-slash'
  // Match 2+ char URL schemes (excludes 1-char Windows drive letters like C:\) including 0/1/backslash slash forms;
  // in depth-snapshot mode (skipDecode=true), also recognize single-encoded scheme colon 'scheme%3a' on WHATWG special
  // schemes (0/1/2/mixed slashes) and non-special schemes with 2 slashes (//, \\, /\, \/)!
  if (skipDecode && (
    /^(?:http|https|ws|wss|ftp|file)%3a/i.test(coreWork)
    || /^[A-Za-z][A-Za-z0-9+.-]+%3a[\\/]{2}/i.test(coreWork)
  )) {
    coreWork = coreWork.replace(/^([A-Za-z][A-Za-z0-9+.-]+)%3a/i, '$1:')
  }
  const schemeProbe = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(coreWork)
  if (schemeProbe) {
    const probedScheme = schemeProbe[1].toLowerCase()
    const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(probedScheme)
    const isSpecialScheme = isSpecialNonFile || probedScheme === 'file'
    const hasDoubleSlash = /^([A-Za-z][A-Za-z0-9+.-]+):[\\/]{2}/.test(coreWork)
    // Preserve literal '\' on non-special schemes (e.g. drive://) when metaMode preserves backslashes
    let baseInput = (isSpecialScheme || preserveBackslash) ? coreWork : coreWork.replace(/\\/g, '/')
    if (probedScheme === 'file') {
      baseInput = canonicalizeFileWindowsDrivePrefix(baseInput, hostCache)
    }
    // Under postStrip (WHATWG reparse after decode), strip encoded %09/%0A/%0D before new URL() so
    // dot-segments like '.%09./..' resolve as '../../' before WHATWG pops '.%09.' while keeping %2f opaque!
    if (postStrip && !skipDecode && baseInput.includes('%')) {
      baseInput = baseInput.replace(/%(?:25)*0[9ad]/gi, '')
    }
    if (isSpecialScheme || hasDoubleSlash) {
      // Under preserve-slash-decode-backslash, decode %5c (including arbitrarily nested split-hex %5%0%3%0%399%63)
      // in the path to '/' BEFORE WHATWG new URL() resolves '..' while keeping %2f/%2e/%3f/%23 opaque!
      let urlCandidateInput = baseInput
      if (metaMode === 'preserve-slash-decode-backslash' && !skipDecode && baseInput.includes('%')) {
        const sEnd = baseInput.indexOf(':')
        const afterS = baseInput.slice(sEnd + 1)
        const slPref = /^[\\/]*/.exec(afterS)?.[0] || ''
        const afterSl = afterS.slice(slPref.length)
        const pRel = (probedScheme === 'file' && slPref.length !== 2) || (!isSpecialScheme && slPref.length >= 3)
          ? 0
          : afterSl.search(/[\\/?#]/)
        if (pRel >= 0) {
          const authEnd = sEnd + 1 + slPref.length + pRel
          const authHead = baseInput.slice(0, authEnd)
          const rawTail = baseInput.slice(authEnd)
          const qhPos = rawTail.search(/[?#]/)
          const rawPathSeg = qhPos >= 0 ? rawTail.slice(0, qhPos) : rawTail
          const rawQhSeg = qhPos >= 0 ? rawTail.slice(qhPos) : ''
          if (rawPathSeg.includes('%')) {
            const preDec = safeDecodeUriSegment(rawPathSeg, {
              metaMode: 'preserve-slash-decode-backslash',
              stripControls: postStrip,
            })
            const safePrePath = preDec.replace(/\?/g, '%3f').replace(/#/g, '%23')
            urlCandidateInput = `${authHead}${safePrePath}${rawQhSeg}`
          }
        }
      }
      const { shielded: parseInput, hasShield, sentinel } = preserveDots
        ? shieldEncodedDotsForWhatwgUrl(urlCandidateInput)
        : { shielded: urlCandidateInput, hasShield: false, sentinel: '' }
      const unshield = (str) => (hasShield ? str.replaceAll(sentinel, '%2e') : str)
      try {
        // Guard WHATWG new URL() against >512-char non-ASCII hosts (after stripping @userinfo and all 294 ICU UTS#46
        // ignored code points) so 10,000-char U+200C/ZWNJ hosts cannot cause an ICU TypeError storm across depths!
        let skipWhatwgOversizeHost = false
        if (isSpecialScheme && parseInput.length > 520) {
          const authStart = parseInput.indexOf(':') + 1
          let aPos = authStart
          while (aPos < parseInput.length && (parseInput.charCodeAt(aPos) === 47 || parseInput.charCodeAt(aPos) === 92)) aPos += 1
          let aEnd = aPos
          while (aEnd < parseInput.length) {
            const cc = parseInput.charCodeAt(aEnd)
            if (cc === 47 || cc === 92 || cc === 63 || cc === 35) break
            aEnd += 1
          }
          if (aEnd - aPos > 512) {
            const hostPart = stripUts46IgnorablesForHost(stripLastAtUserinfo(parseInput.slice(aPos, aEnd)))
            if (hostPart.length > 512 && NON_ASCII_RE.test(hostPart)) {
              skipWhatwgOversizeHost = true
            }
          }
        }
        // When preStrip=false and baseInput has raw \t/\r/\n, skip WHATWG new URL (which always strips raw tabs/newlines)
        if (!skipWhatwgOversizeHost && (preStrip || !/[\t\r\n]/.test(parseInput))) {
          const u = new URL(parseInput)
          const scheme = u.protocol.replace(/:$/, '').toLowerCase()
          const hasAuthority = Boolean(u.hostname) || scheme === 'file' || /^([A-Za-z][A-Za-z0-9+.-]+):\/\//.test(baseInput)
          if (hasAuthority) {
            // For non-special authority schemes (e.g. drive://user%40restricted%3a0080), WHATWG keeps %40/%3a inside
            // opaque hostname; strip decoded userinfo and normalize decoded port leading zeros (:0080 -> :80)!
            let rawHost = isSpecialScheme
              ? (u.hostname || '')
              : stripLastAtUserinfo(safeDecodeUriSegment(u.hostname || '', { metaMode: 'decode-all', stripControls: postStrip }))
            let port = u.port ? `:${u.port}` : ''
            if (!isSpecialScheme && !port) {
              if (rawHost.startsWith('[')) {
                const ipv6PortM = /^(\[[^\]]+\]):(\d*)$/.exec(rawHost)
                if (ipv6PortM) {
                  if (!ipv6PortM[2]) {
                    rawHost = ipv6PortM[1]
                  } else {
                    const pNum = Number(ipv6PortM[2])
                    if (Number.isSafeInteger(pNum) && pNum >= 0 && pNum <= 65535) {
                      rawHost = ipv6PortM[1]
                      port = `:${pNum}`
                    }
                  }
                }
              } else {
                const decodedPortM = /:(\d*)$/.exec(rawHost)
                if (decodedPortM) {
                  if (!decodedPortM[1]) {
                    rawHost = rawHost.slice(0, decodedPortM.index)
                  } else {
                    const pNum = Number(decodedPortM[1])
                    if (Number.isSafeInteger(pNum) && pNum >= 0 && pNum <= 65535) {
                      port = `:${pNum}`
                      rawHost = rawHost.slice(0, decodedPortM.index)
                    }
                  }
                }
              }
            }
            const host = normalizeAclHost(rawHost, scheme, hostCache)
            const rawPath = unshield(u.pathname || '/')
            // When skipDecode=true, WHATWG new URL() still re-percent-encodes Korean/Unicode, spaces (%20),
            // quotes (%22), etc. Decode ONLY those non-meta encodings back so Korean/Unicode ACL patterns match!
            const decodeAfterWhatwg = (part) => (skipDecode ? decodeWhatwgReencodedOnly(part) : decodePart(part))
            let decodedPath = cleanCtrl(decodeAfterWhatwg(rawPath))
            if (!preserveBackslash) decodedPath = decodedPath.replace(/\\/g, '/')
            const normPath = normalizeDriveOrSchemePath(decodedPath, scheme)
            const decodedSearch = u.search ? cleanCtrl(decodeAfterWhatwg(unshield(u.search))) : ''
            const decodedHash = u.hash ? cleanCtrl(decodeAfterWhatwg(unshield(u.hash))) : ''
            return fastNfc(`${scheme}://${host}${port}${normPath}${decodedSearch}${decodedHash}${trailingWildcard ? '*' : ''}`)
          }
        }
      } catch {
        // Fallback for non-standard scheme patterns (e.g. file://root/*, custom schemes, or encoded special-scheme host)
      }
      const preSlashed = (isSpecialScheme || !preserveBackslash) ? baseInput.replace(/\\/g, '/') : baseInput
      const schemeMatch = isSpecialNonFile
        ? /^([A-Za-z][A-Za-z0-9+.-]+):\/*([^/?#]*)(.*)$/.exec(preSlashed)
        : /^([A-Za-z][A-Za-z0-9+.-]+):\/{0,2}([^/?#]*)(.*)$/.exec(preSlashed)
      if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase()
        let rawAuthority = stripLastAtUserinfo(
          safeDecodeUriSegment(schemeMatch[2], { metaMode: 'decode-all', stripControls: true })
            .toLowerCase(),
        )
        let portStr = ''
        let drivePrefix = ''
        if (scheme === 'file' && /^[a-z][:|]$/i.test(rawAuthority)) {
          // Preserve Windows drive letter (both C: and WHATWG C|) in file:// fallback instead of stripping trailing ':'
          drivePrefix = `/${rawAuthority[0].toUpperCase()}:`
          rawAuthority = ''
        } else {
          const portMatch = /:(\d+)$/.exec(rawAuthority)
          if (portMatch) {
            portStr = `:${Number(portMatch[1])}`
            rawAuthority = rawAuthority.slice(0, portMatch.index)
          } else {
            rawAuthority = rawAuthority.replace(/:$/, '')
          }
        }
        const host = normalizeAclHost(rawAuthority, scheme, hostCache)
        if (
          ((scheme === 'https' || scheme === 'wss') && portStr === ':443')
          || ((scheme === 'http' || scheme === 'ws') && portStr === ':80')
          || (scheme === 'ftp' && portStr === ':21')
        ) {
          portStr = ''
        }
        const rest = schemeMatch[3] || ''
        const qIdx = rest.search(/[?#]/)
        const rawPath = (drivePrefix ? `${drivePrefix}${qIdx >= 0 ? rest.slice(0, qIdx) : rest}` : (qIdx >= 0 ? rest.slice(0, qIdx) : rest))
        const tail = qIdx >= 0 ? cleanCtrl(decodePart(rest.slice(qIdx))) : ''
        let decoded = cleanCtrl(decodePart(rawPath || '/'))
        if (!preserveBackslash) decoded = decoded.replace(/\\/g, '/')
        const normPath = normalizeDriveOrSchemePath(decoded, scheme)
        return fastNfc(`${scheme}://${host}${portStr}${normPath}${tail}${trailingWildcard ? '*' : ''}`)
      }
    } else {
      // Non-authority opaque schemes (e.g. mailto:alice@corp.example, urn:isbn:...)
      const rawOpaque = coreWork.slice(schemeProbe[0].length)
      const opaqueBody = probedScheme === 'mailto'
        ? normalizeMailtoBody(rawOpaque, { cleanCtrl, skipDecode, stripInvalidPercent, stripControls: postStrip, hostCache })
        : cleanCtrl(decodePart(rawOpaque))
      return fastNfc(`${probedScheme}:${opaqueBody}${trailingWildcard ? '*' : ''}`)
    }
  }
  // Windows drive paths ALWAYS convert literal '\' -> '/' before decode (leaving encoded %5C intact for preserve-all!);
  // POSIX paths preserve literal '\' when preserveBackslash is true.
  const isWindowsDrive = /^[A-Za-z]:[\\/]/.test(coreWork)
  const slashedCore = (isWindowsDrive || !preserveBackslash) ? coreWork.replace(/\\/g, '/') : coreWork
  let decoded = cleanCtrl(decodePart(slashedCore))
  if (!preserveBackslash) decoded = decoded.replace(/\\/g, '/')
  if (!skipDecode && /^[A-Za-z][A-Za-z0-9+.-]+:/.test(decoded)) {
    return normalizeUriForAclMatch(trailingWildcard ? `${decoded}*` : decoded, {
      metaMode,
      allowWildcard: trailingWildcard,
      stripPreControls: postStrip,
      stripPostControls: false,
      stripControls: false,
      stripInvalidPercent: false,
      skipDecode: true,
      hostCache,
    })
  }
  let norm
  if (/^[A-Za-z]:\//.test(decoded)) {
    // Clamp '..' at Windows drive root (C:\..\secret\doc -> C:/secret/doc) and uppercase drive letter
    const sub = path.posix.normalize(decoded.slice(2))
    norm = `${decoded[0].toUpperCase()}:${sub}`
  } else {
    norm = decoded.includes('/') ? path.posix.normalize(decoded) : decoded
  }
  return fastNfc(`${norm}${trailingWildcard ? '*' : ''}`)
}

function extractNormalizedMailtoRecipientSet(normSource, sharedHostCache = null) {
  // normSource is already normalized by normalizeMailtoBody, which escaped every comma inside valid
  // quoted local-parts as '%2c'; split strictly on literal ',' so stripped C0 prefixes like %0b"x
  // can never re-coalesce and re-swallow recipients on a second splitMailtoCommaList pass!
  const recipients = new Set()
  const hostCache = sharedHostCache || new Map()
  const srcBody = normSource.slice(7)
  const qIdx = srcBody.indexOf('?')
  const hIdx = srcBody.indexOf('#')
  const addrEnd = qIdx >= 0 ? (hIdx >= 0 ? Math.min(qIdx, hIdx) : qIdx) : (hIdx >= 0 ? hIdx : srcBody.length)
  for (const addr of srcBody.slice(0, addrEnd).split(',')) {
    if (addr) recipients.add(normalizeMailtoRecipient(addr, hostCache))
  }
  if (qIdx >= 0 && (hIdx < 0 || qIdx < hIdx)) {
    const queryStr = srcBody.slice(qIdx + 1, hIdx >= 0 ? hIdx : srcBody.length)
    for (const pair of queryStr.split('&')) {
      const eqIdx = pair.indexOf('=')
      if (eqIdx <= 0) continue
      const key = pair.slice(0, eqIdx).trim().toLowerCase()
      if (key !== 'to' && key !== 'cc' && key !== 'bcc') continue
      for (const addr of pair.slice(eqIdx + 1).split(',')) {
        if (addr) recipients.add(normalizeMailtoRecipient(addr, hostCache))
      }
    }
  }
  return recipients
}

function matchesNormalizedPattern(normSource, normPattern, mailtoRecipientCache = null, sharedHostCache = null) {
  if (!normSource || !normPattern) return false
  if (normPattern.endsWith('*')) {
    return normSource.startsWith(normPattern.slice(0, -1))
  }
  // RFC 6068 multi-recipient & ?to=/?cc=/?bcc= mailto: matching with IDNA/fullwidth/Punycode domain normalization
  // (allow spaces inside quoted local-parts like mailto:"alice cfo"@corp.example!)
  if (normPattern.startsWith('mailto:') && normSource.startsWith('mailto:')) {
    const patBody = normPattern.slice(7)
    if (patBody && !/[?#,]/.test(patBody)) {
      let recipientSet = mailtoRecipientCache ? mailtoRecipientCache.get(normSource) : null
      if (!recipientSet) {
        recipientSet = extractNormalizedMailtoRecipientSet(normSource, sharedHostCache)
        if (mailtoRecipientCache) mailtoRecipientCache.set(normSource, recipientSet)
      }
      if (recipientSet.has(patBody)) return true
    }
  }
  // All scheme-qualified URIs (both scheme:// and opaque scheme:, e.g. mailto:) AND absolute POSIX/Windows paths
  // use strict boundary matching (prevents /secret matching /secret-public, mailto:a@b matching mailto:a@b.other.example)
  if (/^[a-z][a-z0-9+.-]+:/.test(normPattern) || normPattern.startsWith('/') || /^[A-Za-z]:\//.test(normPattern)) {
    if (normPattern.endsWith('/')) {
      return normSource.startsWith(normPattern)
    }
    return normSource === normPattern
      || normSource.startsWith(`${normPattern}/`)
      || normSource.startsWith(`${normPattern}?`)
      || normSource.startsWith(`${normPattern}#`)
  }
  return normSource === normPattern || normSource.startsWith(`${normPattern}/`) || normSource.includes(normPattern)
}

const ACL_META_MODES = Object.freeze([
  'preserve-all',
  'preserve-dots',
  'preserve-slash-decode-backslash',
  'preserve-backslash-decode-slash',
  'decode-all',
])

const CTRL_SIGNAL_RE = /[\t\r\n]|%(?:25)*0[9ad]/i

function collectNormalizedCandidatesForLayer(layer, outSet, { includeDecodeAll = true, isMailto = false, hostCache = null } = {}) {
  if (isMailto) {
    // Opaque mailto: URIs never use path slash/backslash preservation modes (eliminates %5c" quote FPs & 5x redundant work!)
    const norm = normalizeUriForAclMatch(layer, { metaMode: 'decode-all', allowWildcard: false, stripPreControls: false, stripPostControls: false, hostCache })
    if (norm) outSet.add(norm)
    if (CTRL_SIGNAL_RE.test(layer) || /[\t\r\n]/.test(norm)) {
      const normCtrl = normalizeUriForAclMatch(layer, { metaMode: 'decode-all', allowWildcard: false, stripPreControls: true, stripPostControls: true, hostCache })
      if (normCtrl) outSet.add(normCtrl)
    }
    return
  }

  const hasRawCtrl = /[\t\r\n]/.test(layer)
  let hasCtrl = hasRawCtrl || CTRL_SIGNAL_RE.test(layer)
  const hasEncodedCtrlSignal = layer.includes('%') && /0[9ad]|3[149]|4[14]|6[14]/i.test(layer)
  if (!hasCtrl && hasEncodedCtrlSignal) {
    // Detect split-hex controls (e.g. %0%39, %0%6%31, %0%3%0%399) BEFORE new URL() can pop a dot-segment containing them!
    if (/[\t\r\n]/.test(safeDecodeUriSegment(layer, { metaMode: 'preserve-all', stripControls: false }))) {
      hasCtrl = true
    }
  }
  let hasBackslashSignal = layer.includes('\\') || /5c/i.test(layer)
  if (!hasBackslashSignal && layer.includes('%') && layer.includes('5')) {
    // Every recursive encoding of ASCII '5' (0x35) contains '5': single-pass O(N) fixpoint probe before new URL()!
    const probeDec = safeDecodeUriSegment(layer, { metaMode: 'preserve-all', stripControls: true })
    if (probeDec.includes('\\') || /%5c/i.test(probeDec)) {
      hasBackslashSignal = true
    }
  }

  for (const metaMode of ACL_META_MODES) {
    if (!includeDecodeAll && metaMode === 'decode-all') continue
    if (!hasBackslashSignal && (metaMode === 'preserve-slash-decode-backslash' || metaMode === 'preserve-backslash-decode-slash')) continue
    const state = { decodedCtrl: false, decodedBackslash: false }
    const norm = normalizeUriForAclMatch(layer, {
      metaMode,
      allowWildcard: false,
      stripPreControls: false,
      stripPostControls: false,
      outState: state,
      hostCache,
    })
    if (norm) {
      outSet.add(norm)
    }
    if (state.decodedCtrl) hasCtrl = true
    if (metaMode === 'preserve-all' && !hasBackslashSignal && (state.decodedBackslash || (norm && (norm.includes('\\') || /5c/i.test(norm))))) {
      hasBackslashSignal = true
    }
    // Decoupled WHATWG control-char views ONLY when control-char signal is present:
    // - When hasRawCtrl is false, (pre=true, post=false) is bit-for-bit identical to (pre=false, post=false)!
    // - (pre=true, post=true) runs whenever decodePart produced a control char OR encoded ctrl signal exists.
    if (hasCtrl || state.decodedCtrl || /[\t\r\n]/.test(norm)) {
      let preDecodedCtrl = state.decodedCtrl
      let normPreOnly = norm
      if (hasRawCtrl) {
        const preState = { decodedCtrl: false, decodedBackslash: false }
        normPreOnly = normalizeUriForAclMatch(layer, {
          metaMode,
          allowWildcard: false,
          stripPreControls: true,
          stripPostControls: false,
          outState: preState,
          hostCache,
        })
        if (normPreOnly) outSet.add(normPreOnly)
        if (preState.decodedCtrl) { preDecodedCtrl = true; hasCtrl = true }
        if (metaMode === 'preserve-all' && preState.decodedBackslash) hasBackslashSignal = true
      }
      if (preDecodedCtrl || hasEncodedCtrlSignal || /[\t\r\n]/.test(normPreOnly)) {
        const bothState = { decodedCtrl: false, decodedBackslash: false }
        const normBoth = normalizeUriForAclMatch(layer, {
          metaMode,
          allowWildcard: false,
          stripPreControls: true,
          stripPostControls: true,
          outState: bothState,
          hostCache,
        })
        if (normBoth) outSet.add(normBoth)
        if (metaMode === 'preserve-all' && bothState.decodedBackslash) hasBackslashSignal = true
      }
    }
  }
}

function computeAuthorityEndIndex(tokens) {
  // Compute the token index boundary for scheme/authority/Windows-drive delimiters (':', '|', '@'),
  // skipping leading ASCII C0/space (<=0x20) and control chars in scheme & file:/// drive windows.
  const n = tokens.length
  let start = 0
  while (start < n && tokens[start].ch.charCodeAt(0) <= 0x20) start += 1
  let colonIdx = -1
  for (let i = start; i < n; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    if (ch === ':') { colonIdx = i; break }
    if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
  }
  if (colonIdx < 0) {
    // Bare POSIX or Windows drive path (e.g. C:\...)
    let nonCtrl = 0
    let idx = start
    while (idx < n && nonCtrl < 4) {
      if (tokens[idx].ch.charCodeAt(0) > 0x20) nonCtrl += 1
      idx += 1
    }
    return idx
  }
  let scheme = ''
  for (let i = start; i < colonIdx; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    scheme += ch
  }
  scheme = scheme.toLowerCase()
  if (scheme.length < 2 || !/^[a-z][a-z0-9+.-]+$/.test(scheme)) {
    let nonCtrl = 0
    let idx = start
    while (idx < n && nonCtrl < 4) {
      if (tokens[idx].ch.charCodeAt(0) > 0x20) nonCtrl += 1
      idx += 1
    }
    return idx
  }
  const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme)
  const isSpecial = isSpecialNonFile || scheme === 'file'
  let pos = colonIdx + 1
  let slashCount = 0
  while (pos < n) {
    const ch = tokens[pos].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') { pos += 1; continue }
    if (ch === '/' || ch === '\\') {
      slashCount += 1
      pos += 1
      if (!isSpecial && slashCount === 2) break
      continue
    }
    break
  }
  if (scheme === 'file') {
    if (slashCount === 2) {
      while (pos < n) {
        const ch = tokens[pos].ch
        if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
        pos += 1
      }
    }
    // Advance past all leading slashes and ASCII controls, then bound the C:/C| window by 8 NON-CONTROL tokens!
    while (pos < n && (tokens[pos].ch === '/' || tokens[pos].ch === '\\' || tokens[pos].ch.charCodeAt(0) <= 0x20)) {
      pos += 1
    }
    let nonCtrlCount = 0
    while (pos < n && nonCtrlCount < 8) {
      if (tokens[pos].ch.charCodeAt(0) > 0x20) nonCtrlCount += 1
      pos += 1
    }
    return pos
  }
  if (slashCount >= 2 || isSpecial) {
    while (pos < n) {
      const ch = tokens[pos].ch
      if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
      pos += 1
    }
    return pos
  }
  return Math.min(n, colonIdx + 4)
}

function splitSnapAuthorityAndPath(snap, stripPreControls, convertBackslash = false, hostCache = null) {
  // Fast O(authorityLen) split of a snapshot into (rawAuthPrefix, pathTail, scheme, isSpecial).
  // Trims leading ASCII C0/space, aligns unbounded scheme length with normalizeUriForAclMatch,
  // canonicalizes file:/// Windows drive prefixes, and respects convertBackslash on non-special schemes.
  let s = stripPreControls ? snap.replace(/[\t\r\n]/g, '') : snap
  let lead = 0
  while (lead < s.length && s.charCodeAt(lead) <= 0x20) lead += 1
  if (lead > 0) s = s.slice(lead)
  const n0 = s.length
  let colonIdx = -1
  for (let i = 0; i < n0; i += 1) {
    const c = s.charCodeAt(i)
    if (c === 58) { colonIdx = i; break } // ':'
    if (c === 47 || c === 92 || c === 63 || c === 35) break
  }
  if (colonIdx < 2) return null
  const scheme = s.slice(0, colonIdx).toLowerCase()
  if (!/^[a-z][a-z0-9+.-]+$/.test(scheme)) return null
  if (scheme === 'file') {
    s = canonicalizeFileWindowsDrivePrefix(s, hostCache)
  }
  const n = s.length
  const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme)
  const isSpecial = isSpecialNonFile || scheme === 'file'
  const treatBsAsSlash = isSpecial || convertBackslash
  let pos = colonIdx + 1
  let slashCount = 0
  while (pos < n) {
    const c = s.charCodeAt(pos)
    if (c === 47 || (treatBsAsSlash && c === 92)) {
      slashCount += 1
      pos += 1
      if (!isSpecial && slashCount === 2) break
      continue
    }
    break
  }
  if (!isSpecial && slashCount < 2) return null
  if (scheme === 'file' && slashCount !== 2) {
    const pathStart = Math.max(colonIdx + 1, pos - 1)
    return {
      rawAuth: 'file://',
      pathTail: s.slice(pathStart),
      scheme,
      isSpecial,
    }
  }
  // For non-special scheme with 3rd '/' (or '\' under convertBackslash), host is EMPTY and path starts at pos!
  if (!isSpecial && pos < n && (s.charCodeAt(pos) === 47 || (convertBackslash && s.charCodeAt(pos) === 92))) {
    return {
      rawAuth: `${scheme}://`,
      pathTail: s.slice(pos),
      scheme,
      isSpecial,
    }
  }
  let pathStart = pos
  while (pathStart < n) {
    const c = s.charCodeAt(pathStart)
    if (c === 47 || (treatBsAsSlash && c === 92) || c === 63 || c === 35) break
    pathStart += 1
  }
  const authBody = s.slice(pos, pathStart)
  // Always canonicalize authority prefix separator to '://' so drive:\\, drive:/\, drive:\/ never leak literal '\' into resolveCachedAuth!
  const rawAuth = `${scheme}://${authBody}`
  // Only fall back if the HOST portion (after any '@'-delimited userinfo) contains unresolved structural escapes!
  const hostPart = stripLastAtUserinfo(authBody)
  if (hostPart.includes('%') && /%(?:2f|5c|3f|23)/i.test(hostPart)) return null
  return {
    rawAuth,
    pathTail: pathStart < n ? s.slice(pathStart) : '/',
    scheme,
    isSpecial,
  }
}

function computeHostEndIndex(tokens) {
  // Exact token index where scheme + authority (host + port) ends and path/query/hash begins!
  // Returns 0 for bare POSIX/Windows paths (no scheme), or exact start of path for scheme URIs.
  const n = tokens.length
  let start = 0
  while (start < n && tokens[start].ch.charCodeAt(0) <= 0x20) start += 1
  let colonIdx = -1
  for (let i = start; i < n; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    if (ch === ':') { colonIdx = i; break }
    if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
  }
  if (colonIdx < 0) return 0
  let scheme = ''
  for (let i = start; i < colonIdx; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    scheme += ch
  }
  scheme = scheme.toLowerCase()
  if (scheme.length < 2 || !/^[a-z][a-z0-9+.-]+$/.test(scheme)) return 0
  const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme)
  const isSpecial = isSpecialNonFile || scheme === 'file'
  let pos = colonIdx + 1
  let slashCount = 0
  while (pos < n) {
    const ch = tokens[pos].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') { pos += 1; continue }
    if (ch === '/' || ch === '\\') {
      slashCount += 1
      pos += 1
      if (!isSpecial && slashCount === 2) break
      continue
    }
    break
  }
  if (scheme === 'file') {
    if (slashCount === 2) {
      while (pos < n) {
        const ch = tokens[pos].ch
        if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
        pos += 1
      }
      return pos
    }
    // 0/1/3+ slashes on file: -> empty host, path begins at last slash (or colonIdx + 1)
    return Math.max(colonIdx + 1, pos - (slashCount > 0 ? 1 : 0))
  }
  if (slashCount >= 2 || isSpecial) {
    while (pos < n) {
      const ch = tokens[pos].ch
      if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
      pos += 1
    }
    return pos
  }
  return colonIdx + 1
}

function emitFullSnapshotCandidates(snap, snapHasBackslash, hasCtrlToken, outSet, hostCache = null) {
  const norm = normalizeUriForAclMatch(snap, {
    metaMode: 'preserve-all',
    allowWildcard: false,
    stripPreControls: false,
    stripPostControls: false,
    skipDecode: true,
    hostCache,
  })
  if (norm) outSet.add(norm)

  if (snapHasBackslash) {
    const normSlash = normalizeUriForAclMatch(snap, {
      metaMode: 'preserve-slash-decode-backslash',
      allowWildcard: false,
      stripPreControls: false,
      stripPostControls: false,
      skipDecode: true,
      hostCache,
    })
    if (normSlash) outSet.add(normSlash)
  }

  if (hasCtrlToken) {
    const normPreOnly = normalizeUriForAclMatch(snap, {
      metaMode: 'preserve-all',
      allowWildcard: false,
      stripPreControls: true,
      stripPostControls: false,
      skipDecode: true,
      hostCache,
    })
    if (normPreOnly) outSet.add(normPreOnly)
    if (snapHasBackslash) {
      // Combine backslash-to-slash + WHATWG pre-control strip (closes drive:// & POSIX combined bypasses!)
      const normSlashPre = normalizeUriForAclMatch(snap, {
        metaMode: 'preserve-slash-decode-backslash',
        allowWildcard: false,
        stripPreControls: true,
        stripPostControls: false,
        skipDecode: true,
        hostCache,
      })
      if (normSlashPre) outSet.add(normSlashPre)
    }
  }
}

const COMBINING_OR_JAMO_CHAR_RE = /[\p{M}\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF]/u

function isSafeChunkSegChar(c) {
  return c > 0x20
    && c !== 47 && c !== 92 && c !== 46 && c !== 63 && c !== 35
    && c !== 37 && c !== 58 && c !== 124 && c !== 64
}

// Broader safe interior path segment char (strictly AFTER hostEndIdx and AFTER segs[0]):
function computeMaxAuthorityEndForCompression(tokens) {
  // Maximal authority end for compression protection across ALL depths:
  // stops ONLY at literal (t.d === 0) authority terminators ('/'/'?'/'#', plus '\' on special schemes)
  // so encoded userinfo delimiters (%25252f, %25253f, %252523) or literal '\' in non-special userinfo
  // (drive://u\p@AAA...) NEVER expose host/port to placeholder compression!
  const n = tokens.length
  let start = 0
  while (start < n && tokens[start].ch.charCodeAt(0) <= 0x20) start += 1
  let colonIdx = -1
  for (let i = start; i < n; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    if (ch === ':') { colonIdx = i; break }
    if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') break
  }
  if (colonIdx < 0) return 0
  let scheme = ''
  for (let i = start; i < colonIdx; i += 1) {
    const ch = tokens[i].ch
    if (ch === '\t' || ch === '\r' || ch === '\n') continue
    scheme += ch
  }
  scheme = scheme.toLowerCase()
  if (scheme.length < 2 || !/^[a-z][a-z0-9+.-]+$/.test(scheme)) return 0
  const isSpecialNonFile = ['http', 'https', 'ws', 'wss', 'ftp'].includes(scheme)
  const isSpecial = isSpecialNonFile || scheme === 'file'
  let pos = colonIdx + 1
  let slashCount = 0
  while (pos < n) {
    const t = tokens[pos]
    const ch = t.ch
    if (ch === '\t' || ch === '\r' || ch === '\n') { pos += 1; continue }
    // Only count literal (d === 0) slashes so file://%25252f@... does not over-count slashCount,
    // and accept literal '\' on ALL schemes so drive:\\ and drive:/\ protect authority under convertBackslash=true!
    if (t.d === 0 && (ch === '/' || ch === '\\')) {
      slashCount += 1
      pos += 1
      if (!isSpecial && slashCount === 2) break
      continue
    }
    break
  }
  const scanAuthorityEnd = (authStart, allowLitBs) => {
    let cur = authStart
    let lastAt = -1
    let foundLitTerm = false
    while (cur < n) {
      const t = tokens[cur]
      if (t.ch === '@') lastAt = cur
      if (t.d === 0 && (t.ch === '/' || (allowLitBs && t.ch === '\\') || t.ch === '?' || t.ch === '#')) {
        foundLitTerm = true
        break
      }
      cur += 1
    }
    if (foundLitTerm) return cur
    // No literal path delimiter exists (e.g. all-%2f URL): stop at first encoded path delimiter past last '@'
    // so non-authority path chunks remain compressible (closes MINOR-1 BOM-NLS-40K)!
    let p = lastAt >= authStart ? lastAt + 1 : authStart
    while (p < n) {
      const ch = tokens[p].ch
      if (ch === '/' || ch === '\\' || ch === '?' || ch === '#') return p
      p += 1
    }
    return n
  }
  if (scheme === 'file') {
    if (slashCount === 2) {
      return scanAuthorityEnd(pos, true)
    }
    return Math.max(colonIdx + 1, pos - (slashCount > 0 ? 1 : 0))
  }
  if (slashCount >= 2 || isSpecial) {
    return scanAuthorityEnd(pos, isSpecial)
  }
  return colonIdx + 1
}

function isSafeMultiSegChar(c, allowBackslashInsideSeg, isSchemeUri) {
  // Allow non-\t\r\n C0, '.', '%', ':', '@', '|', ' ' (and '?'/'#' on bare POSIX/Windows paths!)
  // Dot-segment safety (rejecting '.' and '..' segments) is checked per-segment in compressIndestructibleMultiSegRuns!
  if (c === 47 || c === 9 || c === 10 || c === 13) return false
  if (!allowBackslashInsideSeg && c === 92) return false
  if (isSchemeUri && (c === 63 || c === 35)) return false
  return true
}

function isNonDotSegment(seg, allowBsSubcheck) {
  if (!seg || seg === '.' || seg === '..') return false
  if (allowBsSubcheck && seg.includes('\\')) {
    const parts = seg.split('\\')
    let hasNonEmpty = false
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i]
      if (p === '.' || p === '..') return false
      if (p.length > 0) hasNonEmpty = true
    }
    // Reject pure-backslash segments ('\', '\\') so convertBackslash=true cannot collapse them and violate keepRight!
    if (!hasNonEmpty) return false
  }
  return true
}

function chooseCollisionFreeChunkPrefix(str) {
  let prefix = '~egdk'
  if (str.includes(prefix)) {
    const usedIds = new Set()
    const cap = Math.floor(str.length / 7) + 2
    for (const m of str.matchAll(/~egdk(\d+)_/g)) {
      if (m[1].length <= 10) {
        const id = Number(m[1])
        if (id >= 1 && id <= cap) usedIds.add(id)
      }
    }
    let k = 1
    while (usedIds.has(k)) k += 1
    prefix = `~egdk${k}_`
  }
  return prefix
}

function compressHugeSingleSegments(text, startIdx, prefix, placeholders, allowPercent = false, isQueryMode = false, isSpecialOrWin = true) {
  const n = text.length
  if (n - startIdx <= 256) return text
  const isAllowed = (c) => {
    if (c === 9 || c === 10 || c === 13) return false
    if (isQueryMode) return c !== 63 && c !== 35
    if (allowPercent) {
      return c > 0x20 && c !== 47 && c !== 92 && c !== 63 && c !== 35
    }
    return c > 0x20 && c !== 47 && c !== 92 && c !== 37 && c !== 63 && c !== 35
  }
  let out = ''
  let lastEmit = 0
  let i = startIdx
  while (i < n) {
    if (!isAllowed(text.charCodeAt(i))) {
      i += 1
      continue
    }
    const rStart = i
    while (i < n && isAllowed(text.charCodeAt(i))) i += 1
    const rEnd = i
    if (rEnd - rStart <= 256) continue
    let l = rStart + 8
    let lCombSkip = 0
    while (l < rEnd - 8) {
      const c = text.charCodeAt(l)
      const prev = text.charCodeAt(l - 1)
      if ((allowPercent || isQueryMode) && (c === 37 || prev === 37 || (l >= 2 && text.charCodeAt(l - 2) === 37))) {
        l += 1
        continue
      }
      if ((prev >= 0xD800 && prev <= 0xDBFF) || (c >= 0xDC00 && c <= 0xDFFF)) {
        l += 1
        continue
      }
      if (lCombSkip < 16 && COMBINING_OR_JAMO_CHAR_RE.test(text[l])) {
        l += 1
        lCombSkip += 1
        continue
      }
      if (c >= 0x80 && lCombSkip < 16) {
        const wl = Math.max(rStart, l - 2)
        const wr = Math.min(rEnd, l + 2)
        if (fastNfc(text.slice(wl, wr)) !== `${fastNfc(text.slice(wl, l))}${fastNfc(text.slice(l, wr))}`) {
          l += 1
          lCombSkip += 1
          continue
        }
      }
      break
    }
    let r = rEnd - 8
    let rCombSkip = 0
    while (r > l) {
      const c = text.charCodeAt(r)
      const prev = text.charCodeAt(r - 1)
      if ((allowPercent || isQueryMode) && (c === 37 || prev === 37 || (r >= 2 && text.charCodeAt(r - 2) === 37))) {
        r -= 1
        continue
      }
      if ((prev >= 0xD800 && prev <= 0xDBFF) || (c >= 0xDC00 && c <= 0xDFFF)) {
        r -= 1
        continue
      }
      if (rCombSkip < 16 && COMBINING_OR_JAMO_CHAR_RE.test(text[r])) {
        r -= 1
        rCombSkip += 1
        continue
      }
      if (c >= 0x80 && rCombSkip < 16) {
        const wl = Math.max(l, r - 2)
        const wr = Math.min(rEnd, r + 2)
        if (fastNfc(text.slice(wl, wr)) !== `${fastNfc(text.slice(wl, r))}${fastNfc(text.slice(r, wr))}`) {
          r -= 1
          rCombSkip += 1
          continue
        }
      }
      break
    }
    if (r - l > 128) {
      const slice = text.slice(l, r)
      if (slice.includes(prefix)) continue
      const token = `${prefix}${placeholders.length}~`
      placeholders.push({
        token,
        raw: slice,
        // Special schemes (https://) keep literal '\' in queries; non-special schemes (drive://) convert query '\' -> '/' under convertBackslash=true!
        slashed: (!isSpecialOrWin && isQueryMode && slice.includes('\\')) ? slice.replace(/\\/g, '/') : slice,
      })
      out += text.slice(lastEmit, l) + token
      lastEmit = r
    }
  }
  if (lastEmit === 0) return text
  return out + text.slice(lastEmit)
}

function compressConsecutiveSlashRuns(text, startIdx, maxPossiblePops, prefix, placeholders, isSpecialOrWin) {
  const n = text.length
  if (n - startIdx <= 256) return text
  const keepRight = maxPossiblePops + 2
  const minRun = keepRight + 64
  let out = ''
  let lastEmit = 0
  let i = startIdx
  while (i < n) {
    const c = text.charCodeAt(i)
    if (c !== 47 && c !== 92) {
      i += 1
      continue
    }
    const rStart = i
    if (isSpecialOrWin) {
      while (i < n && (text.charCodeAt(i) === 47 || text.charCodeAt(i) === 92)) i += 1
    } else {
      while (i < n && text.charCodeAt(i) === c) i += 1
    }
    const rLen = i - rStart
    if (rLen < minRun) continue
    const cutStart = rStart + 1
    const cutEnd = i - keepRight
    if (c === 47 || isSpecialOrWin) {
      out += text.slice(lastEmit, cutStart)
      lastEmit = cutEnd
    } else {
      const excess = text.slice(cutStart, cutEnd)
      const token = `${prefix}${placeholders.length}~`
      placeholders.push({ token, raw: excess, slashed: '', dropTrailingSlash: true })
      out += text.slice(lastEmit, cutStart) + token
      lastEmit = cutEnd
    }
  }
  if (lastEmit === 0) return text
  return out + text.slice(lastEmit)
}

function compressIndestructibleMultiSegRuns(text, startIdx, maxPossiblePops, prefix, placeholders, isSpecialOrWin, isSchemeUri) {
  const n = text.length
  if (n - startIdx <= 256) return text
  const keepRight = maxPossiblePops + 2
  const minSegs = keepRight + 3
  let out = ''
  let lastEmit = 0
  let i = startIdx
  while (i < n) {
    const c0 = text.charCodeAt(i)
    if (!isSafeMultiSegChar(c0, false, isSchemeUri)) {
      i += 1
      continue
    }
    const seg0Start = i
    while (i < n && isSafeMultiSegChar(text.charCodeAt(i), false, isSchemeUri)) i += 1
    const seg0End = i
    if (i >= n) break
    const seg0Text = text.slice(seg0Start, seg0End)
    if (!isNonDotSegment(seg0Text, false) || seg0Text.includes(prefix)) continue
    const firstSep = text.charCodeAt(i)
    if (firstSep !== 47 && firstSep !== 92) continue
    const allowMixedBsSep = isSpecialOrWin
    const allowBsInsideSeg = !isSpecialOrWin && firstSep === 47
    const isSep = (chCode) => (allowMixedBsSep ? (chCode === 47 || chCode === 92) : chCode === firstSep)
    const segs = [{ start: seg0Start, end: seg0End }]
    let cursor = i
    while (cursor < n && isSep(text.charCodeAt(cursor))) {
      while (cursor < n && isSep(text.charCodeAt(cursor))) cursor += 1
      const sStart = cursor
      let sEnd = sStart
      while (sEnd < n && isSafeMultiSegChar(text.charCodeAt(sEnd), allowBsInsideSeg, isSchemeUri)) sEnd += 1
      if (sEnd === sStart) break
      const segText = text.slice(sStart, sEnd)
      // Reject '.' / '..' (including \.\ / \..\ when allowBsInsideSeg) AND any existing placeholder token!
      if (!isNonDotSegment(segText, allowBsInsideSeg) || segText.includes(prefix)) break
      segs.push({ start: sStart, end: sEnd })
      cursor = sEnd
    }
    i = cursor
    if (segs.length < minSegs) continue
    const midStart = segs[1].start
    const midEnd = segs[segs.length - keepRight - 1].end
    if (midEnd - midStart > 128) {
      const midSlice = text.slice(midStart, midEnd)
      const token = `${prefix}${placeholders.length}~`
      let rawNorm = isSpecialOrWin
        ? midSlice.replace(/[\\/]+/g, '/')
        : (firstSep === 47 ? midSlice.replace(/\/+/g, '/') : midSlice)
      let slashedNorm = midSlice.replace(/[\\/]+/g, '/')
      // Trim leading/trailing '/' from slashedNorm (and rawNorm on special/Win) since midSlice sits strictly between '/' delimiters!
      if (isSpecialOrWin) {
        if (rawNorm.startsWith('/')) rawNorm = rawNorm.slice(1)
        if (rawNorm.endsWith('/')) rawNorm = rawNorm.slice(0, -1)
      }
      if (slashedNorm.startsWith('/')) slashedNorm = slashedNorm.slice(1)
      if (slashedNorm.endsWith('/')) slashedNorm = slashedNorm.slice(0, -1)
      placeholders.push({
        token,
        raw: rawNorm,
        slashed: slashedNorm,
        dropTrailingSlash: slashedNorm === '',
      })
      out += text.slice(lastEmit, midStart) + token
      lastEmit = midEnd
    }
  }
  if (lastEmit === 0) return text
  return out + text.slice(lastEmit)
}

function compressRedundantDotSegments(text, isSpecialOrWin, isRootedPath, nonDotSegUpperBound) {
  if (text.length <= 256 || !text.includes('.')) return text
  let out = text
  // 1. Idempotent consecutive single-dot segments (/././... or \.\.\... on special/Win) collapse cleanly to 1!
  if (isSpecialOrWin) {
    out = out.replace(/(?:[\\/]\.){8,}(?=[\\/]|$)/g, (m) => `${m[0]}.`)
  } else {
    out = out.replace(/(?:\/\.){8,}(?=\/|$)/g, '/.')
  }
  // 2. On rooted paths (scheme://, /..., C:\...), consecutive '..' runs exceeding all non-dot segments in the URI
  //    are provably clamped at root; cap each run at keepLimit = nonDotSegUpperBound + 4!
  if (isRootedPath && out.length > 256) {
    const keepLimit = Math.max(16, nonDotSegUpperBound + 4)
    const re = isSpecialOrWin ? /(?:[\\/]\.\.){32,}(?=[\\/]|$)/g : /(?:\/\.\.){32,}(?=\/|$)/g
    out = out.replace(re, (m) => {
      const count = Math.floor(m.length / 3)
      if (count <= keepLimit + 16) return m
      return (m[0] + '..').repeat(keepLimit)
    })
  }
  return out
}

function compressPathString(text, startOffset, maxPossiblePops, prefix, placeholders, isSpecialOrWin, isSchemeUri, allowPercent = false, isRootedPath = false, nonDotSegUpperBound = 64) {
  // Run redundant dot-segment collapse + multi-segment compression BEFORE slash-run compression so placeholders never nest!
  let out = startOffset === 0
    ? compressRedundantDotSegments(text, isSpecialOrWin, isRootedPath, nonDotSegUpperBound)
    : text.slice(0, startOffset) + compressRedundantDotSegments(text.slice(startOffset), isSpecialOrWin, isRootedPath, nonDotSegUpperBound)
  out = compressIndestructibleMultiSegRuns(out, startOffset, maxPossiblePops, prefix, placeholders, isSpecialOrWin, isSchemeUri)
  out = compressConsecutiveSlashRuns(out, startOffset, maxPossiblePops, prefix, placeholders, isSpecialOrWin)
  out = compressHugeSingleSegments(out, startOffset, prefix, placeholders, allowPercent, false, isSpecialOrWin)
  return out
}

function isStaticChunkSafeForDynRun(c, isSchemeUri, inQuery) {
  if (c.hasCtrl) return false
  if (isSchemeUri && /[?#]/.test(c.text)) return false
  if (inQuery || !c.hasDot) return true
  // Allow non-dot segments containing '.' (e.g. 'a.', 'a.b') while rejecting standalone '.' or '..'!
  const t = c.text
  if (t === '.' || t === '..') return false
  const parts = t.split(/[\\/]/)
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] === '.' || parts[i] === '..') return false
  }
  return true
}

function compressHomogeneousDynamicPathRuns(chunks, isSchemeUri, isSpecialOrWin, maxPossiblePops, prefix, placeholders, isRootedPath = false, nonDotSegUpperBound = 64) {
  // Collapse long contiguous runs (> 64 chunks) of safe static chunks + <= 4 distinct-depth dynamic chunks
  // ('%2f', '%5c', '%3a', '%40', '%7c', non-dot-seg '%2e') into ONE composite chunk with <= 5 pre-compressed depth states!
  if (chunks.length <= 64) return chunks
  const out = []
  let seenQh = false
  let i = 0
  while (i < chunks.length) {
    const c0 = chunks[i]
    if (c0.inAuthority) {
      out.push(c0)
      i += 1
      continue
    }
    const inQuery = isSchemeUri && seenQh
    const isEligible = (c) => {
      if (c.inAuthority) return false
      if (c.isStatic) return isStaticChunkSafeForDynRun(c, isSchemeUri, inQuery)
      return c.m === '2f' || c.m === '5c' || c.m === '3a' || c.m === '40' || c.m === '7c' || (c.m === '2e' && !c.isDotSeg)
    }
    if (!isEligible(c0)) {
      if (isSchemeUri && ((!c0.isStatic && (c0.ch === '?' || c0.ch === '#')) || (c0.isStatic && /[?#]/.test(c0.text)))) {
        seenQh = true
      }
      out.push(c0)
      i += 1
      continue
    }
    let j = i
    const dSet = new Set()
    const hSet = new Set()
    let dynCount = 0
    while (j < chunks.length && isEligible(chunks[j])) {
      const cj = chunks[j]
      if (!cj.isStatic) {
        if (dSet.size >= 4 && !dSet.has(cj.d)) break
        if (hSet.size >= 4 && !hSet.has(cj.h)) break
        dSet.add(cj.d)
        hSet.add(cj.h)
        dynCount += 1
      }
      j += 1
    }
    if (j - i > 64 && dynCount >= 32) {
      const buildStates = (field) => {
        const vals = [...(field === 'd' ? dSet : hSet)].sort((a, b) => a - b)
        const thresholds = [0, ...vals]
        return thresholds.map((th) => {
          let rawStr = ''
          let hasBs = false
          for (let k = i; k < j; k += 1) {
            const ck = chunks[k]
            if (ck.isStatic) {
              rawStr += ck.text
              if (ck.hasBackslash) hasBs = true
            } else if (ck[field] <= th) {
              rawStr += ck.ch
              if (ck.ch === '\\') hasBs = true
            } else {
              rawStr += `%${ck.m}`
            }
          }
          // When after a literal or encoded '?'/'#', compress losslessly (no '//' collapsing!) so query text is never altered!
          const comp = rawStr.length > 256
            ? (inQuery
              ? compressHugeSingleSegments(rawStr, 0, prefix, placeholders, true, true, isSpecialOrWin)
              : compressPathString(rawStr, 0, maxPossiblePops, prefix, placeholders, isSpecialOrWin, isSchemeUri, true, isRootedPath, nonDotSegUpperBound))
            : rawStr
          return { minDepth: th, text: comp, hasBackslash: hasBs }
        })
      }
      const dStates = buildStates('d')
      let sameDH = dSet.size === hSet.size
      if (sameDH) {
        for (let k = i; k < j; k += 1) {
          if (!chunks[k].isStatic && chunks[k].d !== chunks[k].h) { sameDH = false; break }
        }
      }
      const hStates = sameDH ? dStates : buildStates('h')
      out.push({ isCompositeDyn: true, dStates, hStates })
      i = j
      continue
    }
    for (let k = i; k < j; k += 1) out.push(chunks[k])
    i = j
  }
  return out
}

/**
 * In-place, bit-for-bit exact static & homogeneous-dynamic chunk compression across prefix, middle, suffix, and query:
 * - Strictly excludes all authority chunks (c.inAuthority === true) across ALL chunk indices (using maximal literal authority end!).
 * - Handles consecutive '/'/'\' runs, mixed 'a/a\', 'a//', 'a.b/', 'a?/', 'a\x01/', 'a%/', huge single segments, and dynamic %2f/%5c floods!
 */
function compressStaticChunksForDepths(rawChunks, finalSnap, maxPossiblePops) {
  const trimmedSnap = trimAsciiC0AndSpace(finalSnap)
  const schemeM = /^([A-Za-z][A-Za-z0-9+.-]+):/.exec(trimmedSnap)
  const schemeLower = schemeM ? schemeM[1].toLowerCase() : ''
  const isSchemeUri = Boolean(schemeLower)
  const isSpecialOrWin = ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(schemeLower)
    || (!isSchemeUri && /^[A-Za-z]:[\\/]/.test(trimmedSnap))
  const isRootedPath = isSchemeUri || trimmedSnap.startsWith('/') || (!isSchemeUri && /^[A-Za-z]:[\\/]/.test(trimmedSnap))
  let nonDotSegUpperBound = 8
  for (let i = 0; i < rawChunks.length; i += 1) {
    const rc = rawChunks[i]
    if (!rc.isStatic) {
      if (rc.ch === '/' || rc.ch === '\\') nonDotSegUpperBound += 1
    } else {
      const txt = rc.text
      for (let k = 0; k < txt.length; k += 1) {
        const cc = txt.charCodeAt(k)
        if ((cc === 47 || cc === 92) && !(k + 1 < txt.length && txt.charCodeAt(k + 1) === 46 && (k + 2 >= txt.length || txt.charCodeAt(k + 2) === 47 || txt.charCodeAt(k + 2) === 92 || (txt.charCodeAt(k + 2) === 46 && (k + 3 >= txt.length || txt.charCodeAt(k + 3) === 47 || txt.charCodeAt(k + 3) === 92))))) {
          nonDotSegUpperBound += 1
        }
      }
    }
  }

  const prefix = chooseCollisionFreeChunkPrefix(finalSnap)
  const placeholders = []

  const afterDyn = compressHomogeneousDynamicPathRuns(rawChunks, isSchemeUri, isSpecialOrWin, maxPossiblePops, prefix, placeholders, isRootedPath, nonDotSegUpperBound)

  let hasLargeStatic = false
  for (let i = 0; i < afterDyn.length; i += 1) {
    const chnk = afterDyn[i]
    if (chnk.isStatic && ((!chnk.inAuthority && chnk.text.length > 256) || (chnk.inAuthority && chnk.text.length > 512 && NON_ASCII_RE.test(chnk.text)))) {
      hasLargeStatic = true
      break
    }
  }
  if (!hasLargeStatic) return { chunks: afterDyn, placeholders, prefix }

  const isSpecialSchemeUri = ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(schemeLower)
  const compressOversizeNonAsciiAuthRun = (text) => {
    // On special schemes, strip all 294 ICU UTS#46 ignored code points ONCE in authority chunks (100% lossless!)
    let work = isSpecialSchemeUri ? stripUts46IgnorablesForHost(text) : text
    if (work.length <= 512 || !NON_ASCII_RE.test(work)) return work
    // Compress >512-char runs of lowercase non-ASCII non-dot chars in oversize (>512B) authority chunks
    // (guaranteed exceedsDnsBound -> ICU never touches it, and expandCompactCandidate restores exact bytes!)
    let out = ''
    let lastEmit = 0
    let i = 0
    const n = work.length
    while (i < n) {
      if (work.charCodeAt(i) < 0x80) { i += 1; continue }
      const rStart = i
      while (i < n) {
        const cc = work.charCodeAt(i)
        if (cc < 0x80 || cc === 0x3002 || cc === 0xFF0E || cc === 0xFF61) break
        const ch = work[i]
        if (ch !== ch.toLowerCase()) break
        i += 1
      }
      const rEnd = i
      if (rEnd - rStart > 528) {
        let l = rStart + 8
        let r = rEnd - 8
        const prevL = work.charCodeAt(l - 1)
        if (prevL >= 0xD800 && prevL <= 0xDBFF) l += 1
        const prevR = work.charCodeAt(r - 1)
        if (prevR >= 0xD800 && prevR <= 0xDBFF) r -= 1
        if (r - l > 512) {
          const slice = work.slice(l, r)
          if (!slice.includes(prefix)) {
            const token = `${prefix}${placeholders.length}~`
            placeholders.push({ token, raw: slice, slashed: slice })
            out += work.slice(lastEmit, l) + token
            lastEmit = r
          }
        }
      }
    }
    return lastEmit === 0 ? work : out + work.slice(lastEmit)
  }

  let seenQh = false
  const outChunks = afterDyn.map((c) => {
    if (c.isCompositeDyn) return c
    if (!c.isStatic) {
      if (isSchemeUri && !c.inAuthority && (c.ch === '?' || c.ch === '#')) seenQh = true
      return c
    }
    if (c.inAuthority) {
      if (c.text.length > 512 && NON_ASCII_RE.test(c.text)) {
        const authComp = compressOversizeNonAsciiAuthRun(c.text)
        if (authComp !== c.text) return { ...c, text: authComp }
      }
      return c
    }
    let text = c.text
    const hadQhInChunk = isSchemeUri && !seenQh && /[?#]/.test(text)
    if (text.length > 256) {
      if (!isSchemeUri) {
        // Bare POSIX/Windows paths treat '?' and '#' as literal path characters!
        text = compressPathString(text, 0, maxPossiblePops, prefix, placeholders, isSpecialOrWin, false, false, isRootedPath, nonDotSegUpperBound)
      } else if (seenQh) {
        text = compressHugeSingleSegments(text, 0, prefix, placeholders, true, true, isSpecialOrWin)
      } else if (hadQhInChunk) {
        const qhAbs = text.search(/[?#]/)
        if (qhAbs >= 0) {
          let pHead = text.slice(0, qhAbs)
          let qTail = text.slice(qhAbs)
          if (pHead.length > 256) {
            pHead = compressPathString(pHead, 0, maxPossiblePops, prefix, placeholders, isSpecialOrWin, true, false, isRootedPath, nonDotSegUpperBound)
          }
          if (qTail.length > 256) {
            qTail = compressHugeSingleSegments(qTail, 1, prefix, placeholders, true, true, isSpecialOrWin)
          }
          text = pHead + qTail
        }
      } else {
        text = compressPathString(text, 0, maxPossiblePops, prefix, placeholders, isSpecialOrWin, true, false, isRootedPath, nonDotSegUpperBound)
      }
    }
    if (hadQhInChunk) seenQh = true
    if (text === c.text) return c
    return {
      ...c,
      text,
      hasBackslash: c.hasBackslash,
    }
  })

  return { chunks: outChunks, placeholders, prefix }
}

function evaluateCriticalDepthSnapshots(str, outSet, {
  stripInvalidPercent = false,
  stripControls = false,
  hostCache = null,
  prevFinalSnapStripped = null,
  compactGroups = null,
} = {}) {
  const nfcStr = fastNfc(str)
  const { tokens, hadInvalid, decodedNonAscii, droppedAnyCtrl } = analyzePercentDecodeDepths(nfcStr, { stripInvalidPercent, stripControls })
  const n = tokens.length
  if (n === 0) return { hadInvalid, hasCtrlToken: false, maxCtrlDepth: 0, finalSnap: '' }

  // hostEndIdx: decoded scheme+host end (for path dot-segment detection);
  // compAuthEndIdx: maximal literal authority end (for inAuthority compression protection across encoded userinfo/non-special '\'!)
  const hostEndIdx = computeHostEndIndex(tokens)
  const compAuthEndIdx = Math.max(hostEndIdx, computeMaxAuthorityEndForCompression(tokens))

  // Pass 1 (O(N)): identify path '..' pairs (strictly i >= hostEndIdx!), standalone '/./', maxMetaDepth, controls, totalDots, finalSnap
  const isDotDotMember = new Uint8Array(n)
  const isSingleDotSeg = new Uint8Array(n)
  let lastNonCtrlIdx = -1
  let lastDotDotIdx = -1
  let maxMetaDepth = 0
  let maxMetaHops = 0
  let maxCtrlDepth = 0
  let totalDotDotMembers = 0
  let hasCtrlToken = false
  let hasAnySkew = false
  let finalSnap = ''
  let finalHasBackslash = false

  for (let i = 0; i < n; i += 1) {
    const t = tokens[i]
    finalSnap += t.ch
    if (t.ch === '\\') finalHasBackslash = true
    if (t.m && t.d > maxMetaDepth) maxMetaDepth = t.d
    if (t.m && t.h > maxMetaHops) maxMetaHops = t.h
    if (t.m && t.d > 0 && t.h !== t.d) hasAnySkew = true
    const ch = t.ch
    if (ch === '\t' || ch === '\r' || ch === '\n') {
      hasCtrlToken = true
      if (t.d > maxCtrlDepth) maxCtrlDepth = t.d
      continue
    }
    if (i >= hostEndIdx) {
      if (ch === '.') {
        if (lastNonCtrlIdx >= hostEndIdx && tokens[lastNonCtrlIdx].ch === '.') {
          if (isDotDotMember[lastNonCtrlIdx] === 0) {
            isDotDotMember[lastNonCtrlIdx] = 1
            totalDotDotMembers += 1
          }
          if (isDotDotMember[i] === 0) {
            isDotDotMember[i] = 1
            totalDotDotMembers += 1
          }
          lastDotDotIdx = i
        }
      }
    }
    lastNonCtrlIdx = i
  }

  // Mark standalone single-dot '.' path segments (strictly i >= hostEndIdx!) bounded by '/' or '\'
  if (lastDotDotIdx >= 0) {
    let prevCh = ''
    for (let i = hostEndIdx; i < n; i += 1) {
      const ch = tokens[i].ch
      if (ch === '\t' || ch === '\r' || ch === '\n') continue
      if (ch === '.' && isDotDotMember[i] === 0 && (prevCh === '/' || prevCh === '\\')) {
        let nextCh = ''
        for (let j = i + 1; j < n; j += 1) {
          const nc = tokens[j].ch
          if (nc === '\t' || nc === '\r' || nc === '\n') continue
          nextCh = nc
          break
        }
        if (nextCh === '' || nextCh === '/' || nextCh === '\\' || nextCh === '?' || nextCh === '#') {
          isSingleDotSeg[i] = 1
        }
      }
      prevCh = ch
    }
  }

  // When stripControls=true produced the EXACT same finalSnap as the non-stripped pass after control removal
  // (caller ONLY passes prevFinalSnapStripped when maxCtrlDepth <= 1!), depths >= 1 and hops >= 1 are identical
  // because every control token is already decoded at depth/hop >= 1; only depth=0 & hop=0 dot-segment views differ!
  const onlyDepthZeroNeeded = stripControls && prevFinalSnapStripped !== null && finalSnap === prevFinalSnapStripped

  if (!onlyDepthZeroNeeded) {
    // ALWAYS evaluate the final fully-decoded snapshot (depth = Infinity) through full WHATWG new URL()
    emitFullSnapshotCandidates(finalSnap, finalHasBackslash, hasCtrlToken, outSet, hostCache)
  }

  const authorityEndIdx = maxMetaDepth > 1 ? computeAuthorityEndIndex(tokens) : hostEndIdx

  // Find scheme ':' and last authority ':' so a 120-colon non-IPv6 host flood cannot trigger 120 redundant host evaluations!
  let schemeColonIdx = -1
  let lastAuthColonIdx = -1
  for (let i = 0; i <= authorityEndIdx && i < n; i += 1) {
    if (tokens[i].ch === ':') {
      if (schemeColonIdx < 0) schemeColonIdx = i
      else lastAuthColonIdx = i
    }
  }
  const isFileSnap = /^file:/i.test(trimAsciiC0AndSpace(finalSnap))

  // Detect encoded file:/// Windows drive prefix (%43:, %2543:, %4%33:, C%3a, C%253a, C%7c, C\t%3a, /a/../C%3a)
  // for decoded-drive clamping! Uses exact structural hop (td.d>0 ? td.h+1 : 0 vs ts.h) to prevent %2543:+%2f FP!
  const fileDriveSepIndices = new Set()
  const fileDriveHops = new Set()
  if (isFileSnap && (!onlyDepthZeroNeeded || droppedAnyCtrl)) {
    const nextNonCtrlIdx = (startIdx) => {
      let k = startIdx
      while (k < n && (tokens[k].ch === '\t' || tokens[k].ch === '\r' || tokens[k].ch === '\n')) k += 1
      return k
    }
    const checkDriveAt = (pStart) => {
      const p = nextNonCtrlIdx(pStart)
      if (p >= n) return false
      const td = tokens[p]
      const d0 = td.ch.charCodeAt(0)
      if (td.ch.length !== 1 || !((d0 >= 65 && d0 <= 90) || (d0 >= 97 && d0 <= 122))) return false
      const pSep = nextNonCtrlIdx(p + 1)
      if (pSep >= n) return false
      const ts = tokens[pSep]
      if (ts.ch !== ':' && ts.ch !== '|') return false
      const pAfter = nextNonCtrlIdx(pSep + 1)
      const afterCh = pAfter < n ? tokens[pAfter].ch : ''
      if (afterCh !== '' && afterCh !== '/' && afterCh !== '\\' && afterCh !== '?' && afterCh !== '#') return false
      if (td.d > 0 || ts.d > 0) {
        const tdEff = td.d > 0 ? td.h + 1 : 0
        const tsEff = ts.h
        const dHop = Math.max(tdEff, tsEff)
        if (ts.d > 0) fileDriveSepIndices.add(pSep)
        if (fileDriveHops.size < 4) fileDriveHops.add(dHop)
        return true
      }
      return false
    }
    let p0 = hostEndIdx
    while (p0 < n && (tokens[p0].ch === '/' || tokens[p0].ch === '\\' || tokens[p0].ch.charCodeAt(0) <= 0x20)) p0 += 1
    checkDriveAt(p0)
    // Also check mid-path segments when '..' exists (e.g. file:///a/../C%3a/../secret/x%2f..)
    if (lastDotDotIdx >= 0) {
      let scan = p0
      while (scan < n) {
        const ch = tokens[scan].ch
        if (ch === '?' || ch === '#') break
        if (ch === '/' || ch === '\\') {
          while (scan < n && (tokens[scan].ch === '/' || tokens[scan].ch === '\\')) scan += 1
          checkDriveAt(scan)
          continue
        }
        scan += 1
      }
    }
  }
  const hasEncodedFileDrive = fileDriveHops.size > 0

  // Collect critical unlock depths & check for ANY RFC 3986 unreserved split-hex skew (t.h !== t.d) across dots AND delimiters!
  const depthSet = new Set()
  const whatwgDotDepths = new Set()
  let hasRfc3986Skew = false
  if (stripControls && droppedAnyCtrl) depthSet.add(0)
  for (let i = 0; i < n; i += 1) {
    const t = tokens[i]
    if (t.d <= 0) continue
    const ch = t.ch
    const isDotSeg = ch === '.' && (isDotDotMember[i] === 1 || isSingleDotSeg[i] === 1)
    if (isDotSeg && t.d >= 1) {
      if (!onlyDepthZeroNeeded || t.d === 1) {
        whatwgDotDepths.add(t.d - 1)
        depthSet.add(t.d - 1)
      }
      if (t.h >= 1 && t.h !== t.d) hasRfc3986Skew = true
    }
    const isAuthDelim = i <= authorityEndIdx && (
      ch === '@'
      || (ch === '|' && isFileSnap)
      || (ch === ':' && (i === schemeColonIdx || i === lastAuthColonIdx || (isFileSnap && i >= hostEndIdx)))
    )
    const isCriticalMeta = ((ch === '/' || ch === '\\' || ch === '?' || ch === '#') && lastDotDotIdx >= 0)
      || isDotSeg
      || ch === '\t' || ch === '\r' || ch === '\n'
      || isAuthDelim
    if (isCriticalMeta && t.h !== t.d) {
      hasRfc3986Skew = true
    }
    if (onlyDepthZeroNeeded || maxMetaDepth <= 1 || t.d >= maxMetaDepth) continue
    if (isCriticalMeta) {
      depthSet.add(t.d)
    }
  }

  const rfc3986HopDepths = new Set()
  const rfc3986HopDotDepths = new Set()
  if (hasRfc3986Skew) {
    for (let i = 0; i < n; i += 1) {
      const t = tokens[i]
      if (t.d <= 0 || t.h <= 0) continue
      const ch = t.ch
      const isDotSeg = ch === '.' && (isDotDotMember[i] === 1 || isSingleDotSeg[i] === 1)
      if (isDotSeg && t.h >= 1) {
        if (!onlyDepthZeroNeeded || t.h === 1) {
          rfc3986HopDotDepths.add(t.h - 1)
          rfc3986HopDepths.add(t.h - 1)
        }
      }
      if (!onlyDepthZeroNeeded && maxMetaHops > 1 && t.h < maxMetaHops) {
        const isAuthDelim = i <= authorityEndIdx && (
          ch === '@'
          || (ch === '|' && isFileSnap)
          || (ch === ':' && (i === schemeColonIdx || i === lastAuthColonIdx || (isFileSnap && i >= hostEndIdx)))
        )
        if (((ch === '/' || ch === '\\' || ch === '?' || ch === '#') && lastDotDotIdx >= 0)
          || isDotSeg
          || ch === '\t' || ch === '\r' || ch === '\n'
          || isAuthDelim) {
          rfc3986HopDepths.add(t.h)
        }
      }
    }
  }

  if (depthSet.size === 0 && rfc3986HopDepths.size === 0 && !hasEncodedFileDrive) {
    return { hadInvalid, hasCtrlToken, maxCtrlDepth, finalSnap }
  }
  const sortedDepths = [...depthSet].sort((a, b) => a - b)

  // Coalesce contiguous static tokens into chunks ONCE, flushing strictly at compAuthEndIdx so authority chunks
  // are cleanly tagged inAuthority=true across ALL chunk indices and NEVER compressed!
  const rawChunks = []
  let runText = ''
  let runBackslash = false
  let runCtrl = false
  let runDot = false
  let runInAuth = false
  const flushRun = () => {
    if (!runText) return
    rawChunks.push({
      isStatic: true,
      inAuthority: runInAuth,
      text: decodedNonAscii ? fastNfc(runText) : runText,
      hasBackslash: runBackslash,
      hasCtrl: runCtrl,
      hasDot: runDot,
    })
    runText = ''
    runBackslash = false
    runCtrl = false
    runDot = false
  }
  for (let i = 0; i < n; i += 1) {
    if (i === compAuthEndIdx && runText) flushRun()
    const inAuth = i < compAuthEndIdx
    const t = tokens[i]
    if (t.d > 0 && t.m) {
      flushRun()
      rawChunks.push({
        isStatic: false,
        inAuthority: inAuth,
        inFileDriveWindow: fileDriveSepIndices.has(i),
        ch: t.ch,
        d: t.d,
        h: t.h,
        m: t.m,
        isDotSeg: t.ch === '.' && (isDotDotMember[i] === 1 || isSingleDotSeg[i] === 1),
      })
    } else {
      if (!runText) runInAuth = inAuth
      runText += t.ch
      if (t.ch === '\\') runBackslash = true
      if (t.ch === '\t' || t.ch === '\r' || t.ch === '\n') runCtrl = true
      if (t.ch === '.') runDot = true
    }
  }
  flushRun()

  // Compress indestructible large path static runs & homogeneous dynamic floods IN-PLACE (never touching authority!)
  const maxPossiblePops = Math.floor(totalDotDotMembers / 2) + 2
  const { chunks: activeChunks, placeholders, prefix: tokenPrefix } = compressStaticChunksForDepths(rawChunks, finalSnap, maxPossiblePops)

  const compactEntries = (placeholders.length > 0 && compactGroups) ? [] : null
  const seenCompact = placeholders.length > 0 ? new Set() : null
  let placeholderMap = null
  const expandCompactCandidate = (compact, useSlashed) => {
    if (placeholders.length === 0) return compact
    if (!placeholderMap) {
      placeholderMap = new Map()
      for (let i = 0; i < placeholders.length; i += 1) {
        placeholderMap.set(placeholders[i].token, placeholders[i])
      }
    }
    // Single-pass O(N) linear scanner (at most 2 passes if nested) - 100% immune to $-injection AND O(P*N) DOS-13!
    let cur = compact
    for (let pass = 0; pass < 2; pass += 1) {
      let pos = cur.indexOf(tokenPrefix)
      if (pos < 0) break
      let out = ''
      let last = 0
      while (pos >= 0) {
        const endTil = cur.indexOf('~', pos + tokenPrefix.length)
        if (endTil < 0) break
        const tok = cur.slice(pos, endTil + 1)
        const p = placeholderMap.get(tok)
        if (!p) {
          pos = cur.indexOf(tokenPrefix, pos + tokenPrefix.length)
          continue
        }
        out += cur.slice(last, pos)
        if (useSlashed && p.dropTrailingSlash) {
          if (endTil + 1 < cur.length && cur.charCodeAt(endTil + 1) === 47) {
            last = endTil + 2
          } else {
            last = endTil + 1
          }
        } else {
          out += useSlashed ? p.slashed : p.raw
          last = endTil + 1
        }
        pos = cur.indexOf(tokenPrefix, last)
      }
      cur = out + cur.slice(last)
    }
    return cur
  }
  const addNormalizedCandidate = (compact, useSlashed) => {
    if (!compact) return
    if (placeholders.length === 0) {
      outSet.add(compact)
      return
    }
    const cKey = `${useSlashed ? 1 : 0}|${compact}`
    if (seenCompact.has(cKey)) return
    seenCompact.add(cKey)
    if (compactEntries) {
      compactEntries.push({ compact, useSlashed, expanded: null })
    } else {
      outSet.add(expandCompactCandidate(compact, useSlashed))
    }
  }

  // Cache canonical authority prefixes across ALL depths; strip userinfo AND UTS#46-ignored chars before keying
  // so 90 host-%2e depths with 10,000 \u00AD (DOS-12) never hammer ICU UTS#46!
  const authCache = new Map()
  const resolveCachedAuth = (rawAuth, stripPreControls) => {
    const sepIdx = rawAuth.indexOf('://')
    let dedupAuth = rawAuth
    if (sepIdx >= 0) {
      const sch = rawAuth.slice(0, sepIdx).toLowerCase()
      let hostPort = stripLastAtUserinfo(rawAuth.slice(sepIdx + 3))
      if (['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(sch)) {
        hostPort = stripUts46IgnorablesForHost(hostPort)
      }
      dedupAuth = `${rawAuth.slice(0, sepIdx + 3)}${hostPort}`
    }
    const key = `${stripPreControls ? 1 : 0}|${dedupAuth}`
    if (authCache.has(key)) return authCache.get(key)
    const normBase = normalizeUriForAclMatch(`${dedupAuth}/`, {
      metaMode: 'preserve-all',
      allowWildcard: false,
      stripPreControls,
      stripPostControls: false,
      skipDecode: true,
      hostCache,
    })
    const result = (normBase && normBase.endsWith('/')) ? normBase.slice(0, -1) : null
    authCache.set(key, result)
    return result
  }

  const seenFastKeys = new Set()
  const emitFastDynamicVariant = (activeSnap, stripPreControls, convertBackslash) => {
    const split = splitSnapAuthorityAndPath(activeSnap, stripPreControls, convertBackslash, hostCache)
    if (!split) return false
    const authPrefix = resolveCachedAuth(split.rawAuth, stripPreControls)
    if (!authPrefix) return false
    const effectiveConvertBs = split.isSpecial || convertBackslash
    const fastKey = `${authPrefix}|${split.scheme}|${split.isSpecial ? 1 : 0}|${effectiveConvertBs ? 1 : 0}|${stripPreControls ? 1 : 0}|${split.pathTail}`
    if (seenFastKeys.has(fastKey)) return true
    seenFastKeys.add(fastKey)
    let activeTail = split.pathTail
    if (stripPreControls) {
      activeTail = fastNfc(activeTail)
    }
    activeTail = trimTrailingAsciiC0AndSpace(activeTail)
    const qhIdx = activeTail.search(/[?#]/)
    if (qhIdx >= 0) {
      let rawPath = activeTail.slice(0, qhIdx)
      let suffix = activeTail.slice(qhIdx)
      if (suffix === '?' || suffix === '#') suffix = ''
      if (effectiveConvertBs) {
        rawPath = rawPath.replace(/\\/g, '/')
        if (!split.isSpecial && suffix) suffix = suffix.replace(/\\/g, '/')
      }
      const normPath = normalizeWhatwgPath(rawPath, split.scheme)
      addNormalizedCandidate(`${authPrefix}${normPath}${suffix}`, effectiveConvertBs)
      return true
    }
    const rawPath = effectiveConvertBs ? activeTail.replace(/\\/g, '/') : activeTail
    const normPath = normalizeWhatwgPath(rawPath, split.scheme)
    addNormalizedCandidate(`${authPrefix}${normPath}`, effectiveConvertBs)
    return true
  }

  const seenFallbackKeys = new Set()
  const emitVariantOrFallback = (activeSnap, stripPreControls, convertBackslash) => {
    if (emitFastDynamicVariant(activeSnap, stripPreControls, convertBackslash)) return
    const fbKey = `${stripPreControls ? 1 : 0}|${convertBackslash ? 1 : 0}|${activeSnap}`
    if (seenFallbackKeys.has(fbKey)) return
    seenFallbackKeys.add(fbKey)
    const normActive = normalizeUriForAclMatch(activeSnap, {
      metaMode: convertBackslash ? 'preserve-slash-decode-backslash' : 'preserve-all',
      allowWildcard: false,
      stripPreControls,
      stripPostControls: false,
      skipDecode: true,
      hostCache,
    })
    if (!normActive) return
    const schemeM = /^([a-z][a-z0-9+.-]+):/.exec(normActive)
    const fbScheme = schemeM ? schemeM[1] : ''
    const fbIsSpecial = ['http', 'https', 'ws', 'wss', 'ftp', 'file'].includes(fbScheme)
    const fbIsWindowsDrive = !fbScheme && /^[A-Za-z]:\//.test(normActive)
    addNormalizedCandidate(normActive, fbIsSpecial || fbIsWindowsDrive || convertBackslash)
  }

  const emitAllVariantsForSnap = (activeSnap, snapHasBackslash) => {
    emitVariantOrFallback(activeSnap, false, false)
    if (snapHasBackslash) emitVariantOrFallback(activeSnap, false, true)
    if (hasCtrlToken) {
      emitVariantOrFallback(activeSnap, true, false)
      if (snapHasBackslash) emitVariantOrFallback(activeSnap, true, true)
    }
  }

  const pickCompositeState = (states, depth) => {
    let picked = states[0]
    for (let s = 1; s < states.length; s += 1) {
      if (states[s].minDepth <= depth) picked = states[s]
      else break
    }
    return picked
  }

  // Decoded-drive clamping views for file:///%43:, %2543:, %4%33:, C%3a, C%253a, C\t%3a, /a/../C%3a (with %2e%2e dots!)
  // Keeps 0-hop Pass 0 preserve-all WHATWG-faithful for file:///secret/* AND prevents %2543:+1-hop-%2f FP!
  if (hasEncodedFileDrive) {
    for (const fileDriveHop of fileDriveHops) {
      const preDriveHop = Math.max(0, fileDriveHop - 1)
      let driveSnap = ''
      let driveHasBackslash = false
      for (let i = 0; i < activeChunks.length; i += 1) {
        const c = activeChunks[i]
        if (c.isCompositeDyn) {
          const st = pickCompositeState(c.hStates, preDriveHop)
          driveSnap += st.text
          if (st.hasBackslash) driveHasBackslash = true
        } else if (c.isStatic) {
          driveSnap += c.text
          if (c.hasBackslash) driveHasBackslash = true
        } else if (c.inFileDriveWindow || c.h < fileDriveHop || (c.isDotSeg && c.h <= fileDriveHop) || (c.inAuthority && c.h <= fileDriveHop)) {
          driveSnap += c.ch
          if (c.ch === '\\') driveHasBackslash = true
        } else {
          driveSnap += `%${c.m}`
        }
      }
      emitAllVariantsForSnap(driveSnap, driveHasBackslash)
    }
  }

  let prevActiveSnap = ''
  for (const depth of sortedDepths) {
    let activeSnap = ''
    let snapHasBackslash = false
    if (depth > 0 || (stripControls && droppedAnyCtrl)) {
      for (let i = 0; i < activeChunks.length; i += 1) {
        const c = activeChunks[i]
        if (c.isCompositeDyn) {
          const st = pickCompositeState(c.dStates, depth)
          activeSnap += st.text
          if (st.hasBackslash) snapHasBackslash = true
        } else if (c.isStatic) {
          activeSnap += c.text
          if (c.hasBackslash) snapHasBackslash = true
        } else if (c.d <= depth) {
          activeSnap += c.ch
          if (c.ch === '\\') snapHasBackslash = true
        } else {
          activeSnap += `%${c.m}`
        }
      }
      if (activeSnap !== prevActiveSnap) {
        prevActiveSnap = activeSnap
        emitAllVariantsForSnap(activeSnap, snapHasBackslash)
      }
    }

    // WHATWG single-encoded %2e dot-segment view at depth (d - 1): resolves single-encoded %2e
    // (chunks with isDotSeg && c.d === depth + 1) as literal '.' while keeping %2f/%5c opaque!
    if (whatwgDotDepths.has(depth)) {
      let dotSnap = ''
      let dotHasBackslash = false
      for (let i = 0; i < activeChunks.length; i += 1) {
        const c = activeChunks[i]
        if (c.isCompositeDyn) {
          const st = pickCompositeState(c.dStates, depth)
          dotSnap += st.text
          if (st.hasBackslash) dotHasBackslash = true
        } else if (c.isStatic) {
          dotSnap += c.text
          if (c.hasBackslash) dotHasBackslash = true
        } else if (c.d <= depth || (c.isDotSeg && c.d === depth + 1)) {
          dotSnap += c.ch
          if (c.ch === '\\') dotHasBackslash = true
        } else {
          dotSnap += `%${c.m}`
        }
      }
      if (dotSnap !== activeSnap && dotSnap !== prevActiveSnap) {
        emitAllVariantsForSnap(dotSnap, dotHasBackslash)
      }
    }
  }

  // RFC 3986 Sec 6.2.2.2 unreserved-normalized structural-hop views (closes BOTH split-hex dots %2%65
  // AND split-hex delimiters %2%66, %5%63, %3%66, %2%33 alongside %252f / %252e!)
  if (rfc3986HopDepths.size > 0) {
    const sortedHops = [...rfc3986HopDepths].sort((a, b) => a - b)
    let prevHopSnap = prevActiveSnap
    for (const hop of sortedHops) {
      let hSnap = ''
      let hHasBackslash = false
      if (hop > 0) {
        for (let i = 0; i < activeChunks.length; i += 1) {
          const c = activeChunks[i]
          if (c.isCompositeDyn) {
            const st = pickCompositeState(c.hStates, hop)
            hSnap += st.text
            if (st.hasBackslash) hHasBackslash = true
          } else if (c.isStatic) {
            hSnap += c.text
            if (c.hasBackslash) hHasBackslash = true
          } else if (c.h <= hop) {
            hSnap += c.ch
            if (c.ch === '\\') hHasBackslash = true
          } else {
            hSnap += `%${c.m}`
          }
        }
        if (hSnap !== prevHopSnap) {
          prevHopSnap = hSnap
          emitAllVariantsForSnap(hSnap, hHasBackslash)
        }
      }
      if (rfc3986HopDotDepths.has(hop)) {
        let hDotSnap = ''
        let hDotHasBackslash = false
        for (let i = 0; i < activeChunks.length; i += 1) {
          const c = activeChunks[i]
          if (c.isCompositeDyn) {
            const st = pickCompositeState(c.hStates, hop)
            hDotSnap += st.text
            if (st.hasBackslash) hDotHasBackslash = true
          } else if (c.isStatic) {
            hDotSnap += c.text
            if (c.hasBackslash) hDotHasBackslash = true
          } else if (c.h <= hop || (c.isDotSeg && c.h === hop + 1)) {
            hDotSnap += c.ch
            if (c.ch === '\\') hDotHasBackslash = true
          } else {
            hDotSnap += `%${c.m}`
          }
        }
        if (hDotSnap !== hSnap && hDotSnap !== prevHopSnap) {
          emitAllVariantsForSnap(hDotSnap, hDotHasBackslash)
        }
      }
    }
  }
  if (compactEntries && compactEntries.length > 0) {
    compactGroups.push({
      entries: compactEntries,
      tokenPrefix,
      expand: expandCompactCandidate,
    })
  }
  return { hadInvalid, hasCtrlToken, maxCtrlDepth, finalSnap }
}

function collectProxyDecodeLatticeCandidates(initialLayer, sharedHostCache = null, compactGroups = null) {
  const outSet = new Set()
  const hostCache = sharedHostCache || new Map()
  const isMailto = /^mailto:/i.test(initialLayer.replace(/[\t\r\n]/g, ''))

  // Pass 0: full 5-mode PDA lattice (or single decode-all pass for opaque mailto:) + decoupled control views
  collectNormalizedCandidatesForLayer(initialLayer, outSet, { includeDecodeAll: true, isMailto, hostCache })

  // Layer-invariant invalid-percent strip ONCE in O(N) char-code scan (zero per-pass regexes!)
  const stripped = stripInvalidPercentFast(initialLayer)
  if (stripped.strippedAny && stripped.text !== initialLayer) {
    collectNormalizedCandidatesForLayer(stripped.text, outSet, { includeDecodeAll: true, isMailto, hostCache })
  }

  if (initialLayer.includes('%')) {
    if (isMailto) {
      // Structural RFC 6068 mailto: pass with depth-2+ invalid-percent stripping (closes mailto:al%25FFice@corp.example)
      const normCleanMailto = normalizeUriForAclMatch(initialLayer, {
        metaMode: 'decode-all',
        allowWildcard: false,
        stripPreControls: true,
        stripPostControls: true,
        stripInvalidPercent: true,
        hostCache,
      })
      if (normCleanMailto) outSet.add(normCleanMailto)
    } else {
      const rawEval = evaluateCriticalDepthSnapshots(initialLayer, outSet, {
        stripInvalidPercent: false,
        stripControls: false,
        hostCache,
        compactGroups,
      })
      let anyCtrl = rawEval.hasCtrlToken || /[\t\r\n]/.test(initialLayer)
      const anyInvalid = stripped.strippedAny || rawEval.hadInvalid
      let strippedEval = null
      if (anyInvalid) {
        strippedEval = evaluateCriticalDepthSnapshots(initialLayer, outSet, {
          stripInvalidPercent: true,
          stripControls: false,
          hostCache,
          compactGroups,
        })
        if (strippedEval.hasCtrlToken) anyCtrl = true
      }
      if (anyCtrl) {
        // Only enable onlyDepthZeroNeeded optimization when maxCtrlDepth <= 1 (closes %2509 / %0%39 / %0%6%31 regressions!)
        const rawStrippedFinal = (rawEval.finalSnap && rawEval.maxCtrlDepth <= 1)
          ? rawEval.finalSnap.replace(/[\t\r\n]/g, '')
          : null
        const ctrlEval = evaluateCriticalDepthSnapshots(initialLayer, outSet, {
          stripInvalidPercent: false,
          stripControls: true,
          hostCache,
          prevFinalSnapStripped: rawStrippedFinal,
          compactGroups,
        })
        if (anyInvalid || ctrlEval.hadInvalid) {
          const strippedFinal = (strippedEval?.finalSnap && strippedEval.maxCtrlDepth <= 1)
            ? strippedEval.finalSnap.replace(/[\t\r\n]/g, '')
            : null
          evaluateCriticalDepthSnapshots(initialLayer, outSet, {
            stripInvalidPercent: true,
            stripControls: true,
            hostCache,
            prevFinalSnapStripped: strippedFinal,
            compactGroups,
          })
        }
      }
    }
  }
  return outSet
}

function matchesCompactGroups(groups, normPattern, mailtoRecipientCache, hostCache) {
  if (!groups || groups.length === 0) return false
  const isWildcard = normPattern.endsWith('*')
  const prefixTarget = isWildcard ? normPattern.slice(0, -1) : normPattern
  const isStrictPrefix = isWildcard
    || /^[a-z][a-z0-9+.-]+:/.test(normPattern)
    || normPattern.startsWith('/')
    || /^[A-Za-z]:\//.test(normPattern)
  const isMailtoPat = normPattern.startsWith('mailto:')
  for (let g = 0; g < groups.length; g += 1) {
    const { entries, tokenPrefix, expand } = groups[g]
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]
      const { compact, useSlashed } = entry
      // O(1) prefix rejection BEFORE expanding 20KB placeholder (100% exact: chars before first token are identical!)
      if (isMailtoPat) {
        if (!compact.startsWith('mailto:')) continue
      } else if (isStrictPrefix && prefixTarget.length > 0) {
        const tokIdx = compact.indexOf(tokenPrefix)
        const safeLen = tokIdx < 0 ? compact.length : tokIdx
        const cmpLen = Math.min(prefixTarget.length, safeLen)
        if (cmpLen > 0 && compact.slice(0, cmpLen) !== prefixTarget.slice(0, cmpLen)) {
          continue
        }
      }
      // Memoize entry.expanded across rules (eliminates O(R * D * P * N) DOS-13 multi-rule re-expansion!)
      if (entry.expanded === null) {
        entry.expanded = expand(compact, useSlashed)
      }
      if (matchesNormalizedPattern(entry.expanded, normPattern, mailtoRecipientCache, hostCache)) return true
    }
  }
  return false
}

function buildSourceAclCandidateProfile(sourceText) {
  // Normalize raw input to NFC ONCE at entry so downstream fastNfc calls hit O(N) already-NFC fast path (~0.07ms)!
  const baseLayer = fastNfc(trimAsciiC0AndSpace(sourceText))
  // Restrict headCandidates split strictly to scheme-qualified authority URIs with a HUGE (>2048B) query/hash tail;
  // keep a 1-byte '?x' / '#x' sentinel so EOF NEVER moves onto the path (eliminating trailing %20 / %09 / %FF FPs!)
  const isAuthorityScheme = /^[A-Za-z][A-Za-z0-9+.-]+:\/\//.test(baseLayer)
    || /^(?:http|https|ws|wss|ftp|file):/i.test(baseLayer)
  const qhIdx = isAuthorityScheme ? baseLayer.search(/[?#]/) : -1
  const hasLargeQueryOrHash = qhIdx > 0 && (baseLayer.length - qhIdx) > 2048
  let fullSet = null
  let fullCompactGroups = null
  let headSet = null
  let headCompactGroups = null
  const mailtoRecipientCache = new Map()
  const hostCache = new Map()
  return {
    isAuthorityScheme,
    hasQueryOrHash: hasLargeQueryOrHash,
    mailtoRecipientCache,
    hostCache,
    getFullCandidates() {
      if (!fullSet) {
        fullCompactGroups = []
        fullSet = collectProxyDecodeLatticeCandidates(baseLayer, hostCache, fullCompactGroups)
      }
      return fullSet
    },
    getFullCompactGroups() {
      this.getFullCandidates()
      return fullCompactGroups
    },
    getHeadCandidates() {
      if (!hasLargeQueryOrHash) return null
      if (!headSet) {
        headCompactGroups = []
        headSet = collectProxyDecodeLatticeCandidates(`${baseLayer.slice(0, qhIdx + 1)}x`, hostCache, headCompactGroups)
      }
      return headSet
    },
    getHeadCompactGroups() {
      if (!hasLargeQueryOrHash) return null
      this.getHeadCandidates()
      return headCompactGroups
    },
  }
}

function matchesSourceProfile(sourceProfile, pattern) {
  if (!sourceProfile || !pattern) return false
  if (pattern === '*') return true
  const normPattern = normalizeUriForAclMatch(pattern, { metaMode: 'decode-all', allowWildcard: true, stripControls: true })
  // Only short-circuit via headCandidates when normPattern itself is a scheme-qualified authority URI
  // with NO ?/# constraint (non-scheme substring patterns like 'payroll.pdf' MUST check ?query/#hash too!).
  const isPatternAuthorityUri = /^[a-z][a-z0-9+.-]+:\/\//.test(normPattern)
  if (sourceProfile.isAuthorityScheme && sourceProfile.hasQueryOrHash && isPatternAuthorityUri && !/[?#]/.test(normPattern)) {
    const headCandidates = sourceProfile.getHeadCandidates()
    if (headCandidates) {
      for (const cand of headCandidates) {
        if (matchesNormalizedPattern(cand, normPattern, sourceProfile.mailtoRecipientCache, sourceProfile.hostCache)) return true
      }
      if (matchesCompactGroups(sourceProfile.getHeadCompactGroups(), normPattern, sourceProfile.mailtoRecipientCache, sourceProfile.hostCache)) {
        return true
      }
      return false
    }
  }
  const fullCandidates = sourceProfile.getFullCandidates()
  for (const cand of fullCandidates) {
    if (matchesNormalizedPattern(cand, normPattern, sourceProfile.mailtoRecipientCache, sourceProfile.hostCache)) return true
  }
  if (matchesCompactGroups(sourceProfile.getFullCompactGroups(), normPattern, sourceProfile.mailtoRecipientCache, sourceProfile.hostCache)) {
    return true
  }
  return false
}

// Writing one event stops this process until the disk has it (10-150 ms, seconds on a busy disk), so events that arrive
// together are written together. 32 keeps the rest of one write short.
const BUS_EVENTS_PER_WRITE = 32
// Bus events can wait in their queue, so writing them never holds the bridge up for another process's lock.
const BUS_LOCK_WAIT_MS = 50
const isLocked = err => err?.errcode === 5 || err?.errcode === 6 || /database (?:table )?is locked/i.test(err?.message || '')

/**
 * Create the live Agent Wiki Runtime (W0-W5 SQLite WAL + Philosophy #1/#2/#8/#10/#11).
 * Strictly additive: does not mutate legacy DM openWikiWrites serialization.
 */
export function createAgentWikiRuntime({
  dataDir,
  defaultAgentId = 'agent-main',
  now = Date.now,
  maxOpenStores = MAX_OPEN_WIKI_STORES,
} = {}) {
  if (!dataDir || typeof dataDir !== 'string' || dataDir.includes('\0')) {
    throw new Error('createAgentWikiRuntime requires dataDir')
  }
  const cleanDataDir = path.resolve(dataDir)
  if (hasSymlinkAncestorSync(cleanDataDir)) {
    throw Object.assign(new Error('Agent Wiki dataDir must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
  }
  let existingData = null
  try { existingData = fs.lstatSync(cleanDataDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existingData && (existingData.isSymbolicLink() || !existingData.isDirectory())) {
    throw Object.assign(new Error('Agent Wiki dataDir must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
  }
  if (!existingData) {
    fs.mkdirSync(cleanDataDir, { recursive: true, mode: 0o700 })
    if (hasSymlinkAncestorSync(cleanDataDir)) {
      throw Object.assign(new Error('Agent Wiki dataDir must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
    }
  }
  const dataStat = fs.lstatSync(cleanDataDir)
  if (dataStat.isSymbolicLink() || !dataStat.isDirectory()) {
    throw Object.assign(new Error('Agent Wiki dataDir must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
  }
  const canonicalDataDir = fs.realpathSync.native(cleanDataDir)
  const storePoolLimit = Number.isInteger(maxOpenStores) && maxOpenStores >= 1 ? maxOpenStores : MAX_OPEN_WIKI_STORES
  const rootDir = path.join(canonicalDataDir, 'agent-wiki')
  let existingRoot = null
  try { existingRoot = fs.lstatSync(rootDir) } catch (error) { if (error?.code !== 'ENOENT') throw error }
  if (existingRoot && (existingRoot.isSymbolicLink() || !existingRoot.isDirectory())) {
    throw Object.assign(new Error('Agent Wiki directory must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
  }
  if (!existingRoot) {
    try { fs.mkdirSync(rootDir, { recursive: false, mode: 0o700 }) } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  const rootStat = fs.lstatSync(rootDir)
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw Object.assign(new Error('Agent Wiki directory must not be a symbolic link'), { code: 'AGENT_WIKI_INVALID_PATH' })
  }

  const aclPath = path.join(rootDir, 'acl-policy.json')
  const tombstonesPath = path.join(rootDir, 'org-forget-tombstones.json')
  const ownershipPath = path.join(rootDir, 'agent-ownership.json')
  const epochPath = path.join(rootDir, 'state-epoch.json')
  const metaLockPath = path.join(rootDir, '.agent-wiki-meta.sqlite')
  let metaLockDb = null
  let metaLockDepth = 0
  function getMetaLockDb() {
    if (metaLockDb) return metaLockDb
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      if (!isPrivateSqliteFile(`${metaLockPath}${suffix}`, { ephemeral: suffix !== '' })) {
        throw Object.assign(new Error('Agent Wiki metadata lock file is not private'), { code: 'AGENT_WIKI_INVALID_PATH', httpStatus: 500 })
      }
    }
    const fd = fs.openSync(metaLockPath, fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0), 0o600)
    fs.closeSync(fd)
    const db = new DatabaseSync(metaLockPath)
    try {
      db.exec('PRAGMA busy_timeout=5000;')
      for (let attempt = 0; attempt < 25; attempt += 1) {
        try {
          db.exec('PRAGMA journal_mode=TRUNCATE;')
          db.exec('CREATE TABLE IF NOT EXISTS _meta_lock (id INTEGER PRIMARY KEY CHECK (id = 1));')
          break
        } catch (err) {
          if (!isLocked(err) || attempt === 24) throw err
          Atomics.wait(META_LOCK_WAIT_BUF, 0, 0, Math.min(40, 4 + attempt * 2) + Math.floor(Math.random() * 6))
        }
      }
    } catch (err) {
      try { db.close() } catch {}
      throw err
    }
    metaLockDb = db
    return metaLockDb
  }
  function withMetadataLock(fn, lockWaitMs = 5000) {
    if (metaLockDepth > 0) return fn()
    const db = getMetaLockDb()
    if (lockWaitMs !== 5000) db.exec(`PRAGMA busy_timeout=${lockWaitMs};`)
    try { db.exec('BEGIN IMMEDIATE') } finally { if (lockWaitMs !== 5000) db.exec('PRAGMA busy_timeout=5000;') }
    metaLockDepth += 1
    try {
      const result = fn()
      try { db.exec('COMMIT') } catch { try { db.exec('ROLLBACK') } catch {} }
      return result
    } catch (err) {
      try { if (db.isTransaction) db.exec('ROLLBACK') } catch {}
      throw err
    } finally {
      metaLockDepth -= 1
    }
  }
  const stores = new Map()
  const savedEpoch = readJsonFileSafe(epochPath, null)
  const safeNowMs = () => {
    const ms = typeof now === 'function' ? now() : Date.now()
    return typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : Date.now()
  }
  const safeNowIso = () => new Date(safeNowMs()).toISOString()
  let stateEpoch = Number.isSafeInteger(savedEpoch?.stateEpoch) && savedEpoch.stateEpoch >= 1 ? savedEpoch.stateEpoch : 1
  let lastEpochReason = typeof savedEpoch?.lastReason === 'string' ? savedEpoch.lastReason : 'init'
  let lastEpochAt = typeof savedEpoch?.updatedAt === 'string' ? savedEpoch.updatedAt : safeNowIso()
  let entryEpochs = readEntryEpochs(savedEpoch)
  const unsubscribers = []
  const closers = [] // what still has to be written before the stores close
  let closed = false

  function entryEpochKey(agentId, entryId) {
    return `${agentId}\0${String(entryId)}`
  }

  function readEntryEpochs(snapshot) {
    const entries = isPlainObject(snapshot?.entryEpochs) ? Object.entries(snapshot.entryEpochs) : []
    return new Map(entries.slice(-5000).filter(([, v]) => Number.isSafeInteger(v) && v >= 1))
  }

  function persistEpochState(publish) {
    const obj = Object.create(null)
    for (const [k, v] of entryEpochs.entries()) obj[k] = v
    publish(epochPath, {
      stateEpoch,
      lastReason: lastEpochReason,
      updatedAt: lastEpochAt,
      entryEpochs: obj,
    })
  }

  function syncStateEpochFromDisk() {
    const disk = readJsonFileSafe(epochPath, null)
    const diskEpoch = Number.isSafeInteger(disk?.stateEpoch) && disk.stateEpoch >= 1 ? disk.stateEpoch : 1
    if (diskEpoch > stateEpoch) {
      stateEpoch = diskEpoch
      if (typeof disk?.lastReason === 'string') lastEpochReason = disk.lastReason
      if (typeof disk?.updatedAt === 'string') lastEpochAt = disk.updatedAt
      // This is a complete snapshot, not a delta: missing keys were forgotten or evicted.
      entryEpochs = readEntryEpochs(disk)
    }
    return stateEpoch
  }

  function nextMonotonicStateEpoch() {
    syncStateEpochFromDisk()
    return stateEpoch + 1
  }

  function advanceStateEpoch(reason = 'mutation', { agentId = null, recordEntryId = null, removeEntryId = null, targetEpoch = null, publish = writeJsonFileAtomic } = {}) {
    // publish null: inside withMetadataRollback, which has read the file already; the caller writes it once, at the end.
    const next = publish ? nextMonotonicStateEpoch() : stateEpoch + 1
    const candidate = Number.isSafeInteger(targetEpoch) && targetEpoch > stateEpoch ? Math.max(targetEpoch, next) : next
    stateEpoch = candidate
    lastEpochReason = safeSlice(reason || 'mutation', 80)
    lastEpochAt = safeNowIso()
    if (recordEntryId) {
      const k = agentId ? entryEpochKey(agentId, recordEntryId) : String(recordEntryId)
      entryEpochs.delete(k)
      entryEpochs.set(k, stateEpoch)
      while (entryEpochs.size > 5000) {
        const oldestKey = entryEpochs.keys().next().value
        if (oldestKey === undefined) break
        entryEpochs.delete(oldestKey)
      }
    }
    if (removeEntryId) {
      if (agentId) entryEpochs.delete(entryEpochKey(agentId, removeEntryId))
      else entryEpochs.delete(String(removeEntryId))
    }
    if (publish) persistEpochState(publish)
    return stateEpoch
  }

  // No backup files or fallible filesystem cleanup after SQLite commits. Previous
  // bytes are held only for this call, including during synchronous error recovery.
  function withMetadataRollback(store, action, lockWaitMs) {
    if (store?.inTransaction) throw new Error('Agent Wiki mutation requires its own transaction')
    return withMetadataLock(() => {
      syncStateEpochFromDisk()
      const prior = [stateEpoch, lastEpochReason, lastEpochAt, new Map(entryEpochs)]
      const publications = []
      function publish(filePath, data) {
        const file = path.resolve(filePath)
        if (metadataBeforeCommit.has(file)) throw new Error('Agent Wiki metadata publication in progress')
        const entry = { file, prior: readMetadataBytes(file), empty: Array.isArray(data) ? '[]' : '{}' }
        publications.push(entry)
        metadataBeforeCommit.set(file, entry.prior)
        entry.written = writeJsonFileAtomic(file, data)
      }
      try {
        return action(publish)
      } catch (error) {
        ;[stateEpoch, lastEpochReason, lastEpochAt, entryEpochs] = prior
        const failures = []
        for (const entry of publications.reverse()) {
          if (!entry.written) continue
          try { restoreMetadata(entry) } catch (err) { failures.push(err) }
        }
        if (failures.length) {
          throw Object.assign(new AggregateError(failures, 'Agent Wiki metadata restore failed', { cause: error }), { httpStatus: 503 })
        }
        throw error
      } finally {
        for (const { file } of publications) metadataBeforeCommit.delete(file)
      }
    }, lockWaitMs)
  }

  const observedOrg = new Set()
  function ownershipUnavailable() {
    return Object.assign(new Error('Agent Wiki ownership unavailable'), { httpStatus: 503 })
  }

  // Read on demand: another runtime may have registered an owner in this dataDir.
  function loadOwnershipMap() {
    const owners = Object.create(null)
    let saved
    try {
      const bytes = readMetadataBytes(ownershipPath)
      if (bytes === null) return owners
      saved = JSON.parse(bytes)
    } catch {
      throw ownershipUnavailable()
    }
    if (!isPlainObject(saved)) throw ownershipUnavailable()
    // Validate only the requested agent. Do not discard another agent's damaged value.
    return Object.assign(owners, saved)
  }

  function getOwnership(store, owners = loadOwnershipMap()) {
    const { agentId } = store
    if (Object.hasOwn(owners, agentId) && !OWNERSHIP_SET.has(owners[agentId])) throw ownershipUnavailable()
    if (agentId.startsWith('org-')) return 'org'
    if (owners[agentId] === 'org') {
      observedOrg.add(agentId)
      return 'org'
    }
    if (observedOrg.has(agentId) || store.orgOwnershipConfirmed) throw ownershipUnavailable()
    return 'personal'
  }

  function registerOwnership(store, requested, publish) {
    const owners = loadOwnershipMap()
    const current = getOwnership(store, owners)
    const next = current === 'org' ? 'org' : requested || current
    if (requested && owners[store.agentId] !== next) {
      owners[store.agentId] = next
      publish(ownershipPath, owners)
    }
    if (next === 'org' && !store.agentId.startsWith('org-')) store.confirmOrgOwnership()
    return next
  }

  function aclPolicyUnavailable() {
    return Object.assign(new Error('Agent Wiki ACL policy unavailable'), { code: 'AGENT_WIKI_ACL_UNAVAILABLE', httpStatus: 503 })
  }

  function loadAclPolicy() {
    let bytes
    try {
      bytes = readMetadataBytes(aclPath)
    } catch {
      throw aclPolicyUnavailable()
    }
    if (bytes === null) {
      return { epoch: 1, revokedSources: [], auditLog: [] }
    }
    let raw
    try {
      raw = JSON.parse(bytes)
    } catch {
      throw aclPolicyUnavailable()
    }
    if (
      !isPlainObject(raw)
      || Object.hasOwn(raw, '__proto__')
      || !Number.isSafeInteger(raw.epoch)
      || raw.epoch < 1
      || !Array.isArray(raw.revokedSources)
      || !Array.isArray(raw.auditLog)
    ) {
      throw aclPolicyUnavailable()
    }
    return {
      epoch: raw.epoch,
      revokedSources: raw.revokedSources,
      auditLog: raw.auditLog,
    }
  }

  function loadTombstones() {
    try {
      const bytes = readMetadataBytes(tombstonesPath)
      if (bytes === null) return []
      const list = JSON.parse(bytes)
      if (Array.isArray(list)) return list
    } catch {}
    throw Object.assign(new Error('Agent Wiki audit unavailable'), { httpStatus: 503 })
  }

  function getStore(rawAgentId = defaultAgentId, { ownership } = {}) {
    if (closed) throw Object.assign(new Error('Agent Wiki runtime is closed'), { code: 'AGENT_WIKI_CLOSED', httpStatus: 503 })
    const agentId = cleanAgentId(rawAgentId, defaultAgentId)
    const requested = cleanOwnership(ownership, null)
    const store = getOrOpenStore(agentId)
    if (requested) {
      withMetadataRollback(store, publish => store.transaction(() => registerOwnership(store, requested, publish)))
    }
    return store
  }

  function getOrOpenStore(agentId) {
    if (stores.has(agentId)) {
      // Refresh LRU recency on active agent store hit (re-open defensively if externally closed)
      const existing = stores.get(agentId)
      stores.delete(agentId)
      if (existing && existing.closed !== true) {
        stores.set(agentId, existing)
        return existing
      }
    }
    // Bounded LRU store pool (Office-PC memory/FD cap): evict least-recently-used handle cleanly
    while (stores.size >= storePoolLimit) {
      const oldestKey = stores.keys().next().value
      if (oldestKey === undefined) break
      const oldestStore = stores.get(oldestKey)
      stores.delete(oldestKey)
      try { oldestStore?.close?.() } catch {}
    }
    const safeFile = agentId.replace(/[^A-Za-z0-9._-]/g, '_')
    const dbPath = path.join(rootDir, `${safeFile}.sqlite`)
    const store = openAgentWikiStore({
      dbPath,
      agentId,
      ownership: 'personal',
      autoShare: false,
      now: safeNowMs,
    })
    stores.set(agentId, store)
    return store
  }

  /**
   * Read-Time Live ACL Re-Verification (Philosophy #2 + Dynamic Authority Revocation).
   * Returns { allowed: true } or { allowed: false, matchedPattern, revokedAt, aclEpoch }.
   */
  function checkSourceAcl(sourceRef, { agentId = defaultAgentId, policy: preloadedPolicy = null } = {}) {
    const policy = preloadedPolicy || loadAclPolicy()
    const sourceText = normalizeSourceRefString(sourceRef)
    if (!sourceText) return { allowed: true, aclEpoch: policy.epoch }
    const applicableRules = []
    for (const rule of policy.revokedSources) {
      if (!isPlainObject(rule) || !rule.sourcePattern) continue
      if (rule.agentId && rule.agentId !== '*' && rule.agentId !== agentId) continue
      if (rule.sourcePattern === '*') {
        return {
          allowed: false,
          aclEpoch: policy.epoch,
          matchedPattern: rule.sourcePattern,
          revokedAt: rule.revokedAt || null,
          reason: rule.reason || 'source_acl_revoked',
        }
      }
      applicableRules.push(rule)
    }
    if (applicableRules.length === 0) return { allowed: true, aclEpoch: policy.epoch }
    // Compute normalized proxy-decode lattice candidates ONCE for sourceText and match across all rules
    const sourceProfile = buildSourceAclCandidateProfile(sourceText)
    for (const rule of applicableRules) {
      if (matchesSourceProfile(sourceProfile, rule.sourcePattern)) {
        return {
          allowed: false,
          aclEpoch: policy.epoch,
          matchedPattern: rule.sourcePattern,
          revokedAt: rule.revokedAt || null,
          reason: rule.reason || 'source_acl_revoked',
        }
      }
    }
    return { allowed: true, aclEpoch: policy.epoch }
  }

  // 임시 이름: 제어·서식·공백·기본무시 비가시 문자 제거용 정규식
  const INVISIBLE_ACL_PATTERN_RE = /[\p{Cc}\p{Cf}\p{White_Space}\p{Default_Ignorable_Code_Point}\u2800]+/gu

  function revokeSourceAcl({ sourcePattern, agentId = '*', reason = 'authority_revoked', actor = 'owner' } = {}) {
    if (closed) throw Object.assign(new Error('Agent Wiki runtime is closed'), { code: 'AGENT_WIKI_CLOSED', httpStatus: 503 })
    const pattern = typeof sourcePattern === 'string' ? sourcePattern.trim() : ''
    const visiblePattern = trimAsciiC0AndSpace(pattern).replace(INVISIBLE_ACL_PATTERN_RE, '')
    if (!pattern || !visiblePattern || pattern.length > 512) {
      throw Object.assign(new Error('sourcePattern is required'), { code: 'ACL_INVALID_INPUT', httpStatus: 400 })
    }
    const targetAgent = agentId === '*' ? '*' : cleanAgentId(agentId, defaultAgentId)
    return withMetadataRollback(null, publish => {
      const policy = loadAclPolicy()
      const ts = safeNowIso()
      policy.epoch += 1
      const normPattern = normalizeUriForAclMatch(pattern, { allowWildcard: true, stripControls: true })
      policy.revokedSources = policy.revokedSources.filter(
        r => !(normalizeUriForAclMatch(r?.sourcePattern, { allowWildcard: true, stripControls: true }) === normPattern && (r?.agentId || '*') === targetAgent),
      )
      policy.revokedSources.push({
        sourcePattern: pattern,
        agentId: targetAgent,
        reason: safeSlice(reason || 'authority_revoked', 160),
        actor: String(actor || 'owner').slice(0, 80),
        revokedAt: ts,
        epoch: policy.epoch,
      })
      policy.auditLog.push({
        action: 'revoke',
        sourcePattern: pattern,
        agentId: targetAgent,
        epoch: policy.epoch,
        at: ts,
      })
      if (policy.auditLog.length > 200) policy.auditLog = policy.auditLog.slice(-200)
      publish(aclPath, policy)
      const nextStateEpoch = advanceStateEpoch('acl-revoke', { publish })
      return { ok: true, stateEpoch: nextStateEpoch, aclEpoch: policy.epoch, sourcePattern: pattern, agentId: targetAgent, revokedAt: ts }
    })
  }

  function grantSourceAcl({ sourcePattern, agentId = '*', actor = 'owner' } = {}) {
    if (closed) throw Object.assign(new Error('Agent Wiki runtime is closed'), { code: 'AGENT_WIKI_CLOSED', httpStatus: 503 })
    const pattern = typeof sourcePattern === 'string' ? sourcePattern.trim() : ''
    const visiblePattern = trimAsciiC0AndSpace(pattern).replace(INVISIBLE_ACL_PATTERN_RE, '')
    if (!pattern || !visiblePattern || pattern.length > 512) {
      throw Object.assign(new Error('sourcePattern is required'), { code: 'ACL_INVALID_INPUT', httpStatus: 400 })
    }
    const targetAgent = agentId === '*' ? '*' : cleanAgentId(agentId, defaultAgentId)
    return withMetadataRollback(null, publish => {
      const policy = loadAclPolicy()
      const normPattern = normalizeUriForAclMatch(pattern, { allowWildcard: true, stripControls: true })
      const before = policy.revokedSources.length
      policy.revokedSources = policy.revokedSources.filter(
        r => !(normalizeUriForAclMatch(r?.sourcePattern, { allowWildcard: true, stripControls: true }) === normPattern && (r?.agentId || '*') === targetAgent),
      )
      const ts = safeNowIso()
      policy.epoch += 1
      policy.auditLog.push({
        action: 'grant',
        sourcePattern: pattern,
        agentId: targetAgent,
        removedRules: before - policy.revokedSources.length,
        actor: String(actor || 'owner').slice(0, 80),
        epoch: policy.epoch,
        at: ts,
      })
      if (policy.auditLog.length > 200) policy.auditLog = policy.auditLog.slice(-200)
      publish(aclPath, policy)
      const nextStateEpoch = advanceStateEpoch('acl-grant', { publish })
      return { ok: true, stateEpoch: nextStateEpoch, aclEpoch: policy.epoch, sourcePattern: pattern, agentId: targetAgent, restoredCount: before - policy.revokedSources.length, grantedAt: ts }
    })
  }

  function resolveItemSourceRef(store, item) {
    if (item?.sourceRef) return item.sourceRef
    try {
      if (item?.itemType === 'page') {
        const page = store.getPage(item.id || item.pageId)
        return page?.sourceRef || null
      }
      if (item?.itemType === 'event') {
        const ev = store.getEvent(item.id || item.eventId)
        return ev?.sourceRef || null
      }
    } catch {}
    return null
  }

  function normalizeIncludeTypes(include) {
    if (Array.isArray(include) && include.length) return include
    if (include === 'page') return ['page']
    if (include === 'event') return ['event']
    return ['page', 'event']
  }

  // newestEvents: pages and events come newest first, at most limit of each (Infinity: all), and only that many events are looked at. skipOrgShared: the rows do not say whether they are shared.
  function listIndex({ agentId = defaultAgentId, query = '', kind = null, include = 'all', limit = 60, includeArchived = false, newestEvents = null, skipOrgShared = false } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const maxItems = newestEvents && limit === Infinity ? Infinity : Math.max(1, Math.min(200, Number(limit) || 60))
    const raw = store.listWikiIndex({
      include: normalizeIncludeTypes(include),
      includeArchived: Boolean(includeArchived),
      limit: null,
      ...(newestEvents ? { newestEvents } : {}),
    })
    const needle = fastNfc(String(query || '').trim()).toLowerCase()
    const kindFilter = typeof kind === 'string' && kind.trim() ? kind.trim().toLowerCase() : ''
    const items = []
    const taken = { page: 0, event: 0 }
    let quarantinedCount = 0
    let totalActiveCount = 0
    for (const item of newestEvents ? newestPagesFirst(raw.items) : raw.items || []) {
      const srcRef = resolveItemSourceRef(store, item)
      const verdict = checkSourceAcl(srcRef, { agentId: resolvedAgent, policy })
      if (!verdict.allowed) {
        quarantinedCount += 1
        continue
      }
      if (kindFilter && String(item.kind || '').trim().toLowerCase() !== kindFilter) {
        continue
      }
      if (needle) {
        const hay = fastNfc([
          item.title,
          item.summary,
          item.kind,
          item.id,
          srcRef,
          ...(Array.isArray(item.tags) ? item.tags : []),
        ].filter(Boolean).join(' ')).toLowerCase()
        if (!hay.includes(needle)) continue
      }
      totalActiveCount += 1
      if ((newestEvents ? taken[item.itemType] : items.length) < maxItems) {
        taken[item.itemType] += 1
        items.push({
          ...item,
          sourceRef: srcRef,
        })
      }
    }
    // Resolve only the rows returned after ACL, search and limit, never the first N shares.
    const shared = skipOrgShared ? [] : store.getOrgShareFlags('org-default', items)
    for (const [i, isShared] of shared.entries()) items[i].orgShared = isShared
    return {
      ok: true,
      agentId: resolvedAgent,
      ownership: getOwnership(store),
      stateEpoch,
      aclEpoch: policy.epoch,
      quarantinedCount,
      totalBeforeAcl: Array.isArray(raw.items) ? raw.items.length : 0,
      totalActiveCount,
      count: items.length,
      items,
    }
  }

  // The events after them are in that order already.
  const newestPagesFirst = items => [...items.filter(item => item.itemType !== 'event').sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))), ...items.filter(item => item.itemType === 'event')]

  // One entry as it is stored now, or null: forgotten, put aside for a corrected one, expired, or from a source that may not be read any more.
  // policy: what aclPolicy() answered a moment ago, for one who reads many at once; without it the policy is read now.
  function readEntry({ agentId = defaultAgentId, itemType = 'page', id, policy = null } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    if (!hasStore(resolvedAgent)) return null
    const store = getStore(resolvedAgent)
    const entry = cleanItemType(itemType, 'page') === 'event' ? store.getEvent(id) : store.getPage(id)
    if (!entry || (entry.state && entry.state !== 'active') || entry.supersededBy || (entry.expiresAt && Date.parse(entry.expiresAt) <= safeNowMs())) return null
    return checkSourceAcl(entry.sourceRef, { agentId: resolvedAgent, policy }).allowed ? entry : null
  }

  // The Agents that have a store here, open or not.
  function storeAgentIds() {
    return fs.readdirSync(rootDir).filter(name => name.endsWith('.sqlite')).map(name => name.slice(0, -'.sqlite'.length)).filter(id => AGENT_ID_RE.test(id)).sort()
  }

  // Asking what an Agent remembers does not make a store for an Agent that has none.
  function hasStore(agentId) {
    const id = cleanAgentId(agentId, defaultAgentId)
    return stores.has(id) || fs.existsSync(path.join(rootDir, `${id}.sqlite`))
  }

  function inspectEntry({ agentId = defaultAgentId, itemType = 'page', id } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const res = store.inspectWikiEntry({
      itemType: resolvedType,
      ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
    })
    if (!res) return null
    const verdict = checkSourceAcl(res.meta?.sourceRef, { agentId: resolvedAgent, policy })
    if (!verdict.allowed) {
      return {
        quarantined: true,
        agentId: resolvedAgent,
        itemType: resolvedType,
        id,
        aclEpoch: verdict.aclEpoch,
        reason: verdict.reason,
        revokedAt: verdict.revokedAt,
      }
    }
    // Filter history chain/predecessors/successors/supersedes/supersededBy/links/pageLinks through Read-Time ACL so revoked pages never leak
    const isPageIdAllowed = (nodeId) => {
      if (!nodeId || (resolvedType === 'page' && nodeId === id)) return true
      const pageRec = (() => { try { return store.getPage(nodeId) } catch { return null } })()
      if (!pageRec) return true
      return checkSourceAcl(pageRec.sourceRef, { agentId: resolvedAgent, policy }).allowed
    }
    const sanitizeHistoryNode = (node) => {
      if (!isPlainObject(node)) return node
      const nextSupersededBy = (typeof node.supersededBy === 'string' && !isPageIdAllowed(node.supersededBy))
        ? null
        : node.supersededBy
      const nextSupersedes = Array.isArray(node.supersedes)
        ? node.supersedes.filter(isPageIdAllowed)
        : node.supersedes
      if (nextSupersededBy === node.supersededBy && nextSupersedes === node.supersedes) return node
      return {
        ...node,
        ...(nextSupersededBy !== node.supersededBy ? { supersededBy: nextSupersededBy } : {}),
        ...(nextSupersedes !== node.supersedes ? { supersedes: nextSupersedes } : {}),
      }
    }
    const filterHistoryList = (list) => {
      if (!Array.isArray(list)) return list
      return list
        .filter((node) => node?.itemType === 'event' || isPageIdAllowed(node?.id || node?.pageId))
        .map(sanitizeHistoryNode)
    }
    const safePredecessors = Array.isArray(res.history?.predecessors) ? filterHistoryList(res.history.predecessors) : res.history?.predecessors
    const safeSuccessors = Array.isArray(res.history?.successors) ? filterHistoryList(res.history.successors) : res.history?.successors
    const safeChain = Array.isArray(res.history?.chain) ? filterHistoryList(res.history.chain) : res.history?.chain
    const safeSupersedes = Array.isArray(res.history?.supersedes) ? res.history.supersedes.filter(isPageIdAllowed) : res.history?.supersedes
    const safeSupersededBy = (typeof res.history?.supersededBy === 'string' && !isPageIdAllowed(res.history.supersededBy)) ? null : res.history?.supersededBy
    const safeLatestId = (typeof res.history?.latestId === 'string' && !isPageIdAllowed(res.history.latestId))
      ? (Array.isArray(safeSuccessors) && safeSuccessors.length ? safeSuccessors[safeSuccessors.length - 1].id : id)
      : res.history?.latestId
    const safeHistory = isPlainObject(res.history)
      ? {
        ...res.history,
        ...(safeSupersededBy !== undefined ? { supersededBy: safeSupersededBy } : {}),
        ...(safeSupersedes !== undefined ? { supersedes: safeSupersedes } : {}),
        ...(safeLatestId !== undefined ? { latestId: safeLatestId } : {}),
        ...(safePredecessors !== undefined ? { predecessors: safePredecessors } : {}),
        ...(safeSuccessors !== undefined ? { successors: safeSuccessors } : {}),
        ...(safeChain !== undefined ? { chain: safeChain } : {}),
      }
      : res.history
    const filterLinks = (links) => (Array.isArray(links) ? links.filter((l) => isPageIdAllowed(l?.to)) : links)
    const sanitizeRecordObj = (obj) => {
      if (!isPlainObject(obj)) return obj
      let changed = false
      const out = { ...obj }
      if (Array.isArray(obj.links)) {
        out.links = filterLinks(obj.links)
        changed = true
      }
      if (Array.isArray(obj.pageLinks)) {
        out.pageLinks = filterLinks(obj.pageLinks)
        changed = true
      }
      if (typeof obj.supersededBy === 'string' && !isPageIdAllowed(obj.supersededBy)) {
        out.supersededBy = null
        changed = true
      }
      return changed ? out : obj
    }
    const safeMeta = sanitizeRecordObj(res.meta)
    const safeEntry = sanitizeRecordObj(res.entry)
    const scopedEpoch = entryEpochs.get(entryEpochKey(resolvedAgent, id))
    const provEpoch = Number(res.entry?.provenance?.observedEpoch ?? res.page?.provenance?.observedEpoch ?? 0) || null
    const entryEpoch = scopedEpoch || provEpoch || null
    const freshness = entryEpoch === null
      ? 'unknown'
      : (entryEpoch < stateEpoch ? 'epoch-behind' : 'live-current')
    return {
      quarantined: false,
      stateEpoch,
      aclEpoch: verdict.aclEpoch,
      entryEpoch,
      freshness,
      ...res,
      meta: safeMeta,
      entry: safeEntry,
      history: safeHistory,
    }
  }

  function putPage({ agentId = defaultAgentId, ownership, confirmedByHuman = false, isInterpretation = false, ...pageInput } = {}) {
    assertNoTechnicalSecret(pageInput, 'agent-wiki page')
    if (isInterpretation === true && confirmedByHuman !== true) {
      throw Object.assign(
        new Error('Human confirmation is required before storing an interpretation of intent, decision, or preference'),
        { code: 'CONFIRMATION_REQUIRED', httpStatus: 409 },
      )
    }
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const requested = cleanOwnership(ownership, null)
    const store = getStore(resolvedAgent)
    const cleanSummary = typeof pageInput.summary === 'string' ? pageInput.summary.trim() : ''
    const pageId = pageInput.id || `page/${randomUUID().slice(0, 12)}`
    const baseProv = isPlainObject(pageInput.provenance) ? pageInput.provenance : {}
    return withMetadataRollback(store, publish => store.transaction(() => {
      const candidateEpoch = stateEpoch + 1
      const saved = store.putPage({
        id: pageId,
        kind: pageInput.kind || 'note',
        title: typeof pageInput.title === 'string' ? pageInput.title.trim() : pageInput.title,
        ...(cleanSummary ? { summary: cleanSummary } : {}),
        body: typeof pageInput.body === 'string' ? pageInput.body.trim() : pageInput.body,
        ...(pageInput.boardId ? { boardId: String(pageInput.boardId) } : {}),
        ...(pageInput.sourceRef ? { sourceRef: pageInput.sourceRef } : {}),
        ...(Array.isArray(pageInput.links) ? { links: pageInput.links } : {}),
        ...(pageInput.expiresAt ? { expiresAt: pageInput.expiresAt } : {}),
        provenance: { ...baseProv, observedEpoch: candidateEpoch },
      })
      const effectiveOwnership = registerOwnership(store, requested, publish)
      const nextStateEpoch = advanceStateEpoch('put-page', {
        agentId: resolvedAgent,
        recordEntryId: saved?.id || pageId,
        targetEpoch: candidateEpoch,
        publish,
      })
      return { ok: true, agentId: resolvedAgent, ownership: effectiveOwnership, stateEpoch: nextStateEpoch, page: saved }
    }))
  }

  function correctPage({ agentId = defaultAgentId, pageId, newPageId, reason, title, summary, body, sourceRef, correctedBy = 'user' } = {}) {
    assertNoTechnicalSecret({ newPageId, reason, title, summary, body, sourceRef, correctedBy }, 'agent-wiki correction')
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    return withMetadataRollback(store, publish => store.transaction(() => {
      const prev = store.getPage(pageId)
      if (!prev) {
        throw Object.assign(new Error('Target page to correct was not found'), { code: 'AGENT_WIKI_NOT_FOUND', httpStatus: 404 })
      }
      const verdict = checkSourceAcl(prev.sourceRef, { agentId: resolvedAgent })
      if (!verdict.allowed) {
        throw Object.assign(new Error('Target page is quarantined due to revoked source ACL'), {
          code: 'SOURCE_ACL_REVOKED',
          httpStatus: 403,
        })
      }
      const replacementId = (typeof newPageId === 'string' && newPageId.trim() && newPageId.trim() !== pageId)
        ? newPageId.trim()
        : `${pageId.split(':r')[0].slice(0, 108)}:r${Date.now().toString(36).slice(-4)}${randomUUID().slice(0, 4)}`
      const candidateEpoch = stateEpoch + 1
      const effectiveReason = (reason === undefined || reason === null || reason === '') ? '사용자 정정' : reason
      const effectiveCorrectedBy = (correctedBy === undefined || correctedBy === null || correctedBy === '') ? 'user' : correctedBy
      const res = store.correctPage(pageId, {
        id: replacementId,
        title: title === undefined ? prev.title : title,
        summary: summary === undefined ? prev.summary : summary,
        body: body === undefined ? prev.body : body,
        ...(sourceRef !== undefined ? { sourceRef } : {}),
        reason: typeof effectiveReason === 'string' ? effectiveReason.trim() : effectiveReason,
        correctedBy: typeof effectiveCorrectedBy === 'string' ? effectiveCorrectedBy.trim() : effectiveCorrectedBy,
        provenance: { kind: effectiveCorrectedBy === 'memory-upkeep' ? 'upkeep_correction' : 'human_correction', by: typeof effectiveCorrectedBy === 'string' ? effectiveCorrectedBy.trim() : 'user', observedEpoch: candidateEpoch },
      })
      const savedPage = res.replacement || res.current || res.page || null
      const nextStateEpoch = advanceStateEpoch('correct-page', {
        agentId: resolvedAgent,
        recordEntryId: savedPage?.id || replacementId,
        targetEpoch: candidateEpoch,
        publish,
      })
      return { ok: true, agentId: resolvedAgent, stateEpoch: nextStateEpoch, page: savedPage, result: res }
    }))
  }

  // Memory upkeep (flag EGDESK_MEMORY_UPKEEP): pages whose expiresAt has passed are archived, never deleted. The epoch rises only when something was archived.
  function expireOverdue({ agentId = defaultAgentId, now: at } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    return withMetadataRollback(store, publish => store.transaction(() => {
      const result = store.expireOverdue({ agentId: resolvedAgent, ...(at === undefined ? {} : { now: at }) })
      const epoch = result.archivedPageCount > 0 ? advanceStateEpoch('expire-overdue', { agentId: resolvedAgent, publish }) : stateEpoch
      return { ok: true, stateEpoch: epoch, ...result }
    }))
  }

  // One page put away or brought back in the background. An organization's page is left to people. Nothing changed: no new epoch.
  function changePageState(done, agentId, action) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    if (!stores.has(resolvedAgent) && !fs.existsSync(path.join(rootDir, `${resolvedAgent.replace(/[^A-Za-z0-9._-]/g, '_')}.sqlite`))) return { status: 'noop' } // no wiki, no page: none is made by asking
    const store = getStore(resolvedAgent)
    return withMetadataRollback(store, publish => {
      if (getOwnership(store) === 'org') return { status: 'refused', reason: 'org_page' }
      return store.transaction(() => {
        if (!action(store)) return { status: 'noop' }
        return { status: done, stateEpoch: advanceStateEpoch(`${done}-page`, { agentId: resolvedAgent, publish }) }
      })
    })
  }
  const archivePage = ({ agentId = defaultAgentId, pageId } = {}) => changePageState('archived', agentId, store => store.archivePage(pageId))
  const restorePage = ({ agentId = defaultAgentId, pageId, clearExpiry = false } = {}) => changePageState('restored', agentId, store => store.restorePage(pageId, { clearExpiry }))

  // The pages that name a file as their source, of the stores that are open: what the upkeep holds against that file. An organization's pages are left to people.
  // personMade: said, corrected or decided by a person, so far as the page itself says it.
  function listFilePages() {
    const out = []
    for (const agentId of listOpenAgentIds()) {
      const store = stores.get(agentId)
      if (getOwnership(store) === 'org') continue
      for (const page of store.listPages()) {
        if (typeof page.sourceRef !== 'string' || !page.sourceRef.startsWith('file://') || page.status === 'superseded' || page.supersededBy) continue
        const { by, kind } = page.provenance, person = value => ['user', 'person', 'human', 'owner'].includes(String(value ?? '').toLowerCase())
        out.push({ agentId, pageId: page.id, title: page.title, summary: page.summary, body: page.body, sourceRef: page.sourceRef,
          personMade: person(by) || person(page.correctedBy) || kind === 'utterance' || kind === 'human_correction' || page.kind === 'decision' })
      }
    }
    return out
  }

  const listOpenAgentIds = () => [...stores].filter(([, store]) => store && store.closed !== true).map(([id]) => id)

  // Only stores that are open already: looking for passed pages never opens (or makes) a file.
  function expireOverdueOpenStores({ now: at } = {}) {
    const agents = []
    for (const agentId of listOpenAgentIds()) {
      const { archivedPageCount, archivedPageIds } = expireOverdue({ agentId, ...(at === undefined ? {} : { now: at }) })
      if (archivedPageCount > 0) agents.push({ agentId, archivedPageCount, archivedPageIds })
    }
    return { archivedPageCount: agents.reduce((sum, item) => sum + item.archivedPageCount, 0), agents }
  }

  /**
   * Philosophy #11 Ownership-Based Forget:
   * - personal: 0-byte complete vanish (zero tombstone!)
   * - org: 0-byte body wipe + minimal audit tombstone (when requested & deleted only; zero content/title/summary)
   */
  function forgetEntry({ agentId = defaultAgentId, ownership, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    // Validate legacy hints, but a forget request cannot choose the audit policy.
    cleanOwnership(ownership)
    const requestedAt = safeNowIso()
    const store = getStore(resolvedAgent)
    let effectiveOwnership = 'personal'
    let tombstone = null
    const result = withMetadataRollback(store, publish => {
      effectiveOwnership = getOwnership(store)
      return store.forgetWikiEntry({
        itemType: resolvedType,
        ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
      }, deleted => {
        if (effectiveOwnership === 'org') {
          const tombstones = loadTombstones()
          tombstone = {
            tombstoneId: 'tmb-' + randomUUID().slice(0, 12),
            ownership: 'org',
            agentId: resolvedAgent,
            itemType: resolvedType,
            requestedAt,
            deletedAt: deleted.forgottenAt || safeNowIso(),
          }
          tombstones.push(tombstone)
          if (tombstones.length > 2000) tombstones.splice(0, tombstones.length - 2000)
          publish(tombstonesPath, tombstones)
        }
        advanceStateEpoch('forget-entry', { agentId: resolvedAgent, removeEntryId: id, publish })
      })
    })
    return { ok: true, ownership: effectiveOwnership, tombstoneRecorded: !!tombstone, tombstone, result }
  }

  function hasMeaningfulPayload(value, depth = 0) {
    if (depth > 8) return true
    if (typeof value === 'string') return value.trim().length > 0
    if (typeof value === 'number') return Number.isFinite(value)
    if (typeof value === 'boolean') return true
    if (Array.isArray(value)) return value.some(item => hasMeaningfulPayload(item, depth + 1))
    if (isPlainObject(value)) return Object.values(value).some(item => hasMeaningfulPayload(item, depth + 1))
    return false
  }

  // What one workflow event is stored as: null for an event that is not kept, or why it was refused.
  // work (flag EGDESK_WIKI_AGENT_READ, default off: absent): whose work it was, in which project and conversation; it is stored with the event.
  function workflowEventRecord(busEvent, work = null) {
    if (!isPlainObject(busEvent) || !busEvent.topic || !busEvent.id) return null
    const topic = String(busEvent.topic)
    const payload = isPlainObject(busEvent.payload) ? busEvent.payload : {}
    let kind = null
    let sourceRef = null
    let title = safeSlice(String(busEvent.summary || topic), 160)

    if (topic === 'file.changed') {
      kind = 'file'
      sourceRef = `file://${payload.rootId || 'root'}/${payload.relativePath || ''}`
      title = `파일 변경: ${payload.relativePath || 'unknown'}`
    } else if (topic === 'terminal.exit') {
      kind = 'command'
      sourceRef = `terminal://${payload.sessionId || 'session'}`
      title = `터미널 종료 (code=${payload.exitCode ?? 'null'})`
    } else if (topic === 'browser.loaded' || topic === 'browser.navigated') {
      kind = 'page'
      sourceRef = `${payload.origin || ''}${payload.path || '/'}`
      title = `웹 이동: ${sourceRef}`
    } else if (topic === 'user.action') {
      kind = 'task'
      sourceRef = `task://${payload.graphId || 'graph'}/${payload.taskId || 'task'}`
      title = `사용자 계속 진행 (${payload.gateId || 'gate'})`
    } else if (topic === 'command.completed' && work) { // a command an Agent ran in its own turn; not a topic of the bus
      kind = 'command'
      sourceRef = `terminal://${busEvent.id}`
      title = `명령 끝남${payload.program ? `: ${payload.program}` : ''} (code=${payload.exitCode ?? 'null'})`
    } else {
      return null
    }

    const cleanedSummary = typeof busEvent.summary === 'string' ? busEvent.summary.replace(/\0/g, '').trim() : ''
    if (containsTechnicalSecret({ title, summary: busEvent.summary, cleanedSummary, source: busEvent.source, sourceRef, payload, ...(work ? { work } : {}) })) {
      return { skipped: true, reason: 'SECRET_POLICY_VIOLATION' }
    }

    const rawSummary = cleanedSummary || title
    const cleanSummary = safeSlice(rawSummary, 240)
    const cleanTitle = safeSlice(title, 160)
    const includePayload = hasMeaningfulPayload(payload)
    return {
      idempotencyKey: `bus:${topic}:${busEvent.id}`,
      kind,
      title: cleanTitle,
      summary: cleanSummary,
      body: JSON.stringify({ topic, source: busEvent.source || null, at: busEvent.at || null, payload, ...(work ? { work } : {}) }),
      sourceRef,
      occurredAt: busEvent.at || safeNowIso(),
      ...(includePayload ? { payload } : {}),
    }
  }

  // All of these events or none: one SQLite commit and one state-epoch.json write, however many there are.
  function recordWorkflowEvents(records, agentId, lockWaitMs) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    return withMetadataRollback(store, publish => store.transaction(() => {
      const before = stateEpoch
      const results = records.map(entry => {
        const alreadyExists = Boolean(store.getEventByIdempotencyKey?.(entry.idempotencyKey))
        const candidateEpoch = alreadyExists ? stateEpoch : stateEpoch + 1
        const registered = store.registerEvent({ ...entry, provenance: { kind: 'workflow_event', by: 'workflow_bus', observedEpoch: candidateEpoch } })
        const evId = registered?.eventId || registered?.id || null
        const nextStateEpoch = !alreadyExists
          ? advanceStateEpoch('ingest-event', { agentId: resolvedAgent, recordEntryId: evId, targetEpoch: candidateEpoch, publish: null })
          : stateEpoch
        return { skipped: false, agentId: resolvedAgent, stateEpoch: nextStateEpoch, event: registered }
      })
      if (stateEpoch !== before) persistEpochState(publish)
      return results
    }, { lockWaitMs }), lockWaitMs)
  }

  function ingestWorkflowEvent(busEvent, { agentId = defaultAgentId } = {}) {
    const entry = workflowEventRecord(busEvent)
    return !entry || entry.skipped ? entry : recordWorkflowEvents([entry], agentId)[0]
  }

  // Events that arrived together. If they cannot be stored together, each is tried alone and only the bad one is lost.
  // Answers false when another process holds a lock: none of them is to blame, and all are to be handed over again.
  function ingestWorkflowEvents(busEvents, agentId, workOf = null) {
    const records = []
    for (const busEvent of busEvents) {
      try {
        const entry = workflowEventRecord(busEvent, workOf?.(busEvent) ?? null)
        if (entry && !entry.skipped) records.push(entry)
      } catch {}
    }
    if (!records.length) return true
    try { recordWorkflowEvents(records, agentId, BUS_LOCK_WAIT_MS) } catch (err) {
      if (isLocked(err)) return false
      if (records.length > 1) for (const entry of records) {
        // What was stored before the lock is recognised by its key the next time.
        try { recordWorkflowEvents([entry], agentId, BUS_LOCK_WAIT_MS) } catch (cause) { if (isLocked(cause)) return false }
      }
    }
    return true
  }

  // deliver: takes the events instead of the one shared store (it says whose each is and calls ingestWorkflowEvents); false asks for them again. beforeClose: called while the stores are still open.
  function attachWorkflowEventBus(eventBus, { owner = 'egdesk-local', agentId = defaultAgentId, deliver = null, beforeClose = null } = {}) {
    if (!eventBus || typeof eventBus.subscribe !== 'function') return () => {}
    const unsub = eventBus.subscribe(
      { owner, topics: ['file.changed', 'terminal.exit', 'browser.loaded', 'browser.navigated', 'user.action'], batch: BUS_EVENTS_PER_WRITE },
      deliver ?? (events => ingestWorkflowEvents(Array.isArray(events) ? events : [events], agentId)),
    )
    unsubscribers.push(unsub)
    if (beforeClose) closers.push(beforeClose)
    return unsub
  }

  function getHealth({ agentId = defaultAgentId } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const store = getStore(resolvedAgent)
    const policy = loadAclPolicy()
    const rawHealth = store.auditWikiHealth()
    const isEntryAllowed = (entryId, entryType = 'any') => {
      if (!entryId) return true
      if (entryType === 'page') {
        const rec = (() => { try { return store.getPage(entryId) } catch { return null } })()
        if (!rec) return true
        return checkSourceAcl(rec.sourceRef, { agentId: resolvedAgent, policy }).allowed
      }
      if (entryType === 'event') {
        const rec = (() => { try { return store.getEvent(entryId) } catch { return null } })()
        if (!rec) return true
        return checkSourceAcl(rec.sourceRef, { agentId: resolvedAgent, policy }).allowed
      }
      const pageRec = (() => { try { return store.getPage(entryId) } catch { return null } })()
      if (pageRec && !checkSourceAcl(pageRec.sourceRef, { agentId: resolvedAgent, policy }).allowed) {
        return false
      }
      const evRec = (() => { try { return store.getEvent(entryId) } catch { return null } })()
      if (evRec && !checkSourceAcl(evRec.sourceRef, { agentId: resolvedAgent, policy }).allowed) {
        return false
      }
      return true
    }

    // 1. Expired bucket: filter pageIds, eventIds, items, ids, and recompute count
    let filteredExpired = rawHealth?.expired
    if (isPlainObject(rawHealth?.expired)) {
      const pageIds = Array.isArray(rawHealth.expired.pageIds)
        ? rawHealth.expired.pageIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const eventIds = Array.isArray(rawHealth.expired.eventIds)
        ? rawHealth.expired.eventIds.filter(id => isEntryAllowed(id, 'event'))
        : undefined
      const items = Array.isArray(rawHealth.expired.items)
        ? rawHealth.expired.items.filter(it => isEntryAllowed(it?.id, it?.itemType === 'event' ? 'event' : 'page'))
        : undefined
      const ids = (pageIds !== undefined || eventIds !== undefined)
        ? [...(pageIds || []), ...(eventIds || [])]
        : (Array.isArray(rawHealth.expired.ids) ? rawHealth.expired.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : (Array.isArray(items) ? items.length : 0)
      filteredExpired = {
        ...rawHealth.expired,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(pageIds !== undefined ? { pageIds } : {}),
        ...(eventIds !== undefined ? { eventIds } : {}),
        ...(items !== undefined ? { items } : {}),
      }
    }

    // 2. Superseded bucket: filter pageIds, staleReferences (source + target + supersededBy), staleReferenceIds, ids, counts
    let filteredSuperseded = rawHealth?.superseded
    if (isPlainObject(rawHealth?.superseded)) {
      const pageIds = Array.isArray(rawHealth.superseded.pageIds)
        ? rawHealth.superseded.pageIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const staleReferences = Array.isArray(rawHealth.superseded.staleReferences)
        ? rawHealth.superseded.staleReferences.filter(ref => (
          isEntryAllowed(ref?.fromId || ref?.sourceId || ref?.pageId, ref?.itemType === 'event' ? 'event' : 'page')
          && isEntryAllowed(ref?.toId || ref?.targetId, 'page')
          && (!ref?.supersededBy || isEntryAllowed(ref.supersededBy, 'page'))
        ))
        : undefined
      const staleReferenceIds = Array.isArray(staleReferences)
        ? [...new Set(staleReferences.map(r => r?.fromId || r?.sourceId || r?.pageId).filter(Boolean))]
        : (Array.isArray(rawHealth.superseded.staleReferenceIds)
          ? rawHealth.superseded.staleReferenceIds.filter(id => isEntryAllowed(id, 'any'))
          : undefined)
      const ids = (pageIds !== undefined || staleReferenceIds !== undefined)
        ? [...new Set([...(pageIds || []), ...(staleReferenceIds || [])])]
        : (Array.isArray(rawHealth.superseded.ids) ? rawHealth.superseded.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : 0
      filteredSuperseded = {
        ...rawHealth.superseded,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(pageIds !== undefined ? { pageIds } : {}),
        ...(staleReferenceIds !== undefined ? { staleReferenceIds } : {}),
        ...(staleReferences !== undefined ? { staleReferences, staleReferenceCount: staleReferences.length } : {}),
      }
    }

    // 3. Orphans bucket: filter missingBodyIds, missingEvidenceIds, danglingLinks (nested + top-level), danglingLinkIds, ids, count
    const filterDanglingList = (list) => list.filter(dl => (
      isEntryAllowed(dl?.fromId || dl?.sourceId || dl?.pageId, dl?.itemType === 'event' ? 'event' : 'page')
      && (!(dl?.toId || dl?.targetId) || isEntryAllowed(dl?.toId || dl?.targetId, 'page'))
    ))
    let filteredOrphans = rawHealth?.orphans
    if (isPlainObject(rawHealth?.orphans)) {
      const missingBodyIds = Array.isArray(rawHealth.orphans.missingBodyIds)
        ? rawHealth.orphans.missingBodyIds.filter(id => isEntryAllowed(id, 'any'))
        : undefined
      const missingEvidenceIds = Array.isArray(rawHealth.orphans.missingEvidenceIds)
        ? rawHealth.orphans.missingEvidenceIds.filter(id => isEntryAllowed(id, 'page'))
        : undefined
      const danglingLinks = Array.isArray(rawHealth.orphans.danglingLinks)
        ? filterDanglingList(rawHealth.orphans.danglingLinks)
        : undefined
      const danglingLinkIds = Array.isArray(danglingLinks)
        ? [...new Set(danglingLinks.map(dl => dl?.fromId || dl?.sourceId || dl?.pageId).filter(Boolean))]
        : (Array.isArray(rawHealth.orphans.danglingLinkIds)
          ? rawHealth.orphans.danglingLinkIds.filter(id => isEntryAllowed(id, 'any'))
          : undefined)
      const ids = (missingBodyIds !== undefined || missingEvidenceIds !== undefined || danglingLinkIds !== undefined)
        ? [...new Set([...(missingBodyIds || []), ...(missingEvidenceIds || []), ...(danglingLinkIds || [])])]
        : (Array.isArray(rawHealth.orphans.ids) ? rawHealth.orphans.ids.filter(id => isEntryAllowed(id, 'any')) : undefined)
      const count = Array.isArray(ids) ? ids.length : 0
      filteredOrphans = {
        ...rawHealth.orphans,
        count,
        ...(ids !== undefined ? { ids } : {}),
        ...(missingBodyIds !== undefined ? { missingBodyIds } : {}),
        ...(missingEvidenceIds !== undefined ? { missingEvidenceIds } : {}),
        ...(danglingLinkIds !== undefined ? { danglingLinkIds } : {}),
        ...(danglingLinks !== undefined ? { danglingLinks } : {}),
      }
    }
    const filteredDanglingTop = Array.isArray(rawHealth?.danglingLinks)
      ? filterDanglingList(rawHealth.danglingLinks)
      : rawHealth?.danglingLinks

    // 4. Recompute totals (allowed pages/events/issues) and healthy after ACL filtering
    const auditIndex = store.listWikiIndex({
      include: ['page', 'event'],
      includeArchived: false,
      includeSuperseded: true,
      includeExpired: true,
      limit: null,
    })
    let allowedPagesCount = 0
    let allowedEventsCount = 0
    for (const item of auditIndex.items || []) {
      const srcRef = resolveItemSourceRef(store, item)
      if (!checkSourceAcl(srcRef, { agentId: resolvedAgent, policy }).allowed) continue
      if (item.itemType === 'event') allowedEventsCount += 1
      else allowedPagesCount += 1
    }
    const filteredIssuesCount = (Number(filteredExpired?.count) || 0)
      + (Number(filteredSuperseded?.count) || 0)
      + (Number(filteredOrphans?.count) || 0)
    const health = isPlainObject(rawHealth)
      ? {
        ...rawHealth,
        healthy: filteredIssuesCount === 0,
        totals: {
          ...(isPlainObject(rawHealth.totals) ? rawHealth.totals : {}),
          pages: allowedPagesCount,
          events: allowedEventsCount,
          issues: filteredIssuesCount,
        },
        ...(filteredExpired !== undefined ? { expired: filteredExpired } : {}),
        ...(filteredSuperseded !== undefined ? { superseded: filteredSuperseded } : {}),
        ...(filteredOrphans !== undefined ? { orphans: filteredOrphans } : {}),
        ...(filteredDanglingTop !== undefined ? { danglingLinks: filteredDanglingTop } : {}),
      }
      : rawHealth
    const idx = listIndex({ agentId: resolvedAgent, limit: 1 })
    const tombstones = loadTombstones()
    return {
      ok: true,
      agentId: resolvedAgent,
      ownership: getOwnership(store),
      stateEpoch,
      aclEpoch: policy.epoch,
      revokedRuleCount: policy.revokedSources.length,
      quarantinedCount: idx.quarantinedCount,
      orgTombstoneCount: tombstones.length,
      health,
      lintedAt: safeNowIso(),
    }
  }

  function shareToOrg({ agentId = defaultAgentId, orgId, itemType = 'page', id, approvedBy = 'owner', reason = '' } = {}) {
    assertNoTechnicalSecret({ orgId, id, approvedBy, reason }, 'agent-wiki org-share')
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    const cleanReason = typeof reason === 'string' && reason.trim() ? reason.trim() : '사용자 승인 조직 공유'
    return withMetadataRollback(store, publish => store.transaction(() => {
      const target = resolvedType === 'event' ? store.getEvent(id) : store.getPage(id)
      if (!target) {
        throw Object.assign(new Error('Target wiki entry to share was not found'), { code: 'AGENT_WIKI_NOT_FOUND', httpStatus: 404 })
      }
      const verdict = checkSourceAcl(target.sourceRef, { agentId: resolvedAgent })
      if (!verdict.allowed) {
        throw Object.assign(new Error('Quarantined wiki entry cannot be shared to an organization'), {
          code: 'SOURCE_ACL_REVOKED',
          httpStatus: 403,
        })
      }
      const shared = store.shareWikiEntryToOrg({
        orgId,
        itemType: resolvedType,
        ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
        approvedBy,
        reason: cleanReason,
      })
      const nextStateEpoch = advanceStateEpoch('org-share', { agentId: resolvedAgent, recordEntryId: id, publish })
      return { ok: true, stateEpoch: nextStateEpoch, shared }
    }))
  }

  function revokeOrgShare({ agentId = defaultAgentId, orgId, itemType = 'page', id } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const resolvedType = cleanItemType(itemType, 'page')
    const store = getStore(resolvedAgent)
    return withMetadataRollback(store, publish => store.transaction(() => {
      const revoked = store.revokeOrgShare({
        orgId,
        itemType: resolvedType,
        ...(resolvedType === 'page' ? { pageId: id } : { eventId: id }),
      })
      const nextStateEpoch = advanceStateEpoch('org-revoke', { agentId: resolvedAgent, recordEntryId: id, publish })
      return { ok: true, stateEpoch: nextStateEpoch, revoked }
    }))
  }

  function runSandboxLint({ agentId = defaultAgentId } = {}) {
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const healthOut = getHealth({ agentId: resolvedAgent })
    const idxOut = listIndex({ agentId: resolvedAgent, limit: 200 })
    const findings = []
    const expiredCount = Number(healthOut?.health?.expired?.count) || 0
    if (expiredCount > 0) {
      findings.push({ kind: 'expired', count: expiredCount, severity: 'warn', detail: `만료된 기억 ${expiredCount}건 정리 검토` })
    }
    const staleRefs = Array.isArray(healthOut?.health?.superseded?.staleReferences)
      ? healthOut.health.superseded.staleReferences
      : (Array.isArray(healthOut?.health?.staleReferences) ? healthOut.health.staleReferences : [])
    if (staleRefs.length > 0) {
      findings.push({ kind: 'stale-reference', count: staleRefs.length, severity: 'warn', detail: `오래된 참조 ${staleRefs.length}건 재확인 필요` })
    }
    if (idxOut.quarantinedCount > 0) {
      findings.push({ kind: 'acl-quarantined', count: idxOut.quarantinedCount, severity: 'info', detail: `권한 회수로 격리된 기억 ${idxOut.quarantinedCount}건 유지 중` })
    }
    const byNormTitle = new Map()
    for (const item of idxOut.items || []) {
      const key = fastNfc(String(item?.title || '').trim()).toLowerCase().replace(/\s+/g, ' ')
      if (!key) continue
      const bucket = byNormTitle.get(key) || []
      bucket.push(item.id)
      byNormTitle.set(key, bucket)
    }
    const duplicateTitles = [...byNormTitle.entries()].filter(([, ids]) => ids.length > 1)
    if (duplicateTitles.length > 0) {
      findings.push({
        kind: 'duplicate-title',
        count: duplicateTitles.length,
        severity: 'info',
        detail: `중복 제목 후보 ${duplicateTitles.length}건 병합 검토`,
        titles: duplicateTitles.slice(0, 10).map(([t]) => t),
      })
    }
    return {
      ok: true,
      agentId: resolvedAgent,
      writeGuard: 'sandbox-only-no-prod-merge',
      paidSpendKrw: 0,
      dryRun: true,
      findings,
      summary: {
        totalActiveRecords: idxOut.totalActiveCount,
        quarantinedCount: idxOut.quarantinedCount,
        expiredCount,
        staleReferencesCount: staleRefs.length,
        duplicateTitlesCount: duplicateTitles.length,
        aclEpoch: healthOut.aclEpoch,
      },
    }
  }

  function getStateEpoch({ agentId = defaultAgentId } = {}) {
    syncStateEpochFromDisk()
    const resolvedAgent = cleanAgentId(agentId, defaultAgentId)
    const policy = loadAclPolicy()
    const idx = listIndex({ agentId: resolvedAgent, limit: 1 })
    return {
      ok: true,
      agentId: resolvedAgent,
      stateEpoch,
      aclEpoch: policy.epoch,
      lastReason: lastEpochReason,
      updatedAt: lastEpochAt,
      observedAt: safeNowIso(),
      activeRecordCount: idx.totalActiveCount,
      quarantinedCount: idx.quarantinedCount,
    }
  }

  function listOrgTombstones() {
    return loadTombstones()
  }

  function close() {
    if (closed) return
    for (const beforeClose of closers.splice(0)) { try { beforeClose() } catch {} }
    closed = true
    for (const unsub of unsubscribers.splice(0)) {
      try { unsub() } catch {}
    }
    for (const store of stores.values()) {
      try { store.close() } catch {}
    }
    stores.clear()
    if (metaLockDb) {
      try { metaLockDb.close() } catch {}
      metaLockDb = null
    }
  }

  return Object.freeze({
    rootDir,
    defaultAgentId,
    getStore,
    getOpenStoreCount: () => stores.size,
    listIndex,
    hasStore,
    storeAgentIds,
    readEntry,
    aclPolicy: loadAclPolicy,
    inspectEntry,
    putPage,
    correctPage,
    expireOverdue,
    expireOverdueOpenStores,
    listOpenAgentIds,
    listFilePages,
    archivePage,
    restorePage,
    forgetEntry,
    ingestWorkflowEvent,
    ingestWorkflowEvents,
    attachWorkflowEventBus,
    getHealth,
    getStateEpoch,
    checkSourceAcl,
    revokeSourceAcl,
    grantSourceAcl,
    shareToOrg,
    revokeOrgShare,
    listOrgTombstones,
    runSandboxLint,
    close,
  })
}

export function createAgentWikiHttpHandler({
  runtime,
  send,
  readBody,
  enabled = () => true,
  port = null,
  guard = guardBridgeRequest,
} = {}) {
  return async function handleAgentWikiHttp(req, res, url) {
    const route = url.pathname
    if (route !== '/v1/agent-wiki' && !route.startsWith('/v1/agent-wiki/')) return false
    if (!enabled()) {
      send(res, 404, { ok: false, code: 'AGENT_WIKI_DISABLED', error: 'Agent Wiki routes are disabled' })
      return true
    }
    if (Number.isInteger(port) && typeof guard === 'function' && !guard(req, port)) {
      send(res, 403, { ok: false, code: 'LOOPBACK_REQUIRED', error: 'Loopback origin required' })
      return true
    }

    try {
      if (req.method === 'GET' && route === '/v1/agent-wiki/index') {
        const out = runtime.listIndex({
          agentId: url.searchParams.get('agentId') || undefined,
          query: url.searchParams.get('q') || '',
          kind: url.searchParams.get('kind') || null,
          include: url.searchParams.get('include') || 'all',
          limit: Number(url.searchParams.get('limit')) || 60,
          includeArchived: url.searchParams.get('includeArchived') === '1',
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/inspect') {
        const itemType = url.searchParams.get('itemType') || 'page'
        const id = url.searchParams.get('id') || ''
        if (!id) {
          send(res, 400, { ok: false, code: 'AGENT_WIKI_INVALID_INPUT', error: 'id query parameter is required' })
          return true
        }
        const out = runtime.inspectEntry({
          agentId: url.searchParams.get('agentId') || undefined,
          itemType,
          id,
        })
        if (!out) {
          send(res, 404, { ok: false, code: 'AGENT_WIKI_NOT_FOUND', error: 'Wiki entry not found' })
          return true
        }
        send(res, out.quarantined ? 403 : 200, { ok: !out.quarantined, ...out })
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/health') {
        const out = runtime.getHealth({
          agentId: url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'GET' && route === '/v1/agent-wiki/epoch') {
        const out = runtime.getStateEpoch({
          agentId: url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/lint') {
        const body = await readBody(req, { maxBytes: 8192 }).catch(err => {
          if (err?.httpStatus === 413 || err?.code === 'BODY_TOO_LARGE') throw err
          return {}
        })
        const out = runtime.runSandboxLint({
          agentId: body?.agentId || url.searchParams.get('agentId') || undefined,
        })
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/pages') {
        const body = await readBody(req, { maxBytes: 128000 })
        const out = runtime.putPage(body || {})
        send(res, 201, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/correct') {
        const body = await readBody(req, { maxBytes: 128000 })
        const out = runtime.correctPage(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/forget') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.forgetEntry(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/org-share') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.shareToOrg(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/org-revoke') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.revokeOrgShare(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/acl/revoke') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.revokeSourceAcl(body || {})
        send(res, 200, out)
        return true
      }

      if (req.method === 'POST' && route === '/v1/agent-wiki/acl/grant') {
        const body = await readBody(req, { maxBytes: 32000 })
        const out = runtime.grantSourceAcl(body || {})
        send(res, 200, out)
        return true
      }

      send(res, 404, { ok: false, code: 'NOT_FOUND', error: 'Unknown Agent Wiki route' })
      return true
    } catch (error) {
      const status = Number.isInteger(error?.httpStatus)
        ? error.httpStatus
        : (error?.code === 'AGENT_WIKI_NOT_FOUND' ? 404 : 400)
      send(res, status, {
        ok: false,
        code: error?.code || 'AGENT_WIKI_ERROR',
        error: publicText(extractErrorText(error), 2000) || 'Agent Wiki error',
      })
      return true
    }
  }
}
