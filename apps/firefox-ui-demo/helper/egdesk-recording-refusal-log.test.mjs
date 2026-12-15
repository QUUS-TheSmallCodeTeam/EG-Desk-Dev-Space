import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { REPORT_CHECK, createScreenRecordingService } from './egdesk-screen-recording.mjs'

// Round 20261215 RECREFLOG (임시 이름: reportRefusalLog, logReportRefusal). With EGDESK_RECORDING_REPORT_CHECK on, a refused
// /v1/recording/report used to leave no trace: the HUD only said it could not find the window and the bridge only kept
// 'no-window-ack' (H0CW9 finding). Now each refusal reason goes to the bridge log, at most once per reason per 10 s, reason token only.
// The HTTP replies are unchanged; check off (and the F3WINGUARD skip) never logs.

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIREFOX = 4242, ATTACKER = 6666
const PROCS = { [FIREFOX]: { ok: true }, [ATTACKER]: { ok: false, reason: 'reporter-not-firefox' } }
const identify = async req => {
  const pid = req.socket.fakePid
  if (pid === 'odd') return { ok: false, reason: 'Odd Reason /Users/someone/path' }
  const p = PROCS[pid]
  return p ? { ...p, pid } : { ok: false, reason: 'reporter-not-found' }
}

function call(service, body, fakePid, port = 39612) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method: 'POST', url: '/v1/recording/report', headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json' },
    socket: { remoteAddress: '127.0.0.1', remotePort: 50000 + Math.floor(Math.random() * 9000), localPort: port, fakePid } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(t) { this.raw = t || ''; this.body = t ? JSON.parse(t) : null; this.writableEnded = true } }
  return service.handle(req, res, new URL('/v1/recording/report', `http://127.0.0.1:${port}`)).then(() => ({ status: res.status, body: res.body }))
}

function fixture(t, { check = true, platform = 'darwin', step = 100 } = {}) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'egd-recreflog-'))
  const logs = [], skipLogs = []
  let clock = 1_765_740_000_000
  const service = createScreenRecordingService({ enabled: () => true, broadcast: () => {}, dataDir, port: 39612, now: () => (clock += step),
    spawn: () => { throw new Error('no recorder spawn in this test') }, exists: async () => true, recorderPath: '/x/egdesk-screen-recorder',
    verify: async () => ({ by: 'bridge', ok: true }), reportCheck: () => check, identifyReporter: identify, platform,
    toolExists: p => p === REPORT_CHECK.lsof || p === REPORT_CHECK.ps, reportCheckLog: line => skipLogs.push(line), reportRefusalLog: line => logs.push(line) })
  t.after(async () => { try { await service.closing({ capMs: 200 }) } catch {} rmSync(dataDir, { recursive: true, force: true }) })
  return { service, logs, skipLogs, advance: ms => { clock += ms } }
}
const forged = { id: 'r1', state: 'located', geometry: {}, pid: ATTACKER, initialMask: null }

test('RECREFLOG check on: a refused report is logged once per reason per 10 s; the 403 reply is unchanged', async t => {
  const f = fixture(t)
  const a = await call(f.service, forged, ATTACKER)
  const b = await call(f.service, forged, ATTACKER)
  assert.deepEqual([a.status, a.body], [403, { status: 'refused', reason: 'reporter-not-firefox' }])
  assert.deepEqual([b.status, b.body], [403, { status: 'refused', reason: 'reporter-not-firefox' }])
  assert.deepEqual(f.logs, ['[egdesk-codex-bridge] recording report refused (reporter-not-firefox)'])
  const c = await call(f.service, forged, 9999)
  assert.deepEqual([c.status, c.body], [403, { status: 'refused', reason: 'reporter-not-found' }])
  assert.equal(f.logs.length, 2)
  assert.equal(f.logs[1], '[egdesk-codex-bridge] recording report refused (reporter-not-found)')
  f.advance(10_000)
  await call(f.service, forged, ATTACKER)
  assert.equal(f.logs.length, 3, 'the same reason is logged again after 10 s')
  assert.equal(f.logs[2], f.logs[0])
  assert.deepEqual(f.skipLogs, [], 'the F3WINGUARD skip log stays separate and silent on darwin with the tools present')
})

test('RECREFLOG: only a plain reason token is written (no pid, path or body); the reply still carries the original reason', async t => {
  const f = fixture(t)
  const r = await call(f.service, forged, 'odd')
  assert.equal(r.status, 403)
  assert.equal(r.body.reason, 'Odd Reason /Users/someone/path')
  assert.deepEqual(f.logs, ['[egdesk-codex-bridge] recording report refused (reporter-other)'])
  for (const line of f.logs) { assert.doesNotMatch(line, /\/Users|6666|4242|located/) }
})

test('RECREFLOG negative control: check off logs nothing and replies as before (no 403)', async t => {
  const f = fixture(t, { check: false })
  const r = await call(f.service, forged, ATTACKER)
  assert.notEqual(r.status, 403)
  assert.deepEqual(f.logs, [])
})

test('RECREFLOG: an accepted sender is not logged; the F3WINGUARD skip (win32, flag on) is not logged as a refusal', async t => {
  const f = fixture(t)
  const ok = await call(f.service, { ...forged, pid: FIREFOX }, FIREFOX)
  assert.notEqual(ok.status, 403)
  assert.deepEqual(f.logs, [])
  const w = fixture(t, { platform: 'win32' })
  const r = await call(w.service, forged, ATTACKER)
  assert.notEqual(r.status, 403)
  assert.deepEqual(w.logs, [])
})

test('RECREFLOG (static): the refusal log is called only in the refused /report branch, inside the check-on condition', () => {
  const src = readFileSync(path.join(HERE, 'egdesk-screen-recording.mjs'), 'utf8')
  assert.equal(src.match(/logReportRefusal\(/g)?.length, 1, 'one call site')
  // RECHUD (가) (임시 이름(승인 대기): noteReporterRefusal): the same refused branch also notes the reason on the starting recording, right after the log call
  assert.equal(src.match(/noteReporterRefusal\(/g)?.length, 1, 'one note call site')
  assert.match(src, /if \(checkOn\(\)\) \{ const refused = await checkReport\(req, body\); if \(refused\) \{ logReportRefusal\(refused\); noteReporterRefusal\(body, refused\); return reply\(403, \{ status: 'refused', reason: refused \}\) \} \}/)
  assert.match(src, /reportRefusalLog = line => console\.error\(line\) \/\* 임시 이름 \(round 20261215 RECREFLOG\) \*\//)
})
