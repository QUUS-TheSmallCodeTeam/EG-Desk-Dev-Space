// The words, tables and sheets of the four everyday office files (PDF, HWPX, XLSX, DOCX), as one plain shape for the file card, the folder search and the chat attachment.
// Read only, and careful: a file may come from anybody. Only Node's own modules are used, nothing is written to disk, nothing is fetched, no entity is ever expanded, and only the XML
// parts that hold text are unpacked (pictures and files inside files stay packed). Every size is bounded by what really comes out, not by what a header says.
// A PDF is read by PDFKit in a separate process on macOS (it gets the bytes on stdin, never a path), else by the small reader further down.
import { spawn } from 'node:child_process'
import path from 'node:path'
import { constants, crc32, inflateRawSync, inflateSync } from 'node:zlib'

const { Z_SYNC_FLUSH } = constants

const MIB = 1024 * 1024
const OPEN = Object.freeze({
  maxBytes: 20 * MIB, maxEntries: 1024, maxEntryBytes: 16 * MIB, maxTotalBytes: 48 * MIB, maxRatio: 100, maxXmlDepth: 128, maxXmlNodes: 500_000,
  maxPages: 100, maxSheets: 32, maxRows: 2000, maxColumns: 64, maxSharedStrings: 200_000, maxParagraphs: 10_000, maxTables: 500, maxChars: 400_000, timeoutMs: 8000,
})
/** open: one file on the file card. search: one of many files in a folder search. capture: a file attached to a chat. */
export const DOC_LIMITS = Object.freeze({
  open: OPEN,
  search: Object.freeze({ ...OPEN, maxBytes: 8 * MIB, maxEntries: 512, maxEntryBytes: 8 * MIB, maxTotalBytes: 24 * MIB, maxXmlNodes: 200_000, maxPages: 50, maxSheets: 16, maxRows: 1000, maxColumns: 32, maxChars: 120_000, timeoutMs: 1500 }),
  capture: Object.freeze({ ...OPEN, maxChars: 200_000 }),
})

const UNSAFE = '안전 기준을 넘는 비정상 문서 구조가 감지되어 열지 않았습니다.'
export const DOC_ERRORS = Object.freeze({
  DOC_TOO_LARGE: '문서 파일이 20MB를 넘어 열지 않았습니다.',
  DOC_ENCRYPTED: '암호가 걸린 문서라서 열 수 없습니다. 암호를 푼 뒤 다시 열어 주세요.',
  DOC_CORRUPT: '문서 파일이 손상되어 내용을 읽을 수 없습니다.',
  DOC_MAGIC_MISMATCH: '파일 이름의 형식과 실제 내용이 달라 안전을 위해 열지 않았습니다.',
  DOC_ZIP_BOMB: UNSAFE,
  DOC_UNSAFE_ARCHIVE: UNSAFE,
  DOC_UNSAFE_XML: UNSAFE,
  DOC_TOO_COMPLEX: UNSAFE,
  DOC_TIMEOUT: '문서를 읽는 데 시간이 너무 오래 걸려 중단했습니다.',
  DOC_PDF_SCANNED_IMAGE: '글자가 들어 있지 않은 스캔 이미지 PDF입니다. 화면을 캡처해 그림으로 첨부하거나 OCR 후 열어 주세요.',
  DOC_PDF_UNREADABLE_FONT: '이 PDF의 글꼴에서 글자를 알아낼 수 없습니다. 화면을 캡처해 그림으로 첨부해 주세요.',
  DOC_UNSUPPORTED_COMPRESSION: '이 문서가 쓰는 압축 방식은 지원하지 않습니다. 문서를 다시 저장한 뒤 열어 주세요.',
  DOC_LEGACY_UNSUPPORTED: '구형 문서 형식은 지원하지 않습니다. 최신 형식(.hwpx, .docx, .xlsx)이나 PDF로 저장한 뒤 열어 주세요.',
  DOC_UNSUPPORTED: '지원하지 않는 문서 형식입니다.',
})

const FORMATS = Object.freeze({ '.pdf': 'pdf', '.hwpx': 'hwpx', '.xlsx': 'xlsx', '.docx': 'docx' })
const LEGACY = new Set(['.hwp', '.doc', '.xls'])
const extensionOf = name => path.extname(String(name ?? '')).toLowerCase()
/** 'pdf' | 'hwpx' | 'xlsx' | 'docx' by the file name, else null. */
export const documentFormatOf = name => FORMATS[extensionOf(name)] ?? null
export const isLegacyDocumentName = name => LEGACY.has(extensionOf(name))

class DocumentError extends Error {
  constructor(code, extra = {}) { super(DOC_ERRORS[code] ?? DOC_ERRORS.DOC_CORRUPT); this.code = code; this.extra = extra }
}
const stop = (code, extra) => { throw new DocumentError(code, extra) }

/** How long one file may take. Checked while reading, so a tangled file ends on its own. */
function startClock(timeoutMs, signal) {
  const until = Date.now() + timeoutMs
  return { left: () => Math.max(0, until - Date.now()), check() { if (signal?.aborted || Date.now() >= until) stop('DOC_TIMEOUT') } }
}

// ---- ZIP --------------------------------------------------------------------------------------------------------------------------------

const ARCHIVE_NAME = /\.(?:zip|hwpx|xlsx|docx|pptx|jar|7z|rar|gz|tgz|tar)$/i
const startsWith = (bytes, ...head) => bytes.length >= head.length && head.every((byte, index) => bytes[index] === byte)
const isZip = bytes => startsWith(bytes, 0x50, 0x4b, 0x03, 0x04) || startsWith(bytes, 0x50, 0x4b, 0x05, 0x06)
const isOle2 = bytes => startsWith(bytes, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
const tooBigForNumber = value => value > BigInt(Number.MAX_SAFE_INTEGER)

function safeEntryName(raw) {
  if (!raw || raw.includes('\0') || /^[\\/]/.test(raw) || /^[A-Za-z]:/.test(raw)) stop('DOC_UNSAFE_ARCHIVE')
  const name = raw.replaceAll('\\', '/').normalize('NFC')
  if (name.split('/').includes('..')) stop('DOC_UNSAFE_ARCHIVE')
  return name
}

/** The list at the end of a ZIP, checked line by line. Nothing is unpacked until read(name) asks for it. */
function readSafeZipEntries(bytes, limits, clock) {
  let end = -1
  for (let at = bytes.length - 22; at >= 0 && at >= bytes.length - 65_557; at -= 1) {
    if (bytes.readUInt32LE(at) === 0x06054b50 && at + 22 + bytes.readUInt16LE(at + 20) === bytes.length) { end = at; break }
  }
  if (end < 0) stop('DOC_CORRUPT')
  let count = bytes.readUInt16LE(end + 10), size = bytes.readUInt32LE(end + 12), start = bytes.readUInt32LE(end + 16)
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) {
    if (end < 20 || bytes.readUInt32LE(end - 20) !== 0x07064b50) stop('DOC_CORRUPT')
    const wide = bytes.readBigUInt64LE(end - 12)
    if (tooBigForNumber(wide) || Number(wide) + 56 > bytes.length || bytes.readUInt32LE(Number(wide)) !== 0x06064b50) stop('DOC_CORRUPT')
    const fields = [32, 40, 48].map(offset => bytes.readBigUInt64LE(Number(wide) + offset))
    if (fields.some(tooBigForNumber)) stop('DOC_CORRUPT')
    ;[count, size, start] = fields.map(Number)
  }
  if (count > limits.maxEntries) stop('DOC_UNSAFE_ARCHIVE')
  if (start + size > end) stop('DOC_CORRUPT')
  const entries = new Map(), folded = new Set()
  let at = start
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > start + size || bytes.readUInt32LE(at) !== 0x02014b50) stop('DOC_CORRUPT')
    const flags = bytes.readUInt16LE(at + 8), method = bytes.readUInt16LE(at + 10), crc = bytes.readUInt32LE(at + 16)
    let packed = bytes.readUInt32LE(at + 20), plain = bytes.readUInt32LE(at + 24), offset = bytes.readUInt32LE(at + 42)
    const nameEnd = at + 46 + bytes.readUInt16LE(at + 28), extraEnd = nameEnd + bytes.readUInt16LE(at + 30), next = extraEnd + bytes.readUInt16LE(at + 32)
    if (next > start + size) stop('DOC_CORRUPT')
    const rawName = bytes.subarray(at + 46, nameEnd)
    const name = safeEntryName(rawName.toString('utf8'))
    if (((bytes.readUInt32LE(at + 38) >>> 16) & 0o170000) === 0o120000) stop('DOC_UNSAFE_ARCHIVE')
    if (flags & 0x0001) stop('DOC_ENCRYPTED')
    if (method !== 0 && method !== 8) stop('DOC_UNSUPPORTED_COMPRESSION')
    // The 64-bit fields stand in this order, and only for the values that did not fit.
    for (let field = nameEnd; field + 4 <= extraEnd;) {
      const id = bytes.readUInt16LE(field), length = bytes.readUInt16LE(field + 2)
      let cursor = field + 4
      field = cursor + length
      if (id !== 0x0001 || field > extraEnd) continue
      const wide = () => {
        if (cursor + 8 > field) stop('DOC_CORRUPT')
        const value = bytes.readBigUInt64LE(cursor)
        cursor += 8
        return tooBigForNumber(value) ? stop('DOC_UNSAFE_ARCHIVE') : Number(value)
      }
      if (plain === 0xffffffff) plain = wide()
      if (packed === 0xffffffff) packed = wide()
      if (offset === 0xffffffff) offset = wide()
    }
    const key = name.toLowerCase()
    if (folded.has(key)) stop('DOC_UNSAFE_ARCHIVE')
    folded.add(key)
    entries.set(name, { rawName, method, crc, packed, plain, offset })
    at = next
  }
  let left = limits.maxTotalBytes
  return {
    has: name => entries.has(name),
    names: () => [...entries.keys()],
    /** True for a part that is honestly too big to unpack whole: an account book of 30,000 rows, not a bomb. */
    huge: name => { const entry = entries.get(name); return Boolean(entry) && entry.method === 8 && entry.plain > limits.maxEntryBytes && entry.plain <= entry.packed * limits.maxRatio },
    /** One part, unpacked, or null when the file has no such part. start: only its first half-share, for a part too big to unpack whole. */
    read(name, { start = false } = {}) {
      const entry = entries.get(name)
      if (!entry) return null
      clock.check()
      if (ARCHIVE_NAME.test(name)) stop('DOC_UNSAFE_ARCHIVE')
      const { offset, packed, plain, method } = entry
      if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== 0x04034b50) stop('DOC_CORRUPT')
      const nameLength = bytes.readUInt16LE(offset + 26), from = offset + 30 + nameLength + bytes.readUInt16LE(offset + 28)
      if (from + packed > bytes.length) stop('DOC_CORRUPT')
      if (!bytes.subarray(offset + 30, offset + 30 + nameLength).equals(entry.rawName)) stop('DOC_UNSAFE_ARCHIVE')
      // 1 MiB, or 100 times what is packed: whichever is more. The same bound holds for the declared size and for what really comes out.
      const room = Math.min(limits.maxEntryBytes, left, Math.max(MIB, packed * limits.maxRatio))
      const unpack = (data, options) => {
        try { return inflateRawSync(data, { maxOutputLength: Math.max(1, room), ...options }) }
        catch (error) { return stop(error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'DOC_ZIP_BOMB' : 'DOC_CORRUPT') }
      }
      if (start) {
        const part = unpack(bytes.subarray(from, from + Math.floor(packed * Math.min(1, room / plain / 2))), { finishFlush: Z_SYNC_FLUSH })
        left -= part.length
        return part
      }
      if (plain > room) stop('DOC_ZIP_BOMB')
      const packedBytes = bytes.subarray(from, from + packed), out = method === 8 ? unpack(packedBytes) : packedBytes
      if (out.length > room) stop('DOC_ZIP_BOMB')
      if (out.length !== plain || crc32(out) !== entry.crc) stop('DOC_CORRUPT')
      left -= out.length
      return out
    },
  }
}

