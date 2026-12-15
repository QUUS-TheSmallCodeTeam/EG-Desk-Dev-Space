// 임시 이름 (round 20261215 lane WHEEL3F): trackpad 3-finger drag -> element scroll, bridge side.
// Flag EGDESK_TRACKPAD_THREE_FINGER_SCROLL (임시 이름) is default off; only the exact value 'on' turns it on. Off: the route answers 404,
// nothing is spawned, the trackpad settings are not read, the capability key is absent.
// On: the window posts its own process id (POST /v1/trackpad-three-finger/window {pid}); the bridge checks over lsof that the sender of
// that request IS that Firefox process (same check as the recording report, egdesk-screen-recording.mjs createReportPeerIdentifier),
// spawns the native helper (helper-native/trackpad-three-finger, built by scripts/build-trackpad-three-finger.sh) with --pid, and
// forwards each start/move/end line as one SSE frame { type: 'trackpad.three-finger', phase, dx, dy, ... } on the window's existing
// /events stream (the stream the window already holds open: no new connection, no polling; one write per frame on loopback).
// GET /v1/trackpad-three-finger reports the helper state and the macOS trackpad gesture settings, read only with `defaults read`
// (the two trackpad domains). This module never writes any OS setting.
// Test path (only while the flag is on): EGDESK_TRACKPAD_THREE_FINGER_SIMULATE=<file> runs the helper in --simulate --front yes with that
// file as stdin (no device is opened); EGDESK_TRACKPAD_THREE_FINGER_HELPER=<path> overrides the helper binary.
import { spawn as nodeSpawn, execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { guardBridgeRequest, readJsonBody, sendJson } from './codex-bridge-http.mjs'
import { createReportPeerIdentifier } from './egdesk-screen-recording.mjs'

export const TRACKPAD_THREE_FINGER_FLAG = 'EGDESK_TRACKPAD_THREE_FINGER_SCROLL' // 임시 이름
export const TRACKPAD_THREE_FINGER_SIMULATE_ENV = 'EGDESK_TRACKPAD_THREE_FINGER_SIMULATE' // 임시 이름 (test path)
export const TRACKPAD_THREE_FINGER_HELPER_ENV = 'EGDESK_TRACKPAD_THREE_FINGER_HELPER' // 임시 이름
export const TRACKPAD_THREE_FINGER_EVENT = 'trackpad.three-finger' // 임시 이름
export const TRACKPAD_THREE_FINGER_HTTP = Object.freeze({ base: '/v1/trackpad-three-finger', bodyBytes: 1024 })
export const TRACKPAD_SETTINGS_DOMAINS = Object.freeze(['com.apple.AppleMultitouchTrackpad', 'com.apple.driver.AppleBluetoothMultitouch.trackpad'])
export const TRACKPAD_SETTINGS_KEYS = Object.freeze([
  'TrackpadThreeFingerVertSwipeGesture', // 2 = Mission Control / App Exposé with 3 fingers, 0 = not 3 fingers
  'TrackpadThreeFingerHorizSwipeGesture', // 2 = swipe between full-screen apps with 3 fingers, 1 = swipe between pages with 3 fingers, 0 = off
  'TrackpadThreeFingerDrag', // 1 = Accessibility "three finger drag" (3-finger movement becomes a left-button drag)
  'TrackpadThreeFingerTapGesture', // 2 = look up with a 3-finger tap (tap only; reported, not a drag conflict)
  'TrackpadFourFingerVertSwipeGesture',
  'TrackpadFourFingerHorizSwipeGesture',
])
const DEFAULT_HELPER = fileURLToPath(new URL('../.tmp/bin/egdesk-trackpad-three-finger', import.meta.url))

export const isTrackpadThreeFingerOn = (env = process.env) => env?.[TRACKPAD_THREE_FINGER_FLAG] === 'on'

/** `defaults read <domain>` text (old-style plist) -> { key: number } for the keys above. */
export function parseDefaultsDomain(text) {
  const out = {}
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*"?([A-Za-z0-9]+)"?\s*=\s*(-?\d+)\s*;\s*$/)
    if (m && TRACKPAD_SETTINGS_KEYS.includes(m[1])) out[m[1]] = Number(m[2])
  }
  return out
}

/** { domain: { key: number } | null } -> { ready, conflicts: [{ domain, key, value, meaning }], unknown: [domain/key] } */
export function assessTrackpadSettings(byDomain) {
  const conflicts = [], unknown = []
  for (const domain of TRACKPAD_SETTINGS_DOMAINS) {
    const values = byDomain?.[domain]
    if (!values) { unknown.push(`${domain}`); continue }
    const check = (key, bad, meaning) => {
      if (!Object.hasOwn(values, key)) { unknown.push(`${domain}/${key}`); return }
      if (bad(values[key])) conflicts.push({ domain, key, value: values[key], meaning })
    }
    check('TrackpadThreeFingerVertSwipeGesture', v => v !== 0, 'mission-control-or-app-expose-3-fingers')
    check('TrackpadThreeFingerHorizSwipeGesture', v => v !== 0, v => v)
    check('TrackpadThreeFingerDrag', v => v === 1, 'accessibility-three-finger-drag')
  }
  for (const c of conflicts) if (typeof c.meaning === 'function') c.meaning = c.value === 1 ? 'swipe-between-pages-3-fingers' : 'full-screen-apps-3-fingers'
  // A missing key is the macOS default, which for the vertical/horizontal swipe is the 3-finger gesture: not ready until it reads 0.
  const missingSwipe = unknown.some(u => /ThreeFinger(Vert|Horiz)SwipeGesture$/.test(u) || !u.includes('/'))
  return { ready: conflicts.length === 0 && !missingSwipe, conflicts, unknown }
}

