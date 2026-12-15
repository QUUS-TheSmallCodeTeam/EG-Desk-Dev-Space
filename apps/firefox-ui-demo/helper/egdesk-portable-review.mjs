import { createHash, randomBytes, randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { REVIEW_BUNDLE_FORMAT as FORMAT, loadEGDeskPortableDependencies } from './egdesk-portable-bundle.mjs'
import { secretReason } from './egdesk-portable-extras.mjs'
import {
  MAX_PASSPHRASE_CHARS, REVIEW_FILE_PREFIX, classifyingEnvelope, createExportSink, ensureExportDirectory,
  homeRelativePath, mapExportError, mapReadError, portableExportLocation,
  portableExportPassphrase, portableSourceBytes,
} from './egdesk-portable-service.mjs'

// Uses the existing .egdesk ZIP and encrypted envelope, but not the Desk/Board
// graph format. Only requests carrying a bearer code require encryption.
const VERSION = 2
const NAMES = ['manifest.json', 'events.jsonl', 'transcript.md']
export const REVIEW_MAX_BUNDLE_BYTES = 256 * 1024
export const REVIEW_TEXT_BYTES = Object.freeze({ recipient: 256, question: 2048, excerpt: 8192, expectedReply: 2048, answer: 8192 })
const UUID_V4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const SHA256 = /^[a-f0-9]{64}$/
const ASK_CODE = /^egask1-[a-f0-9]{32}$/
const ASK_CODE_ANY = /egask1-[a-f0-9]{32}/i
const requestKeys = ['recipient', 'question', 'excerpt', 'expectedReply']
const correlationKeys = ['requestId', 'requestDigest']
const fail = (code, message, httpStatus = 400) => { throw Object.assign(new Error(message), { code, httpStatus }) }
const invalid = () => fail('PORTABLE_REVIEW_INPUT', 'Invalid review fields, text, or correlation values')
const invalidFile = () => fail('PORTABLE_REVIEW_FILE_INVALID', 'The file is damaged or is not an EG-Desk review handoff')
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const cancelled = signal => { if (signal?.aborted) fail('PORTABLE_REVIEW_CANCELLED', 'The review operation was cancelled', 409) }

function text(value, key) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > REVIEW_TEXT_BYTES[key]) invalid()
  value = value.replace(/\r\n?/g, '\n').normalize('NFC')
  if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value.replace(/[\t\n]/g, ''))) invalid()
  value = value.trim()
  if ((!value && key !== 'excerpt') || Buffer.byteLength(value) > REVIEW_TEXT_BYTES[key] || (key === 'recipient' && /[\t\n\u2028\u2029]/u.test(value))) invalid()
  if (ASK_CODE_ANY.test(value) || secretReason('review.txt', value)) fail('PORTABLE_REVIEW_SECRET_LIKE', `Remove apparent credentials from the review ${key}`)
  return value
}