// ---- XML --------------------------------------------------------------------------------------------------------------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decodeEntities(text) {
  if (!text.includes('&')) return text
  return text.replace(/&(#[xX][0-9a-fA-F]{1,8}|#[0-9]{1,8}|[A-Za-z_][\w.-]{0,63});/g, (_, name) => {
    if (name[0] !== '#') return ENTITIES[name] ?? stop('DOC_CORRUPT')
    const point = /^#[xX]/.test(name) ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
    if (!point || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) stop('DOC_CORRUPT')
    return String.fromCodePoint(point)
  })
}
const localName = name => name.slice(name.indexOf(':') + 1)

/** name="value" pairs by local name (r:id is id). The first one counts. */
function attributes(raw) {
  const out = Object.create(null)
  for (let at = 0; ;) {
    const equals = raw.indexOf('=', at)
    if (equals < 0) { if (raw.slice(at).trim()) stop('DOC_CORRUPT'); return out }
    const key = raw.slice(at, equals).trim()
    let quote = equals + 1
    while (/\s/.test(raw[quote] ?? '')) quote += 1
    const end = raw[quote] === '"' || raw[quote] === "'" ? raw.indexOf(raw[quote], quote + 1) : -1
    if (!key || end < 0) stop('DOC_CORRUPT')
    const name = localName(key)
    if (!key.startsWith('xmlns') && !(name in out)) out[name] = decodeEntities(raw.slice(quote + 1, end))
    at = end + 1
  }
}

function tagEnd(text, from) {
  for (let at = from, quote = 0; at < text.length; at += 1) {
    const char = text.charCodeAt(at)
    if (quote) { if (char === quote) quote = 0 }
    else if (char === 0x22 || char === 0x27) quote = char
    else if (char === 0x3e) return at
  }
  return stop('DOC_CORRUPT')
}

const SKIP = Symbol('skip this element'), STOP = Symbol('enough')
/**
 * One pass over an XML part, without going back. open(name, raw, parent), close(name, parent) and text(text, parent) get local names; open may answer SKIP, any of them STOP.
 * No declaration is honoured: a DOCTYPE or an ENTITY ends the reading, and only the five names of XML and character numbers stand for something else.
 * -> true when the whole part was read; soft: too many texts or tags, or a part that was cut on purpose (cut), end the reading (false) instead of refusing the file.
 */
function scanXml(bytes, { open, close = () => {}, text: onText = () => {} }, limits, clock, { soft = false, cut = false } = {}) {
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: cut }) } catch { stop('DOC_CORRUPT') }
  // A cut part ends in the middle of something: what stands after its last whole tag is left out.
  if (cut) text = text.slice(0, text.lastIndexOf('</') + 1).slice(0, -1)
  if (text.includes('<!DOCTYPE') || text.includes('<!ENTITY')) stop('DOC_UNSAFE_XML')
  clock.check()
  const stack = []
  let at = 0, texts = 0, ticks = 0, rooted = false, skipping = -1
  const say = value => {
    if (!value) return undefined
    if (!stack.length) return value.trim() ? stop('DOC_CORRUPT') : undefined
    texts += 1
    if (texts > limits.maxXmlNodes) return soft ? STOP : stop('DOC_TOO_COMPLEX')
    return skipping < 0 ? onText(value, stack[stack.length - 1]) : undefined
  }
  for (;;) {
    const tag = text.indexOf('<', at)
    if (say(decodeEntities(text.slice(at, tag < 0 ? text.length : tag))) === STOP) return false
    if (tag < 0) { if (cut) return false; break }
    ticks += 1
    if ((ticks & 1023) === 0) clock.check()
    // A word of a document stands in about four tags (its run, its text, and their ends). Far more than that for every word it may have is no document.
    if (ticks > limits.maxXmlNodes * 4) { if (soft) return false; stop('DOC_TOO_COMPLEX') }
    const kind = text[tag + 1]
    if (kind === '!' || kind === '?') {
      const [head, tail] = kind === '?' ? ['<?', '?>'] : text.startsWith('<!--', tag) ? ['<!--', '-->'] : text.startsWith('<![CDATA[', tag) ? ['<![CDATA[', ']]>'] : stop('DOC_UNSAFE_XML')
      const end = text.indexOf(tail, tag + head.length)
      if (end < 0) stop('DOC_CORRUPT')
      if (head === '<![CDATA[' && say(text.slice(tag + head.length, end)) === STOP) return false
      at = end + tail.length
      continue
    }
    const end = tagEnd(text, tag + 1)
    at = end + 1
    if (kind === '/') {
      const name = localName(text.slice(tag + 2, end).trim())
      if (stack.pop() !== name) stop('DOC_CORRUPT')
      if (skipping === stack.length) skipping = -1
      else if (skipping < 0 && close(name, stack[stack.length - 1]) === STOP) return false
      continue
    }
    const alone = text[end - 1] === '/', inside = text.slice(tag + 1, alone ? end - 1 : end)
    const split = inside.search(/\s/), full = split < 0 ? inside : inside.slice(0, split), name = localName(full)
    if (!/^[\p{L}_][\p{L}\p{N}._:-]*$/u.test(full) || (rooted && !stack.length)) stop('DOC_CORRUPT')
    rooted = true
    let answer
    if (skipping < 0) answer = open(name, split < 0 ? '' : inside.slice(split), stack[stack.length - 1])
    if (answer === STOP) return false
    if (alone) { if (skipping < 0 && answer !== SKIP && close(name, stack[stack.length - 1]) === STOP) return false; continue }
    if (answer === SKIP) skipping = stack.length
    stack.push(name)
    if (stack.length > limits.maxXmlDepth) stop('DOC_TOO_COMPLEX')
  }
  if (stack.length || !rooted) stop('DOC_CORRUPT')
  return true
}

// ---- the plain shape: sections, their blocks or rows, and the text that says the same line by line -------------------------------------

const clean = text => text.normalize('NFC').replace(/\r\n?|[\v\f\u0085\u2028\u2029]/g, '\n').replace(/[\0-\x08\x0e-\x1f\x7f\ufeff\ufffe\uffff]/g, '').replace(/\u00a0/g, ' ')
const tidy = text => clean(text).split('\n').map(line => line.trimEnd()).filter(line => line.trim()).join('\n')
const oneLine = text => text.replace(/\s*\n\s*/g, ' ').trim()
const tableLine = cells => `| ${cells.map(cell => oneLine(cell).replaceAll('|', '\\|')).join(' | ')} |`
const ruleLine = cells => `| ${cells.map(() => '---').join(' | ')} |`
const PAGE_MARK = /^--- \[.*\] ---$/
const sectionMark = ({ kind, label }) => (kind === 'sheet' ? `--- [시트: ${label}] ---` : `--- [${label}] ---`)
const labelText = text => oneLine(clean(text)).slice(0, 80)

function cutText(text, limit) {
  if (text.length <= limit) return text
  const high = text.charCodeAt(limit - 1)
  return text.slice(0, high >= 0xd800 && high <= 0xdbff ? limit - 1 : limit)
}

/** drafts: [{ index?, kind, label, blocks } | { …, kind: 'sheet', rows, truncatedRows, truncatedColumns }]; truncatedCells: true when words of its cells are missing. What does not fit in maxChars is left out of the text and of the sections alike. */
function composeSections(drafts, maxChars) {
  const lines = [], sections = []
  let room = maxChars + 1, full = false
  const add = (...more) => {
    const cost = more.reduce((sum, line) => sum + line.length + 1, 0)
    if (cost > room) { full = true; return false }
    room -= cost
    lines.push(...more)
    return true
  }
  for (const [position, draft] of drafts.entries()) {
    if (full || !add(sectionMark(draft))) { full = true; break }
    const startLine = lines.length, head = { index: draft.index ?? position + 1, kind: draft.kind, label: draft.label, ...(draft.truncatedCells ? { truncatedCells: true } : {}) }
    if (draft.kind === 'sheet') {
      const rows = []
      for (const row of draft.rows) {
        if (!(rows.length ? add(tableLine(row)) : add(tableLine(row), ruleLine(row)))) break
        rows.push(row)
      }
      const truncatedRows = draft.truncatedRows || rows.length < draft.rows.length
      sections.push({ ...head, rows, rowCount: rows.length, colCount: rows.length ? rows[0].length : 0, truncatedRows, truncatedColumns: draft.truncatedColumns === true, startLine, endLine: lines.length })
      continue
    }
    const blocks = []
    for (const block of draft.blocks) {
      if (block.type === 'table') {
        if (!add(tableLine(block.headers), ruleLine(block.headers))) break
        const rows = []
        for (const row of block.rows) { if (!add(tableLine(row))) break; rows.push(row) }
        blocks.push({ ...block, rows })
      } else if (block.type === 'heading') {
        if (!add(`${'#'.repeat(block.level)} ${block.text}`)) break
        blocks.push(block)
      } else {
        const kept = []
        for (const line of block.text.split('\n')) {
          const shown = PAGE_MARK.test(line) ? `\\${line}` : line
          if (add(shown)) { kept.push(line); continue }
          const part = room > 1 && shown === line ? cutText(line, room - 1) : ''
          if (part) { full = false; add(part); kept.push(part); full = true }
          break
        }
        if (kept.length) blocks.push({ type: 'paragraph', text: kept.join('\n') })
      }
      if (full) break
    }
    sections.push({ ...head, blocks, startLine, endLine: lines.length })
  }
  return { sections, text: lines.join('\n'), lineCount: lines.length, full }
}

