/**
 * 임시 이름(승인 대기): Cycle AD Cross-Stack Live Adversarial E2E Regression Suite
 *
 * Pure-Node regression coverage for:
 *   Stack 1 — Terminal HTTP / Sessions / PTY Worker / Open-URL / Git-Facts / Command-Gate / Judge / State-Watch / System Resource Monitor / Resource Utilization
 *   Stack 2 — Browser URL-Policy / Task / Task-Memory / Task-Tool / Task-Turn / Steps-Channel / Choice-Reply / Change / Motion / Pointer
 *   Stack 3 — Memory-HTTP / Memory-Evidence / Flow-Talk / Show-Talk / Nunchi / Nunchi-Runtime / Turn-Memory / Open-Proposals / Open-Proposal-Items / Annotation & Plan Tool Providers
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTerminalHttpHandler } from './terminal-http.mjs'
import { TerminalSessionRegistry } from './terminal-sessions.mjs'
import { runTerminalPtyWorker } from './terminal-pty-worker.mjs'
import { createTerminalOpenUrl, normalizeOpenUrl } from './egdesk-terminal-open-url.mjs'
import { createGitTargetInspector } from './egdesk-terminal-git-facts.mjs'
import { assessCommand, classifyCommand } from './egdesk-terminal-command-gate.mjs'
import { enumerateLogBlocks, judgeTerminalState, pickRelevantBlocks, redactStructuredSecrets } from './egdesk-terminal-judge.mjs'
import { createTerminalRunWatch } from './egdesk-terminal-run-watch.mjs'
import { createTerminalStateWatch } from './egdesk-terminal-state-watch.mjs'
import { createSystemResourceMonitor } from './system-resource-monitor.mjs'
import { createLocalQuotaWindowStore, createResourceUtilizationHttpHandler } from './resource-utilization.mjs'

import { evaluateNavigation, sitePatternsFromInput } from './egdesk-browser-url-policy.mjs'
import { createBrowserTaskStore, entryWallFollowUp } from './egdesk-browser-task.mjs'
import { outcomeCandidate, priorFromMemory, safePath } from './egdesk-browser-task-memory.mjs'
import { validateTaskArgs } from './egdesk-browser-task-tool.mjs'
import { browserStepFor } from './egdesk-browser-task-turn.mjs'
import { BROWSER_STEP_FRAME_TYPE, browserStepFrame, createBrowserStepsChannel } from './egdesk-browser-steps-channel.mjs'
import { askChoiceReply, choiceListLine } from './egdesk-browser-choice-reply.mjs'
import { summarizeChange } from './egdesk-browser-change.mjs'
import { runRequestedMotion } from './egdesk-browser-motion.mjs'
import { planPointerPress, pointerFrame } from './egdesk-browser-pointer.mjs'

import { createMemoryEvidenceHttpHandler } from './egdesk-memory-http.mjs'
import { MemoryEvidenceStore } from './egdesk-memory-evidence.mjs'
import { buildMemoryFlow } from './egdesk-memory-flow-talk.mjs'
import { createMemoryShowTalk, memoryShowConcepts } from './egdesk-memory-show-talk.mjs'
import { judgeNunchi } from './egdesk-nunchi.mjs'
import { beginNunchi, nunchiEligible, settleNunchi } from './egdesk-nunchi-runtime.mjs'
import { judgeTurnWrite, triageTurn, writeCandidateOrder } from './egdesk-turn-memory.mjs'
import { proposalCandidates } from './egdesk-open-proposals.mjs'
import { createProposalOpenItems } from './egdesk-open-proposal-items.mjs'
import { createAnnotationToolProvider, normalizeAnnotationArguments } from './egdesk-annotation-tool-provider.mjs'
import { createPlanToolProvider } from './egdesk-plan-tool-provider.mjs'

const SECRET_AIZA = 'AIzaSyFakeSecretKey1234567890abcdef'
const SECRET_YA29 = 'ya29.a0FakeOauthTokenSecret1234567890'
const SECRET_SK = 'sk-proj-FakeOpenAiSecret1234567890abcd'
const SECRET_BEARER = 'Bearer top_secret_bearer_token_987654321'
const SECRET_COOKIE = 'Cookie: session_id=super_secret_cookie_val_999'
const SECRET_KO_NFD = `${'비밀번호'.normalize('NFD')}: myKoSecretPass999`
const SURROGATE_PAIR = '😀'

function makeTmp(t, prefix = 'egd-ad-test-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => { rmSync(dir, { recursive: true, force: true }) })
  return dir
}

function rawHttpExchange(port, requests) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    socket.setTimeout(3000)
    const chunks = []
    socket.on('data', d => chunks.push(d))
    socket.on('timeout', () => { socket.destroy(); resolve(Buffer.concat(chunks).toString('utf8')) })
    socket.on('error', err => {
      if (chunks.length) resolve(Buffer.concat(chunks).toString('utf8'))
      else reject(err)
    })
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    socket.on('connect', async () => {
      try {
        for (const reqText of requests) {
          if (socket.destroyed) break
          socket.write(reqText)
          await new Promise(r => setTimeout(r, 30))
        }
        if (!socket.destroyed) socket.end()
      } catch {}
    })
  })
}

async function startServer(t, handler) {
  const server = http.createServer(async (req, res) => {
    let url
    try { url = new URL(req.url, `http://127.0.0.1:${server.address().port}`) } catch { url = null }
    const handled = await handler(req, res, url)
    if (!handled && !res.writableEnded) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end('{"ok":false,"code":"NOT_FOUND"}')
    }
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const close = () => new Promise(r => server.close(r))
  t.after(close)
  return { server, port: server.address().port, close }
}

// =============================================================================
// STACK 1 — Terminal HTTP / Sessions / PTY Worker / Open-URL / Git-Facts / Command-Gate / Judge / Watch / Resource
// =============================================================================

test('S1-01/02/03/04 terminal-http: 405 Allow, unexpected query rejection, error code/secret sanitization, __proto__, 413 keep-alive close', async t => {
  const registry = new TerminalSessionRegistry()
  const factory = {
    catalog: () => ({ ok: true, shells: [] }),
    create: async () => {
      throw Object.assign(new Error(`boom ${SECRET_AIZA} ${SECRET_KO_NFD}`), {
        code: `INTERNAL_${SECRET_SK}`,
        httpStatus: Number.NaN,
      })
    },
  }
  let portRef = 0
  const handler = createTerminalHttpHandler({ registry, factory, port: () => portRef })
  const srv = await startServer(t, handler)
  portRef = srv.port

  // 405 + Allow headers
  const r405Get = await fetch(`http://127.0.0.1:${srv.port}/terminal/shells`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  assert.equal(r405Get.status, 405)
  assert.equal(r405Get.headers.get('allow'), 'GET')

  const r405Post = await fetch(`http://127.0.0.1:${srv.port}/terminal/spawn`, { method: 'GET' })
  assert.equal(r405Post.status, 405)
  assert.equal(r405Post.headers.get('allow'), 'POST')

  // Unexpected query strings rejected
  assert.equal((await fetch(`http://127.0.0.1:${srv.port}/terminal/shells?evil=1`)).status, 400)
  assert.equal((await fetch(`http://127.0.0.1:${srv.port}/terminal/spawn?evil=1`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })).status, 400)

  // Host / Origin guard
  const hostileHost = await rawHttpExchange(srv.port, [
    `GET /terminal/shells HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n`,
  ])
  assert.match(hostileHost, /HTTP\/1\.1 403 /i)

  // __proto__ payload rejected without polluting Object.prototype
  const rProto = await fetch(`http://127.0.0.1:${srv.port}/terminal/spawn`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"__proto__":{"polluted":true}}',
  })
  assert.equal(rProto.status, 400)
  assert.equal(({}).polluted, undefined)

  // Error code sanitization, bounded status, zero secret echo
  const rErr = await fetch(`http://127.0.0.1:${srv.port}/terminal/spawn`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  })
  const errText = await rErr.text()
  assert.equal(rErr.status, 500)
  assert.ok(!errText.includes(SECRET_AIZA))
  assert.ok(!errText.includes(SECRET_SK))
  assert.ok(!errText.includes('myKoSecretPass999'))

  // 413 keep-alive Connection: close prevents desync
  const big = JSON.stringify({ sessionId: 's1', data: 'A'.repeat(70000) })
  const wire = await rawHttpExchange(srv.port, [
    `POST /terminal/write HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nContent-Type: application/json\r\nContent-Length: ${big.length}\r\nConnection: keep-alive\r\n\r\n${big.slice(0, 1000)}`,
    `GET /terminal/shells HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nConnection: close\r\n\r\n`,
  ])
  assert.match(wire, /HTTP\/1\.1 413 /i)
  assert.match(wire, /Connection:\s*close/i)
})

test('S1-05/06 egdesk-terminal-open-url: dangerous schemes, controls, surrogates, metadata/private IPs, symlink ancestor, invalid port', t => {
  const tmpRoot = makeTmp(t)
  const badUrls = [
    'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,<h1>x</h1>',
    'ssh://user@host/', 'chrome://settings', 'about:blank',
    'https://example.com/a\r\nb', 'https://example.com/\u0085x',
    'https://example.com/\uD800bad', 'https://allowed.com@evil.com/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://0.0.0.0/',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]
  for (const u of badUrls) {
    assert.equal(normalizeOpenUrl(u), null, `expected null for ${u}`)
  }
  assert.equal(normalizeOpenUrl('https://example.com/ok'), 'https://example.com/ok')

  const realTarget = path.join(tmpRoot, 'openurl-real')
  const symAnc = path.join(tmpRoot, 'openurl-sym')
  mkdirSync(realTarget, { recursive: true })
  symlinkSync(realTarget, symAnc)
  assert.throws(() => createTerminalOpenUrl({ dir: path.join(symAnc, 'child'), port: 39218, write: true }).install())
  assert.throws(() => createTerminalOpenUrl({ dir: path.join(tmpRoot, 'badport'), port: '39218/evil#', write: false }).envFor('term-1'))
})

test('S1-07/08/09 egdesk-terminal-git-facts: hostile .git/config fsmonitor RCE blocked, trailing-slash symlink dirs, symlinked repo + NFD Korean, NaN limits', async t => {
  const tmpRoot = makeTmp(t)

  // Hostile core.fsmonitor RCE defense
  const repoDir = path.join(tmpRoot, 'hostile-git-repo')
  const pwnFile = path.join(tmpRoot, 'fsmonitor-pwned')
  const hookScript = path.join(tmpRoot, 'fsmon.sh')
  writeFileSync(hookScript, `#!/bin/sh\ntouch "${pwnFile}"\n`)
  chmodSync(hookScript, 0o700)
  mkdirSync(repoDir, { recursive: true })
  execFileSync('git', ['-C', repoDir, 'init', '-q'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.email', 'a@b.c'])
  execFileSync('git', ['-C', repoDir, 'config', 'user.name', 'A'])
  writeFileSync(path.join(repoDir, 'a.txt'), 'hello\n')
  execFileSync('git', ['-C', repoDir, 'add', 'a.txt'])
  execFileSync('git', ['-C', repoDir, 'commit', '-q', '-m', 'init'])
  writeFileSync(path.join(repoDir, '.git/config'),
    `${readFileSync(path.join(repoDir, '.git/config'), 'utf8')}\n[core]\n\tfsmonitor = ${hookScript}\n`)

  const inspect = createGitTargetInspector()
  const hostileOut = await inspect({ cwd: repoDir, paths: [path.join(repoDir, 'a.txt')] })
  assert.equal(existsSync(pwnFile), false, 'hostile .git/config core.fsmonitor must never execute')
  assert.equal(hostileOut.targets[path.join(repoDir, 'a.txt')]?.unknown, true)

  // Trailing-slash symlink dir (symDir/, symDir/.) + symlinked repo + NFD Korean filename
  const realRepo = path.join(tmpRoot, 'real-git-repo')
  const outsideDir = path.join(tmpRoot, 'outside-dir')
  const linkRepo = path.join(tmpRoot, 'link-git-repo')
  mkdirSync(realRepo, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })
  writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside')
  execFileSync('git', ['-C', realRepo, 'init', '-q'])
  execFileSync('git', ['-C', realRepo, 'config', 'user.email', 'test@example.com'])
  execFileSync('git', ['-C', realRepo, 'config', 'user.name', 'Test'])
  writeFileSync(path.join(realRepo, '문서.txt'.normalize('NFC')), 'korean')
  execFileSync('git', ['-C', realRepo, 'add', '문서.txt'])
  execFileSync('git', ['-C', realRepo, 'commit', '-q', '-m', 'init'])
  symlinkSync(outsideDir, path.join(realRepo, 'symDir'))
  symlinkSync(realRepo, linkRepo)

  const slashKey = `${path.join(realRepo, 'symDir')}/`
  const dotKey = path.join(realRepo, 'symDir', '.')
  const symRes = await inspect({ cwd: realRepo, paths: [slashKey, dotKey] })
  assert.equal(symRes.targets[slashKey]?.outsideCwd, true)
  assert.equal(symRes.targets[slashKey]?.kind, 'other')
  assert.equal(symRes.targets[dotKey]?.outsideCwd, true)
  assert.equal(symRes.targets[dotKey]?.kind, 'other')

  const nfdKey = path.join(linkRepo, '문서.txt'.normalize('NFD'))
  const linkRes = await inspect({ cwd: linkRepo, paths: [nfdKey] })
  assert.equal(linkRes.targets[nfdKey]?.trackedFiles, 1)

  // NaN / Infinity / negative limits fail-closed
  const calls = []
  const boundedInspect = createGitTargetInspector({
    execFile: (_f, _args, opts, cb) => { calls.push(opts); cb(null, '') },
    lstat: async () => ({ isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false }),
    realpath: async p => p,
    limits: { paths: Number.POSITIVE_INFINITY, timeoutMs: Number.NaN, maxBuffer: -5 },
  })
  const manyPaths = Array.from({ length: 20 }, (_, i) => `/work/app/f${i}.txt`)
  const boundedRes = await boundedInspect({ cwd: '/work/app', paths: manyPaths })
  assert.ok(Object.keys(boundedRes.targets).length <= 8)
  assert.ok(calls.every(o => Number.isSafeInteger(o.timeout) && o.timeout > 0 && Number.isSafeInteger(o.maxBuffer) && o.maxBuffer > 0))
})

test('S1-10/11/12 egdesk-terminal-command-gate + judge + state-watch + sessions: git -c injections, pre-aborted AbortSignal, Cookie/direct secret redaction, NaN limits/clocks', async () => {
  const injections = [
    `git -c 'filter.a=b.clean=rm -rf /' status`,
    `git -c 'credential.https://example.com.helper=!sh -c id' fetch`,
    `git -c 'pager.status=sh -c id' status`,
    `git -c 'include.path=/tmp/evil.gitconfig' status`,
    `git -c 'core.gitProxy=sh -c id' fetch`,
    `git -c 'core.alternateRefsCommand=sh -c id' status`,
  ]
  for (const cmd of injections) {
    const out = classifyCommand(cmd, { cwd: '/work/app' })
    assert.equal(out.destructive, true, `expected destructive for ${cmd}`)
    assert.ok(out.floor.length > 0, `expected floor for ${cmd}`)
  }

  // Pre-aborted AbortSignal skips client.decide
  const ac = new AbortController()
  ac.abort()
  let calls = 0
  const client = { decide: async () => { calls++; return { answers: {} } } }
  const egress = { allows: () => true }
  await assessCommand({ command: 'rm -rf dist', cwd: '/work/app', mode: 'on', client, egress, signal: ac.signal })
  await judgeTerminalState({ tail: 'error happened\nstill waiting', alive: true, quietMs: 5000, mode: 'on', client, egress, signal: ac.signal })
  await pickRelevantBlocks({ blocks: [{ id: 'b1', text: 'FAIL test' }], mode: 'on', client, egress, signal: ac.signal })
  assert.equal(calls, 0)

  // Direct pickRelevantBlocks secret scrubbing + Cookie redaction
  let sent = ''
  await pickRelevantBlocks({
    blocks: [{ id: 'b1', text: `FAIL ${SECRET_AIZA} ${SECRET_COOKIE} ${SECRET_KO_NFD}` }],
    mode: 'on',
    client: { decide: async req => { sent = JSON.stringify(req); return { answers: {} } } },
    egress,
  })
  assert.ok(!sent.includes(SECRET_AIZA))
  assert.ok(!sent.includes('super_secret_cookie_val_999'))
  assert.ok(!sent.includes('myKoSecretPass999'))
  assert.ok(!redactStructuredSecrets(`HTTP header ${SECRET_COOKIE}`).includes('super_secret_cookie_val_999'))

  // NaN / Infinity limits and NaN clocks fail closed
  const blocks = enumerateLogBlocks(
    Array.from({ length: 15 }, (_, i) => `Error: ${i}`).join('\n\n'),
    { blocks: Number.NaN, lineChars: Number.NaN, blockChars: -1 },
  )
  assert.ok(blocks.length <= 12)
  const picked = await pickRelevantBlocks({
    blocks: Array.from({ length: 10 }, (_, i) => ({ id: `b${i}`, text: 'FAIL x', failureMarker: true })),
    mode: 'off',
    limits: { picked: Number.POSITIVE_INFINITY, pickedChars: Number.NaN },
  })
  assert.ok(picked.blocks.length <= 4)

  const rw = createTerminalRunWatch()
  const sw = createTerminalStateWatch({ runWatch: rw, flag: () => 'advisory', now: () => Number.NaN })
  sw.observeOutput('term-nan', 'hello\n')
  const facts = sw.terminalFacts()
  assert.equal(facts.length, 1)
  assert.ok(facts[0].runningMs === null || (Number.isFinite(facts[0].runningMs) && facts[0].runningMs >= 0))
  assert.ok(facts[0].quietMs === null || (Number.isFinite(facts[0].quietMs) && facts[0].quietMs >= 0))
  const beat = await sw.beat('term-nan')
  assert.ok(beat === null || Number.isFinite(beat.at))
  sw.close()

  const regNan = new TerminalSessionRegistry({
    maxOutputBytes: Number.NaN, maxExitReceipts: Number.NaN,
    detachedTtlMs: Number.NaN, maxDetached: Number.NaN, now: () => Number.NaN,
  })
  assert.ok(Number.isSafeInteger(regNan.maxOutputBytes) && regNan.maxOutputBytes > 0)
  assert.ok(Number.isSafeInteger(regNan.maxDetached) && regNan.maxDetached >= 0)
})

test('S1-13 system-resource-monitor + terminal-pty-worker: faulted clock fails closed, fast close on hung counters, worker dispose cleanup', async t => {
  const tmpRoot = makeTmp(t)
  let networkStarted = false
  const mon = createSystemResourceMonitor({
    profilePath: tmpRoot,
    monotonicNow: () => { throw new Error('clock fault') },
    now: () => Number.NaN,
    minIntervalMs: Number.NaN,
    maxCounterGapMs: Number.NaN,
    readDisk: async () => ({ bsize: 1n, blocks: 100n, bfree: 50n }),
    readNetwork: () => { networkStarted = true; return new Promise(() => {}) },
    readDiskIo: () => new Promise(() => {}),
    diskTimeoutMs: 5000,
  })
  const pending = mon.sample()
  pending.catch(() => {})
  await new Promise(r => setTimeout(r, 20))
  assert.equal(networkStarted, true)
  mon.close()
  const settled = await Promise.race([
    pending.then(v => ({ ok: true, v }), err => ({ ok: false, err })),
    new Promise(r => setTimeout(() => r({ hung: true }), 250)),
  ])
  assert.equal(settled.ok, true)
  assert.equal(settled.v.cpu.status, 'unavailable')
  assert.equal(settled.v.network.status, 'unavailable')

  // terminal-pty-worker dispose clears parent and native error listeners
  const fakeParent = new EventEmitter()
  fakeParent.connected = true
  fakeParent.send = (_msg, cb) => cb?.(null)
  fakeParent.exit = () => {}
  const fakeNative = new EventEmitter()
  fakeNative.onData = () => ({ dispose() {} })
  fakeNative.onExit = () => ({ dispose() {} })
  fakeNative.kill = () => {}
  const worker = runTerminalPtyWorker({
    parent: fakeParent,
    platform: 'win32',
    release: '10.0.22621',
    resolveShell: () => ({ id: 'cmd', executable: 'C:\\Windows\\System32\\cmd.exe', args: ['/D'] }),
    loadPty: async () => ({ spawn: () => fakeNative }),
  })
  fakeParent.emit('message', { v: 1, type: 'init', cwd: 'C:\\work', env: {}, shellId: 'cmd', cols: 80, rows: 24 })
  await new Promise(r => setTimeout(r, 20))
  worker.dispose()
  assert.equal(fakeParent.listenerCount('message'), 0)
  assert.equal(fakeNative.listenerCount('error'), 0)
})

test('S1-14 resource-utilization HTTP & quota store: symlink ancestor, dynamic port, 405 Allow, secret scrubbing in 400/404', async t => {
  const tmpRoot = makeTmp(t)
  const realQ = path.join(tmpRoot, 'quota-real')
  const symQ = path.join(tmpRoot, 'quota-sym')
  mkdirSync(realQ, { recursive: true })
  symlinkSync(realQ, symQ)
  assert.throws(() => {
    const qs = createLocalQuotaWindowStore({ dataDir: path.join(symQ, 'nested') })
    qs.upsert({ provider: 'codex', window: '5h', usedRatio: 0.2 })
  })

  const quotaStore = createLocalQuotaWindowStore({ dataDir: path.join(tmpRoot, 'quota-ok') })
  let portRef = 0
  const handler = createResourceUtilizationHttpHandler({ port: () => portRef, quotaStore })
  const srv = await startServer(t, handler)
  portRef = srv.port

  const r1 = await fetch(`http://127.0.0.1:${srv.port}/v1/resource-utilization`, { method: 'POST' })
  assert.equal(r1.status, 405)
  assert.equal(r1.headers.get('allow'), 'GET')

  const r2 = await fetch(`http://127.0.0.1:${srv.port}/v1/resource-utilization/quotas`, { method: 'DELETE' })
  assert.equal(r2.status, 405)
  assert.equal(r2.headers.get('allow'), 'GET, POST')

  const r3 = await fetch(`http://127.0.0.1:${srv.port}/v1/resource-utilization/quotas/q1`, { method: 'GET' })
  assert.equal(r3.status, 405)
  assert.equal(r3.headers.get('allow'), 'DELETE')

  const r400 = await fetch(`http://127.0.0.1:${srv.port}/v1/resource-utilization/quotas`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ quotas: [], [SECRET_AIZA]: true }),
  })
  assert.ok(!(await r400.text()).includes(SECRET_AIZA))

  const r404 = await fetch(`http://127.0.0.1:${srv.port}/v1/resource-utilization/quotas/${encodeURIComponent(SECRET_SK)}`, { method: 'DELETE' })
  assert.ok(!(await r404.text()).includes(SECRET_SK))
})

// =============================================================================
// STACK 2 — Browser URL-Policy / Task / Task-Memory / Task-Tool / Task-Turn / Steps / Choice / Change / Motion / Pointer
// =============================================================================

test('S2-01 egdesk-browser-url-policy: IPv4-mapped IPv6 blocklist bypass, non-canonical IPv4, metadata/unspecified IPs, controls, surrogates, schemes, userinfo', () => {
  const from = { fromUrl: 'http://example.test/' }
  const d1 = evaluateNavigation('http://[::ffff:127.0.0.1]/admin', { scope: 'any-web', block: ['127.0.0.1'] }, from)
  assert.equal(d1.allowed, false)
  assert.equal(d1.reason, 'blocked-host')

  const d2 = evaluateNavigation('http://[::ffff:169.254.169.254]/latest/meta-data/', { scope: 'any-web', block: ['169.254.169.254'] }, from)
  assert.equal(d2.allowed, false)

  const d3 = evaluateNavigation('http://127.0.0.1/admin', { scope: 'any-web', block: ['[::ffff:127.0.0.1]'] }, from)
  assert.equal(d3.allowed, false)

  for (const u of [
    'http://0x7f000001/', 'http://0177.0.0.1/', 'http://2130706433/',
    'http://0.0.0.0/', 'http://169.254.169.254/latest/meta-data/', 'http://[::ffff:169.254.169.254]/',
    'https://example.test/\uD800bad', 'https://example.test/\u0085bad',
    'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd',
    'blob:https://a.test/1', 'about:blank', 'chrome://settings', 'resource://gre/',
  ]) {
    assert.equal(evaluateNavigation(u, { scope: 'any-web' }, from).allowed, false, `expected blocked for ${u}`)
  }

  const dUser = evaluateNavigation('https://allowed.com@evil.com/', { scope: 'allow-list', allow: ['allowed.com'] }, from)
  assert.equal(dUser.allowed, false)
  assert.equal(dUser.reason, 'credentials-in-url')
  assert.equal(sitePatternsFromInput('https://allowed.com@evil.com/').ok, false)
})

test('S2-02/03/04/05/06 browser task stack: secret scrubbing, cross-board scope isolation, __proto__, surrogate-safe slicing, NaN clocks/coords, pre-aborted signal, zero leaked listeners', async () => {
  // Task memory secret scrubbing + cross-board scope isolation
  const cand = outcomeCandidate({
    taskId: 'bt_0123456789ab',
    goal: `로그인 ${SECRET_AIZA} ${SECRET_SK} ${SECRET_BEARER} ${SECRET_KO_NFD}`,
    host: 'shop.example.test',
    outcome: { status: 'done' },
    resolved: [{ asked: 'choice_needed', chose: `계정 ${SECRET_YA29}`, at: `/token/${SECRET_YA29}/ok` }],
    trail: [{ op: 'open', label: `메뉴 ${SECRET_COOKIE}`, from: `/u/${SECRET_YA29}`, to: '/ok' }],
    now: 1700000000000,
  })
  assert.ok(cand)
  for (const s of [SECRET_AIZA, SECRET_SK, 'top_secret_bearer_token_987654321', 'myKoSecretPass999', SECRET_YA29, 'super_secret_cookie_val_999']) {
    assert.ok(!cand.text.includes(s), `secret leaked in outcomeCandidate: ${s}`)
  }
  assert.ok(!safePath(`/api/${SECRET_YA29}/view`).includes(SECRET_YA29))

  const prior = priorFromMemory([{
    id: 'browser-task/bt_0123456789ab',
    provenance: { kind: 'agent_note' },
    scope: 'board:A',
    body: outcomeCandidate({ taskId: 'bt_0123456789ab', goal: '조회', host: 'shop.example.test', outcome: { status: 'done' }, now: 1700000000000 }).text,
  }], { scope: { allowedScopes: ['board:B'] }, hosts: ['shop.example.test'] })
  assert.equal(prior, null)

  // Task tool __proto__ / constructor / lone surrogate rejection
  const protoPayload = JSON.parse('{"goal":"search","values":{"__proto__":"evil","constructor":"evil"}}')
  assert.notEqual(validateTaskArgs(protoPayload), null)
  assert.notEqual(validateTaskArgs({ goal: 'hi\uD800' }), null)

  // Task turn + steps channel surrogate safety, NaN/throwing clock, clean disconnect teardown
  const step = browserStepFor({ taskId: 'bt_1', seq: 1, op: 'open', target: 'a'.repeat(59) + SURROGATE_PAIR + 'z', ok: true }, { clientThreadId: 'room-1' })
  assert.ok(step && step.target.isWellFormed())
  assert.ok(Number.isFinite(browserStepFrame({ clientThreadId: 'room-1', taskId: 'bt_1', seq: 1, op: 'navigate', ok: true }, { now: () => Number.NaN })?.ts))
  assert.ok(Number.isFinite(browserStepFrame({ clientThreadId: 'room-1', taskId: 'bt_1', seq: 1, op: 'navigate', ok: true }, { now: () => { throw new Error('boom') } })?.ts))

  const frames = []
  const chan = createBrowserStepsChannel({ mode: () => 'on', broadcast: f => frames.push(f), now: () => Number.NaN })
  assert.equal(chan.publish({ clientThreadId: 'room-1', taskId: 'bt_1', seq: 1, op: 'navigate', ok: true }, 'run-real'), true)
  assert.equal(frames.length, 1)
  assert.ok(Number.isFinite(frames[0].ts))
  const forged = chan.gate({ type: BROWSER_STEP_FRAME_TYPE, clientThreadId: 'room-1', taskId: 'bt_1', seq: 2, op: 'navigate', ok: true, runId: 'run-spoofed' })
  assert.equal(forged?.runId, undefined)

  // Task store NaN clock + entryWallFollowUp pre-aborted signal
  const taskStore = createBrowserTaskStore({ now: () => Number.NaN })
  const created = taskStore.create({ clientThreadId: 'room-1', cardId: 'card-1', goal: '확인' })
  assert.ok(Number.isFinite(created.createdAt))
  const ac = new AbortController()
  ac.abort()
  let wallCalls = 0
  const wall = await entryWallFollowUp({
    message: '로그인해줘',
    client: { decide: async () => { wallCalls++; return {} } },
    signal: ac.signal,
  })
  assert.equal(wall, null)
  assert.equal(wallCalls, 0)

  // Choice reply surrogate safety, NaN maxChars, pre-aborted signal
  const line = choiceListLine('a'.repeat(9) + SURROGATE_PAIR + 'z', ['A', 'B'], { maxChars: 10 })
  assert.ok(line.isWellFormed())
  assert.ok(choiceListLine('hello', ['A', 'B'], { maxChars: Number.NaN }).startsWith('hello'))
  let choiceCalls = 0
  const choiceRes = await askChoiceReply({
    message: '1번', candidates: ['A', 'B'],
    client: { decide: async () => { choiceCalls++; return {} } },
    signal: ac.signal, timeoutMs: Number.NaN,
  })
  assert.equal(choiceRes, null)
  assert.equal(choiceCalls, 0)

  // Motion pre-aborted signal atEdge, change NaN scroll/viewport, pointer NaN
  let finishArgs = null
  await runRequestedMotion({
    motion: 'top',
    observed: { observationId: 'o1', snapshot: { url: 'https://a.test', documentId: 'd1', revision: 1, scroll: { y: 0, maxY: 100 } } },
    cardId: 'c1',
    callTool: async () => { throw new Error('must not run') },
    act: async () => { throw new Error('must not run') },
    entry: {},
    finish: (status, extra) => { finishArgs = { status, extra }; return finishArgs },
    signal: ac.signal,
  })
  assert.equal(finishArgs?.status, 'aborted')

  const diff = summarizeChange(
    { interactiveElements: [], viewport: { width: Number.NaN, height: 800, devicePixelRatio: 1 }, scroll: { x: Number.NaN, y: 0 } },
    { interactiveElements: [], viewport: { width: Number.NaN, height: 800, devicePixelRatio: 1 }, scroll: { x: Number.NaN, y: 0 } },
    'e1',
  )
  assert.equal(diff.viewport, false)
  assert.equal(diff.scrolled, false)
  assert.equal(pointerFrame({ documentId: 'd1', revision: 1, viewport: { width: Number.NaN, height: 600, devicePixelRatio: 1 }, scroll: { x: 0, y: 0 } }), null)
  assert.equal(planPointerPress({ observed: null, live: null, bounds: { x: Number.POSITIVE_INFINITY, y: 0, width: 10, height: 10 } }).ok, false)
})

// =============================================================================
// STACK 3 — Memory-HTTP / Evidence / Flow / Show / Nunchi / Turn-Memory / Proposals / Annotation & Plan Providers
// =============================================================================

test('S3-01 egdesk-memory-http + egdesk-memory-evidence: dynamic port, 405 Allow: POST, hostile Host, 413 keep-alive close, symlink ancestor dataDir', async t => {
  const tmpRoot = makeTmp(t)
  let portRef = 0
  const handler = createMemoryEvidenceHttpHandler({
    port: () => portRef,
    ensureAuth: async () => true,
    resolveDm: async () => null,
    captures: {},
    getEvidence: async () => null,
  })
  const srv = await startServer(t, handler)
  portRef = srv.port

  const r405 = await fetch(`http://127.0.0.1:${srv.port}/memory-evidence/state`, { method: 'GET' })
  assert.equal(r405.status, 405)
  assert.equal(r405.headers.get('allow'), 'POST')

  const badHost = await rawHttpExchange(srv.port, [
    `POST /memory-evidence/state HTTP/1.1\r\nHost: evil.example\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
  ])
  assert.match(badHost, /HTTP\/1\.1 403 /i)

  const big = JSON.stringify({ clientThreadId: 't', conversationId: 'c', expectedProfileId: 'a', pad: 'x'.repeat(9000) })
  const wire = await rawHttpExchange(srv.port, [
    `POST /memory-evidence/state HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nContent-Type: application/json\r\nContent-Length: ${big.length}\r\nConnection: keep-alive\r\n\r\n${big.slice(0, 500)}`,
    `POST /memory-evidence/state HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`,
  ])
  assert.match(wire, /HTTP\/1\.1 413 /i)
  assert.match(wire, /Connection:\s*close/i)

  const realM = path.join(tmpRoot, 'mem-real')
  const symM = path.join(tmpRoot, 'mem-sym')
  mkdirSync(realM, { recursive: true })
  symlinkSync(realM, symM)
  const ms = new MemoryEvidenceStore({
    dataDir: path.join(symM, 'sub'),
    captures: { getCapture: async () => null, readProjection: async () => null },
  })
  try {
    assert.equal(ms.enableSpeech({ ownerKey: 'o', agentId: 'a', clientThreadId: 't' }), null)
  } finally {
    ms.close()
  }
})

test('S3-02 egdesk-memory-show-talk + flow-talk: P4 forbidden/tombstone suppression, surrogate-safe slicing, secret scrubbing, pre-aborted signal', async () => {
  const graph = {
    prohibitions: [{ targetId: 'fact-p4-rule' }, { nodeId: 'concept-tomb-rule' }],
    tombstones: ['concept-tomb-list'],
    membrainLog: [{ kind: 'forbid', targetId: 'fact-log-forbid' }],
    nodes: [
      { id: 'c-ok', type: 'concept', label: 'a'.repeat(79) + SURROGATE_PAIR + 'z' },
      { id: 'c-forbid-flag', type: 'concept', label: 'Forbidden Concept', forbidden: true },
      { id: 'c-prohibit-status', type: 'concept', label: 'Tombstoned Concept', status: 'tombstoned' },
      { id: 'concept-tomb-rule', type: 'concept', label: 'Rule Blocked Concept' },
      { id: 'concept-tomb-list', type: 'concept', label: 'List Tombstone Concept' },
      { id: 'f-ok', type: 'fact', about: 'c-ok', value: `정상 사실 ${SECRET_AIZA} ${SECRET_KO_NFD}` },
      { id: 'f-forbid', type: 'fact', about: 'c-ok', value: 'P4 금지 사실', forbidden: true },
      { id: 'fact-p4-rule', type: 'fact', about: 'c-ok', value: 'P4 룰 금지 사실' },
      { id: 'fact-log-forbid', type: 'fact', about: 'c-ok', value: 'P4 로그 금지 사실' },
    ],
    occurrences: [
      { refId: 'r1', snapshotId: 's1', conceptId: 'c-ok', label: 'a'.repeat(79) + SURROGATE_PAIR },
      { refId: 'r2', snapshotId: 's1', conceptId: 'c-forbid-flag' },
      { refId: 'r3', snapshotId: 's1', conceptId: 'c-prohibit-status' },
      { refId: 'r4', snapshotId: 's1', conceptId: 'concept-tomb-rule' },
      { refId: 'r5', snapshotId: 's1', conceptId: 'concept-tomb-list' },
    ],
    snapshots: [{ snapshotId: 's1', timeSlice: 'present', rootRef: 'r1', label: `스냅샷 ${SECRET_SK}` }],
  }

  const concepts = memoryShowConcepts(graph)
  assert.deepEqual(concepts.map(c => c.id), ['c-ok'])
  assert.ok(concepts[0].title.isWellFormed())

  const flow = buildMemoryFlow(graph, 'c-ok')
  assert.ok(flow)
  assert.deepEqual(flow.facts.map(f => f.id), ['f-ok'])
  const flowJson = JSON.stringify(flow)
  assert.ok(!flowJson.includes(SECRET_AIZA))
  assert.ok(!flowJson.includes(SECRET_SK))
  assert.ok(!flowJson.includes('myKoSecretPass999'))

  let graphCalls = 0
  const showTalk = createMemoryShowTalk({
    enabled: () => true,
    client: { decide: async () => ({ answers: {} }) },
    graph: async () => { graphCalls++; return graph },
  })
  const ac = new AbortController()
  ac.abort()
  await showTalk.intent({ clientThreadId: 'dm-1', turn: { runId: 'r-1' }, message: '보여줘' }, { signal: ac.signal })
  assert.equal(graphCalls, 0)
})

test('S3-03/04 egdesk-nunchi + nunchi-runtime + turn-memory: pre-aborted signal, multi-board isolation, askedAt>8.64e15, Korean NFD↔NFC, NaN clocks/limits, surrogate-safe live slice', async () => {
  const ac = new AbortController()
  ac.abort()
  let calls = 0
  const client = { decide: async () => { calls++; return { answers: {} } } }

  const nr = await judgeNunchi({ message: '짧게 말해줘', client, signal: ac.signal, timeoutMs: Number.NaN })
  assert.equal(nr.status, 'fallback')
  await triageTurn({ message: '안녕', client, signal: ac.signal, timeoutMs: Number.NaN })
  await judgeTurnWrite({ message: '내일 회의한다', client, signal: ac.signal, timeoutMs: Number.NaN })
  assert.equal(calls, 0)

  assert.equal(nunchiEligible({}, { boardId: 'board-1', clientThreadId: 't1' }), false)
  assert.equal(nunchiEligible({ board: { id: 'board-1' } }, { clientThreadId: 't1' }), false)

  const rt = {
    decisionContext: {
      mode: () => 'on',
      configured: () => true,
      client: { decide: async () => ({ answers: {} }) },
      nunchi: { enabled: () => true, clock: { now: () => Number.NaN } },
    },
    previousReplyFor: () => null,
    turnPosition: () => ({ kind: 'first' }),
  }
  const job = beginNunchi(rt, { message: '짧게 답해줘' }, { clientThreadId: 'dm-nan' })
  assert.ok(job && Number.isFinite(job.startedAt))
  await settleNunchi(rt, job, { clientThreadId: 'dm-nan' })

  const ch = (choice, other) => ({ type: 'choice', choice, confidence: 0.99, probabilities: [{ value: choice, probability: 0.99 }, { value: other, probability: 0.01 }] })
  const okClient = {
    decide: async () => ({
      answers: {
        tw_target: ch('new', 'none'),
        tw_status: ch('done', 'unknown'),
        speech_form_0: ch('assertion', 'question'),
        speech_time_0: ch('past_anchored', 'unknown'),
        speech_source_0: ch('self_reported_observation', 'unknown'),
      },
    }),
  }
  const wr = await judgeTurnWrite({ message: '어제 배포를 끝냈다.', client: okClient, askedAt: 9e15, targetDesign: 'choice' })
  assert.equal(wr.proposal.op, 'new_page')
  assert.equal(wr.proposal.spokenAt, null)

  const pages = new Map([
    ['p1', { id: 'p1', title: '결제 시스템'.normalize('NFC'), scope: null }],
    ['p2', { id: 'p2', title: '기타 메모', scope: null }],
    ['p3', { id: 'p3', title: '다른 메모', scope: null }],
  ])
  const ordered = writeCandidateOrder({ message: '결제 시스템 점검'.normalize('NFD'), held: ['p1', 'p2', 'p3'], pages, max: 1 })
  assert.equal(ordered[0]?.id, 'p1')
  assert.equal(writeCandidateOrder({ message: 'hi', held: ['p1', 'p2'], pages, max: Number.NaN }).length, 2)

  let capturedLive = ''
  await triageTurn({
    message: '안녕',
    live: 'x'.repeat(10) + SURROGATE_PAIR + 'y'.repeat(2999),
    client: { decide: async req => { capturedLive = JSON.stringify(req.input); return { answers: {} } } },
  })
  assert.ok(capturedLive.isWellFormed())
})

test('S3-05/06 open-proposals + open-proposal-items + annotation & plan tool providers: surrogate safety, secret scrubbing, cross-board dedup isolation, control chars, NaN clock', async () => {
  const cands = proposalCandidates(`${'가'.repeat(298) + SURROGATE_PAIR}?`)
  assert.equal(cands.sentences.length, 1)
  assert.ok(cands.sentences[0].text.isWellFormed())

  const secCands = proposalCandidates(`이 API 키 ${SECRET_AIZA} 와 ${SECRET_KO_NFD} 로 배포할까요?\n1. ${SECRET_SK} 설정`)
  const secJson = JSON.stringify(secCands)
  assert.ok(!secJson.includes(SECRET_AIZA))
  assert.ok(!secJson.includes(SECRET_SK))
  assert.ok(!secJson.includes('myKoSecretPass999'))

  let queriedCid = 'NEVER'
  const propProvider = createProposalOpenItems({
    chat: {
      openItemsFor: cid => {
        queriedCid = cid
        return [{ id: 'prop-1', provider: 'proposals', kind: 'proposal', text: `실행할까요 ${SECRET_AIZA}`, steps: [{ n: 1, text: `키 ${SECRET_SK}` }] }]
      },
      closeOpenItem: () => {},
    },
  })
  assert.deepEqual(propProvider.items({ cid: '' }), [])
  assert.equal(queriedCid, 'NEVER')
  const items = propProvider.items({ cid: 'room-1' })
  assert.ok(!JSON.stringify(items).includes(SECRET_AIZA))
  assert.ok(!JSON.stringify(items).includes(SECRET_SK))
  const applied = await propProvider.apply({ cid: 'room-1', item: { itemId: 'prop-1' }, optionId: 'accept', read: { skipped: [] } })
  assert.ok(!applied.note.startsWith('undefined'))

  // Annotation provider: cross-board/room dedup isolation, NaN clock, secret scrubbing, control rejection
  const emitted = []
  const annProvider = createAnnotationToolProvider({ now: () => Number.NaN })
  annProvider.runtime = { emit: (run, ev, payload) => emitted.push({ run, ev, payload }) }
  const baseArgs = { summary: '박스 표시', items: [{ type: 'box', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }] }
  const rA = await annProvider.dispatch({ boardId: 'board-A', conversationId: 'conv-A', runId: 'run-A' }, { tool: 'egdesk_publish_annotation', callId: 'call-1', arguments: baseArgs })
  const rB = await annProvider.dispatch({ boardId: 'board-B', conversationId: 'conv-B', runId: 'run-B' }, { tool: 'egdesk_publish_annotation', callId: 'call-1', arguments: baseArgs })
  assert.equal(emitted.length, 2)
  assert.notEqual(JSON.parse(rA.contentItems[0].text).setId, JSON.parse(rB.contentItems[0].text).setId)
  assert.ok(Number.isFinite(emitted[0].payload.annotation.createdAt))

  const rBad = await annProvider.dispatch({ boardId: 'board-A', runId: 'run-2' }, {
    tool: 'egdesk_publish_annotation', callId: 'call-bad', arguments: { ...baseArgs, [SECRET_AIZA]: 1 },
  })
  assert.ok(!rBad.contentItems[0].text.includes(SECRET_AIZA))

  const normSec = normalizeAnnotationArguments({
    summary: `표시 ${SECRET_SK} ${SECRET_KO_NFD}`,
    items: [{ type: 'label', at: { x: 0.2, y: 0.2 }, label: `라벨 ${SECRET_BEARER}`, note: `메모 ${SECRET_COOKIE}` }],
  })
  const normJson = JSON.stringify(normSec)
  assert.ok(!normJson.includes(SECRET_SK))
  assert.ok(!normJson.includes('myKoSecretPass999'))
  assert.ok(!normJson.includes('top_secret_bearer_token_987654321'))
  assert.ok(!normJson.includes('super_secret_cookie_val_999'))
  assert.throws(() => normalizeAnnotationArguments({ summary: 'bad\u0000text', items: [{ type: 'box', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.2 } }] }))

  // Plan provider: cross-board/room dedup isolation
  let planSeq = 0
  const planProvider = createPlanToolProvider({
    plans: () => ({
      propose: async ({ run }) => ({
        planId: `plan-${++planSeq}`, graphId: `graph-${planSeq}`, boardId: run.boardId,
        title: '계획', status: 'proposed', tasks: [],
      }),
    }),
  })
  const pA = await planProvider.dispatch({ boardId: 'board-A', conversationId: 'conv-A', runId: 'run-A' }, { tool: 'egdesk_propose_plan', callId: 'call-1', arguments: {} })
  const pB = await planProvider.dispatch({ boardId: 'board-B', conversationId: 'conv-B', runId: 'run-B' }, { tool: 'egdesk_propose_plan', callId: 'call-1', arguments: {} })
  assert.equal(planSeq, 2)
  assert.notEqual(JSON.parse(pA.contentItems[0].text).planId, JSON.parse(pB.contentItems[0].text).planId)
})
