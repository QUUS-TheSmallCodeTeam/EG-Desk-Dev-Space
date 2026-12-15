// Owner exclusion for the simulation scenarios (cycle 43). The owner: conversations of projects under a private folder, and examples that mention them, are never used in simulation scenarios.
// What is excluded lives in a LOCAL file OUTSIDE the repository (default: <loop dir>/evidence/conversation-examples/local/exclude.json under the home folder; EGDESK_SCENARIO_EXCLUDE or an
// explicit file names another):
//   { "excludeCwdPrefixes": ["/absolute/or/~/folder", ...], "excludeTerms": ["a name or phrase", ...] }
// A session whose working folder is at or under a prefix is dropped whole; a Claude project folder whose encoded name is that prefix (or under it) is not read at all; an example whose text, project or
// file contains a term (NFKC, case-insensitive) is dropped. Nothing about the excluded material is written anywhere: the extractor counts (manifest.excludedByOwner), the seed guard refuses
// with a text that does not repeat the term. NO name from that file belongs in a tracked file, a test or a report (tests use synthetic names). A missing file means nothing is excluded; a file that is
// there but cannot be read or has the wrong shape is an error (fail closed, the content is never printed).
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const EXCLUDE_ENV = 'EGDESK_SCENARIO_EXCLUDE'
export const defaultExcludeFile = (home = os.homedir()) => path.join(home, '.aside', 'u', '0', 'sessions', '2026-11-15_5yGDgeI9gUvBBXY9', 'tmp', 'decision-loop', 'evidence', 'conversation-examples', 'local', 'exclude.json')
const MAX_EXCLUDE_BYTES = 256 * 1024
const fold = text => String(text ?? '').normalize('NFKC').toLowerCase()
const expand = (p, home) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : p)
// Claude Code names a project folder for its path with every character that is not a letter or digit turned into "-"
const encode = text => fold(text).replace(/[^a-z0-9]/g, '-')

function readExcludeFile(target) {
  if (typeof target !== 'string' || !target || target.includes('\0') || /[\\/]$/.test(target)) throw new Error('the owner exclusion file is unreadable')
  const cleanTarget = path.resolve(target)
  const parentDir = path.dirname(cleanTarget)
  let parentStat
  try { parentStat = lstatSync(parentDir) } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error('the owner exclusion file is unreadable')
  }
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('the owner exclusion file is unreadable')
  let listed
  try { listed = lstatSync(cleanTarget) } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw new Error('the owner exclusion file is unreadable')
  }
  if (!listed.isFile() || listed.isSymbolicLink()) throw new Error('the owner exclusion file is unreadable')
  let fd
  try { fd = openSync(cleanTarget, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)) }
  catch { throw new Error('the owner exclusion file is unreadable') }
  try {
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.dev !== listed.dev || opened.ino !== listed.ino || opened.size > MAX_EXCLUDE_BYTES) throw new Error('the owner exclusion file is unreadable')
    const chunks = []
    const buf = Buffer.alloc(16384)
    let total = 0
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null)
      if (n === 0) break
      total += n
      if (total > MAX_EXCLUDE_BYTES) throw new Error('the owner exclusion file is unreadable')
      chunks.push(Buffer.from(buf.subarray(0, n)))
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, total))
  } catch { throw new Error('the owner exclusion file is unreadable') }
  finally { closeSync(fd) }
}

/** createOwnerExclusions({ excludeCwdPrefixes, excludeTerms }, home) -> { active, counts, cwdExcluded(cwd), projectDirExcluded(name), textExcluded(text) } */
export function createOwnerExclusions({ excludeCwdPrefixes = [], excludeTerms = [] } = {}, home = os.homedir()) {
  const prefixes = (Array.isArray(excludeCwdPrefixes) ? excludeCwdPrefixes : [])
    .filter(p => typeof p === 'string' && p.trim().length > 0)
    .map(p => fold(path.resolve(expand(p.trim(), home))))
  const terms = (Array.isArray(excludeTerms) ? excludeTerms : [])
    .filter(t => typeof t === 'string' && t.trim().length > 0)
    .map(t => fold(t.trim()))
  const dirs = prefixes.map(encode), termDirs = terms.map(encode).filter(t => t.replace(/-/g, '').length >= 2)
  return Object.freeze({
    active: prefixes.length + terms.length > 0, counts: { cwdPrefixes: prefixes.length, terms: terms.length },
    cwdExcluded: cwd => typeof cwd === 'string' && cwd.trim() !== '' && (c => prefixes.some(p => c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep)))(fold(path.resolve(expand(cwd.trim(), home)))),
    projectDirExcluded: name => typeof name === 'string' && name.length > 0 && (n => dirs.some(d => n === d || n.startsWith(d + '-')) || termDirs.some(t => n.includes(t)))(encode(name)),
    textExcluded: text => typeof text === 'string' && text.length > 0 && (t => terms.some(x => t.includes(x)))(fold(text)),
  })
}
export const noExclusions = createOwnerExclusions()

/** loadOwnerExclusions({ env, file, home }) -> the exclusions of the local file (none when it does not exist). Throws a message without content when it is unreadable or malformed. */
export function loadOwnerExclusions({ env = process.env, file = null, home = os.homedir() } = {}) {
  const target = file !== null && file !== undefined ? file : (env?.[EXCLUDE_ENV] ? env[EXCLUDE_ENV] : defaultExcludeFile(home))
  const text = readExcludeFile(target)
  if (text === null) return noExclusions
  let raw
  try { raw = JSON.parse(text) } catch { throw new Error('the owner exclusion file is unreadable') }
  const strings = (v, min) => v === undefined || (Array.isArray(v) && v.length <= 200 && v.every(x => typeof x === 'string' && x.trim().length >= min))
  const cwdList = raw && typeof raw === 'object' && Object.hasOwn(raw, 'excludeCwdPrefixes') ? raw.excludeCwdPrefixes : undefined
  const termList = raw && typeof raw === 'object' && Object.hasOwn(raw, 'excludeTerms') ? raw.excludeTerms : undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(k => !['excludeCwdPrefixes', 'excludeTerms'].includes(k)) || !strings(cwdList, 1) || !strings(termList, 2))
    throw new Error('the owner exclusion file has the wrong shape (excludeCwdPrefixes, excludeTerms: lists of strings; a term has at least 2 characters)')
  return createOwnerExclusions({ excludeCwdPrefixes: cwdList ?? [], excludeTerms: termList ?? [] }, home)
}