function buildResult({ format, backend, drafts, limits, warnings = [], truncated = false, pageCount = null, sheetCount = null, encryptedOwnerOnly = false }) {
  const { sections, text, lineCount, full } = composeSections(drafts, limits.maxChars)
  const cut = full ? [`글이 길어 앞부분 ${limits.maxChars.toLocaleString('en-US')}자까지만 담았습니다.`] : []
  return { ok: true, format, backend, truncated: truncated || full || sections.some(section => section.truncatedRows || section.truncatedColumns || section.truncatedCells), warnings: [...warnings, ...cut],
    meta: { pageCount, sheetCount, charCount: text.length, lineCount: text ? lineCount : 0, encryptedOwnerOnly }, sections, text }
}

const listOf = value => {
  if (typeof value === 'number') return [value]
  if (Array.isArray(value)) return value
  if (typeof value === 'string') {
    const out = []
    for (const part of value.split(',')) {
      const [, from, to] = /^\s*(\d{1,6})\s*(?:[-~]\s*(\d{1,6})\s*)?$/.exec(part) ?? []
      if (!from || Number(to ?? from) - Number(from) > 10_000) return []
      for (let page = Number(from); page <= Number(to ?? from); page += 1) out.push(page)
    }
    return out
  }
  if (value && typeof value === 'object' && Number.isSafeInteger(value.from)) return listOf(`${value.from}-${value.to ?? value.from}`)
  return []
}
const blankPages = count => (count ? [`글자가 없는 쪽이 ${count}쪽 있습니다(그림이나 스캔일 수 있습니다).`] : [])
/** What the warnings of the whole file say about these sections of it; the ones about other pages and sheets are left out. cut: the end of the text is missing, and it is in here. */
function partWarnings({ format, warnings, sections }, picked, cut) {
  const any = flag => picked.some(section => section[flag]), last = sections[sections.length - 1], cells = any('truncatedCells')
  const holds = { '쪽 번호는 ': true, '글이 길어 ': cut || (picked.includes(last) && last.truncatedRows), '문서가 길거나 ': cut || cells, '행이 많은 시트는 ': any('truncatedRows'), '일부 열(': any('truncatedColumns'), '일부 칸의 ': cells }
  return [...warnings.filter(line => Object.keys(holds).some(head => holds[head] && line.startsWith(head))), ...blankPages(format === 'pdf' ? picked.filter(section => !section.blocks.length && !(cut && section === last)).length : 0)]
}
/**
 * The named part of a document: { pages: 2 | [2, 3] | '2-3' | { from, to } } by page number, or { sheets: ['견적내역'] | [1] } by name or number; null is the whole.
 * -> a document of the same shape, or null when the part names nothing in it.
 */
export function sliceDocument(document, range = null, { maxChars = Infinity } = {}) {
  let picked = document.sections
  if (range !== null && range !== undefined) {
    if (typeof range !== 'object' || Array.isArray(range)) return null
    const keys = Object.keys(range).filter(key => range[key] !== undefined && range[key] !== null)
    if (keys.length !== 1 || !['pages', 'sheets'].includes(keys[0])) return null
    const names = keys[0] === 'pages' ? listOf(range.pages) : typeof range.sheets === 'string' ? [range.sheets] : listOf(range.sheets)
    if (!names.length || (keys[0] === 'sheets') !== (document.format === 'xlsx')) return null
    const found = names.map(name => document.sections.find(section => section.index === name || (keys[0] === 'sheets' && section.label === name)))
    if (found.includes(undefined)) return null
    picked = document.sections.filter(section => found.includes(section))
  } else if (document.text.length <= maxChars) return document
  // Whole pages of a long file are whole. Only its last page may be the one that was cut. A sheet, and a page with a table too large, say it themselves.
  const whole = picked === document.sections, truncated = document.truncated && (whole || (document.format !== 'xlsx' && picked.includes(document.sections[document.sections.length - 1])))
  return buildResult({ ...document, drafts: picked, limits: { maxChars }, truncated, warnings: whole ? document.warnings : partWarnings(document, picked, truncated), pageCount: document.meta.pageCount, sheetCount: document.meta.sheetCount, encryptedOwnerOnly: document.meta.encryptedOwnerOnly })
}
/** True when a file is read as a document: its name says so and its bytes are no text. A PDF that packs nothing looks like text, so its first bytes decide. */
export const isDocumentFile = (name, bytes, text) => {
  const format = documentFormatOf(name)
  return format === 'pdf' && bytes.subarray(0, 1024 + 5).includes('%PDF-') ? true : text === null && (format !== null || isLegacyDocumentName(name))
}
/** The text an Agent gets: which file it is and which part of it, what was left out, then the words. `whole` is the document the part was taken from. */
export function documentSourceText(document, { name, whole = document }) {
  const { sheetCount, pageCount } = whole.meta, count = sheetCount ?? pageCount ?? whole.sections.length
  const labels = document.sections.map(section => section.label), all = sheetCount !== null ? `시트 ${count}개` : `${count}${pageCount !== null ? '쪽' : '구역'}`
  const part = labels.length < count ? ` 중 ${labels.slice(0, 20).join(', ')}${labels.length > 20 ? ` 외 ${labels.length - 20}` : ''}` : ''
  const title = [...clean(String(name)).replace(/\s+/g, ' ').trim()].slice(0, 200).join('')
  return [`[문서] ${title} (${document.format.toUpperCase()}, ${all}${part})`, ...document.warnings.map(line => `[알림] ${line}`), '', document.text].join('\n')
}
/** '2쪽' or '견적내역' for a line of the text. */
export const sectionLabelAt = (document, line) => document?.sections?.find(section => section.startLine <= line && line <= section.endLine)?.label ?? null

// ---- DOCX and HWPX: paragraphs and tables in reading order -----------------------------------------------------------------------------

function createFlow(limits) {
  const units = [[]], paragraphs = [], tables = []
  let paragraphCount = 0, tableCount = 0, collected = 0, full = false
  const put = block => {
    collected += 16 + (block.text?.length ?? 0)
    if (tables.length) { const cell = tables[tables.length - 1].cell; if (cell && block.type !== 'table') cell.parts.push(block.text) }
    else units[units.length - 1].push(block)
    if (collected > limits.maxChars * 2) full = true
  }
  const flush = paragraph => {
    const text = tidy(paragraph.parts.join(''))
    paragraph.parts = []
    if (!text) return
    paragraphCount += 1
    if (paragraphCount > limits.maxParagraphs) { full = true; return }
    put(paragraph.level ? { type: 'heading', level: paragraph.level, text: oneLine(text) } : { type: 'paragraph', text })
  }
  const flow = {
    units,
    get full() { return full },
    say(text) { paragraphs[paragraphs.length - 1]?.parts.push(text) },
    level(level) { const paragraph = paragraphs[paragraphs.length - 1]; if (paragraph) paragraph.level = level },
    openParagraph() { paragraphs.push({ parts: [], level: 0, depth: tables.length }) },
    closeParagraph() { const paragraph = paragraphs.pop(); if (paragraph) flush(paragraph) },
    /** A new page or section. Inside a table or a text box there is none. */
    turn() {
      if (tables.length || paragraphs.length > 1) return
      if (paragraphs.length) flush(paragraphs[0])
      if (units[units.length - 1].length) units.push([])
    },
    openTable() {
      const paragraph = paragraphs[paragraphs.length - 1]
      if (paragraph && paragraph.depth === tables.length) flush(paragraph)
      tables.push({ rows: [], row: -1, column: 0, width: 0, cell: null })
    },
    openRow() { const table = tables[tables.length - 1]; if (table) { table.row += 1; table.column = 0 } },
    openCell() { const table = tables[tables.length - 1]; if (table) table.cell = { parts: [], row: table.row, column: table.column, span: 1 } },
    cell(change) { const cell = tables[tables.length - 1]?.cell; if (cell) Object.assign(cell, change) },
    closeCell() {
      const table = tables[tables.length - 1], cell = table?.cell
      if (!cell) return
      table.cell = null
      table.column = cell.column + cell.span
      if (cell.column >= limits.maxColumns || cell.row >= limits.maxRows || cell.row < 0) { flow.cut.add(units.length - 1); return }
      ;(table.rows[cell.row] ??= [])[cell.column] = cell.parts.join('\n')
      table.width = Math.max(table.width, Math.min(limits.maxColumns, table.column))
    },
    closeTable() {
      const table = tables.pop()
      if (!table) return
      const rows = Array.from(table.rows, row => Array.from({ length: table.width }, (_, column) => row?.[column] ?? ''))
      if (!rows.some(row => row.some(Boolean))) return
      if (tables.length) { put({ type: 'paragraph', text: rows.map(row => row.filter(Boolean).join(' ')).filter(Boolean).join('\n') }); return }
      if (rows.length === 1 && rows[0].length === 1) { put({ type: 'paragraph', text: rows[0][0] }); return }
      tableCount += 1
      if (tableCount > limits.maxTables) { full = true; return }
      put({ type: 'table', headers: rows[0], rows: rows.slice(1) })
    },
    /** What was open when the reading stopped still counts. */
    finish() {
      while (tables.length) { flow.closeCell(); flow.closeTable() }
      while (paragraphs.length) flow.closeParagraph()
      if (units.length > 1 && !units[units.length - 1].length) units.pop()
    },
    /** The units with a table that has more rows or columns than are kept. */
    cut: new Set(),
  }
  return flow
}