function execText(bin, args, timeout = 2000) {
  return new Promise((resolve, reject) => execFile(bin, args, { timeout, maxBuffer: 1 << 20 }, (error, stdout) => error ? reject(error) : resolve(String(stdout))))
}

/** Reads (never writes) the two trackpad domains. run(bin, args) is injectable for tests. */
export async function readTrackpadSettings({ run = execText } = {}) {
  const byDomain = {}
  for (const domain of TRACKPAD_SETTINGS_DOMAINS) {
    try { byDomain[domain] = parseDefaultsDomain(await run('/usr/bin/defaults', ['read', domain])) } catch { byDomain[domain] = null }
  }
  return { byDomain, ...assessTrackpadSettings(byDomain) }
}

/** One helper stdout line -> a validated event, or null. */
export function parseHelperLine(line) {
  let obj
  try { obj = JSON.parse(String(line || '').trim()) } catch { return null }
  if (!obj || typeof obj !== 'object' || typeof obj.event !== 'string') return null
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  if (obj.event === 'move') {
    const dx = num(obj.dx), dy = num(obj.dy)
    if (dx === null || dy === null || Math.abs(dx) > 1000 || Math.abs(dy) > 1000) return null
    return { event: 'move', dx, dy, t: num(obj.t), ms: num(obj.ms) }
  }
  if (obj.event === 'start' || obj.event === 'end') return { event: obj.event, t: num(obj.t), ms: num(obj.ms), ...(obj.event === 'end' && typeof obj.reason === 'string' ? { reason: obj.reason.slice(0, 40) } : {}) }
  if (['ready', 'stopped', 'error'].includes(obj.event)) return { event: obj.event, reason: typeof obj.reason === 'string' ? obj.reason.slice(0, 60) : null, devices: num(obj.devices), mode: typeof obj.mode === 'string' ? obj.mode : null }
  return null
}

export function helperArgs({ pid, simulate = false }) {
  return simulate ? ['--simulate', '--front', 'yes', ...(pid ? ['--pid', String(pid)] : [])] : ['--pid', String(pid)]
}

/**
 * -> { handle(req, res, url), snapshot(), startFor(pid), stop(), closing() }
 * Injectable: env, broadcast(frame), spawn, exists(path), readSettings(), identifyPeer(req) -> { ok, pid }, readFile(path), now(), log(text).
 */
