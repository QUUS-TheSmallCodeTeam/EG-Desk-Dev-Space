import { createHash, randomBytes } from 'node:crypto'
import { execFile, spawn as spawnProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import fsSync from 'node:fs' // 임시 이름 (H0CWIN F4): sync reads/writes for the one-time leftover sweep below
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { publicText } from './codex-chat-values.mjs'
import { extractErrorText } from './egdesk-error-text.mjs'

// Screen recording v1, bridge side (round d, lane L37; flag EGDESK_SCREEN_RECORDING and all names here are temporary names).
// The window records (overlay/resources/EGDeskScreenRecorder.sys.mjs); this module is the control line and the independent check:
//   POST /v1/recording/start {label?, fps?, scale?, timesliceMs?, maxMs?}  -> waits for the window's "started" report
//   POST /v1/recording/stop                                                -> waits for "stopped", then re-reads the file
//   GET  /v1/recording                                                     -> state + last finished recording
//   POST /v1/recording/report                                              -> the window's own reports (loopback only)
// Two capture sources (body.source):
//   'egdesk-windows' (default; temporary name, round d lane L44): what a person sees of EG-Desk, and nothing else. The bridge starts the Swift tool
//     egdesk-screen-recorder (apps/firefox-ui-demo/helper-native/screen-recorder, ScreenCaptureKit) with the EG-Desk Firefox process id that the window
//     reports. The tool's filter is SCContentFilter(display:including: windows owned by that pid): the Desk window AND that process's own other windows
//     and dialogs (e.g. the software-update window) are in the video, every other app's window is not, even when it is in front of the Desk.
//     The tool follows new/closed windows of that pid (filter refresh every second). The old fixed screen rectangle ('os', ffmpeg avfoundation) is REMOVED:
//     it recorded whatever app was on top of that rectangle (a real incident). Mask: the tool masks boxes it receives on stdin before encoding;
//     the sidecar says mask 'none' unless a window report 'mask' arrives.
//     Stopped by 'q' on the tool's stdin (SIGINT, then SIGKILL as fallbacks); the recording is a list of MP4 parts (<id>.mp4, <id>.s2.mp4, ...; a part closes on roll every 60 s or after a writer failure, and the next frame opens a new one; sidecar 'segments' has per-part hash, bytes, time range, real error). No Screen Recording permission -> a clear refusal.
//   'window': the Desk window's own drawSnapshot + MediaRecorder (masked, but only the main window; separate windows are not seen).
// Flag off (default): every route answers 404 {status:'off'}. A recording existing is a record, not proof that any work succeeded.
// After a stop the bridge re-reads the .webm itself: every segment's sha256 against the sidecar, the total size, and, when ffprobe is
// installed, the decoded frame count and size (a file that decodes is the "real playback" check). Result goes to status and the sidecar.
export const SCREEN_RECORDING_HTTP = Object.freeze({
  base: '/v1/recording', startAckMs: 10_000, stopAckMs: 20_000, bodyBytes: 16_384, graceMs: 30_000,
  ffprobe: '/opt/homebrew/bin/ffprobe', ffprobeTimeoutMs: 60_000,
})
// Round 20261215 P6S-a / R2-H3 (임시 이름: initiator, nonce): the record button sends initiator 'user' with a one-time value made in the
// Firefox chrome. The bridge never trusts the claim alone: the Desk window reports the value of its own pending button press in its
// 'located' (or 'started') report, and only a match makes the recording user-started. Anything else still records, without camera/mic.
const START_KEYS = new Set(['label', 'fps', 'scale', 'timesliceMs', 'maxMs', 'source', 'initiator', 'nonce'])
const INITIATORS = new Set(['user', 'agent', 'http'])
const NONCE = /^[A-Za-z0-9_-]{16,128}$/
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const WINDOW_CAPTURE = Object.freeze({ recorder: process.env.EGDESK_SCREEN_RECORDER_BIN || path.join(HERE, '..', '.tmp', 'bin', 'egdesk-screen-recorder'), defaultFps: 5, maxFps: 30, minScale: 0.1, maxScale: 2, startupMs: 12000, quitMs: 10000, intMs: 4000 })
export const DEFAULT_SOURCE = 'egdesk-windows'
const LABEL = /^[\p{L}\p{N} ._:/#()+-]{0,120}$/u
const FALLBACK_COVER_PT = 32768 // 임시 이름 (Lane P6a)

// 임시 이름 (R2-L3): buildRecordingSessionEvent, the emitSessionEvent option and the 'recording' session event shape are temporary names.
/** Shared recording session broadcast payload (Lane P6a; P6b camera & P6c step log attach to this).
 *  Round 20261215 P6S-a (temporary contract shared with P6S-b): state is only 'started' or 'stopped'; a 'started' event carries
 *  userInitiated: true only for a recording a person started with the record button (initiator 'user' with a one-time value that the
 *  Desk window's own report of its pending press matches); a 'stopped' event of a failed recording adds saved: false and a reason. */
export function buildRecordingSessionEvent(state, rec, dir) {
  return {
    type: 'recording',
    state,
    id: rec.id,
    startedAtMs: Math.trunc(rec.startedMs),
    dir,
    ...(state === 'started' ? { userInitiated: rec.userInitiated === true } : {}),
    // Round 20261215 P6S-a (임시 이름: saved / reason): a stop of a recording that failed (recorder exited, killed, file check failed)
    // says so, so the window never announces a saved file that does not exist. A saved stop keeps the old shape.
    ...(state === 'stopped' && rec.state === 'failed' ? { saved: false, reason: (extractErrorText(rec.error) || 'failed').split(':')[0].slice(0, 60) } : {}),
  }
}

/** Recorder tool arguments. The microphone is passed explicitly: '--mic on' only for a user-started recording, otherwise '--mic off'
 *  (so an EGDESK_RECORDING_MIC environment value can never turn it on for an agent- or HTTP-started recording). Temporary name. */
export function recorderArgs({ pid, file, fps, maxMs, scale, userInitiated, holdUntilMaskMs = 0, holdUntilFirstMask = isMaskHoldUntilFirstEnabled() /* 임시 이름 (round 20261215 FIRSTMASK) */ }) {
  // Round 20261215 FIRSTMASK (임시 이름): when opt-in EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST=on (default off),
  // hold whole-frame masking for min(ceil(maxMs), MASK_HOLD_MAX_MS) instead of MASK_HOLD_MS so it fits main.swift's CLI cap.
  const effectiveHoldMs = holdUntilMaskMs > 0
    ? (holdUntilFirstMask === true && Number.isFinite(maxMs) && maxMs > 0 ? Math.min(Math.ceil(maxMs), MASK_HOLD_MAX_MS) : holdUntilMaskMs)
    : 0
  return ['--pid', String(pid), '--out', file, '--fps', String(fps), '--max-sec', String(Math.ceil(maxMs / 1000)), '--scale', String(scale), '--mic', userInitiated === true ? 'on' : 'off',
    // Round 20261215 P6S-a / R2-M1 (임시 이름: --hold-until-mask): with an initial mask to send, the tool covers whole frames until the first mask line (or this many ms)
    ...(Number.isInteger(effectiveHoldMs) && effectiveHoldMs > 0 ? ['--hold-until-mask', String(effectiveHoldMs)] : [])]
}
/** 임시 이름 (round 20261215 P6S-a / R2-M1): longest time the tool covers whole frames while it waits for the first mask line. */
export const MASK_HOLD_MS = 3000
/** 임시 이름 (round 20261215 FIRSTMASK): upper bound matching helper-native/screen-recorder/main.swift:60 (holdUntilMaskMs > 60000 exits 2 usage). */
export const MASK_HOLD_MAX_MS = 60000
/** 임시 이름 (round 20261215 FIRSTMASK): opt-in env flag (default off, exact 'on' enables) to hold the initial full-frame mask up to min(maxMs, MASK_HOLD_MAX_MS) instead of MASK_HOLD_MS. */
export const MASK_HOLD_UNTIL_FIRST_FLAG = 'EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST'
/** 임시 이름 (round 20261215 FIRSTMASK): true only when EGDESK_RECORDING_MASK_HOLD_UNTIL_FIRST === 'on' (default off). */
export const isMaskHoldUntilFirstEnabled = (env = process.env) => env?.[MASK_HOLD_UNTIL_FIRST_FLAG] === 'on'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')

// H0CWIN F4 (임시 이름: RECORDING_ID, OPEN_SIDECAR_STATES, NO_FOLLOW_WRITE, isPidAlive, readLeftoverSidecar, failLeftoverSidecars and the service
// option isPidAlive): a bridge killed
// with SIGKILL runs no shutdown(), so its sidecar can stay 'starting'/'recording' and its step log has no stop line. The next bridge closes
// such leftovers once, when its recording service is made (before it records anything): only files named after an id start() makes, only
// regular files directly in <dataDir>/recordings (no symlink, no hard link), only when the bridge that recorded it (sidecar runtime.bridgePid)
// is gone. Media files (.mp4/.webm) are never opened.
export const RECORDING_ID = /^rec-\d{14}-[0-9a-f]{6}$/
const OPEN_SIDECAR_STATES = new Set(['starting', 'recording'])
const NO_FOLLOW_WRITE = fsSync.constants.O_WRONLY | fsSync.constants.O_TRUNC | (fsSync.constants.O_NOFOLLOW ?? 0)
/** 임시 이름 (H0CWIN F4): a process with this id exists (EPERM: it exists but belongs to someone else). Signal 0 only checks; it sends nothing. */
export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}
/** 임시 이름 (H0CWIN F4): the sidecar of recording `id` when the bridge that recorded it is gone; null when it is not a sidecar of this format,
 *  that bridge may still be recording (another live process), or no bridge is named. ownPid: this bridge, which has recorded nothing yet
 *  when the sweep runs, so its own id in a sidecar is a reused id of a killed bridge. */
const DARWIN_SYSTEM_SYMLINKS = new Set(['/tmp', '/var', '/etc'])
const MAX_STDOUT_BUF_CHARS = 256 * 1024

function hasSymlinkAncestorSync(cleanDir) {
  const pathImpl = /^[A-Za-z]:[\\/]/.test(cleanDir) ? path.win32 : path.posix
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = pathImpl.join(cur, part)
    let st
    try { st = fsSync.lstatSync(cur) } catch (err) {
      if (err?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(cur) && st.uid === 0) {
        try { if (fsSync.realpathSync.native(cur) === `/private${cur}`) continue } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

async function hasSymlinkAncestorAsync(cleanDir) {
  const pathImpl = /^[A-Za-z]:[\\/]/.test(cleanDir) ? path.win32 : path.posix
  const root = pathImpl.parse(cleanDir).root
  const rel = cleanDir.slice(root.length)
  if (!rel) return false
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  let cur = root
  for (const part of parts) {
    cur = pathImpl.join(cur, part)
    let st
    try { st = await fs.lstat(cur) } catch (err) {
      if (err?.code === 'ENOENT') break
      return true
    }
    if (st.isSymbolicLink()) {
      if (process.platform === 'darwin' && DARWIN_SYSTEM_SYMLINKS.has(cur) && st.uid === 0) {
        try { if (await fs.realpath(cur) === `/private${cur}`) continue } catch {}
      }
      return true
    }
    if (!st.isDirectory()) return true
  }
  return false
}

function safeRecordingDir(dir) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0') || !path.isAbsolute(dir)) return null
  const cleanDir = path.resolve(dir)
  if (hasSymlinkAncestorSync(cleanDir)) return null
  try {
    const st = fsSync.lstatSync(cleanDir)
    if (st.isSymbolicLink() || !st.isDirectory()) return null
    return fsSync.realpathSync.native(cleanDir)
  } catch { return null }
}
export function readLeftoverSidecar(dir, id, { ownPid = process.pid, isAlive = isPidAlive } = {}) {
  const safeDir = safeRecordingDir(dir)
  if (!safeDir || typeof id !== 'string' || !RECORDING_ID.test(id)) return null
  try {
    const file = path.join(safeDir, `${id}.json`)
    const st = fsSync.lstatSync(file)
    if (!st.isFile() || st.nlink !== 1) return null
    const sidecar = JSON.parse(fsSync.readFileSync(file, 'utf8'))
    if (!sidecar || typeof sidecar !== 'object' || Array.isArray(sidecar) || sidecar.schema !== 'egdesk-screen-recording/1' || sidecar.id !== id) return null
    const bridgePid = sidecar.runtime?.bridgePid
    if (!Number.isInteger(bridgePid) || bridgePid <= 1) return null
    if (bridgePid !== ownPid && isAlive(bridgePid)) return null
    return sidecar
  } catch { return null }
}
/** 임시 이름 (H0CWIN F4): a leftover sidecar still saying 'starting' or 'recording' is closed as failed. stopReason and error get
 *  'bridge-closing' (the value a closing bridge already uses) when they are empty; every other field stays as it was (endedAt stays
 *  unknown). Returns the ids it changed. */
export function failLeftoverSidecars({ dir, ownPid = process.pid, isAlive = isPidAlive } = {}) {
  const changed = []
  const safeDir = safeRecordingDir(dir)
  if (!safeDir) return changed
  let names = []
  try { names = fsSync.readdirSync(safeDir) } catch { return changed }
  for (const name of names) {
    const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
    if (!RECORDING_ID.test(id)) continue
    const sidecar = readLeftoverSidecar(safeDir, id, { ownPid, isAlive })
    if (!sidecar || !OPEN_SIDECAR_STATES.has(sidecar.state)) continue
    try {
      fsSync.writeFileSync(path.join(safeDir, name), JSON.stringify({ ...sidecar, state: 'failed', stopReason: sidecar.stopReason ?? 'bridge-closing', error: sidecar.error ?? 'bridge-closing' }, null, 1), { flag: NO_FOLLOW_WRITE })
      changed.push(id)
    } catch {}
  }
  return changed
}
/** 임시 이름 (round 20261215 R9FIX L10: LEFTOVER_SIDECAR_TMP, removeLeftoverSidecarTemps): a bridge killed between the temp-file write
 *  and the rename of writeSidecarAtomic leaves `<id>.json.<pid>.<8 hex>.tmp` beside the sidecar. Same rule as failLeftoverSidecars: only
 *  that name for an id start() makes, only regular files directly in the folder (no symlink, no hard link), only when the bridge that
 *  wrote it (the pid in the name) is gone or is this bridge's reused id. Such a file never became the sidecar (the `.json` beside it, if
 *  any, is the last one written, and failLeftoverSidecars closes it), so it is removed. Returns the names it removed. */
export const LEFTOVER_SIDECAR_TMP = /^(rec-\d{14}-[0-9a-f]{6})\.json\.([1-9]\d{0,9})\.[0-9a-f]{8}\.tmp$/
export function removeLeftoverSidecarTemps({ dir, ownPid = process.pid, isAlive = isPidAlive } = {}) {
  const removed = []
  const safeDir = safeRecordingDir(dir)
  if (!safeDir) return removed
  let names = []
  try { names = fsSync.readdirSync(safeDir) } catch { return removed }
  for (const name of names) {
    const match = LEFTOVER_SIDECAR_TMP.exec(name)
    if (!match || !RECORDING_ID.test(match[1])) continue
    const writerPid = Number(match[2])
    if (!Number.isSafeInteger(writerPid) || writerPid <= 1) continue
    if (writerPid !== ownPid && isAlive(writerPid)) continue
    try {
      const file = path.join(safeDir, name)
      const st = fsSync.lstatSync(file)
      if (!st.isFile() || st.nlink !== 1) continue
      fsSync.unlinkSync(file)
      removed.push(name)
    } catch {}
  }
  return removed
}

/** Re-reads a finished recording from disk. Independent of the window's own report. */
export async function verifyRecordingFiles({ dir, id, ffprobe = SCREEN_RECORDING_HTTP.ffprobe, run = execFileJson, readFile = fs.readFile, access = fs.access } = {}) {
  const result = { by: 'bridge', at: new Date().toISOString(), ok: false }
  if (typeof dir !== 'string' || !dir || dir.includes('\0')
      || typeof id !== 'string' || !id || id === '.' || id === '..'
      || id.includes('\0') || id.includes('/') || id.includes('\\') || id.includes('..')
      || path.basename(id) !== id) {
    return { ...result, error: 'sidecar-unreadable' }
  }
  const readVerifiedFile = readFile === fs.readFile
    ? async (filePath, encoding) => {
      const fh = await fs.open(filePath, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0))
      try {
        const st = await fh.stat()
        if (!st.isFile()) throw new Error('not-regular-file')
        return await fh.readFile(encoding)
      } finally { await fh.close() }
    }
    : readFile
  const sidecarPath = path.join(dir, `${id}.json`)
  let sidecar, bytes
  try { sidecar = JSON.parse(await readVerifiedFile(sidecarPath, 'utf8')) } catch { return { ...result, error: 'sidecar-unreadable' } }
  if (!sidecar || typeof sidecar !== 'object' || Array.isArray(sidecar)) return { ...result, error: 'sidecar-unreadable' }
  // Parts written by the recorder tool (round d L45): each segment is its own MP4 with its own hash, duration and loss record.
  if (Array.isArray(sidecar.segments) && sidecar.segments.length && sidecar.segments.every(x => x && typeof x.file === 'string')) return verifySegmentFiles({ dir, sidecar, result, ffprobe, run, readFile: readVerifiedFile, access })
  let fileName = `${id}.webm`
  if (typeof sidecar.file === 'string') {
    const base = path.basename(sidecar.file)
    if (!base || base === '.' || base === '..') return { ...result, error: 'sidecar-unreadable' }
    fileName = base
  }
  const file = path.join(dir, fileName)
  try { bytes = await readVerifiedFile(file) } catch { return { ...result, error: 'file-unreadable' } }
  // A window-set capture has no segments (one file written by the recorder tool): size and decode are checked, there are no segment hashes to compare.
  const wholeFile = !Array.isArray(sidecar.segments)
  const segments = wholeFile ? [] : sidecar.segments
  let expected = 0, hashesMatch = true
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object' || !Number.isSafeInteger(segment.offset) || !Number.isSafeInteger(segment.bytes) || segment.offset < 0 || segment.bytes < 0 || typeof segment.sha256 !== 'string') {
      hashesMatch = false
      continue
    }
    if (segment.offset !== expected) hashesMatch = false
    const slice = bytes.subarray(segment.offset, segment.offset + segment.bytes)
    if (slice.length !== segment.bytes || sha(slice) !== segment.sha256) hashesMatch = false
    expected += segment.bytes
  }
  Object.assign(result, { fileBytes: bytes.length, segments: segments.length, sizeMatches: wholeFile ? bytes.length > 0 : bytes.length === expected && expected === sidecar.totalBytes,
    segmentHashesMatch: wholeFile ? true : hashesMatch && segments.length > 0, fileSha256: sha(bytes), ...(wholeFile ? { wholeFile: true } : {}) })
  let probe = null
  try { await access(ffprobe); probe = true } catch { probe = false }
  if (!probe) Object.assign(result, { playback: 'unchecked', playbackNote: 'ffprobe-missing' })
  else {
    try {
      const out = await run(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration', '-of', 'json', file], SCREEN_RECORDING_HTTP.ffprobeTimeoutMs)
      const stream = out?.streams?.[0] || {}
      const frames = Number(stream.nb_read_frames)
      const duration = Number(out?.format?.duration)
      Object.assign(result, { codec: stream.codec_name ?? null, width: stream.width ?? null, height: stream.height ?? null,
        decodedFrames: Number.isFinite(frames) ? frames : null, durationSec: Number.isFinite(duration) ? duration : null,
        playback: Number.isFinite(frames) && frames > 0 ? 'decodes' : 'no-frames' })
    } catch (error) { Object.assign(result, { playback: 'decode-failed', playbackNote: (extractErrorText(error) || 'decode-failed').slice(0, 160) }) }
  }
  result.ok = result.sizeMatches && result.segmentHashesMatch && result.playback !== 'no-frames' && result.playback !== 'decode-failed'
  return result
}

/** Segment-file recordings: every part that the recorder closed ok must exist, match its hash and decode. Failed parts are listed as lost, not hidden. */
async function verifySegmentFiles({ dir, sidecar, result, ffprobe, run, readFile, access }) {
  let probe = false
  try { await access(ffprobe); probe = true } catch {}
  const parts = []
  let okParts = 0, goodParts = 0, frames = 0, seconds = 0, total = 0
  for (const seg of sidecar.segments) {
    const segBase = path.basename(seg.file)
    const validName = Boolean(segBase && segBase !== '.' && segBase !== '..')
    const part = { index: seg.index, file: validName ? segBase : '', recorderOk: seg.ok === true }
    if (seg.ok === true) okParts++
    let bytes = null
    if (!validName) part.missing = true
    else try { bytes = await readFile(path.join(dir, segBase)) } catch { part.missing = true }
    if (bytes) {
      part.bytes = bytes.length; part.sha256 = sha(bytes); total += bytes.length
      part.hashMatches = typeof seg.sha256 === 'string' ? seg.sha256 === part.sha256 : null
      if (probe) {
        try {
          const out = await run(ffprobe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height,nb_read_frames:format=duration', '-of', 'json', path.join(dir, path.basename(seg.file))], SCREEN_RECORDING_HTTP.ffprobeTimeoutMs)
          const n = Number(out?.streams?.[0]?.nb_read_frames), d = Number(out?.format?.duration)
          part.decodedFrames = Number.isFinite(n) ? n : null; part.durationSec = Number.isFinite(d) ? d : null
          part.playback = Number.isFinite(n) && n > 0 ? 'decodes' : 'no-frames'
        } catch (error) { part.playback = 'decode-failed'; part.playbackNote = (extractErrorText(error) || 'decode-failed').slice(0, 120) }
      }
    }
    if (seg.ok === true && bytes && part.hashMatches !== false && (!probe || part.playback === 'decodes')) goodParts++
    if (part.playback === 'decodes') { frames += part.decodedFrames; seconds += part.durationSec || 0 }
    parts.push(part)
  }
  Object.assign(result, { segmentFiles: parts, segments: parts.length, okSegments: okParts, verifiedSegments: goodParts, lostSegments: parts.length - goodParts, fileBytes: total,
    sizeMatches: total > 0, segmentHashesMatch: parts.every(p => p.missing || p.hashMatches !== false), decodedFrames: probe ? frames : null, durationSec: probe ? seconds : null,
    playback: probe ? (goodParts > 0 ? 'decodes' : 'no-frames') : 'unchecked', ...(probe ? {} : { playbackNote: 'ffprobe-missing' }) })
  result.ok = okParts > 0 && goodParts === okParts && result.segmentHashesMatch
  return result
}

// Round 20261215 H0CWIN F3 (임시 이름: EGDESK_RECORDING_REPORT_CHECK, REPORT_CHECK, createReportPeerIdentifier, reporterPid; default off = old behavior).
// Who sent a window report? Any same-user local process can reach /v1/recording/report over loopback, so with the check on the bridge
// asks the OS which process owns the other end of the request's TCP connection (macOS lsof), and accepts the report only when that
// process is an allowed EG-Desk Firefox: executable named firefox and, when EGDESK_FIREFOX_PROFILE is set, started with that profile.
// A 'located' report must name its own sender's pid (so '--pid' can never point at another process), and the first accepted sender
// of a recording is the only one whose later reports (started / mask / stopped / failed) are accepted for that recording.
// Cost: one lsof per new TCP connection (about 50 ms here; cached per socket) and one lsof + ps per new sender pid (cached).
// Any failure (lsof missing, timeout, no or several owners, unexpected output) refuses that report; the recording then waits for a
// report that can be checked and otherwise fails as 'no-window-ack' (fail closed: no recording rather than an unchecked pid or mic).
// Round 20261216 RECCACHE (R10 L6 & H0CW9 #5): bounded negative socket TTL (avoids permanent keep-alive poisoning without lsof DoS),
// bounded byPid TTL + process start-time (macOS ps -o lstart= or injected readPidStart hook, safe fallback to short bounded TTL) against
// PID reuse, and fail-closed shutdown grace for already-verified sockets / start-time-verified locked PID on window 'stopped' reports.
const PEER_START_TIME = Symbol('egdesk.peerStartTime')
export const REPORT_CHECK = Object.freeze({
  lsof: '/usr/sbin/lsof',
  ps: '/bin/ps',
  timeoutMs: 2000,
  exeNames: Object.freeze(['firefox', 'firefox-bin']),
  negativeTtlMs: 2000,
  pidTtlMs: 60_000,
  pidTtlFallbackMs: 10_000,
  maxPidEntries: 32,
})
/** 임시 이름 (round 20261215 F3WINGUARD): returns null when this host can run the macOS lsof/ps peer check, else a short skip reason. */
export function reportCheckUnsupportedReason({ platform = process.platform, toolExists = p => fsSync.existsSync(p) } = {}) {
  if (platform !== 'darwin') return `unsupported platform: ${platform || 'unknown'}`
  const missing = [REPORT_CHECK.lsof, REPORT_CHECK.ps].filter(bin => {
    try { return toolExists(bin) !== true } catch { return true }
  })
  return missing.length ? `missing ${missing.join(', ')}` : null
}
const LOOPBACK_NAME = '(?:127\\.0\\.0\\.1|\\[::1\\]|\\[::ffff:127\\.0\\.0\\.1\\]|localhost)'
function execFileText(bin, args, timeout, opts = null) {
  return new Promise((resolve, reject) => execFile(bin, args, { timeout, maxBuffer: 1 << 20, ...(opts || {}) }, (error, stdout) => error ? reject(error) : resolve(String(stdout))))
}
const defaultReadPidStart = timeoutMs => async pid => {
  const out = await execFileText(REPORT_CHECK.ps, ['-o', 'lstart=', '-p', String(pid)], timeoutMs, { env: { ...process.env, LC_ALL: 'C' } })
  const start = String(out || '').trim()
  if (!start) throw new Error('pid-start-empty')
  return start
}
/** Process ids owning the client end (remotePort -> localPort) of a loopback TCP connection, from 'lsof -Fpn' output. The bridge's own pid is left out. */
export function parseLsofPeer(text, { remotePort, localPort, ownPid = process.pid } = {}) {
  const re = new RegExp(`^${LOOPBACK_NAME}:${Number(remotePort)}->${LOOPBACK_NAME}:${Number(localPort)}$`)
  const pids = new Set()
  let pid = null
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1))
    else if (line.startsWith('n') && re.test(line.slice(1)) && Number.isInteger(pid) && pid > 1 && pid !== ownPid) pids.add(pid)
  }
  return [...pids]
}
/** 임시 이름: one request -> { ok, pid?, exe?, reason? }. run(bin, args, timeoutMs) resolves to stdout text (injectable for tests). */
export function createReportPeerIdentifier({
  run = execFileText,
  ownPid = process.pid,
  profile = () => process.env.EGDESK_FIREFOX_PROFILE || '',
  exeAllowed = null,
  timeoutMs = REPORT_CHECK.timeoutMs,
  now = Date.now,
  negativeTtlMs = REPORT_CHECK.negativeTtlMs,
  pidTtlMs = undefined,
  maxPidEntries = REPORT_CHECK.maxPidEntries,
  readPidStart = undefined,
} = {}) {
  const clock = typeof now === 'function' ? now : Date.now
  const pidStartFn = typeof readPidStart === 'function'
    ? readPidStart
    : (readPidStart === undefined && run === execFileText ? defaultReadPidStart(timeoutMs) : null)
  const effectiveNegativeTtlMs = Number.isFinite(negativeTtlMs) && negativeTtlMs >= 0 ? negativeTtlMs : REPORT_CHECK.negativeTtlMs
  const effectivePidTtlMs = Number.isFinite(pidTtlMs) && pidTtlMs >= 0
    ? pidTtlMs
    : (pidStartFn ? REPORT_CHECK.pidTtlMs : REPORT_CHECK.pidTtlFallbackMs)
  const effectiveMaxPidEntries = Number.isInteger(maxPidEntries) && maxPidEntries > 0 ? maxPidEntries : REPORT_CHECK.maxPidEntries
  const bySocket = new WeakMap()
  const byPid = new Map()
  const withStartTime = (obj, startTime) => {
    if (typeof startTime === 'string' && startTime) Object.defineProperty(obj, PEER_START_TIME, { value: startTime, enumerable: false })
    return obj
  }
  const readStart = async pid => {
    const start = String(await pidStartFn(pid) || '').trim()
    if (!start) throw new Error('pid-start-empty')
    return start
  }
  const hasFreshPidEntry = (pid, startTime) => {
    const entry = byPid.get(pid)
    if (!entry) return false
    if (pidStartFn && entry.startTime !== startTime) return false
    if (entry.settled && clock() >= entry.expiresAt) return false
    return true
  }
  const pruneExpiredPids = ts => {
    for (const [k, e] of byPid) {
      if (e.settled && ts >= e.expiresAt) byPid.delete(k)
    }
  }
  // Round 20261215 R9FIX (M2) + Round 20261216 RECCACHE (R10 L6): only a finished lsof + ps answer is kept per pid, bound to its
  // process start time (when available) and a bounded TTL, capped at effectiveMaxPidEntries. A failed lookup is dropped once it settles
  // so the next report is checked again; concurrent reports for the same (pid, startTime) share the in-flight check.
  const describe = (pid, startTime) => {
    const ts = clock()
    let entry = byPid.get(pid)
    if (entry) {
      const startMismatch = Boolean(pidStartFn) && entry.startTime !== startTime
      const expired = entry.settled && ts >= entry.expiresAt
      if (startMismatch || expired) {
        byPid.delete(pid)
        entry = null
      }
    }
    if (!entry) {
      pruneExpiredPids(ts)
      while (byPid.size >= effectiveMaxPidEntries) byPid.delete(byPid.keys().next().value)
      const pendingEntry = { startTime, settled: false, expiresAt: 0, promise: null }
      pendingEntry.promise = (async () => {
        const txt = await run(REPORT_CHECK.lsof, ['-nP', '-a', '-p', String(pid), '-d', 'txt', '-Fn'], timeoutMs)
        const exe = String(txt).split('\n').find(l => l.startsWith('n'))?.slice(1) || ''
        const args = String(await run(REPORT_CHECK.ps, ['-ww', '-o', 'args=', '-p', String(pid)], timeoutMs)).trim()
        pendingEntry.settled = true
        pendingEntry.expiresAt = clock() + effectivePidTtlMs
        return { exe, args }
      })().catch(() => {
        if (byPid.get(pid) === pendingEntry) byPid.delete(pid)  // R9FIX (M2): a failure is not kept
        return null
      })
      byPid.set(pid, pendingEntry)
      entry = pendingEntry
    }
    return entry.promise
  }
  const allowed = ({ exe, args }) => {
    if (typeof exeAllowed === 'function') return exeAllowed({ exe, args }) === true
    if (!exe || !REPORT_CHECK.exeNames.includes(path.basename(exe))) return false
    let want = ''
    try { want = String(profile() || '') } catch { return false }
    const norm = p => p.replace(/^[\s'"]+|[\s'"]+$/g, '').replace(/\/+$/, '').trim()
    if (!want) return true
    // ps prints the arguments joined by spaces without quotes, so a profile path with a space (macOS .../Application Support/...) is
    // several words there: it is also matched as one run of whole words (round 20261215 H0CWIN F3, rebase onto aa4f71a5).
    const target = norm(want)
    if (!target || /^[\s/]+$/.test(target)) return false
    return args.split(/\s+/).some(a => norm(a) === target) || [target, `${target}/`].some(t => ` ${args} `.includes(` ${t} `))
  }
  return async function identifyReportPeer(req) {
    const socket = req?.socket
    const remotePort = socket?.remotePort, localPort = socket?.localPort
    if (!Number.isInteger(remotePort) || !Number.isInteger(localPort)) return { ok: false, reason: 'reporter-unknown' }
    const resolveSocket = () => {
      const entry = { remotePort, localPort, settled: false, positive: false, expiresAt: 0, promise: null }
      entry.promise = Promise.resolve()
        .then(() => run(REPORT_CHECK.lsof, ['-nP', `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], timeoutMs))
        .then(async text => {
          const pids = parseLsofPeer(text, { remotePort, localPort, ownPid })
          if (pids.length !== 1) {
            const reason = pids.length ? 'reporter-ambiguous' : 'reporter-not-found'
            if (effectiveNegativeTtlMs > 0) {
              entry.settled = true
              entry.positive = false
              entry.expiresAt = clock() + effectiveNegativeTtlMs
            } else if (bySocket.get(socket) === entry) {
              bySocket.delete(socket)
            }
            return { reason }
          }
          const pid = pids[0]
          let startTime = null
          if (pidStartFn) {
            try { startTime = await readStart(pid) } catch {
              if (bySocket.get(socket) === entry) bySocket.delete(socket)
              return { pid, reason: 'reporter-check-failed' }
            }
          }
          entry.settled = true
          entry.positive = true
          entry.expiresAt = Infinity
          return { pid, startTime }
        }, () => {
          if (bySocket.get(socket) === entry) bySocket.delete(socket)  // R9FIX (M2): a failed lsof is not kept for this connection
          return { reason: 'reporter-check-failed' }
        })
      bySocket.set(socket, entry)
      return entry
    }
    let attempt = 0
    let startMismatchSeen = false
    while (true) {
      let sockEntry = bySocket.get(socket)
      if (sockEntry) {
        const portsChanged = sockEntry.remotePort !== remotePort || sockEntry.localPort !== localPort
        const expiredNegative = sockEntry.settled && !sockEntry.positive && clock() >= sockEntry.expiresAt
        if (portsChanged || expiredNegative) {
          bySocket.delete(socket)
          sockEntry = null
        }
      }
      const freshSocketLookup = !sockEntry
      if (!sockEntry) sockEntry = resolveSocket()
      const found = await sockEntry.promise
      if (found.reason || !found.pid) {
        const reason = startMismatchSeen ? 'reporter-unverified' : found.reason
        return found.pid ? { ok: false, pid: found.pid, reason } : { ok: false, reason }
      }
      let pidStart = found.startTime ?? null
      if (!freshSocketLookup && pidStartFn && !hasFreshPidEntry(found.pid, pidStart)) {
        let currentStart = null
        try { currentStart = await readStart(found.pid) } catch {
          return { ok: false, pid: found.pid, reason: startMismatchSeen ? 'reporter-unverified' : 'reporter-check-failed' }
        }
        if (currentStart !== pidStart) {
          if (bySocket.get(socket) === sockEntry) bySocket.delete(socket)
          const existing = byPid.get(found.pid)
          if (existing && existing.startTime === pidStart) byPid.delete(found.pid)
          if (attempt === 0) { attempt++; startMismatchSeen = true; continue }
          return { ok: false, pid: found.pid, reason: 'reporter-unverified' }
        }
        pidStart = currentStart
      }
      const info = await describe(found.pid, pidStart)
      if (!info) return withStartTime({ ok: false, pid: found.pid, reason: startMismatchSeen ? 'reporter-unverified' : 'reporter-check-failed' }, pidStart)
      const verdict = allowed(info)
        ? { ok: true, pid: found.pid, exe: info.exe }
        : { ok: false, pid: found.pid, exe: info.exe, reason: 'reporter-not-firefox' }
      return withStartTime(verdict, pidStart)
    }
  }
}

function execFileJson(bin, args, timeout) {
  return new Promise((resolve, reject) => execFile(bin, args, { timeout, maxBuffer: 1 << 20 }, (error, stdout) => {
    if (error) return reject(error)
    try { resolve(JSON.parse(stdout)) } catch { reject(new Error('ffprobe-output-invalid')) }
  }))
}

/**
 * createScreenRecordingService({ enabled, broadcast, dataDir, now?, verify?, setTimer?, clearTimer?, pid? })
 * -> { start(options), stop(), report(body), snapshot(), handle(req, res, url) }
 */
export function createScreenRecordingService({ enabled = () => process.env.EGDESK_SCREEN_RECORDING === 'on', broadcast, emitSessionEvent = null, dataDir, now = Date.now, verify = verifyRecordingFiles, setTimer = setTimeout, clearTimer = clearTimeout, pid = process.pid, port = 39218, startAckMs = SCREEN_RECORDING_HTTP.startAckMs, stopAckMs = SCREEN_RECORDING_HTTP.stopAckMs, spawn = spawnProcess, recorderPath = WINDOW_CAPTURE.recorder, exists = p => fs.access(p).then(() => true, () => false), startupMs = WINDOW_CAPTURE.startupMs, quitMs = WINDOW_CAPTURE.quitMs, intMs = WINDOW_CAPTURE.intMs, closingCapMs = 8000 /* 임시 이름 (round 20261215 P6S-a) */, isPidAlive: pidAlive = isPidAlive /* 임시 이름 (H0CWIN F4) */,
  reportCheck = () => process.env.EGDESK_RECORDING_REPORT_CHECK === 'on' /* 임시 이름 (round 20261215 H0CWIN F3), default off */, identifyReporter = null,
  platform = process.platform /* 임시 이름 (round 20261215 F3WINGUARD) */, toolExists = p => fsSync.existsSync(p) /* 임시 이름 (round 20261215 F3WINGUARD) */, reportCheckLog = line => console.error(line) /* 임시 이름 (round 20261215 F3WINGUARD) */,
  reportRefusalLog = line => console.error(line) /* 임시 이름 (round 20261215 RECREFLOG) */,
  dirById = () => process.env.EGDESK_RECORDING_DIR_BY_ID === 'on' /* 임시 이름 (round 20261215 RECPATH): flag and option names */,
  refusalReason = () => process.env.EGDESK_RECORDING_REFUSAL_REASON === 'on' /* 임시 이름(승인 대기) (RECHUD (가)): flag and option names, default off */ } = {}) {
  if (typeof broadcast !== 'function' || !dataDir) throw new TypeError('broadcast and dataDir are required')
  const dir = path.join(dataDir, 'recordings')
  let current = null   // { id, label, state, requestedAt, info, waiters, maxTimer }
  let last = null
  const isOn = () => { try { return enabled() === true } catch { return false } }
  // Round 20261215 RECPATH (임시 이름: EGDESK_RECORDING_DIR_BY_ID, dirById, rec.dirById, withoutDir, dirOf; default off): with the flag on, a
  // recording's broadcasts (the window 'start' command and the 'recording' session events) leave out the absolute folder `dir` (it holds the
  // user's home path); a receiver that needs it asks by recording id: the window over the existing loopback GET /v1/recording (its reply's
  // dir, used only when its current or last recording has that id), modules in this process through dirOf(id). Read once per recording at
  // start, so one recording never mixes both shapes. Flag off: every broadcast is the same as before, byte for byte.
  const isDirById = () => { try { return dirById() === true } catch { return false } }
  const withoutDir = (rec, payload) => { if (rec?.dirById !== true) return payload; const { dir: _dir, ...rest } = payload; return rest }
  // 임시 이름(승인 대기) (RECHUD (가): EGDESK_RECORDING_REFUSAL_REASON, refusalReason, rec.refusalReasonOn, rec.reporterRefusal, reporterRefusal,
  // REPORTER_REFUSAL_TOKENS, noteReporterRefusal; default off): with the report check on, a refused /report that names the starting recording's
  // id leaves its first reason on that recording, as a fixed allow-list token (anything else is 'reporter-other'; no pid, path or request body).
  // It does not fail the recording (the start keeps waiting as before) and is shown only when that recording ends as 'no-window-ack': in the
  // start reply's recording and in GET's last. Not broadcast. Read once per recording at start. Flag off: no field, every reply byte for byte as before.
  const isRefusalReasonOn = () => { try { return refusalReason() === true } catch { return false } }
  const REPORTER_REFUSAL_TOKENS = new Set(['reporter-unknown', 'reporter-ambiguous', 'reporter-not-found', 'reporter-check-failed', 'reporter-not-firefox', 'reporter-unverified', 'reporter-pid-mismatch', 'reporter-locked'])
  const noteReporterRefusal = (body, reason) => {
    const rec = current
    if (!rec || rec.refusalReasonOn !== true || rec.state !== 'starting' || rec.reporterRefusal) return
    if (!body || typeof body !== 'object' || Array.isArray(body) || body.id !== rec.id) return
    rec.reporterRefusal = REPORTER_REFUSAL_TOKENS.has(String(reason)) ? String(reason) : 'reporter-other'
  }
  // H0CWIN F4 (임시 이름): leftovers of a killed bridge are closed once, here, before this service records anything (flag off: nothing is read).
  if (isOn()) { try { failLeftoverSidecars({ dir, ownPid: pid, isAlive: pidAlive }) } catch {} }
  // Round 20261215 R9FIX L10 (임시 이름): temp files of a sidecar write the kill cut short go by the same rule, at the same time (flag off: nothing is read).
  if (isOn()) { try { removeLeftoverSidecarTemps({ dir, ownPid: pid, isAlive: pidAlive }) } catch {} }
  const checkFlagOn = () => { try { return reportCheck() === true } catch { return true } }  // H0CWIN F3: a throwing flag reader counts as on (fail closed)
  // Round 20261215 F3WINGUARD (임시 이름: platform, toolExists, reportCheckLog, reportCheckUnsupportedReason):
  // the lsof/ps peer check only runs on macOS with both /usr/sbin/lsof and /bin/ps present; elsewhere, skip the check (= flag-off path) and log why once.
  let reportCheckSkipReason = undefined
  const getReportCheckSkipReason = () => {
    if (reportCheckSkipReason !== undefined) return reportCheckSkipReason
    reportCheckSkipReason = reportCheckUnsupportedReason({ platform, toolExists })
    if (reportCheckSkipReason) {
      try { reportCheckLog(`[egdesk-codex-bridge] recording report check skipped (${reportCheckSkipReason})`) } catch {}
    }
    return reportCheckSkipReason
  }
  if (checkFlagOn()) getReportCheckSkipReason()
  const checkOn = () => checkFlagOn() && !getReportCheckSkipReason()
  // Round 20261215 RECREFLOG (임시 이름: reportRefusalLog, logReportRefusal): with the check on, a refused /report left no trace; the
  // recording only failed later as 'no-window-ack'. Each refusal reason now goes to the bridge log, at most once per reason per 10 s.
  // Only the reason token is written (no pid, path or request body). Check off never reaches this.
  const loggedRefusalAt = new Map()
  const logReportRefusal = reason => {
    const token = /^[a-z0-9-]{1,40}$/.test(String(reason)) ? String(reason) : 'reporter-other'
    const at = now(), last = loggedRefusalAt.get(token)
    if (last !== undefined && at - last < 10_000) return
    loggedRefusalAt.set(token, at)
    try { reportRefusalLog(`[egdesk-codex-bridge] recording report refused (${token})`) } catch {}
  }
  let identify = identifyReporter
  const identifyOf = () => (identify ||= createReportPeerIdentifier({ now }))
  // Round 20261216 RECCACHE (H0CW9 #5): fail-closed shutdown grace for 'stopped' reports during closing().
  // Accepts ONLY when (a) bridge closing() is actively waiting for this recording's 'stopped' report, (b) identifyOf() failed solely
  // due to OS lookup unavailability (not identity rejection), AND (c) either this exact live TCP socket object already passed full
  // positive verification for this recording & locked PID, OR lsof -iTCP + ps -o lstart= proved the exact same locked PID & start time.
  // Unverified/forged sockets and any positive identity mismatch remain strictly 403 fail-closed.
  const SHUTDOWN_FALLBACK_REASONS = new Set(['reporter-check-failed', 'reporter-not-found'])
  function canAcceptClosingStopped(req, body, who, rec, reqRemotePort, reqLocalPort) {
    if (!rec || rec.closing !== true) return false
    if (!body || typeof body !== 'object' || body.id !== rec.id || body.state !== 'stopped') return false
    if (!Number.isInteger(rec.reporterPid)) return false
    const reason = who?.reason || 'reporter-unverified'
    if (!SHUTDOWN_FALLBACK_REASONS.has(reason)) return false
    if (Number.isInteger(who?.pid) && who.pid !== rec.reporterPid) return false
    const socket = req?.socket
    if (socket && typeof socket === 'object' && Number.isInteger(reqRemotePort) && Number.isInteger(reqLocalPort)) {
      const verified = rec.verifiedSockets?.get(socket)
      if (verified && verified.pid === rec.reporterPid && verified.remotePort === reqRemotePort && verified.localPort === reqLocalPort) return true
    }
    if (reason === 'reporter-check-failed' && Number.isInteger(who?.pid) && who.pid === rec.reporterPid) {
      const startTime = who?.[PEER_START_TIME]
      if (typeof startTime === 'string' && startTime && typeof rec.reporterStartTime === 'string' && rec.reporterStartTime === startTime) return true
    }
    return false
  }
  /** H0CWIN F3 (임시 이름): checks one /report request before report() sees it. Returns null when accepted, else the refusal reason. */
  async function checkReport(req, body) {
    const socket = req?.socket
    const reqRemotePort = socket?.remotePort, reqLocalPort = socket?.localPort
    const who = await Promise.resolve().then(() => identifyOf()(req)).catch(() => ({ ok: false, reason: 'reporter-check-failed' }))
    const rec = current  // read after the await: the lock check and set below run without a gap
    if (!who || who.ok !== true || !Number.isInteger(who.pid)) {
      if (canAcceptClosingStopped(req, body, who, rec, reqRemotePort, reqLocalPort)) return null
      return who?.reason || 'reporter-unverified'
    }
    if (body?.state === 'located' && body.pid !== who.pid) return 'reporter-pid-mismatch'
    if (rec && body?.id === rec.id) {
      if (rec.reporterPid == null) {
        rec.reporterPid = who.pid
        if (typeof who[PEER_START_TIME] === 'string' && who[PEER_START_TIME]) rec.reporterStartTime = who[PEER_START_TIME]
      } else if (rec.reporterPid !== who.pid) {
        return 'reporter-locked'
      } else if (!rec.reporterStartTime && typeof who[PEER_START_TIME] === 'string' && who[PEER_START_TIME]) {
        rec.reporterStartTime = who[PEER_START_TIME]
      }
      if (socket && typeof socket === 'object' && Number.isInteger(reqRemotePort) && Number.isInteger(reqLocalPort)) {
        ;(rec.verifiedSockets ||= new WeakMap()).set(socket, { pid: who.pid, remotePort: reqRemotePort, localPort: reqLocalPort })
      }
    }
    return null
  }
  const waitFor = (rec, key, ms) => new Promise(resolve => {
    const timer = setTimer(() => { rec.waiters[key] = null; resolve(null) }, ms)
    rec.waiters[key] = value => { clearTimer(timer); rec.waiters[key] = null; resolve(value) }
  })
  const publicOf = rec => rec && ({ id: rec.id, label: rec.label, state: rec.state, requestedAt: rec.requestedAt, ...(Number.isFinite(rec.startedMs) ? { startedAtMs: Math.trunc(rec.startedMs) } : {}), file: path.join(dir, rec.fileName || `${rec.id}.webm`), source: rec.source, sidecar: path.join(dir, `${rec.id}.json`),
    ...(rec.info ? { window: rec.info } : {}), ...(rec.verification ? { verification: rec.verification } : {}), ...(rec.error ? { error: rec.error } : {}),
    initiator: rec.initiator ?? 'http', userInitiated: rec.userInitiated === true, ...(rec.mic ? { mic: rec.mic } : {}),
    ...(rec.reporterRefusal && rec.error === 'no-window-ack' ? { reporterRefusal: rec.reporterRefusal } : {}) /* 임시 이름(승인 대기) (RECHUD (가)) */ })
  const command = (rec, name, extra = {}) => broadcast({ type: 'recording.command', v: 1, provider: 'codex', command: name, id: rec.id, ts: now(), ...extra })
  // Lane P6a: emit { type:'recording', state:'started'|'stopped', id, startedAtMs, dir } via emitSessionEvent
  // (wired to broadcast in codex-bridge-server.mjs) so existing recording.command unit tests stay untouched.
  // 임시 이름 (round 20261215 P6S-a / R2-H3): one-time check of the record button's value; the value is dropped after the first check
  // and never appears in a reply, a session event or the sidecar.
  const confirmUserStart = (rec, windowNonce) => {
    const expected = rec.startNonce
    rec.startNonce = null
    if (rec.userInitiated === true) return true
    return rec.initiator === 'user' && typeof expected === 'string' && NONCE.test(expected) && typeof windowNonce === 'string' && windowNonce === expected
  }
  const emitSession = (rec, state, extra = null) => {
    if (typeof emitSessionEvent !== 'function' || !rec) return
    if (state === 'started') {
      if (rec.sessionStartedEmitted) return
      rec.sessionStartedEmitted = true
    } else if (state === 'stopped') {
      if (!rec.sessionStartedEmitted || rec.sessionStoppedEmitted) return
      rec.sessionStoppedEmitted = true
    } else {
      return
    }
    if (!Number.isFinite(rec.startedMs)) rec.startedMs = now()
    try { emitSessionEvent({ ...withoutDir(rec, buildRecordingSessionEvent(state, rec, dir)), ...(state === 'stopped' && extra ? extra : {}) }) } catch {}
  }

  async function start(body = {}) {
    if (current && ['starting', 'recording', 'stopping'].includes(current.state)) return { code: 409, body: { status: 'busy', recording: publicOf(current) } }
    const id = `rec-${new Date(now()).toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${randomBytes(3).toString('hex')}`
    const label = typeof body.label === 'string' ? publicText(body.label, 120) : ''
    const source = body.source ?? DEFAULT_SOURCE
    const rec = { id, label, source, fileName: source === 'window' ? `${id}.webm` : `${id}.mp4`, state: 'starting', requestedAt: new Date(now()).toISOString(), info: null, waiters: {}, verification: null, error: null,
      initiator: body.initiator === 'user' ? 'user' : (body.initiator ?? 'http'), startNonce: body.initiator === 'user' && typeof body.nonce === 'string' ? body.nonce : null, userInitiated: false }
    if (isDirById()) rec.dirById = true // 임시 이름 (RECPATH)
    if (isRefusalReasonOn()) rec.refusalReasonOn = true // 임시 이름(승인 대기) (RECHUD (가))
    current = rec
    if (source === DEFAULT_SOURCE) return startWindows(rec, body)
    const options = {}
    for (const key of ['fps', 'scale', 'timesliceMs', 'maxMs']) if (body[key] !== undefined) options[key] = body[key]
    command(rec, 'start', withoutDir(rec, { label, dir, owner: { kind: 'bridge-http', label }, bridgePid: pid, ...options }))
    const ack = await waitFor(rec, 'started', startAckMs)
    if (rec.state !== 'starting' && rec.state !== 'recording') return { code: 200, body: { status: rec.state, recording: publicOf(rec) } }
    if (!ack) { rec.state = 'failed'; rec.error = 'no-window-ack'; last = rec; command(rec, 'stop', { reason: 'start-timeout' }); return { code: 504, body: { status: 'no-window-ack', recording: publicOf(rec) } } }
    if (ack.state === 'failed') { rec.state = 'failed'; rec.error = ack.reason; last = rec; return { code: 422, body: { status: 'refused', reason: ack.reason, recording: publicOf(rec) } } }
    // Safety net behind the window's own maxMs: if the window never stops, ask once more.
    const maxMs = Number(options.maxMs) > 0 ? Math.min(2 * 60 * 60_000, Number(options.maxMs)) : 30 * 60_000
    rec.maxTimer = setTimer(() => { if (rec.state === 'recording') command(rec, 'stop', { reason: 'bridge-max-length' }) }, maxMs + SCREEN_RECORDING_HTTP.graceMs)
    rec.maxTimer?.unref?.()
    return { code: 200, body: { status: 'recording', recording: publicOf(rec) } }
  }

  const alive = proc => proc.exitCode === null && proc.signalCode === null
  const sidecarOf = (rec, extra = {}) => ({ schema: 'egdesk-screen-recording/1', id: rec.id, label: rec.label, source: 'egdesk-windows-screencapturekit',
    filter: { kind: 'include-windows-of-pid', pid: rec.firefoxPid ?? null, windowCount: rec.windowIds?.length ?? 0, windowIds: rec.windowIds ?? [],
      note: 'only windows owned by this process are in the filter (SCContentFilter display:including:); other apps never reach a frame' },
    mask: rec.maskRevisions?.length ? 'recorder-stdin' : 'none',
    maskNote: rec.maskRevisions?.length ? 'boxes from the window were painted black in the recorder before encoding' : 'no mask: a sensitive field of EG-Desk itself is visible',
    maskRevision: rec.maskRev ?? 0, maskRevisions: rec.maskRevisions ?? [],
    intervals: (rec.filterLog ?? []).map((e, i, a) => ({ fromMs: e.atMs, toMs: a[i + 1]?.atMs ?? null, windows: e.windows, windowIds: e.windowIds, maskRevision: e.maskRev })),
    owner: { kind: 'bridge-http', label: rec.label }, initiator: rec.initiator ?? 'http', userInitiated: rec.userInitiated === true, /* 임시 이름 (round 20261215 P6S-a / R2-H3) */ runtime: { app: 'EG-Desk', bridgePid: pid, firefoxPid: rec.firefoxPid ?? null }, node: { kind: 'egdesk-owned-windows', surface: 'desk' },
    recorder: rec.recorderInfo ?? null, frames: rec.frames ?? null, ...(rec.source === DEFAULT_SOURCE ? segmentRecord(rec) : {}), fps: rec.fps, maxMs: rec.maxMs,
    startedAt: rec.startedAt ?? null, endedAt: null, stopReason: null, file: rec.fileName, state: rec.state, error: rec.error ?? null, verification: null, ...extra })
  /** Parts of the recording: per-part file, hash, bytes, time range and, for a part that failed, the recorder's real error; gaps between parts are named. */
  const segmentRecord = rec => {
    const segs = rec.segments ?? []
    const gaps = []
    for (let i = 1; i < segs.length; i++) { const a = segs[i - 1], b = segs[i]; if (Number.isFinite(a.endMs) && Number.isFinite(b.startMs ?? b.openedAtMs)) gaps.push({ afterIndex: a.index, fromMs: a.endMs, toMs: b.startMs ?? b.openedAtMs, gapMs: (b.startMs ?? b.openedAtMs) - a.endMs }) }
    return { segments: segs, segmentFailures: Math.max(rec.segmentFailures ?? 0, segs.filter(x => x.ok === false).length), segmentGaps: gaps, droppedFrames: rec.droppedFrames ?? null }
  }
  const hashSegments = async rec => { for (const seg of rec.segments ?? []) { try { const bytes = await fs.readFile(path.join(dir, seg.file)); seg.bytes = bytes.length; seg.sha256 = sha(bytes) } catch { seg.missing = true } } }
  // 임시 이름 (round 20261215 R8BFIX): atomic temp-file + rename so an interrupted sidecar write never leaves a half-written JSON file
  const writeSidecarAtomic = async (filePath, text) => {
    const tmp = `${filePath}.${pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await fs.writeFile(tmp, text, { mode: 0o600 })
      await fs.rename(tmp, filePath)
    } catch (error) {
      await fs.unlink(tmp).catch(() => {})
      throw error
    }
  }
  const writeSidecar = (rec, extra) => {
    const snap = JSON.stringify(sidecarOf(rec, extra), null, 1)
    const run = () => writeSidecarAtomic(path.join(dir, `${rec.id}.json`), snap)
    const next = (rec.sidecarChain || Promise.resolve()).then(run, run)
    rec.sidecarChain = next.catch(() => {})
    return next
  }
  const logFilter = rec => { (rec.filterLog ||= []).push({ atMs: now() - rec.startedMs, windows: rec.windowIds?.length ?? 0, windowIds: rec.windowIds ?? [], maskRev: rec.maskRev ?? 0 }); if (rec.filterLog.length > 200) rec.filterLog.splice(1, 1) }

  /** One JSON line of the recorder's stdout. */
  function onRecorderEvent(rec, e) {
    if (!e || typeof e !== 'object') return
    if (e.event === 'started') { rec.recorderInfo = { video: e.video ?? null, display: e.display ?? null, fps: e.fps ?? null, scale: e.scale ?? null, mic: e.mic && typeof e.mic === 'object' ? { enabled: e.mic.enabled === true, active: e.mic.active === true, reason: String(e.mic.reason ?? '').slice(0, 60) } : null }; if (rec.recorderInfo.mic) rec.mic = rec.recorderInfo.mic; rec.windowIds = Array.isArray(e.windowIds) ? e.windowIds : []; logFilter(rec); rec.waiters.recorder?.({ started: true }) }
    else if (e.event === 'audio') { rec.mic = { ...(rec.mic || {}), enabled: rec.mic?.enabled ?? rec.userInitiated === true, active: e.state === 'active', reason: String(e.reason ?? (e.state === 'active' ? 'active' : 'unavailable')).slice(0, 60) } }
    else if (e.event === 'windows') { rec.windowIds = Array.isArray(e.windowIds) ? e.windowIds : []; logFilter(rec) }
    else if (e.event === 'segment') { (rec.segments ||= []).push({ index: e.index, file: path.basename(String(e.file || '')), reason: String(e.reason || '').slice(0, 40), width: e.width ?? null, height: e.height ?? null, openedAtMs: e.atMs ?? null, ok: null }); if (rec.segments.length > 600) rec.segments.splice(1, 1) }
    else if (e.event === 'segment-closed') {
      const seg = (rec.segments ||= []).find(x => x.index === e.index) ?? (rec.segments.push({ index: e.index, file: path.basename(String(e.file || '')) }), rec.segments.at(-1))
      Object.assign(seg, { frames: e.frames ?? 0, durationMs: e.durationMs ?? 0, startMs: e.startMs ?? null, endMs: e.endMs ?? null, closeReason: String(e.reason || '').slice(0, 40), ok: e.ok === true })
      if (e.ok !== true) { seg.error = e.error && typeof e.error === 'object' ? { domain: e.error.domain ?? null, code: e.error.code ?? null, localized: String(e.error.localized ?? '').slice(0, 200), chain: Array.isArray(e.error.chain) ? e.error.chain.slice(0, 4) : [] } : { localized: String(e.detail || 'unknown').slice(0, 200) }
        if (Array.isArray(e.recentFrames)) seg.recentFrames = e.recentFrames.slice(-10).map(x => String(x).slice(0, 120)) }
    }
    else if (e.event === 'progress' || e.event === 'stopped') { if (e.event === 'stopped') { rec.segmentFailures = e.segmentFailures ?? 0; rec.droppedFrames = { busy: e.droppedBusy ?? 0, order: e.droppedOrder ?? 0 } } if (Number.isFinite(e.frames)) rec.frames = { count: e.frames, masked: e.maskedFrames ?? 0 } }
    else if (e.event === 'error') { rec.recorderError = (extractErrorText(e.reason) || 'recorder-error').slice(0, 60); rec.recorderDetail = extractErrorText(e.detail).slice(0, 300); rec.waiters.recorder?.({ error: rec.recorderError }) }
  }

  async function startWindows(rec, body) {
    const fail = (code, status, reason) => { rec.state = 'failed'; rec.error = reason; last = rec; command(rec, 'indicator', { on: false }); return { code, body: { status, reason, recording: publicOf(rec) } } }
    command(rec, 'locate')
    const where = await waitFor(rec, 'located', startAckMs)
    if (rec.state !== 'starting' || current !== rec) { if (rec.stopping) await rec.stopping; return { code: 200, body: { status: rec.state, recording: publicOf(rec) } } }
    if (!where) return fail(504, 'no-window-ack', 'no-window-ack')
    if (where.failed) return fail(422, 'refused', where.failed)
    // The process id comes from the Desk window itself (Services.appinfo.processID): never from the request, so no other app can be named.
    const firefoxPid = where.pid
    if (!Number.isInteger(firefoxPid) || firefoxPid <= 1) return fail(422, 'refused', 'no-firefox-pid')
    if (!await exists(recorderPath)) return fail(422, 'refused', 'recorder-unavailable')
    if (rec.state !== 'starting' || current !== rec) { if (rec.stopping) await rec.stopping; return { code: 200, body: { status: rec.state, recording: publicOf(rec) } } }
    rec.firefoxPid = firefoxPid
    // A user-started recording needs both: initiator 'user' with a one-time value in the start request (sent by the record button) AND
    // the same value in the Desk window's own report of its pending button press (located report 'userNonce'). An agent or local HTTP
    // start gets no microphone and no camera.
    rec.userInitiated = confirmUserStart(rec, where.userNonce)
    rec.fps = Math.min(WINDOW_CAPTURE.maxFps, Math.max(1, Math.round(Number.isFinite(body.fps) ? body.fps : WINDOW_CAPTURE.defaultFps)))
    const scale = Number.isFinite(body.scale) ? Math.min(WINDOW_CAPTURE.maxScale, Math.max(WINDOW_CAPTURE.minScale, body.scale)) : 1
    rec.maxMs = Math.min(2 * 60 * 60_000, Math.max(1000, Number.isFinite(body.maxMs) ? body.maxMs : 30 * 60_000))
    rec.startedAt = new Date(now()).toISOString(); rec.startedMs = now(); rec.maskRev = 0; rec.maskRevisions = []; rec.filterLog = []
    const file = path.join(dir, rec.fileName)
    try {
      const cleanRecDir = typeof dir === 'string' && !dir.includes('\0') ? path.resolve(dir) : null
      if (!cleanRecDir || await hasSymlinkAncestorAsync(cleanRecDir)) throw new Error('invalid recording dir')
      let existingRecDir = null
      try { existingRecDir = await fs.lstat(cleanRecDir) } catch (err) { if (err?.code !== 'ENOENT') throw err }
      if (existingRecDir && (existingRecDir.isSymbolicLink() || !existingRecDir.isDirectory())) throw new Error('symlink recording dir')
      if (!existingRecDir) await fs.mkdir(cleanRecDir, { recursive: true })
      if (await hasSymlinkAncestorAsync(cleanRecDir)) throw new Error('symlink recording dir')
      const recDirStat = await fs.lstat(cleanRecDir)
      if (recDirStat.isSymbolicLink() || !recDirStat.isDirectory()) throw new Error('symlink recording dir')
      await writeSidecar(rec)
    } catch { return fail(500, 'failed', 'sidecar-unwritable') }  // owner, runtime, node first
    if (rec.state !== 'starting' || current !== rec) {
      await writeSidecar(rec, { state: 'failed', endedAt: new Date(now()).toISOString(), stopReason: rec.stopReason ?? rec.error ?? 'bridge-closing', error: rec.error ?? 'bridge-closing' }).catch(() => {})
      if (rec.stopping) await rec.stopping
      return { code: 200, body: { status: rec.state, recording: publicOf(rec) } }
    }
    const initialMask = where.initialMask && typeof where.initialMask === 'object' ? where.initialMask : null
    const args = recorderArgs({ pid: firefoxPid, file, fps: rec.fps, maxMs: rec.maxMs, scale, userInitiated: rec.userInitiated, holdUntilMaskMs: initialMask ? MASK_HOLD_MS : 0, holdUntilFirstMask: isMaskHoldUntilFirstEnabled() })
    let proc
    try { proc = spawn(recorderPath, args, { stdio: ['pipe', 'pipe', 'pipe'] }) } catch {
      rec.error = 'capture-spawn-failed'
      await writeSidecar(rec, { state: 'failed', endedAt: new Date(now()).toISOString(), error: 'capture-spawn-failed' }).catch(() => {})
      return fail(422, 'refused', 'capture-spawn-failed')
    }
    rec.proc = proc; rec.stderr = ''; rec.stdoutBuf = ''
    proc.stderr?.on('data', d => { rec.stderr = (rec.stderr + d).slice(-600) })
    proc.stdout?.on('data', d => {
      rec.stdoutBuf += d
      if (rec.stdoutBuf.length > MAX_STDOUT_BUF_CHARS) {
        const lastNl = rec.stdoutBuf.lastIndexOf('\n')
        rec.stdoutBuf = lastNl >= 0 ? rec.stdoutBuf.slice(lastNl + 1) : rec.stdoutBuf.slice(-4096)
      }
      let nl
      while ((nl = rec.stdoutBuf.indexOf('\n')) >= 0) { const line = rec.stdoutBuf.slice(0, nl); rec.stdoutBuf = rec.stdoutBuf.slice(nl + 1); try { onRecorderEvent(rec, JSON.parse(line)) } catch {} }
    })
    proc.stdin?.on('error', () => {})
    // R2-M1: the initial mask goes to the tool's stdin right away (the tool reads stdin before its capture starts), not after 'started'.
    if (initialMask) pushMask(rec, initialMask.boxes, { fallback: initialMask.fallback === true, reason: initialMask.reason })
    rec.exited = new Promise(resolve => {
      const settle = info => { rec.exit ||= info; resolve(rec.exit); rec.waiters.recorder?.({ exited: true }) }
      proc.once('exit', (code, signal) => { settle({ code, signal }); if (rec.state === 'recording') { rec.stopReason ||= 'recorder-exited'; stopWindows(rec) } })
      proc.once('error', () => { if (alive(proc)) { try { proc.kill('SIGKILL') } catch {} } settle({ code: null, signal: 'spawn-error' }); if (rec.state === 'recording') { rec.stopReason ||= 'recorder-exited'; stopWindows(rec) } })
    })
    const early = await waitFor(rec, 'recorder', startupMs)
    if (rec.state !== 'starting' || current !== rec) {
      if (rec.stopping) await rec.stopping
      else if (!rec.exit && alive(proc)) { try { proc.kill('SIGKILL') } catch {} }
      return { code: 200, body: { status: rec.state, recording: publicOf(rec) } }
    }
    if (!early?.started) {
      if (alive(proc)) { try { proc.kill('SIGKILL') } catch {} }
      const reason = rec.recorderError || (early?.exited ? 'capture-failed' : 'capture-timeout')
      rec.error = reason + (rec.recorderDetail ? ': ' + rec.recorderDetail : rec.stderr ? ': ' + rec.stderr.trim().slice(0, 200) : '')
      await writeSidecar(rec, { state: 'failed', endedAt: new Date(now()).toISOString() }).catch(() => {})
      return fail(422, 'refused', reason)
    }
    rec.state = 'recording'
    command(rec, 'indicator', { on: true, display: rec.recorderInfo?.display ?? null, fps: rec.fps, scale })  // the text-free red dot is in the picture, so nothing records unseen; display/fps start the window mask producer
    emitSession(rec, 'started')
    await writeSidecar(rec).catch(() => {})
    if (rec.state !== 'recording' || current !== rec) {
      if (rec.stopping) await rec.stopping
      return { code: 200, body: { status: rec.state, recording: publicOf(rec) } }
    }
    rec.maxTimer = setTimer(() => { if (rec.state === 'recording') { rec.stopReason = 'max-length'; stopWindows(rec) } }, rec.maxMs + SCREEN_RECORDING_HTTP.graceMs)
    rec.maxTimer?.unref?.()
    return { code: 200, body: { status: 'recording', recording: publicOf(rec) } }
  }

  /** Boxes in display points: [{x, y, width, height}]. Forwarded to the recorder, which paints them black before encoding. */
  function setMask(boxes, meta = {}) {
    const rec = current
    if (!rec || rec.state !== 'recording') return false
    return pushMask(rec, boxes, meta)
  }
  /** 임시 이름 pushMask: writes one mask line to the tool (also before 'started', for the initial mask; round 20261215 P6S-a / R2-M1). */
  function pushMask(rec, boxes, meta = {}) {
    if (!rec || !rec.proc || !alive(rec.proc)) return false
    const fallback = meta?.fallback === true
    if (!fallback && !Array.isArray(boxes)) return false
    const n = v => typeof v === 'number' && Number.isFinite(v)
    let list = (Array.isArray(boxes) ? boxes : []).slice(0, 200).filter(b => b && [b.x, b.y, b.width, b.height].every(n) && b.width > 0 && b.height > 0).map(b => ({ x: b.x, y: b.y, w: b.width, h: b.height }))
    if (fallback && list.length === 0) {
      const d = rec.recorderInfo?.display
      const fw = d && n(d.width) && d.width > 0 ? Math.ceil(d.width) : FALLBACK_COVER_PT
      const fh = d && n(d.height) && d.height > 0 ? Math.ceil(d.height) : FALLBACK_COVER_PT
      list = [{ x: 0, y: 0, w: fw, h: fh }]
    }
    rec.maskRev = (rec.maskRev ?? 0) + 1
    const safeReason = typeof meta?.reason === 'string' ? meta.reason : (typeof meta?.reason === 'number' && Number.isFinite(meta.reason) ? String(meta.reason) : '')
    const entry = { revision: rec.maskRev, atMs: now() - rec.startedMs, boxes: list.length, ...(fallback ? { fallback: true, ...(safeReason ? { reason: safeReason.slice(0, 60) } : {}) } : {}) }
    rec.maskRevisions.push(entry); if (rec.maskRevisions.length > 200) rec.maskRevisions.splice(1, 1)
    try { rec.proc.stdin.write(JSON.stringify({ mask: list, rev: rec.maskRev }) + '\n') } catch { return false }
    return true
  }

  async function stopWindows(rec, reason) {
    if (rec.state === 'stopping' && rec.stopping) return rec.stopping
    rec.state = 'stopping'; rec.stopReason ||= reason || 'requested'
    rec.stopping = (async () => {
      clearTimer(rec.maxTimer)
      const waitExit = ms => new Promise(resolve => {
        let settled = false
        const timer = setTimer(() => { if (settled) return; settled = true; resolve(null) }, ms)
        rec.exited.then(value => { if (settled) return; settled = true; clearTimer(timer); resolve(value) })
      })
      if (!rec.exit && alive(rec.proc)) { try { rec.proc.stdin.write('q\n') } catch {} }
      if (!await waitExit(quitMs) && !rec.exit && alive(rec.proc)) { try { rec.proc.kill('SIGINT') } catch {} }
      if (!await waitExit(intMs) && !rec.exit && alive(rec.proc)) { try { rec.proc.kill('SIGKILL') } catch {}; rec.error ||= 'recorder-killed'; await waitExit(2000) }
      command(rec, 'indicator', { on: false })
      await hashSegments(rec)
      if (!(rec.exit && rec.exit.code === 0)) rec.error ||= rec.recorderError || `recorder-exit-${rec.exit?.code ?? rec.exit?.signal ?? 'unknown'}`
      await writeSidecar(rec, { endedAt: new Date(now()).toISOString(), stopReason: rec.stopReason, state: rec.error ? 'failed' : 'finished', error: rec.error ?? null }).catch(() => {})
      await finish(rec, { state: rec.error ? 'failed' : 'finished', error: rec.error ?? null })
    })()
    return rec.stopping
  }

  // 임시 이름 (round 20261215 R8BFIX): rec.finishing holds the in-flight finish() promise so closing() waits for it within its cap
  function finish(rec, info) {
    if (rec.finishing) return rec.finishing
    const p = (async () => {
      rec.info = info
      clearTimer(rec.maxTimer)
      rec.state = info?.state === 'finished' || info?.error == null ? 'finished' : 'failed'
      if (info?.error) { rec.state = 'failed'; rec.error = extractErrorText(info.error) || 'failed' }
      rec.verification = await verify({ dir, id: rec.id }).catch(error => ({ by: 'bridge', ok: false, error: (extractErrorText(error) || 'verify-failed').slice(0, 160) }))
      // Keep the check next to the sidecar so the file explains itself later.
      try {
        const sidecarPath = path.join(dir, `${rec.id}.json`)
        const fh = await fs.open(sidecarPath, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0))
        let sidecarRaw
        try { sidecarRaw = await fh.readFile('utf8') } finally { await fh.close() }
        const sidecar = JSON.parse(sidecarRaw)
        await writeSidecarAtomic(sidecarPath, JSON.stringify({ ...sidecar, verification: { recorder: sidecar.verification ?? null, bridge: rec.verification } }, null, 1))
      } catch {}
      if (rec.verification && rec.verification.ok === false && rec.state === 'finished') rec.state = 'failed', rec.error ||= `verify-${rec.verification.error || 'mismatch'}`
      last = rec
      emitSession(rec, 'stopped')
      rec.waiters.finished?.(true) // 임시 이름 (round 20261215 H0CWINFIX): lets closing() wait for a finish an HTTP stop is still doing
    })().finally(() => { if (rec.finishing === p) rec.finishing = null })
    rec.finishing = p
    return p
  }

  async function stop() {
    const rec = current
    if (!rec || !['recording', 'starting'].includes(rec.state)) return { code: 409, body: { status: 'not-recording', last: publicOf(last) } }
    if (rec.source === DEFAULT_SOURCE && !rec.proc) return { code: 409, body: { status: 'busy', reason: 'starting', recording: publicOf(rec) } }
    if (rec.source === DEFAULT_SOURCE) { await stopWindows(rec); return { code: 200, body: { status: rec.state, recording: publicOf(rec) } } }
    rec.state = 'stopping'
    clearTimer(rec.maxTimer)
    rec.waiters.started?.({ state: 'stopped' })
    const wait = waitFor(rec, 'stopped', stopAckMs)
    command(rec, 'stop', { reason: 'requested' })
    const ack = await wait
    if (!ack) { clearTimer(rec.maxTimer); rec.state = 'failed'; rec.error = 'no-stop-ack'; last = rec; emitSession(rec, 'stopped'); return { code: 504, body: { status: 'no-stop-ack', recording: publicOf(rec) } } }
    await finish(rec, ack.info)
    return { code: 200, body: { status: rec.state, recording: publicOf(rec) } }
  }

  /** The window's report. A stop the window made by itself (max length, app closing) is finished here too. */
  async function report(body) {
    const rec = current
    if (!rec || !body || typeof body !== 'object' || body.id !== rec.id) return false
    if (body.state === 'started') {
      if (rec.source !== 'window' || rec.state !== 'starting') return false
      rec.state = 'recording'; rec.startedMs = now(); rec.info = body.info ?? null; rec.userInitiated = confirmUserStart(rec, body.userNonce); rec.waiters.started?.({ state: 'started' }); emitSession(rec, 'started'); return true
    }
    if (body.state === 'located') {
      if (rec.source !== DEFAULT_SOURCE) return false
      rec.waiters.located?.({ geometry: body.geometry, pid: body.pid, initialMask: body.initialMask, userNonce: typeof body.userNonce === 'string' ? body.userNonce : null }); return true
    }
    if (body.state === 'mask') return rec.source === DEFAULT_SOURCE && setMask(body.boxes, { fallback: body.fallback === true, reason: body.reason })
    if (body.state === 'failed') { const reason = (extractErrorText(body.reason) || 'failed').slice(0, 60); rec.waiters.started?.({ state: 'failed', reason }); rec.waiters.located?.({ failed: reason }); return true }
    if (body.state === 'stopped') {
      if (rec.source !== 'window') return false
      if (rec.waiters.stopped) rec.waiters.stopped({ info: body.info })
      else if (rec.state === 'recording') { rec.state = 'stopping'; await finish(rec, body.info) }
      return true
    }
    return false
  }

  const snapshot = () => ({ status: current && ['starting', 'recording', 'stopping'].includes(current.state) ? current.state : 'idle', recording: publicOf(current && ['starting', 'recording', 'stopping'].includes(current.state) ? current : null), last: publicOf(last), dir })
  /** 임시 이름 (RECPATH): the folder of recording `id` for a module in this process, only for the current or last recording and only when that
   *  recording was started with the flag on (its broadcasts had no dir); otherwise null. */
  const dirOf = id => (typeof id === 'string' && id && [current, last].some(rec => rec?.id === id && rec.dirById === true) ? dir : null)

  async function handle(req, res, url) {
    if (url.pathname !== SCREEN_RECORDING_HTTP.base && !url.pathname.startsWith(`${SCREEN_RECORDING_HTTP.base}/`)) return false
    const reply = (code, body) => { if (!res.destroyed && !res.writableEnded) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'refused', reason: 'loopback-required' })
    if (!isOn()) return reply(404, { status: 'off' })
    const sub = url.pathname.slice(SCREEN_RECORDING_HTTP.base.length)
    if (sub === '' || sub === '/') {
      if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return reply(405, { status: 'refused', reason: 'get-required' }) }
      return reply(200, snapshot())
    }
    if (!['/start', '/stop', '/report'].includes(sub)) return reply(404, { status: 'unknown' })
    if (req.method !== 'POST') { res.setHeader('Allow', 'POST'); return reply(405, { status: 'refused', reason: 'post-required' }) }
    let body = {}
    if (sub !== '/stop') {
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reply(415, { status: 'refused', reason: 'json-required' })
      try { body = await readJsonBody(req, { maxBytes: SCREEN_RECORDING_HTTP.bodyBytes }) } catch { return reply(400, { status: 'invalid' }) }
    }
    if (sub === '/report') {
      if (checkOn()) { const refused = await checkReport(req, body); if (refused) { logReportRefusal(refused); noteReporterRefusal(body, refused); return reply(403, { status: 'refused', reason: refused }) } }
      return reply(await report(body) ? 200 : 409, { status: 'ok' })
    }
    if (sub === '/stop') { const r = await stop(); return reply(r.code, r.body) }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !START_KEYS.has(k))) return reply(400, { status: 'invalid', reason: 'unknown-field' })
    if (body.source !== undefined && ![DEFAULT_SOURCE, 'window'].includes(body.source)) return reply(400, { status: 'invalid', reason: 'source' })
    if (body.label !== undefined && (typeof body.label !== 'string' || !LABEL.test(body.label))) return reply(400, { status: 'invalid', reason: 'label' })
    if (body.initiator !== undefined && !INITIATORS.has(body.initiator)) return reply(400, { status: 'invalid', reason: 'initiator' })
    if (body.nonce !== undefined && (typeof body.nonce !== 'string' || !NONCE.test(body.nonce))) return reply(400, { status: 'invalid', reason: 'nonce' })
    for (const key of ['fps', 'scale', 'timesliceMs', 'maxMs']) if (body[key] !== undefined && !(typeof body[key] === 'number' && Number.isFinite(body[key]))) return reply(400, { status: 'invalid', reason: key })
    const r = await start(body)
    return reply(r.code, r.body)
  }
  /** The bridge is closing: a recording in progress is told to stop and finish its file (no hand-over contract exists).
   *  Round 20261215 P6S-a: the returned promise settles once the recorder has stopped, the sidecar is closed and the 'stopped' session
   *  event is sent (at most capMs; temporary name closingCapMs), so the bridge can await it before it closes the event stream. */
  async function closing({ capMs = closingCapMs } = {}) {
    const rec = current
    if (!rec) return
    if (rec.finishing) {
      let capTimer = null
      await Promise.race([Promise.resolve(rec.finishing).catch(() => {}), new Promise(resolve => { capTimer = setTimer(() => resolve(true), capMs) })])
      clearTimer(capTimer)
      if (rec.sessionStoppedEmitted) return
      emitSession(rec, 'stopped', { saved: false, reason: 'bridge-closing' })
      return
    }
    if (!['starting', 'recording', 'stopping'].includes(rec.state)) return
    if (rec.source !== DEFAULT_SOURCE) {
      // Round 20261215 H0CWINFIX: the window source also waits (at most capMs) for the window's own 'stopped' report and finishes through
      // finish(), which sends the 'stopped' session event before the bridge closes the event stream; with no report in time the event goes
      // out as not saved, as on the default path. A start the window has not confirmed yet (no 'started' event went out) only gets the stop.
      if (rec.state === 'starting') {
        rec.state = 'failed'
        rec.error ||= 'bridge-closing'
        last = rec
        rec.waiters.started?.({ state: 'failed', reason: 'bridge-closing' })
        command(rec, 'stop', { reason: 'bridge-closing' })
        return
      }
      rec.closingDepth = (rec.closingDepth || 0) + 1
      rec.closing = true
      try {
        const ownStop = rec.state === 'recording' // 임시 이름 (H0CWINFIX): false while an HTTP stop already waits for the report and calls finish()
        const done = ownStop ? (async () => {
          rec.state = 'stopping'
          const wait = waitFor(rec, 'stopped', capMs)
          command(rec, 'stop', { reason: 'bridge-closing' })
          const ack = await wait
          if (!ack) { clearTimer(rec.maxTimer); rec.state = 'failed'; rec.error ||= 'bridge-closing-timeout'; last = rec; return }
          await finish(rec, ack.info)
        })() : waitFor(rec, 'finished', capMs) // 임시 이름 (H0CWINFIX): the 'finished' waiter is called by finish() after its 'stopped' session event
        let capTimer = null
        const capped = await Promise.race([Promise.resolve(done).then(() => false, () => false), new Promise(resolve => { capTimer = setTimer(() => resolve(true), capMs) })])
        clearTimer(capTimer)
        if (capped) {
          clearTimer(rec.maxTimer)
          if (ownStop && rec.waiters.stopped) { rec.waiters.stopped(null); await Promise.resolve() }
          else if (!ownStop) rec.waiters.finished?.(null)
        }
      } finally {
        if (--rec.closingDepth <= 0) { rec.closingDepth = 0; rec.closing = false }
      }
      if (rec.sessionStoppedEmitted) return
      emitSession(rec, 'stopped', { saved: false, reason: 'bridge-closing' })
      return
    }
    if (!rec.proc) {
      rec.state = 'failed'
      rec.error ||= 'bridge-closing'
      last = rec
      rec.waiters.located?.({ failed: 'bridge-closing' })
      return
    }
    const done = stopWindows(rec, 'bridge-closing')
    let capTimer = null
    const capped = await Promise.race([Promise.resolve(done).then(() => false, () => false), new Promise(resolve => { capTimer = setTimer(() => resolve(true), capMs) })])
    clearTimer(capTimer)
    if (rec.sessionStoppedEmitted) return
    if (capped) await writeSidecar(rec, { endedAt: new Date(now()).toISOString(), stopReason: rec.stopReason, state: 'failed', error: rec.error || 'bridge-closing-timeout' }).catch(() => {})
    emitSession(rec, 'stopped', { saved: false, reason: 'bridge-closing' })
  }
  /** Round 20261215 EXITFIX (임시 이름: drain; called by the bridge only with EGDESK_GRACEFUL_EXIT=on): after closing() returned at its cap,
   *  a finish() (verify + sidecar rewrite) or a default-source stop may still be running (R8B L1 (b): a window report that came just
   *  before the cap). Waits for them at most capMs; resolves true when nothing was left running, false when the cap ended the wait. */
  async function drain({ capMs = 2000 } = {}) {
    const pending = [...new Set([current, last])].filter(Boolean).map(rec => rec.finishing || (rec.state === 'stopping' ? rec.stopping : null)).filter(Boolean)
    if (!pending.length) return true
    let capTimer = null
    const capped = await Promise.race([Promise.allSettled(pending).then(() => false), new Promise(resolve => { capTimer = setTimer(() => resolve(true), capMs) })])
    clearTimer(capTimer)
    return !capped
  }
  return { start, stop, report, snapshot, handle, closing, setMask, dirOf, drain }
}