const wholeNumber = (value, fallback, max = 100_000) => (/^\d{1,9}$/.test(value ?? '') ? Math.min(Number(value), max) : fallback)
const headingLevel = level => Math.min(6, Math.max(1, level))

/** 'heading 2', '제목 2' or an outline level, by the style's own name: a Korean Word calls its styles 1, 2, 3. */
function readDocxStyles(bytes, limits, clock) {
  const levels = new Map()
  if (!bytes) return levels
  let id = null
  scanXml(bytes, { open(name, raw) {
    if (name === 'style') id = attributes(raw).styleId ?? null
    else if (id && name === 'name') {
      const value = attributes(raw).val ?? '', found = /^(?:heading|제목)\s*([1-9])$/i.exec(value)
      if (found) levels.set(id, headingLevel(Number(found[1])))
      else if (/^(?:title|제목)$/i.test(value)) levels.set(id, 1)
    } else if (id && name === 'outlineLvl' && !levels.has(id)) { const level = wholeNumber(attributes(raw).val, 9); if (level < 9) levels.set(id, headingLevel(level + 1)) }
  } }, limits, clock)
  return levels
}

function readDocx(zip, main, limits, clock) {
  const levels = readDocxStyles(zip.read('word/styles.xml'), limits, clock), flow = createFlow(limits)
  let rendered = false, forced = false
  const whole = scanXml(zip.read(main), {
    open(name, raw, parent) {
      switch (name) {
        case 'p': flow.openParagraph(); break
        case 'tbl': flow.openTable(); break
        case 'tr': flow.openRow(); break
        case 'tc': flow.openCell(); break
        case 'gridSpan': if (parent === 'tcPr') flow.cell({ span: Math.max(1, wholeNumber(attributes(raw).val, 1, limits.maxColumns)) }); break
        case 'pStyle': { const id = attributes(raw).val ?? '', named = /^(?:Heading|제목)\s?([1-9])$/i.exec(id); const level = levels.get(id) ?? (named ? headingLevel(Number(named[1])) : /^Title$/i.test(id) ? 1 : 0); if (level) flow.level(level); break }
        case 'outlineLvl': if (parent === 'pPr') { const level = wholeNumber(attributes(raw).val, 9); if (level < 9) flow.level(headingLevel(level + 1)) } break
        case 'tab': if (parent === 'r') flow.say('\t'); break
        case 'cr': if (parent === 'r') flow.say('\n'); break
        case 'noBreakHyphen': flow.say('-'); break
        case 'br': if (attributes(raw).type === 'page') { forced = true; flow.turn() } else flow.say('\n'); break
        case 'lastRenderedPageBreak': rendered = true; flow.turn(); break
        // The old copy of a shape, and text that was moved away, would say things twice.
        case 'Fallback': case 'moveFrom': return SKIP
        default:
      }
      return flow.full ? STOP : undefined
    },
    close(name) {
      if (name === 'p') flow.closeParagraph()
      else if (name === 'tc') flow.closeCell()
      else if (name === 'tbl') flow.closeTable()
    },
    text(text, parent) { if (parent === 't') flow.say(text) },
  }, limits, clock)
  flow.finish()
  return { flow, whole, paged: rendered || forced, estimated: forced && !rendered }
}