export function createTrackpadThreeFingerService({
  env = process.env, broadcast = () => {}, spawn = nodeSpawn, exists = p => fs.existsSync(p), readSettings = () => readTrackpadSettings(),
  identifyPeer = null, readFile = p => fs.readFileSync(p), now = () => Date.now(), log = text => console.log(`[egdesk-codex-bridge] ${text}`), port = 0,
} = {}) {
  const isOn = () => isTrackpadThreeFingerOn(env)
  let peerCheck = identifyPeer
  let child = null, childPid = null, forPid = null, state = 'idle', lastError = null, settings = null, settingsPending = null
  let seq = 0
  const counts = { start: 0, move: 0, end: 0, dropped: 0 }
  let lastLatencyMs = null

  const loadSettings = () => {
    if (!isOn()) return Promise.resolve(null)
    if (!settingsPending) {
      settingsPending = Promise.resolve().then(readSettings).then(s => {
        settings = s
        if (s && !s.ready) log(`trackpad 3-finger: macOS 3-finger gestures still active (${s.conflicts.map(c => `${c.key}=${c.value}`).join(', ') || 'default keys unset'}); the helper's events can be taken by the OS first`)
        return s
      }, () => { settings = { ready: false, conflicts: [], unknown: ['read-failed'] }; return settings })
    }
    return settingsPending
  }

  function onLine(line) {
    const ev = parseHelperLine(line)
    if (!ev) { counts.dropped++; return }
    if (ev.event === 'ready') { state = 'running'; return }
    if (ev.event === 'error') { lastError = ev.reason; state = 'error'; return }
    if (ev.event === 'stopped') { state = 'stopped'; return }
    counts[ev.event]++
    const ts = now()
    if (ev.ms !== null) lastLatencyMs = Math.max(0, ts - ev.ms)
    broadcast({ type: TRACKPAD_THREE_FINGER_EVENT, phase: ev.event, ...(ev.event === 'move' ? { dx: ev.dx, dy: ev.dy } : {}), ...(ev.reason ? { reason: ev.reason } : {}), seq: ++seq, ts })
  }

  function stop() {
    const c = child
    child = null; childPid = null; forPid = null
    if (state === 'running' || state === 'starting') state = 'stopped'
    if (c && c.exitCode == null && !c.killed) { try { c.stdin?.end?.() } catch {} try { c.kill('SIGTERM') } catch {} }
  }

  function startFor(pid) {
    if (!isOn()) return { started: false, reason: 'off' }
    if (!Number.isInteger(pid) || pid <= 1) return { started: false, reason: 'bad-pid' }
    if (child && forPid === pid && child.exitCode == null) return { started: false, reason: 'already-running', pid: childPid }
    stop()
    const simulateFile = env[TRACKPAD_THREE_FINGER_SIMULATE_ENV] || ''
    const bin = env[TRACKPAD_THREE_FINGER_HELPER_ENV] || DEFAULT_HELPER
    if (!exists(bin)) { state = 'missing'; lastError = 'helper-missing'; log(`trackpad 3-finger: helper not built (${bin}); run scripts/build-trackpad-three-finger.sh`); return { started: false, reason: 'helper-missing' } }
    let frames = null
    if (simulateFile) { try { frames = readFile(simulateFile) } catch { state = 'error'; lastError = 'simulate-file'; return { started: false, reason: 'simulate-file' } } }
    void loadSettings()
    let c
    try { c = spawn(bin, helperArgs({ pid, simulate: Boolean(simulateFile) }), { stdio: ['pipe', 'pipe', 'ignore'], shell: false, windowsHide: true }) } catch (error) { state = 'error'; lastError = 'spawn-failed'; return { started: false, reason: 'spawn-failed' } }
    child = c; childPid = c.pid ?? null; forPid = pid; state = 'starting'; lastError = null
    let buf = ''
    c.stdin?.on?.('error', () => {})
    c.stdout?.setEncoding?.('utf8')
    c.stdout?.on('data', chunk => {
      if (child !== c) return
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (child !== c) return; if (line.trim()) onLine(line) }
      if (buf.length > 65536) buf = ''
    })
    c.on?.('error', () => { if (child === c) { state = 'error'; lastError = 'spawn-failed'; child = null } })
    c.on?.('exit', code => { if (child === c) { child = null; childPid = null; if (state !== 'error') state = code === 0 ? 'stopped' : 'error'; if (code && !lastError) lastError = `exit-${code}` } })
    if (frames !== null) { try { c.stdin?.end?.(frames) } catch {} }
    return { started: true, pid: childPid }
  }

  function snapshot() {
    return { flag: isOn() ? 'on' : 'off', state, helperPid: childPid, firefoxPid: forPid, lastError, counts: { ...counts }, lastLatencyMs, settings, simulate: Boolean(env[TRACKPAD_THREE_FINGER_SIMULATE_ENV]) }
  }

  async function handle(req, res, url) {
    if (url.pathname !== TRACKPAD_THREE_FINGER_HTTP.base && !url.pathname.startsWith(`${TRACKPAD_THREE_FINGER_HTTP.base}/`)) return false
    const writable = () => Boolean(res && !res.destroyed && !res.writableEnded && !res.headersSent)
    const reply = (code, body) => { if (writable()) sendJson(res, code, body); return true }
    if (!guardBridgeRequest(req, port)) return reply(403, { status: 'refused', reason: 'loopback-required' })
    if (!isOn()) return reply(404, { status: 'off' })
    const sub = url.pathname.slice(TRACKPAD_THREE_FINGER_HTTP.base.length)
    if (sub === '' || sub === '/') {
      if (req.method !== 'GET') { if (writable()) res.setHeader?.('Allow', 'GET'); return reply(405, { status: 'refused', reason: 'get-required' }) }
      await loadSettings()
      return reply(200, snapshot())
    }
    if (sub !== '/window') return reply(404, { status: 'unknown' })
    if (req.method !== 'POST') { if (writable()) res.setHeader?.('Allow', 'POST'); return reply(405, { status: 'refused', reason: 'post-required' }) }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')) return reply(415, { status: 'refused', reason: 'json-required' })
    let body
    try { body = await readJsonBody(req, { maxBytes: TRACKPAD_THREE_FINGER_HTTP.bodyBytes }) } catch { return reply(400, { status: 'invalid' }) }
    const pid = body?.pid
    if (!Number.isInteger(pid) || pid <= 1 || Object.keys(body).some(k => k !== 'pid')) return reply(400, { status: 'invalid', reason: 'pid' })
    if (!peerCheck) peerCheck = createReportPeerIdentifier()
    let peer = null
    try { peer = await peerCheck(req) } catch { peer = null }
    if (!peer?.ok || peer.pid !== pid) return reply(403, { status: 'refused', reason: peer?.ok ? 'pid-mismatch' : (peer?.reason || 'reporter-check-failed') })
    const result = startFor(pid)
    return reply(200, { status: 'ok', ...result, state })
  }

  async function closing() { stop() }

  return { handle, snapshot, startFor, stop, closing, loadSettings }
}