function reviewValue(source, onDisk, requestNonce) {
  if (source?.kind === 'request') {
    const hasAskCode = Object.hasOwn(source, 'askCode')
    if (!exact(source, ['kind', ...requestKeys, ...(onDisk ? correlationKeys : []), ...(hasAskCode ? ['askCode'] : [])])) invalid()
    const disclosed = Object.fromEntries(requestKeys.map(key => [key, text(source[key], key)]))
    if (hasAskCode) {
      const { askCode } = source
      if (typeof askCode !== 'string' || !ASK_CODE.test(askCode)) invalid()
      disclosed.askCode = askCode
    }
    const requestId = onDisk ? source.requestId : randomUUID()
    if (typeof requestId !== 'string' || !UUID_V4.test(requestId) || typeof requestNonce !== 'string' || !SHA256.test(requestNonce)) invalid()
    // The per-issue nonce stays in the request archive. A reply still carries a
    // binding to these exact fields, but not a content fingerprint someone can
    // recompute from a text guess. Neither the ID nor digest authenticates anyone.
    const requestDigest = createHash('sha256').update(JSON.stringify({ format: FORMAT, version: VERSION, kind: 'request', requestId, requestNonce, ...disclosed })).digest('hex')
    if (onDisk && source.requestDigest !== requestDigest) invalid()
    return { kind: 'request', requestId, requestDigest, ...disclosed }
  }
  if (source?.kind !== 'reply' || !exact(source, ['kind', ...correlationKeys, 'answer'])) invalid()
  const { requestId, requestDigest } = source
  if (typeof requestId !== 'string' || !UUID_V4.test(requestId) || typeof requestDigest !== 'string' || !SHA256.test(requestDigest)) invalid()
  return { kind: 'reply', requestId, requestDigest, answer: text(source.answer, 'answer') }
}
const archiveManifest = (review, requestNonce) => ({ format: FORMAT, version: VERSION, review, ...(review.kind === 'request' ? { requestNonce } : {}) })
const manifestBytes = archive => Buffer.from(JSON.stringify(archive))
function zip(codec, archive, signal) {
  return codec.encode(NAMES.map((name, index) => {
    const bytes = index === 0 ? manifestBytes(archive) : Buffer.alloc(0)
    return { name, size: bytes.length, open: () => Readable.from([bytes]) }
  }), { signal, canonical: true })
}
async function collect(stream, signal) {
  let size = 0
  const parts = []
  for await (const chunk of stream) {
    cancelled(signal)
    size += chunk.length
    if (size > REVIEW_MAX_BUNDLE_BYTES) fail('PORTABLE_FILE_TOO_LARGE', 'The review file exceeds the size limit', 413)
    parts.push(chunk)
  }
  return Buffer.concat(parts, size)
}
async function readReview(codec, bytes, encrypted, signal) {
  let index = 0
  let archive
  await codec.read(bytes, async entry => {
    if (entry.name !== NAMES[index++] || (entry.name !== NAMES[0] && entry.size !== 0)) invalidFile()
    const content = await collect(entry.bytes(), signal)
    if (entry.name !== NAMES[0]) return
    const decoded = JSON.parse(content.toString('utf8'))
    const request = decoded?.review?.kind === 'request'
    if (!exact(decoded, ['format', 'version', 'review', ...(request ? ['requestNonce'] : [])]) || decoded.format !== FORMAT || decoded.version !== VERSION) invalidFile()
    if (request && Object.hasOwn(decoded.review, 'askCode') && !encrypted) invalidFile()
    archive = archiveManifest(reviewValue(decoded.review, true, decoded.requestNonce), decoded.requestNonce)
    // Equality also rejects noncanonical text, duplicate JSON keys and non-UTF-8.
    if (!manifestBytes(archive).equals(content)) invalidFile()
  }, { signal, budget: { maxEntries: 3, maxUncompressedBytes: REVIEW_MAX_BUNDLE_BYTES, maxRatio: 100 } })
  // Decline hidden archive data too: no extra entries, ZIP comments, local
  // records, padding or incidental metadata beyond the fixed encoder profile.
  if (!archive || !(await collect(zip(codec, archive, signal), signal)).equals(bytes)) invalidFile()
  return archive.review
}