function readHwpx(zip, limits, clock) {
  const manifest = zip.read('META-INF/manifest.xml')
  if (manifest?.includes('encryption-data')) stop('DOC_ENCRYPTED')
  const numbered = zip.names().filter(name => /^Contents\/section\d+\.xml$/i.test(name)).sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))
  let parts = []
  if (zip.has('Contents/content.hpf')) {
    const items = new Map(), spine = []
    scanXml(zip.read('Contents/content.hpf'), { open(name, raw) {
      if (name === 'item') { const item = attributes(raw); if (item.id && item.href) items.set(item.id, item.href) }
      else if (name === 'itemref') spine.push(attributes(raw).idref)
    } }, limits, clock)
    for (const id of spine) {
      const href = items.get(id) ?? ''
      const name = [href, `Contents/${href}`].find(candidate => numbered.includes(candidate))
      if (name && !parts.includes(name)) parts.push(name)
    }
  }
  if (!parts.length) parts = numbered
  if (!parts.length) stop('DOC_CORRUPT')
  const flow = createFlow(limits)
  let whole = true, paged = false
  for (const part of parts) {
    if (!whole) break
    flow.turn()
    whole = scanXml(zip.read(part), {
      open(name, raw, parent) {
        switch (name) {
          case 'p': if (/\bpageBreak\s*=\s*["'](?:1|true)["']/.test(raw) && flow.units.some(unit => unit.length)) { paged = true; flow.turn() } flow.openParagraph(); break
          case 'tbl': flow.openTable(); break
          case 'tr': flow.openRow(); break
          case 'tc': flow.openCell(); break
          case 'cellAddr': { const at = attributes(raw); flow.cell({ column: wholeNumber(at.colAddr, 0), row: wholeNumber(at.rowAddr, 0) }); break }
          case 'cellSpan': flow.cell({ span: Math.max(1, wholeNumber(attributes(raw).colSpan, 1, limits.maxColumns)) }); break
          case 'lineBreak': flow.say('\n'); break
          case 'tab': if (parent === 't') flow.say('\t'); break
          case 'nbSpace': case 'fwSpace': flow.say(' '); break
          case 'hyphen': flow.say('-'); break
          case 'header': case 'footer': if (parent === 'ctrl') return SKIP; break
          case 'hiddenComment': return SKIP
          default:
        }
        return flow.full ? STOP : undefined
      },
      close(name) {
        if (name === 'p') flow.closeParagraph()
        else if (name === 'tc') flow.closeCell()
        else if (name === 'tbl') flow.closeTable()
      },
      text(text, parent) { if (parent === 't') flow.say(text) },
    }, limits, clock)
  }
  flow.finish()
  return { flow, whole, paged, estimated: paged }
}

function flowResult(format, { flow, whole, paged, estimated }, limits) {
  const { units } = flow, truncated = !whole || flow.cut.size > 0 || flow.full
  const drafts = units.map((blocks, index) => ({ kind: paged ? 'page' : 'section', label: paged ? `${index + 1}쪽` : units.length > 1 ? `${index + 1}구역` : '본문', blocks, truncatedCells: flow.cut.has(index) }))
  const warnings = [
    ...(estimated && units.length > 1 ? ['쪽 번호는 문서 안의 쪽 나누기로 추정했습니다.'] : []),
    ...(truncated ? ['문서가 길거나 표가 커서 일부가 생략되었습니다.'] : []),
    ...(units.every(blocks => !blocks.length) ? ['문서에 글자가 없습니다.'] : [])]
  return buildResult({ format, backend: 'node-zip-xml', drafts, limits, warnings, truncated, pageCount: paged ? units.length : null })
}

// ---- XLSX -------------------------------------------------------------------------------------------------------------------------------

const BUILT_IN = { 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 41: '#,##0', 42: '#,##0', 43: '#,##0.00', 44: '#,##0.00',
  14: 'yyyy-mm-dd', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm', 19: 'h:mm:ss', 20: 'h:mm', 21: 'h:mm:ss', 22: 'yyyy-mm-dd h:mm', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss' }
const isKoreanDate = id => (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 54) || id === 57 || id === 58
const generalNumber = value => String(Number(value.toPrecision(15)))

/** The part of a number format this reader follows: a date or a time, thousands, decimals, percent and the words around the number. null shows the number as it is. */
function numberFormat(id, code) {
  const source = code ?? BUILT_IN[id] ?? (isKoreanDate(id) ? 'yyyy-mm-dd' : null)
  if (!source || /general/i.test(source)) return null
  let mask = '', letters = '', prefix = '', suffix = '', elapsed = false
  const word = text => { if (/[0#?]/.test(mask)) suffix += text; else prefix += text }
  for (let at = 0; at < source.length && source[at] !== ';'; at += 1) {
    const char = source[at]
    if (char === '"') { const end = source.indexOf('"', at + 1); word(source.slice(at + 1, end < 0 ? source.length : end)); at = end < 0 ? source.length : end }
    else if (char === '\\') { word(source[at + 1] ?? ''); at += 1 }
    else if (char === '_' || char === '*') at += 1
    else if (char === '[') {
      const end = source.indexOf(']', at), inside = source.slice(at + 1, end < 0 ? source.length : end)
      if (inside[0] === '$') word(inside.slice(1).split('-')[0])
      else if (/^(?:h+|m+|s+)$/i.test(inside)) { elapsed = true; letters += inside.toLowerCase() }
      at = end < 0 ? source.length : end
    } else if (/[0#?.,%/@]/.test(char)) mask += char
    else if (/[a-z]/i.test(char)) letters += char.toLowerCase()
    else word(char)
  }
  if (/[ymdhs]/.test(letters)) {
    const time = /[hs]/.test(letters)
    return { date: /[yd]/.test(letters) || (letters.includes('m') && !time), time, elapsed }
  }
  if (!/[0#?]/.test(mask) || /[/@]/.test(mask) || letters) return null
  const digits = mask.replace(/%/g, ''), [whole, part = ''] = digits.split('.')
  const scale = /,+$/.exec(part || whole)?.[0].length ?? 0
  return { number: true, grouped: /[0#?],+[0#?]/.test(whole), percent: mask.includes('%'), scale, least: (part.match(/0/g) ?? []).length, most: (part.match(/[0#?]/g) ?? []).length, pad: (whole.match(/0/g) ?? []).length, prefix, suffix }
}

const two = value => String(value).padStart(2, '0')
function shownNumber(raw, format, date1904) {
  const value = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(value)) return raw
  if (!format) return generalNumber(value)
  if (!format.number) {
    if (value < 0 || value > 2_958_466) return generalNumber(value)
    const seconds = Math.round(value * 86_400), clock = (hours, rest) => `${two(hours)}:${two(Math.floor(rest / 60) % 60)}${rest % 60 ? `:${two(rest % 60)}` : ''}`
    if (format.elapsed) return clock(Math.floor(seconds / 3600), seconds)
    const day = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + seconds * 1000)
    const time = clock(day.getUTCHours(), seconds % 86_400)
    return [format.date ? `${day.getUTCFullYear()}-${two(day.getUTCMonth() + 1)}-${two(day.getUTCDate())}` : '', format.time ? time : ''].filter(Boolean).join(' ')
  }
  const size = Math.abs(value) * (format.percent ? 100 : 1) / 1000 ** format.scale
  if (size >= 1e15) return generalNumber(value)
  let [whole, part = ''] = Number(size.toPrecision(15)).toFixed(Math.min(20, format.most)).split('.')
  while (part.length > format.least && part.endsWith('0')) part = part.slice(0, -1)
  whole = whole.padStart(format.pad, '0')
  if (format.grouped) whole = whole.replace(/\B(?=(?:\d{3})+$)/g, ',')
  const shown = part ? `${whole}.${part}` : whole
  return `${value < 0 && /[1-9]/.test(shown) ? '-' : ''}${format.prefix}${shown}${format.suffix}${format.percent ? '%' : ''}`.trim()
}

function readSharedStrings(bytes, limits, clock) {
  const strings = []
  if (!bytes) return { strings, whole: true }
  let parts = null
  const whole = scanXml(bytes, {
    open(name) { if (name === 'si') { if (strings.length >= limits.maxSharedStrings) return STOP; parts = [] } return name === 'rPh' ? SKIP : undefined },
    close(name) { if (name === 'si') { strings.push(parts.join('')); parts = null } },
    text(text, parent) { if (parent === 't') parts?.push(text) },
  }, limits, clock, { soft: true })
  return { strings, whole }
}

function readCellFormats(bytes, limits, clock) {
  const codes = new Map(), formats = []
  if (!bytes) return formats
  scanXml(bytes, { open(name, raw, parent) {
    if (name === 'numFmt') { const { numFmtId, formatCode } = attributes(raw); codes.set(numFmtId, formatCode ?? '') }
    else if (name === 'xf' && parent === 'cellXfs' && formats.length < 65_536) { const id = attributes(raw).numFmtId ?? '0'; formats.push(numberFormat(Number(id), codes.get(id))) }
  } }, limits, clock)
  return formats
}

const columnOf = reference => {
  const letters = /^\$?([A-Za-z]{1,3})\$?\d/.exec(reference ?? '')?.[1]
  return letters ? [...letters.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1 : null
}
const cellText = text => tidy(text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => { const char = String.fromCharCode(Number.parseInt(hex, 16)); return /[\r\uD800-\uDFFF]/.test(char) ? '' : char }))

/** Row n of the sheet stays row n of the answer: an empty row in between is an empty row. */
function readSheet(bytes, { shared, formats, date1904, cut }, limits, clock) {
  const rows = []
  let row = 0, column = -1, cell = null, width = 0, collected = 0, truncatedRows = false, truncatedColumns = false, truncatedCells = false, done = false
  const show = ({ type, style, value, formula, inline }) => {
    const raw = value.join('')
    if (type === 's') { if (!shared.whole && Number(raw) >= shared.strings.length) truncatedCells = true; return cellText(shared.strings[Number(raw)] ?? '') }
    if (type === 'inlineStr') return cellText(inline.join(''))
    if (!raw) return formula.length ? `=${cellText(formula.join(''))}` : ''
    if (type === 'b') return raw.trim() === '1' ? 'TRUE' : 'FALSE'
    if (type === 'e' || type === 'str' || type === 'd') return cellText(raw)
    return shownNumber(raw, formats[style], date1904)
  }
  const whole = scanXml(bytes, {
    open(name, raw) {
      if (name === 'row') {
        row = wholeNumber(attributes(raw).r, row + 1, 10_000_000)
        column = -1
        if (row < 1 || row > limits.maxRows) { truncatedRows = true; return STOP }
      } else if (name === 'c') {
        const { r, s, t = 'n' } = attributes(raw)
        column = columnOf(r) ?? column + 1
        cell = { type: t, style: wholeNumber(s, 0), value: [], formula: [], inline: [] }
      } else if (name === 'rPh') return SKIP
      return undefined
    },
    close(name) {
      if (name === 'sheetData') { done = true; return STOP }
      if (name !== 'c' || !cell) return undefined
      const text = show(cell)
      cell = null
      if (!text) return undefined
      if (column >= limits.maxColumns) { truncatedColumns = true; return undefined }
      while (rows.length < row) rows.push([])
      rows[row - 1][column] = text
      width = Math.max(width, column + 1)
      collected += text.length
      if (collected > limits.maxChars) { truncatedRows = true; return STOP }
      return undefined
    },
    text(text, parent) { if (cell) { if (parent === 'v') cell.value.push(text); else if (parent === 'f') cell.formula.push(text); else if (parent === 't') cell.inline.push(text) } },
  }, limits, clock, { soft: true, cut })
  if (!whole && !done) truncatedRows = true
  return { rows: rows.map(cells => Array.from({ length: width }, (_, index) => cells[index] ?? '')), truncatedRows, truncatedColumns, truncatedCells }
}

async function readXlsx(zip, main, limits, clock) {
  const folder = path.posix.dirname(main), sheets = [], targets = new Map()
  let date1904 = false
  scanXml(zip.read(main), { open(name, raw, parent) {
    if (name === 'workbookPr') date1904 = /^(?:1|true)$/.test(attributes(raw).date1904 ?? '')
    else if (name === 'sheet' && parent === 'sheets') sheets.push(attributes(raw))
  } }, limits, clock)
  const links = zip.read(`${folder}/_rels/${path.posix.basename(main)}.rels`)
  if (links) scanXml(links, { open(name, raw) {
    if (name !== 'Relationship') return
    const { Id, Type = '', Target = '', TargetMode } = attributes(raw)
    if (TargetMode !== 'External') targets.set(Id, { kind: Type.split('/').pop(), part: Target.startsWith('/') ? path.posix.normalize(Target).slice(1) : path.posix.join(folder, Target) })
  } }, limits, clock)
  const shown = sheets.filter(sheet => !/hidden$/i.test(sheet.state ?? '')), hidden = sheets.length - shown.length
  const partOf = kind => [...targets.values()].find(target => target.kind === kind)?.part ?? `${folder}/${kind}.xml`
  const shared = readSharedStrings(zip.read(partOf('sharedStrings')), limits, clock), formats = readCellFormats(zip.read(partOf('styles')), limits, clock)
  const drafts = []
  let missing = 0
  for (const sheet of shown.slice(0, limits.maxSheets)) {
    const target = targets.get(sheet.id)
    // A chart on its own sheet has no cells.
    if (target && target.kind !== 'worksheet') continue
    if (!target || !zip.has(target.part)) { missing += 1; continue }
    // One big workbook does not hold up everything else this program does.
    await new Promise(resolve => setImmediate(resolve))
    const cut = zip.huge(target.part)
    drafts.push({ kind: 'sheet', label: labelText(sheet.name ?? '') || `시트 ${drafts.length + 1}`, ...readSheet(zip.read(target.part, { start: cut }), { shared, formats, date1904, cut }, limits, clock) })
  }
  if (!drafts.length && missing) stop('DOC_CORRUPT')
  const more = shown.length > limits.maxSheets
  const warnings = [
    ...(more ? [`일부 시트(${limits.maxSheets}개 초과)는 생략되었습니다.`] : []),
    ...(drafts.some(draft => draft.truncatedRows) ? ['행이 많은 시트는 앞부분만 담았습니다.'] : []),
    ...(drafts.some(draft => draft.truncatedColumns) ? [`일부 열(${limits.maxColumns}열 초과)은 생략되었습니다.`] : []),
    ...(drafts.some(draft => draft.truncatedCells) ? ['일부 칸의 글은 생략되었습니다.'] : []),
    ...(missing ? [`읽을 수 없는 시트 ${missing}개는 생략되었습니다.`] : []),
    ...(hidden ? [`숨긴 시트 ${hidden}개는 표시하지 않았습니다.`] : [])]
  return buildResult({ format: 'xlsx', backend: 'node-zip-xml', drafts, limits, warnings, truncated: more || missing > 0 || !shared.whole, sheetCount: shown.length })
}

// ---- PDF: PDFKit in a separate process --------------------------------------------------------------------------------------------------

const PDFKIT_JXA_SCRIPT = `ObjC.import('Foundation'); ObjC.import('PDFKit')
function run(argv) {
  const maxPages = Number(argv[0]), maxChars = Number(argv[1])
  const doc = $.PDFDocument.alloc.initWithData($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile)
  if (doc.isNil()) return JSON.stringify({ ok: false, code: 'DOC_CORRUPT' })
  if (doc.isLocked) doc.unlockWithPassword($(''))
  if (doc.isLocked) return JSON.stringify({ ok: false, code: 'DOC_ENCRYPTED' })
  const pageCount = Number(doc.pageCount), pages = []
  let chars = 0
  for (let index = 0; index < pageCount && index < maxPages && chars <= maxChars; index++) {
    const page = doc.pageAtIndex(index), text = page.isNil() ? '' : ObjC.unwrap(page.string)
    pages.push(typeof text === 'string' ? text : '')
    chars += pages[index].length
  }
  return JSON.stringify({ ok: true, pageCount, encrypted: Boolean(doc.isEncrypted), pages })
}`
const PDFKIT = Object.freeze({ file: '/usr/bin/osascript', args: Object.freeze(['-l', 'JavaScript', '-e', PDFKIT_JXA_SCRIPT]) })
const MAX_PDF_WORKERS = 2, MAX_PDF_OUTPUT = 8 * MIB
const pdfWorkers = { running: 0, waiting: [] }

/** Two at a time; a search over a folder of PDFs does not start a crowd. -> release() */
function pdfWorkerSlot(waitMs, signal) {
  // An AbortSignal that has fired does not fire again: who comes dropped, or too late, does not stand in line.
  if (signal?.aborted || waitMs <= 0) return Promise.reject(new DocumentError('DOC_TIMEOUT'))
  const release = () => { pdfWorkers.running -= 1; pdfWorkers.waiting.shift()?.() }
  if (pdfWorkers.running < MAX_PDF_WORKERS) { pdfWorkers.running += 1; return Promise.resolve(release) }
  return new Promise((resolve, reject) => {
    const settle = act => { clearTimeout(timer); signal?.removeEventListener('abort', giveUp); act() }
    const start = () => settle(() => { pdfWorkers.running += 1; resolve(release) })
    const giveUp = () => settle(() => { pdfWorkers.waiting = pdfWorkers.waiting.filter(item => item !== start); reject(new DocumentError('DOC_TIMEOUT')) })
    const timer = setTimeout(giveUp, waitMs)
    signal?.addEventListener('abort', giveUp, { once: true })
    pdfWorkers.waiting.push(start)
  })
}

/** -> { answer } | { failure: 'timeout' | 'overflow' | 'unavailable' } */
async function runPdfWorker(bytes, { file, args }, limits, clock, signal) {
  const release = await pdfWorkerSlot(clock.left(), signal)
  if (signal?.aborted || clock.left() <= 0) { release(); return { failure: 'timeout' } }
  return new Promise(resolve => {
    const chunks = []
    let size = 0, child = null, timer = null, free = release
    const letGo = () => { free?.(); free = null }
    const dropped = () => finish({ failure: 'timeout' })
    const finish = result => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', dropped)
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      resolve(result)
    }
    try {
      child = spawn(file, [...args, String(limits.maxPages), String(limits.maxChars)], { shell: false, cwd: '/', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, stdio: ['pipe', 'pipe', 'ignore'] })
    } catch { letGo(); finish({ failure: 'unavailable' }); return }
    timer = setTimeout(dropped, clock.left())
    signal?.addEventListener('abort', dropped, { once: true })
    child.once('error', () => { letGo(); finish({ failure: 'unavailable' }) })
    child.stdout.on('data', chunk => { size += chunk.length; if (size > MAX_PDF_OUTPUT) { chunks.length = 0; finish({ failure: 'overflow' }) } else chunks.push(chunk) })
    child.once('close', code => {
      letGo()
      let answer = null
      if (code === 0) try { answer = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
      finish(answer && typeof answer === 'object' ? { answer } : { failure: 'unavailable' })
    })
    child.stdin.on('error', () => {})
    child.stdin.end(bytes)
  })
}

function pdfResult({ pages, pageCount, encrypted }, backend, limits) {
  if (!pageCount) stop('DOC_CORRUPT')
  const texts = pages.map(tidy)
  if (texts.every(text => !text)) stop('DOC_PDF_SCANNED_IMAGE', { pageCount })
  const drafts = texts.map((text, index) => ({ kind: 'page', label: `${index + 1}쪽`, blocks: text ? [{ type: 'paragraph', text }] : [] }))
  const more = pageCount > limits.maxPages
  const warnings = [
    ...(more ? [`일부 쪽(${limits.maxPages}쪽 초과)은 생략되었습니다.`] : []),
    ...blankPages(texts.filter(text => !text).length)]
  return buildResult({ format: 'pdf', backend, drafts, limits, warnings, truncated: more || pages.length < pageCount, pageCount, encryptedOwnerOnly: encrypted })
}

// ---- PDF: the small reader, for other systems and for tests -----------------------------------------------------------------------------
// It follows the file's own letter tables (ToUnicode, UTF-16 and Korean code pages). A font without one says nothing here, and then this reader says so instead of showing broken text.

const PDF_BREAK = /[\0\t\n\f\r ()<>[\]{}/%]/
const isPdfSpace = code => code === 32 || code === 10 || code === 13 || code === 9 || code === 12 || code === 0
const isDict = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && value.op === undefined && value.text === undefined && value.ref === undefined
const END = Symbol('a closing bracket, or the end')

/** Names are '/Name' strings, text is { text }, a reference is { ref }, an operator is { op }. */
class PdfLexer {
  constructor(source, at = 0, { references = true } = {}) { this.source = source; this.at = at; this.references = references }

  space() {
    const { source } = this
    for (;;) {
      while (this.at < source.length && isPdfSpace(source.charCodeAt(this.at))) this.at += 1
      if (source[this.at] !== '%') return
      while (this.at < source.length && source[this.at] !== '\n' && source[this.at] !== '\r') this.at += 1
    }
  }

  word() {
    const from = this.at
    while (this.at < this.source.length && !PDF_BREAK.test(this.source[this.at])) this.at += 1
    return this.source.slice(from, this.at)
  }

  value(depth = 0) {
    if (depth > 64) stop('DOC_TOO_COMPLEX')
    this.space()
    const { source } = this, char = source[this.at]
    if (char === undefined) return END
    if (char === '/') { this.at += 1; return `/${this.word().replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))}` }
    if (char === '(') return { text: this.literal() }
    if (char === '<' && source[this.at + 1] === '<') {
      this.at += 2
      const dict = Object.create(null)
      for (;;) {
        const key = this.value(depth + 1)
        if (key === END) { if (source.startsWith('>', this.at)) this.at += 1; return dict }
        const value = this.value(depth + 1)
        if (value === END) { if (source.startsWith('>', this.at)) this.at += 1; return dict }
        if (typeof key === 'string') dict[key.slice(1)] = value
      }
    }
    if (char === '<') {
      const end = source.indexOf('>', this.at)
      const digits = source.slice(this.at + 1, end < 0 ? source.length : end).replace(/[^0-9a-fA-F]/g, '')
      this.at = end < 0 ? source.length : end + 1
      return { text: Buffer.from(digits.length % 2 ? `${digits}0` : digits, 'hex').toString('latin1') }
    }
    if (char === '[') {
      this.at += 1
      const list = []
      for (;;) { const value = this.value(depth + 1); if (value === END) return list; list.push(value) }
    }
    if (char === ']' || char === '>' || char === ')' || char === '{' || char === '}') { this.at += 1; return END }
    const word = this.word()
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      if (this.references && /^\d+$/.test(word)) {
        const reference = /[\0\t\n\f\r ]{1,8}\d{1,5}[\0\t\n\f\r ]{1,8}R(?![A-Za-z0-9])/y
        reference.lastIndex = this.at
        if (reference.test(source)) { this.at = reference.lastIndex; return { ref: Number(word) } }
      }
      return Number(word)
    }
    return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : { op: word }
  }

  literal() {
    const { source } = this
    const out = []
    let depth = 1
    for (this.at += 1; this.at < source.length; this.at += 1) {
      const char = source[this.at]
      if (char === '\\') {
        this.at += 1
        const next = source[this.at] ?? '', octal = /^[0-7]{1,3}/.exec(source.slice(this.at, this.at + 3))?.[0]
        if (octal) { out.push(String.fromCharCode(Number.parseInt(octal, 8) & 255)); this.at += octal.length - 1 }
        else if (next === '\r') { if (source[this.at + 1] === '\n') this.at += 1 }
        else if (next !== '\n') out.push({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }[next] ?? next)
        continue
      }
      if (char === '(') depth += 1
      else if (char === ')') { depth -= 1; if (!depth) { this.at += 1; break } }
      out.push(char)
    }
    return out.join('')
  }
}

/** One 'z' stands for four bytes, so what comes out is held to `most` while it grows, and only as much room is set aside as the letters can fill. */
function ascii85(data, most, clock) {
  const end = data.indexOf(0x7e), source = end < 0 ? data : data.subarray(0, end)
  let zeros = 0, size = 0, value = 0, held = 0
  for (const byte of source) if (byte === 0x7a) zeros += 1
  const out = Buffer.alloc(Math.min(most, zeros * 4 + Math.ceil(source.length / 5) * 4))
  const put = count => {
    if (size + count > most) stop('DOC_ZIP_BOMB')
    for (let shift = 24, index = 0; index < count; index += 1, shift -= 8) out[size + index] = Math.floor(value / 2 ** shift) & 255
    if (((size += count) & 0xffff) < 4) clock.check()
    value = held = 0
  }
  for (const byte of source) {
    if (byte === 0x7a && !held) put(4)
    else if (byte >= 33 && byte <= 117) { value = value * 85 + byte - 33; held += 1; if (held === 5) put(4) }
  }
  if (held > 1) { const count = held - 1; for (; held < 5; held += 1) value = value * 85 + 84; put(count) }
  return out.subarray(0, size)
}

/** Rows of a stream that were stored as differences (PNG filters). */
function undoPredictor(data, { Columns = 1, Colors = 1, BitsPerComponent = 8 }) {
  const step = Math.max(1, (Colors * BitsPerComponent) >> 3), width = Math.ceil(Columns * Colors * BitsPerComponent / 8), out = Buffer.alloc(Math.floor(data.length / (width + 1)) * width)
  for (let row = 0, from = 0; (row + 1) * width <= out.length; row += 1) {
    const filter = data[from]
    from += 1
    for (let index = 0; index < width; index += 1, from += 1) {
      const at = row * width + index, left = index >= step ? out[at - step] : 0, up = row ? out[at - width] : 0, corner = row && index >= step ? out[at - width - step] : 0
      const guess = left + up - corner, a = Math.abs(guess - left), b = Math.abs(guess - up), c = Math.abs(guess - corner)
      out[at] = data[from] + (filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? (a <= b && a <= c ? left : b <= c ? up : corner) : 0)
    }
  }
  return out
}

function openPdf(bytes, limits, clock) {
  const source = bytes.latin1Slice(0, bytes.length), objects = new Map()
  let left = limits.maxTotalBytes, root = null, encrypted = false
  const resolve = value => { for (let hops = 0; value?.ref !== undefined; hops += 1) { if (hops > 16) return null; value = objects.get(value.ref) ?? null } return value }
  const dictOf = value => { const found = resolve(value); return isDict(found) ? found.stream ? found.dict : found : null }
  const note = dict => { if (dict.Encrypt !== undefined && dict.Encrypt !== null) encrypted = true; if (dict.Root) root = dict.Root }
  /** The bytes of a stream, or null when it is packed in a way this reader does not know (a picture, mostly). */
  const unpack = stream => {
    if (!stream?.stream) return null
    clock.check()
    const list = value => { const found = resolve(value); return (Array.isArray(found) ? found : [found]).map(resolve) }
    const filters = list(stream.dict.Filter ?? stream.dict.F).filter(Boolean), settings = list(stream.dict.DecodeParms ?? stream.dict.DP)
    let data = bytes.subarray(stream.from, stream.to)
    for (const [index, filter] of filters.entries()) {
      clock.check()
      const most = Math.min(limits.maxEntryBytes, left)
      if (filter === '/FlateDecode' || filter === '/Fl') {
        try { data = inflateSync(data, { maxOutputLength: Math.max(1, most), finishFlush: Z_SYNC_FLUSH }) }
        catch (error) { if (error?.code === 'ERR_BUFFER_TOO_LARGE') stop('DOC_ZIP_BOMB'); return null }
      } else if (filter === '/ASCII85Decode' || filter === '/A85') data = ascii85(data, most, clock)
      else if (filter === '/ASCIIHexDecode' || filter === '/AHx') {
        // Two letters are one byte, so this can only grow smaller.
        const end = data.indexOf(0x3e)
        data = Buffer.from(data.latin1Slice(0, end < 0 ? data.length : end).replace(/[^0-9a-fA-F]+/g, ''), 'hex')
        if (data.length > most) stop('DOC_ZIP_BOMB')
      }
      else return null
      if (isDict(settings[index]) && settings[index].Predictor >= 10) data = undoPredictor(data, settings[index])
    }
    left -= data.length
    if (left < 0) stop('DOC_ZIP_BOMB')
    return data
  }
  const finder = /(?<!\d)(\d{1,10})[\0\t\n\f\r ]{1,16}\d{1,5}[\0\t\n\f\r ]{1,16}obj|trailer/g
  for (let match, seen = 0; (match = finder.exec(source)); seen += 1) {
    if ((seen & 255) === 0) clock.check()
    if (seen > 200_000) stop('DOC_TOO_COMPLEX')
    const lexer = new PdfLexer(source, finder.lastIndex)
    let value = lexer.value()
    if (match[1] === undefined) { if (isDict(value)) note(value); continue }
    if (value === END) continue
    if (isDict(value)) {
      lexer.space()
      if (source.startsWith('stream', lexer.at)) {
        let from = lexer.at + 6
        if (source[from] === '\r') from += 1
        if (source[from] === '\n') from += 1
        const length = resolve(value.Length)
        let to = Number.isSafeInteger(length) && length >= 0 ? from + length : -1
        if (to < 0 || !/^\s{0,4}endstream/.test(source.slice(to, to + 16))) { to = source.indexOf('endstream', from); if (to < 0) to = source.length }
        value = { stream: true, dict: value, from, to }
        lexer.at = to
      }
    }
    finder.lastIndex = Math.max(finder.lastIndex, lexer.at)
    objects.set(Number(match[1]), value)
    if (!value?.stream) continue
    if (value.dict.Type === '/XRef') note(value.dict)
    else if (value.dict.Type === '/ObjStm') {
      const inner = unpack(value)?.toString('latin1'), first = resolve(value.dict.First), heads = inner ? new PdfLexer(inner) : null
      for (let index = 0; inner && index < Math.min(100_000, resolve(value.dict.N) || 0); index += 1) {
        const number = heads.value(), offset = heads.value()
        if (!Number.isSafeInteger(number) || !Number.isSafeInteger(offset)) break
        const found = new PdfLexer(inner, first + offset).value()
        if (found !== END) objects.set(number, found)
      }
    }
  }
  if (encrypted) stop('DOC_ENCRYPTED')
  return { objects, resolve, dictOf, unpack, root: () => dictOf(root) ?? [...objects.values()].find(value => isDict(value) && value.Type === '/Catalog') ?? null }
}

function pdfPages(pdf, limits) {
  const pages = [], seen = new Set()
  let total = 0
  const walk = (value, resources, depth) => {
    if (depth > 64 || seen.has(value?.ref) || total > 100_000) return
    if (value?.ref !== undefined) seen.add(value.ref)
    const node = pdf.dictOf(value)
    if (!node) return
    const own = pdf.dictOf(node.Resources) ?? resources, kids = pdf.resolve(node.Kids)
    if (Array.isArray(kids)) for (const kid of kids) walk(kid, own, depth + 1)
    else { total += 1; if (pages.length < limits.maxPages) pages.push({ page: node, resources: own }) }
  }
  walk(pdf.root()?.Pages, null, 0)
  if (!total) for (const value of pdf.objects.values()) if (isDict(value) && value.Type === '/Page') { total += 1; if (pages.length < limits.maxPages) pages.push({ page: value, resources: pdf.dictOf(value.Resources) }) }
  return { pages, total }
}

const utf16 = text => { let out = ''; for (let at = 0; at + 1 < text.length; at += 2) out += String.fromCharCode(text.charCodeAt(at) * 256 + text.charCodeAt(at + 1)); return out }
const codeOf = text => [...text].reduce((sum, char) => sum * 256 + char.charCodeAt(0), 0)

/** code -> letters, from a ToUnicode table. */
function letterTable(source, clock) {
  const table = new Map(), lexer = new PdfLexer(source, 0, { references: false })
  const set = (code, letters) => { if (table.size < 70_000 && letters && !/^[\0\ufffd]+$/.test(letters)) table.set(code, letters) }
  let items = []
  for (let count = 0; ; count += 1) {
    if ((count & 1023) === 0) clock.check()
    const item = lexer.value()
    if (item === END) { if (lexer.at >= source.length) return table; continue }
    if (item?.op === undefined) { if (items.length < 100_000) items.push(item); continue }
    if (item.op === 'endbfchar') for (let at = 0; at + 1 < items.length; at += 2) set(codeOf(items[at].text ?? ''), utf16(items[at + 1].text ?? ''))
    else if (item.op === 'endbfrange') for (let at = 0; at + 2 < items.length; at += 3) {
      const from = codeOf(items[at].text ?? ''), to = Math.min(codeOf(items[at + 1].text ?? ''), from + 65_535), goal = items[at + 2]
      const base = Array.isArray(goal) ? null : utf16(goal.text ?? '')
      for (let code = from; code <= to && table.size < 70_000; code += 1) set(code, base === null ? utf16(goal[code - from]?.text ?? '') : base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + code - from))
    }
    items = []
  }
}

const koreanBytes = new TextDecoder('euc-kr'), westernBytes = new TextDecoder('windows-1252'), macBytes = new TextDecoder('macintosh')
/** -> decode(text) giving [{ letters | null, width, space }]: null is a letter the file does not name. */
function pdfFont(pdf, dict, clock) {
  const composite = dict.Subtype === '/Type0', encoding = pdf.resolve(dict.Encoding)
  const table = pdf.unpack(pdf.resolve(dict.ToUnicode)), letters = table ? letterTable(table.toString('latin1'), clock) : new Map()
  const widths = new Map()
  if (composite) {
    const child = pdf.dictOf(pdf.resolve(dict.DescendantFonts)?.[0]) ?? {}, usual = Number(pdf.resolve(child.DW) ?? 1000), list = pdf.resolve(child.W)
    for (let at = 0; Array.isArray(list) && at < list.length && widths.size < 70_000;) {
      const from = pdf.resolve(list[at]), next = pdf.resolve(list[at + 1])
      if (Array.isArray(next)) { next.forEach((width, index) => widths.set(from + index, width)); at += 2 }
      else { for (let cid = from; cid <= Math.min(next, from + 65_535); cid += 1) widths.set(cid, list[at + 2]); at += 3 }
    }
    const korean = /^\/KSC(?:ms-UHC|-EUC)/.test(String(encoding)), unicode = /^\/Uni[A-Za-z0-9]+-(?:UCS2|UTF16)-/.test(String(encoding))
    return text => {
      const out = []
      for (let at = 0; at < text.length;) {
        const size = korean && text.charCodeAt(at) < 0x81 ? 1 : 2, code = codeOf(text.slice(at, at + size))
        const shown = letters.get(code) ?? (korean ? koreanBytes.decode(Buffer.from(text.slice(at, at + size), 'latin1')) : unicode ? String.fromCharCode(code) : null)
        out.push({ letters: shown, width: Number(widths.get(code) ?? (size === 1 ? 500 : usual)) || 0, space: false })
        at += size
      }
      return out
    }
  }
  const first = Number(pdf.resolve(dict.FirstChar) ?? 0), list = pdf.resolve(dict.Widths), descriptor = pdf.dictOf(dict.FontDescriptor)
  // A symbol font with no table of its own has letters only its drawings show.
  const unnamed = !letters.size && !encoding && Boolean(descriptor) && (Number(descriptor.Flags) & 4) !== 0
  const plainBytes = (isDict(encoding) ? encoding.BaseEncoding : encoding) === '/MacRomanEncoding' ? macBytes : westernBytes
  const changes = isDict(encoding) ? pdf.resolve(encoding.Differences) : null
  for (let at = 0, code = 0; Array.isArray(changes) && at < changes.length; at += 1) {
    if (typeof changes[at] === 'number') { code = changes[at]; continue }
    const named = /^\/(?:uni([0-9A-Fa-f]{4})|u([0-9A-Fa-f]{4,6})|([A-Za-z]))$/.exec(String(changes[at]))
    if (named && !letters.has(code)) letters.set(code, named[3] ?? String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(named[1] ?? named[2], 16))))
    code += 1
  }
  return text => [...text].map(char => {
    const code = char.charCodeAt(0)
    return { letters: letters.get(code) ?? (unnamed ? null : plainBytes.decode(Buffer.from([code]))), width: Number(Array.isArray(list) ? pdf.resolve(list[code - first]) ?? 500 : 500) || 0, space: code === 32 }
  })
}

const times = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]]
const PLAIN = [1, 0, 0, 1, 0, 0]

/** The text of one page in the order it is drawn; a new line or a gap is seen by where the next letters stand. */
function pdfPageText(pdf, { page, resources }, state, clock) {
  const out = []
  let last = null
  const draw = (source, resources, matrix, depth) => {
    const lexer = new PdfLexer(source, 0, { references: false }), saved = []
    let view = matrix, text = PLAIN, line = PLAIN, operands = []
    let font = null, size = 1, stretch = 1, gap = 0, wordGap = 0, leading = 0
    const show = value => {
      if (!font || typeof value !== 'string') return
      const place = times(text, view), high = Math.hypot(place[2], place[3]) * Math.abs(size) || 1, wide = Math.hypot(place[0], place[1]) || 1
      const along = [place[0] / wide, place[1] / wide]
      if (last) {
        const x = place[4] - last.x, y = place[5] - last.y, ahead = x * along[0] + y * along[1], aside = Math.abs(x * along[1] - y * along[0])
        if (aside > 0.5 * Math.max(high, last.high)) out.push('\n')
        else if (ahead > 0.2 * high || ahead < -high) out.push(' ')
      }
      let moved = 0
      for (const glyph of font(value)) {
        state.shown += 1
        if (glyph.letters === null) state.unknown += 1
        else out.push(glyph.letters)
        moved += (glyph.width / 1000 * size + gap + (glyph.space ? wordGap : 0)) * stretch
      }
      text = times([1, 0, 0, 1, moved, 0], text)
      const after = times(text, view)
      last = { x: after[4], y: after[5], high }
    }
    const down = (x, y) => { line = times([1, 0, 0, 1, x, y], line); text = line }
    for (;;) {
      state.steps += 1
      if ((state.steps & 1023) === 0) clock.check()
      if (state.steps > 4_000_000) stop('DOC_TOO_COMPLEX')
      const item = lexer.value()
      if (item === END) { if (lexer.at >= source.length) return; continue }
      if (item?.op === undefined) { if (operands.length < 64) operands.push(item); continue }
      const numbers = operands.map(value => (typeof value === 'number' ? value : 0)), tail = operands[operands.length - 1]
      switch (item.op) {
        case 'q': if (saved.length < 256) saved.push([view, font, size, stretch, gap, wordGap, leading]); break
        case 'Q': if (saved.length) [view, font, size, stretch, gap, wordGap, leading] = saved.pop(); break
        case 'cm': if (numbers.length === 6) view = times(numbers, view); break
        case 'BT': text = line = PLAIN; break
        case 'Tf': {
          const entry = pdf.dictOf(resources?.Font)?.[String(operands[0]).slice(1)], dict = pdf.dictOf(entry)
          if (dict && !state.fonts.has(dict)) state.fonts.set(dict, pdfFont(pdf, dict, clock))
          font = dict ? state.fonts.get(dict) : null
          size = numbers[1] ?? 1
          break
        }
        case 'Tm': if (numbers.length === 6) text = line = numbers; break
        case 'Td': down(numbers[0] ?? 0, numbers[1] ?? 0); break
        case 'TD': leading = -(numbers[1] ?? 0); down(numbers[0] ?? 0, numbers[1] ?? 0); break
        case 'TL': leading = numbers[0] ?? 0; break
        case 'T*': down(0, -leading); break
        case 'Tc': gap = numbers[0] ?? 0; break
        case 'Tw': wordGap = numbers[0] ?? 0; break
        case 'Tz': stretch = (numbers[0] ?? 100) / 100; break
        case 'Tj': show(tail?.text); break
        case "'": down(0, -leading); show(tail?.text); break
        case '"': wordGap = numbers[0] ?? 0; gap = numbers[1] ?? 0; down(0, -leading); show(tail?.text); break
        case 'TJ': for (const part of Array.isArray(tail) ? tail : []) { if (typeof part === 'number') text = times([1, 0, 0, 1, -part / 1000 * size * stretch, 0], text); else show(part?.text) } break
        case 'ID': { const end = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g; end.lastIndex = lexer.at; lexer.at = end.test(source) ? end.lastIndex : source.length; break }
        case 'Do': {
          const form = pdf.resolve(pdf.dictOf(resources?.XObject)?.[String(tail).slice(1)])
          if (form?.stream && form.dict.Subtype === '/Form' && depth < 5) {
            const inner = pdf.unpack(form), own = pdf.resolve(form.dict.Matrix)
            if (inner) draw(inner.toString('latin1'), pdf.dictOf(form.dict.Resources) ?? resources, Array.isArray(own) && own.length === 6 ? times(own.map(Number), view) : view, depth + 1)
          }
          break
        }
        default:
      }
      operands = []
    }
  }
  const contents = pdf.resolve(page.Contents), parts = (Array.isArray(contents) ? contents : [contents]).map(part => pdf.unpack(pdf.resolve(part))).filter(Boolean)
  draw(parts.map(part => part.toString('latin1')).join('\n'), resources, PLAIN, 0)
  return out.join('').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n')
}

function readPdfPlain(bytes, limits, clock) {
  const pdf = openPdf(bytes, limits, clock), { pages, total } = pdfPages(pdf, limits)
  if (!total) stop('DOC_CORRUPT')
  const state = { shown: 0, unknown: 0, steps: 0, fonts: new Map() }, texts = pages.map(page => pdfPageText(pdf, page, state, clock))
  if (state.unknown > state.shown * 0.3) stop('DOC_PDF_UNREADABLE_FONT')
  return pdfResult({ pages: texts, pageCount: total, encrypted: false }, 'node-pdf', limits)
}

async function readPdf(bytes, { pdfBackend, pdfWorker, signal }, limits, clock) {
  if (pdfWorker || (pdfBackend !== 'node' && process.platform === 'darwin')) {
    const { answer, failure } = await runPdfWorker(bytes, pdfWorker ?? PDFKIT, limits, clock, signal)
    if (failure === 'timeout') stop('DOC_TIMEOUT')
    if (failure === 'overflow') stop('DOC_CORRUPT')
    if (answer?.ok === false) stop(Object.hasOwn(DOC_ERRORS, answer.code) ? answer.code : 'DOC_CORRUPT')
    if (answer?.ok === true && Array.isArray(answer.pages) && answer.pages.every(page => typeof page === 'string') && Number.isSafeInteger(answer.pageCount)) {
      return pdfResult({ pages: answer.pages, pageCount: answer.pageCount, encrypted: answer.encrypted === true }, 'pdfkit', limits)
    }
  }
  return readPdfPlain(bytes, limits, clock)
}

// ---- the way in -------------------------------------------------------------------------------------------------------------------------

/** Where the main part of an office file is: at its usual place, else where the file itself says. */
function mainPart(zip, usual, limits, clock) {
  if (zip.has(usual)) return usual
  const links = zip.read('_rels/.rels')
  let found = null
  if (links) scanXml(links, { open(name, raw) {
    if (name !== 'Relationship') return
    const { Type = '', Target = '' } = attributes(raw), part = path.posix.normalize(Target).replace(/^\//, '')
    if (Type.endsWith('/officeDocument') && part.startsWith(usual.slice(0, usual.indexOf('/') + 1)) && zip.has(part)) found = part
  } }, limits, clock)
  return found
}

async function readArchive(bytes, format, limits, clock) {
  const zip = readSafeZipEntries(bytes, limits, clock), office = zip.has('[Content_Types].xml')
  const parts = {
    docx: office ? mainPart(zip, 'word/document.xml', limits, clock) : null,
    xlsx: office ? mainPart(zip, 'xl/workbook.xml', limits, clock) : null,
    hwpx: zip.has('Contents/content.hpf') || (zip.has('mimetype') && zip.read('mimetype').toString('latin1').trim() === 'application/hwp+zip') ? 'Contents/content.hpf' : null,
  }
  if (!parts[format]) stop(office && format !== 'hwpx' && !parts.docx && !parts.xlsx && !parts.hwpx ? 'DOC_CORRUPT' : 'DOC_MAGIC_MISMATCH')
  if (format === 'xlsx') return readXlsx(zip, parts.xlsx, limits, clock)
  return flowResult(format, format === 'docx' ? readDocx(zip, parts.docx, limits, clock) : readHwpx(zip, limits, clock), limits)
}

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const item of Object.values(value)) freezeDeep(item) }
  return value
}

