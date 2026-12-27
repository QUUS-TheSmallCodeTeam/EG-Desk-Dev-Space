// Memory upkeep (flag EGDESK_MEMORY_UPKEEP, default off): a file as the source of a memory. The saved file is what counts; the host opens it, compares the words and
// counts the hash and the time itself. Nothing a model says about a path, a hash or a line is believed. Reasons are closed codes, never file content.
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { literalSpan } from './egdesk-membrain-dream-evidence.mjs'
import { relativeRootPath } from './egdesk-event-bus.mjs'
import { secretsIn } from './egdesk-secret-mask.mjs'

export const FILE_EVIDENCE_MAX_BYTES = 1_048_576
export const FILE_EVIDENCE_MAX_LINES = 200
export const FILE_EVIDENCE_MAX_QUOTE = 2000
const no = (reason, extra = {}) => ({ ok: false, reason, ...extra })
// Held by another program or being saved this very moment: it says nothing about the file, and a little later it can be read.
const HELD = new Set(['EBUSY', 'EAGAIN', 'EWOULDBLOCK', 'EINTR', 'EMFILE', 'ENFILE', 'ETXTBSY'])

function aclAllows(checkAcl, relativePath) {
  if (checkAcl == null) return true
  try { const verdict = checkAcl({ relativePath }); return verdict === true || verdict?.allowed === true } catch { return false }
}

/** Where the file is, without opening it -> { ok: true, full, seen } | { ok: false, reason, missing? } */
export function findEvidenceFile({ rootPath, relativePath, checkAcl = null } = {}) {
  const relative = relativeRootPath(relativePath)
  if (!relative || typeof rootPath !== 'string' || rootPath.includes('\0') || !path.isAbsolute(rootPath)) return no('invalid_file_path')
  if (!aclAllows(checkAcl, relative)) return no('file_acl_denied')
  let root
  try { root = realpathSync(rootPath); if (!statSync(root).isDirectory()) return no('root_unreachable') } catch { return no('root_unreachable') }
  let full = root, seen = null
  try {
    for (const part of relative.split('/')) {
      full = path.join(full, part)
      seen = lstatSync(full)
      if (seen.isSymbolicLink()) return no('invalid_file_path')
    }
  } catch (error) { return no('file_unreadable', error?.code === 'ENOENT' ? { missing: true } : HELD.has(error?.code) ? { held: true } : {}) }
  return { ok: true, full, seen }
}

/**
 * readEvidenceFile({ rootPath, relativePath, checkAcl?, maxBytes? }) -> { ok: true, text, fileSha256, mtimeMs } | { ok: false, reason, missing?, held? }
 * Inside the folder only: no way out, no link on the way. missing: the folder is there and the file is not; a folder that cannot be reached says nothing about its files.
 * held: it could not be read just now.
 */
export function readEvidenceFile({ rootPath, relativePath, checkAcl = null, maxBytes = FILE_EVIDENCE_MAX_BYTES } = {}) {
  const place = findEvidenceFile({ rootPath, relativePath, checkAcl })
  if (!place.ok) return place
  const { full, seen } = place
  if (!seen.isFile() || seen.size > maxBytes) return no('file_unreadable')
  let fd = null
  try {
    fd = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const info = fstatSync(fd)
    if (info.ino !== seen.ino || info.dev !== seen.dev) return no('file_unreadable', { held: true }) // saved anew between the look and the opening
    if (!info.isFile() || info.size > maxBytes) return no('file_unreadable')
    const bytes = readFileSync(fd)
    if (bytes.length > maxBytes || bytes.includes(0)) return no('file_unreadable')
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), fileSha256: createHash('sha256').update(bytes).digest('hex'), mtimeMs: info.mtimeMs }
  } catch (error) { return no('file_unreadable', HELD.has(error?.code) || (fd === null && error?.code === 'ENOENT') ? { held: true } : {}) } finally { if (fd !== null) try { closeSync(fd) } catch { /* read already */ } }
}

export const evidenceLines = text => text.split(/\r?\n/)

/** verifyFileEvidence({ rootPath, relativePath, startLine, endLine, quote, checkAcl?, maxBytes? }) -> { ok: true, relativePath, startLine, endLine, quote, fileSha256, mtimeMs } | { ok: false, reason } */
export function verifyFileEvidence({ rootPath, relativePath, startLine, endLine, quote, checkAcl = null, maxBytes = FILE_EVIDENCE_MAX_BYTES } = {}) {
  const file = readEvidenceFile({ rootPath, relativePath, checkAcl, maxBytes })
  if (!file.ok) return file
  const lines = evidenceLines(file.text)
  if (!Number.isInteger(startLine) || !Number.isInteger(endLine) || startLine < 1 || endLine < startLine || endLine > lines.length || endLine - startLine >= FILE_EVIDENCE_MAX_LINES) return no('bad_line_range')
  const found = typeof quote === 'string' && quote.length <= FILE_EVIDENCE_MAX_QUOTE ? literalSpan(lines.slice(startLine - 1, endLine).join('\n'), quote) : null
  if (!found) return no('unquoted_file_evidence')
  if (secretsIn(found.quote).length) return no('secret_in_evidence')
  return { ok: true, relativePath, startLine, endLine, quote: found.quote, fileSha256: file.fileSha256, mtimeMs: file.mtimeMs }
}