export function createPortableReviewService(options = {}) {
  const { location = () => portableExportLocation(), home = os.homedir(), dependencies } =
    options && typeof options === 'object' && !Array.isArray(options) ? options : {}
  let loading
  let active = false
  const load = () => {
    loading ??= (dependencies ? Promise.resolve(dependencies) : loadEGDeskPortableDependencies()).catch(() => {
      loading = null
      fail('PORTABLE_UNAVAILABLE', 'Portable review handoff is unavailable', 503)
    })
    return loading
  }
  async function exclusive(action, signal) {
    cancelled(signal)
    if (active) fail('PORTABLE_BUSY', 'Another review operation is running', 409)
    active = true
    try { return await action() } finally { active = false }
  }
  function checkedPassphrase(passphrase) {
    if (passphrase == null || passphrase === '') return null
    if (typeof passphrase !== 'string') invalid()
    return passphrase
  }
  return {
    async supported() {
      try {
        const { codec, envelope } = await load()
        return Boolean(location().directory && codec?.encode && codec?.read && envelope?.encrypt && envelope?.decrypt && envelope?.isEncryptedPrefix)
      } catch { return false }
    },
    exportReview(input = {}, options = {}) {
      const signal = options && typeof options === 'object' ? options.signal : undefined
      return exclusive(async () => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) invalid()
        const rawReview = Object.hasOwn(input, 'review') ? input.review : undefined
        const requestNonce = rawReview?.kind === 'request' ? randomBytes(32).toString('hex') : undefined
        const review = reviewValue(rawReview, false, requestNonce)
        let secret = null
        if (Object.hasOwn(input, 'passphrase')) {
          const passphrase = input.passphrase
          if (typeof passphrase !== 'string' || passphrase.length === 0) {
            fail('PORTABLE_HTTP_INPUT', 'passphrase must be non-empty text, or omitted for an unencrypted review')
          }
          secret = passphrase
        }
        if (Object.hasOwn(review, 'askCode') && !secret?.trim()) {
          fail('PORTABLE_REVIEW_ENCRYPTION_REQUIRED', 'A review request with a question code needs a passphrase')
        }
        secret = portableExportPassphrase(secret)
        const { codec, envelope } = await load()
        let sink
        try {
          const archive = zip(codec, archiveManifest(review, requestNonce), signal)
          const output = secret ? envelope.encrypt(archive, secret, { signal }) : archive
          // Prepare only bounded bytes in memory before touching the file system.
          const bytes = await collect(output, signal)
          cancelled(signal)
          const where = location()
          await ensureExportDirectory(where.directory)
          cancelled(signal)
          sink = await createExportSink(where.directory, `${REVIEW_FILE_PREFIX}${randomUUID()}.egdesk`)
          await pipeline(Readable.from([bytes]), sink.writable, { signal })
          cancelled(signal)
          const { fileName } = await sink.publish()
          return { review, fileName, displayPath: homeRelativePath(path.join(where.directory, fileName), home), fileRef: { exportFile: fileName }, encrypted: secret !== null }
        } catch (error) {
          await sink?.abort().catch(() => {})
          cancelled(signal)
          throw mapExportError(error)
        }
      }, signal)
    },
    inspectReview(input = {}, options = {}) {
      const signal = options && typeof options === 'object' ? options.signal : undefined
      return exclusive(async () => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) invalid()
        const fileRef = Object.hasOwn(input, 'fileRef') ? input.fileRef : undefined
        const bundle = Object.hasOwn(input, 'bundle') ? input.bundle : undefined
        const passphrase = Object.hasOwn(input, 'passphrase') ? input.passphrase : undefined
        const secret = checkedPassphrase(passphrase)
        if (secret !== null && secret.length > MAX_PASSPHRASE_CHARS) invalid()
        if ((fileRef === undefined) === (bundle === undefined) || (fileRef !== undefined && !exact(fileRef, ['exportFile']))) invalid()
        const source = await portableSourceBytes({ fileRef, bundle }, location, REVIEW_MAX_BUNDLE_BYTES)
        const { codec, envelope } = await load()
        cancelled(signal)
        const encrypted = envelope.isEncryptedPrefix(source)
        // Shared envelope does not expose an inner format or anything about the
        // sender. The file kind cannot be known until the passphrase is supplied.
        if (encrypted && !secret) return { encrypted: true, locked: true }
        let bytes = source
        if (encrypted) {
          try { bytes = await collect(classifyingEnvelope(envelope).decrypt(Readable.from([source]), secret, { signal }), signal) }
          catch (error) { cancelled(signal); throw mapReadError(error) }
        }
        try { return { review: await readReview(codec, bytes, encrypted, signal), encrypted, locked: false } }
        catch (error) {
          cancelled(signal)
          if (error?.code === 'PORTABLE_FILE_TOO_LARGE') fail('PORTABLE_FILE_TOO_LARGE', 'The review file exceeds the size limit', 413)
          invalidFile()
        }
      }, signal)
    },
  }
}