/**
 * The content of one document. bytes were read and checked by the caller; the name only says which format to expect.
 * options: { name, purpose: 'open' | 'search' | 'capture', limits?, pdfBackend?: 'node', cache?, identity?, sha256?, signal?, pdfWorker? (tests) }.
 * -> { ok: true, format, backend, truncated, warnings, meta, sections, text } | { ok: false, code, message, format }. A bad file is an answer, never a throw. The answer is shared: it is frozen.
 */
export async function extractDocument(bytes, { name = '', purpose = 'open', limits: own = null, pdfBackend = 'auto', pdfWorker = null, cache = null, identity = null, sha256 = null, signal = null } = {}) {
  const format = documentFormatOf(name), limits = { ...(DOC_LIMITS[purpose] ?? OPEN), ...own }
  const kept = cache && identity ? cache.get(identity, { format, purpose, sha256 }) : null
  if (kept) return kept
  let result
  try {
    if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes)
    if (isLegacyDocumentName(name)) stop('DOC_LEGACY_UNSUPPORTED')
    if (!format) stop('DOC_UNSUPPORTED')
    if (bytes.length > limits.maxBytes) stop('DOC_TOO_LARGE')
    if (!bytes.length) stop('DOC_CORRUPT')
    const clock = startClock(limits.timeoutMs, signal)
    if (format === 'pdf') {
      if (!bytes.subarray(0, 1024 + 5).includes('%PDF-')) stop('DOC_MAGIC_MISMATCH')
      result = await readPdf(bytes, { pdfBackend, pdfWorker, signal }, limits, clock)
    } else {
      if (isOle2(bytes)) stop('DOC_ENCRYPTED')
      if (!isZip(bytes)) stop('DOC_MAGIC_MISMATCH')
      result = await readArchive(bytes, format, limits, clock)
    }
  } catch (error) {
    const code = error instanceof DocumentError ? error.code : 'DOC_CORRUPT'
    result = { ok: false, code, message: DOC_ERRORS[code], format, ...(error instanceof DocumentError ? error.extra : {}) }
  }
  freezeDeep(result)
  if (cache && identity && result.code !== 'DOC_TIMEOUT') cache.set(identity, { format, purpose, sha256 }, result)
  return result
}

/**
 * Results kept in memory only, for the exact file they were read from: { dev, ino, mtimeNs, size }. A result that is whole serves every use; one that was cut, or a refusal, only the use it was made for.
 */
export function createDocumentCache({ maxEntries = 64, maxBytes = 16 * MIB } = {}) {
  const kept = new Map()
  let total = 0
  const keyOf = ({ dev, ino, mtimeNs, size }, format, purpose) => `${dev}:${ino}:${mtimeNs}:${size}:${format}:${purpose}`
  const drop = key => { const item = kept.get(key); if (item) { total -= item.size; kept.delete(key) } }
  return {
    get size() { return kept.size },
    get(identity, { format, purpose, sha256 = null }) {
      for (const use of [purpose, ...Object.keys(DOC_LIMITS).filter(name => name !== purpose)]) {
        const key = keyOf(identity, format, use), item = kept.get(key)
        if (!item || (sha256 && item.sha256 !== sha256) || (use !== purpose && !(item.result.ok && !item.result.truncated))) continue
        kept.delete(key)
        kept.set(key, item)
        return item.result
      }
      return null
    },
    set(identity, { format, purpose, sha256 = null }, result) {
      const key = keyOf(identity, format, purpose), size = 512 + (result.ok ? result.text.length * 4 : 0)
      drop(key)
      if (size > maxBytes) return
      kept.set(key, { result, sha256, size })
      total += size
      while (kept.size > maxEntries || total > maxBytes) drop(kept.keys().next().value)
    },
  }
}
