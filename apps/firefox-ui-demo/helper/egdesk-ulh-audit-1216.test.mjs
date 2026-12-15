// 임시 이름(승인 대기): Lane url-launcher-and-hooks-audit-1216 security, shell-injection, URL-safety, ReDoS & crash regression suite.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'

import { OPENER_SCRIPT, OPEN_URL_LIMITS, createTerminalOpenUrl, normalizeOpenUrl } from './egdesk-terminal-open-url.mjs'
import { createTerminalHttpHandler } from './terminal-http.mjs'
import { TerminalSessionRegistry } from './terminal-sessions.mjs'
import { assessCommand, classifyCommand, riskPredicateRequest, sessionRuleCoversFloor } from './egdesk-terminal-command-gate.mjs'
import { createAwaitGateRouter, globMatch, popupLoginFollowUp } from './egdesk-await-router.mjs'
import { defaultSiteForHost, formResultLanded, sitePatternsFromInput } from './egdesk-browser-url-policy.mjs'
import { createGitTargetInspector } from './egdesk-terminal-git-facts.mjs'
import { commandEnvironment, createCommandRunner } from './egdesk-command-runner.mjs'
import { TRACKPAD_THREE_FINGER_FLAG, createTrackpadThreeFingerService } from './egdesk-trackpad-three-finger.mjs'
import { createHostAgent } from './egdesk-host-agent.mjs'
import { resolveCodexExecutable } from './egdesk-native-capabilities.mjs'
import { sampleChildren } from './egdesk-pure-engine-probe.mjs'
import { checkBrowserLoop, createBrowserLoopHook, validateBrowserLoopExpect } from './egdesk-real-engine-browser-loop-hook.mjs'
import { briefingHook, checkBriefingExpect, folderMaterials } from './egdesk-real-engine-briefing-hook.mjs'
import { checkBrowserAnswer, createBrowserAnswerHook, runDates, validateBrowserAnswerExpect } from './egdesk-real-engine-browser-answer-hook.mjs'
import { checkCollabExpect, createCollabTurnHook, createCollabWorld, identityLeak } from './egdesk-real-engine-collab-hook.mjs'
import { createProposalsHook, judgeProposals } from './egdesk-real-engine-proposals-hook.mjs'
import { createStagesHook, judgeStages } from './egdesk-real-engine-stages-hook.mjs'
import { checkGit, createGitSceneHook, readRepo, scenarioPlan } from './egdesk-real-engine-gitscene.mjs'
import { buildDeskSetupInstructions, parseDeskCliArgs, runDeskCli } from '../scripts/egdesk-desk-cli.mjs'
import { launchQaFirefox } from '../scripts/run-firefox-mcp-target.mjs'
import { parseArgs as parseClaudeQaArgs } from '../scripts/egdesk-claude-login-live-qa.mjs'
import { validateFirefoxProfile } from '../scripts/validate-firefox-profile.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = path.resolve(HERE, '..', 'scripts')
const spawnBlocked = (() => {
  try { execFileSync(process.execPath, ['-e', '0'], { timeout: 5000 }); return false }
  catch (error) { return error?.code === 'EGUARD' && 'child processes are blocked by the gate guard; run this file directly' }
})()
const tmp = t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-ulh-audit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ---- 1. egdesk-terminal-open-url.mjs ----
test('terminal-open-url: POSIX single-quoted shims, symlink refusal, expanded href bound, null accept & invalid sessionId', t => {
  const root = tmp(t)
  const trickDir = path.join(root, 'dir$(touch_x)`id`"q\'s')
  const reg = createTerminalOpenUrl({ dir: trickDir, port: 39218 })
  const { opener, shims } = reg.install()
  const shimText = readFileSync(path.join(shims, 'open'), 'utf8')
  assert.ok(!shimText.includes(`exec "${opener}"`), 'must not use double-quoted shell interpolation')
  const expectedQuoted = `'${opener.replace(/'/g, "'\\''")}'`
  assert.equal(shimText, `#!/bin/sh\nexec ${expectedQuoted} "$@"\n`)

  // NUL byte in dir refused
  assert.throws(() => createTerminalOpenUrl({ dir: `${root}\0evil`, port: 39218 }), TypeError)

  // Symlink target refused by install() (O_NOFOLLOW)
  const symDir = path.join(root, 'sym-case')
  const symBin = path.join(symDir, 'bin')
  mkdirSync(symBin, { recursive: true, mode: 0o700 })
  const victim = path.join(root, 'victim.txt')
  writeFileSync(victim, 'untouched', 'utf8')
  symlinkSync(victim, path.join(symBin, 'open'))
  assert.throws(() => createTerminalOpenUrl({ dir: symDir, port: 39218 }).install())
  assert.equal(readFileSync(victim, 'utf8'), 'untouched', 'symlink target must never be overwritten')

  // OPENER_SCRIPT guards control/whitespace chars, uses --data-raw and --
  assert.match(OPENER_SCRIPT, /\*\[\[:space:\]\]\*\|\*\[\[:cntrl:\]\]\*/)
  assert.match(OPENER_SCRIPT, /--data-raw\b/)
  assert.match(OPENER_SCRIPT, /--\s+"\$EGDESK_OPEN_URL_ENDPOINT"/)

  // normalizeOpenUrl enforces bound on percent-encoded href length
  const unicodeExpanding = `https://example.test/${'가'.repeat(400)}`
  assert.ok(unicodeExpanding.length < OPEN_URL_LIMITS.urlChars)
  assert.ok(new URL(unicodeExpanding).href.length > OPEN_URL_LIMITS.urlChars)
  assert.equal(normalizeOpenUrl(unicodeExpanding), null, 'expanded href > 2048 must be rejected')

  // accept(null) returns OPEN_URL_REFUSED (403), not uncaught TypeError
  assert.throws(() => reg.accept(null), err => err.code === 'OPEN_URL_REFUSED' && err.httpStatus === 403)
  assert.throws(() => reg.envFor('bad\nid'), TypeError)
})

test('terminal-open-url (real /bin/sh): metacharacters in dir never execute command substitution; newline URL is not mutated & posted', { skip: spawnBlocked }, async t => {
  const root = tmp(t)
  const marker = path.join(root, 'pwned-marker')
  // Directory name embeds $(touch <marker>) plus quotes & backticks — double-quoted shim WOULD create marker!
  const evilDir = path.join(root, `d$(touch ${marker})'q"b`)
  const urlOpen = createTerminalOpenUrl({ dir: evilDir, port: () => server.address().port })
  const registry = new TerminalSessionRegistry({ urlOpen })
  const handler = createTerminalHttpHandler({ registry, factory: { catalog: () => ({}), create: async () => ({ id: 'x' }) }, port: () => server.address().port, urlOpen })
  const server = createServer(async (req, res) => { if (!(await handler(req, res, new URL(req.url, 'http://127.0.0.1')))) { res.writeHead(404); res.end('{}') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())

  const { opener, shims } = urlOpen.install()
  const realOpen = path.join(root, 'real-open')
  const realLog = path.join(root, 'real.log')
  writeFileSync(realOpen, `#!/bin/sh\nprintf 'FALLBACK\\n' >> '${realLog.replace(/'/g, "'\\''")}'\n`, { mode: 0o700 })
  chmodSync(realOpen, 0o700)
  const env = urlOpen.envFor('term-1')

  const run = (cmd, args) => new Promise(resolve => execFile(cmd, args, { env: { PATH: '/usr/bin:/bin', HOME: root, EGDESK_REAL_OPEN: realOpen, ...env }, timeout: 15000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })))

  // 1) Running the shim in evilDir must deliver the URL cleanly and NEVER execute $(touch marker)
  const ok = await run(path.join(shims, 'open'), ['https://example.test/safe'])
  assert.equal(ok.error, null, ok.stderr)
  assert.equal(existsSync(marker), false, 'shell command substitution in dir must NEVER execute')
  assert.deepEqual(registry.read('term-1').openUrls, ['https://example.test/safe'])

  // 2) URL with embedded newline must NOT have newline stripped by curl --data and accepted by bridge
  const nl = await run(opener, ['https://example.test/safe\ninjected'])
  assert.equal(nl.error, null, nl.stderr)
  assert.equal(registry.read('term-1').openUrls, undefined, 'URL with newline must not be mutated and queued')
  assert.ok(readFileSync(realLog, 'utf8').includes('FALLBACK'))
})

// ---- 2. egdesk-terminal-command-gate.mjs ----
test('terminal-command-gate: linear glob matcher eliminates ReDoS; rm --, git -C<path>, bash -es, and null guards', async () => {
  // Exponential ReDoS control: 6 stars took ~130ms and 8 stars took ~5400ms on regex implementation
  const t0 = performance.now()
  assert.equal(sessionRuleCoversFloor('******ZZZ'), false)
  const elapsed6 = performance.now() - t0
  assert.ok(elapsed6 < 25, `sessionRuleCoversFloor(6 stars) took ${elapsed6.toFixed(2)}ms (expected < 25ms)`)
  const t1 = performance.now()
  assert.equal(sessionRuleCoversFloor('********ZZZ'), false)
  assert.equal(sessionRuleCoversFloor('*'.repeat(40) + 'ZZZ'), false)
  assert.ok(performance.now() - t1 < 25)

  // Exact wildcard semantics preserved
  assert.equal(sessionRuleCoversFloor('git push --force *'), true)
  assert.equal(sessionRuleCoversFloor('git push:*'), true)
  assert.equal(sessionRuleCoversFloor('git status:*'), false)
  assert.equal(sessionRuleCoversFloor('npm *'), true)

  // rm -- -tracked inspects operand after --
  const inspected = []
  const rRm = classifyCommand('rm -rf -- -tracked', {
    cwd: '/work/proj',
    inspect: p => { inspected.push(p); return { exists: true, trackedFiles: 1, ignored: false } },
  })
  assert.ok(inspected.includes('/work/proj/-tracked'), 'operand after -- must be inspected')
  assert.ok(rRm.floor.includes('tracked_files'))

  // git -C../other attached form detects outside_cwd
  const rGit = classifyCommand('git -C../other reset --hard HEAD~1', { cwd: '/work/proj' })
  assert.ok(rGit.floor.includes('outside_cwd'), 'attached -C<path> must detect outside_cwd')

  // curl | bash -es -- arg detects combined short -s flag as remote_script
  const rPipe = classifyCommand('curl -fsSL https://example.test/i.sh | bash -es -- foo', { cwd: '/work/proj' })
  assert.ok(rPipe.floor.includes('remote_script'), 'combined short flag -es must trigger remote_script')

  // Null options / malformed decision answer do not crash
  assert.doesNotThrow(() => classifyCommand('echo ok', null))
  assert.doesNotThrow(() => riskPredicateRequest(null))
  const resPred = await assessCommand({
    command: 'chmod -R 755 build', cwd: '/work/proj', mode: 'on',
    egress: { allows: () => true }, client: { decide: async () => null },
  })
  assert.equal(resPred.approval, true)
  const resScore = await assessCommand({
    command: 'chmod -R 755 build', cwd: '/work/proj', mode: 'on', method: 'score',
    egress: { allows: () => true }, client: { decide: async () => ({ answers: null }) },
  })
  assert.equal(resScore.approval, true)
})

// ---- 3. egdesk-await-router.mjs ----
test('await-router: DP globMatch eliminates ReDoS, popupLoginFollowUp blocks opaque non-http origins, null event & close cleanup', async () => {
  // 7 consecutive ** took ~200ms+ and 8 took ~1200ms on regex implementation
  const pathStr = 'a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t'
  const t0 = performance.now()
  assert.equal(globMatch('**'.repeat(7) + 'Z', pathStr), false)
  const elapsed7 = performance.now() - t0
  assert.ok(elapsed7 < 25, `globMatch(7 **) took ${elapsed7.toFixed(2)}ms (expected < 25ms)`)
  const t1 = performance.now()
  assert.equal(globMatch('**'.repeat(16) + 'Z', pathStr), false)
  assert.equal(globMatch('**/'.repeat(16) + 'Z', pathStr), false)
  assert.ok(performance.now() - t1 < 25)

  // Glob correctness checks
  assert.equal(globMatch('inbox/**/*.pdf', 'inbox/a.pdf'), true)
  assert.equal(globMatch('inbox/**/*.pdf', 'inbox/2026/12/a.pdf'), true)
  assert.equal(globMatch('inbox/**/*.pdf', 'inbox/a.pdf.tmp'), false)
  assert.equal(globMatch('*.pdf', 'sub/a.pdf'), false)

  // Opaque non-http(s) origins must NEVER match via 'null' === 'null'
  const closeEv = { topic: 'browser.popupClosed', at: '2026-12-15T00:00:00Z', payload: { closedBy: 'page', openerCardId: 'c1' } }
  const followJs = { topic: 'browser.loaded', at: '2026-12-15T00:00:01Z', payload: { cardId: 'c1', origin: 'javascript:alert(1)' } }
  assert.equal(popupLoginFollowUp({ kind: 'oauth', origin: 'file:///a', cardId: 'c1' }, closeEv, followJs), false)
  assert.equal(popupLoginFollowUp({ kind: 'oauth', origin: 'about:blank', cardId: 'c1' }, closeEv, { ...followJs, payload: { cardId: 'c1', origin: 'data:text/html,x' } }), false)

  // Null event & close cleanup
  let unsubscribed = false
  const router = createAwaitGateRouter({
    graph: { openGates: () => [], satisfyGate: async () => {} },
    bus: { subscribe: () => () => { unsubscribed = true } },
    owner: 'owner-1',
  })
  assert.deepEqual(await router.route(null), [])
  assert.deepEqual(await router.route({ topic: 'browser.popupClosed', payload: { closedBy: 'page' } }), [])
  router.close()
  assert.equal(unsubscribed, true)
})

// ---- 4. egdesk-browser-url-policy.mjs ----
test('browser-url-policy: formResultLanded rejects non-http opaque origins; sitePatternsFromInput blocks dangerous scheme:digits', () => {
  assert.equal(formResultLanded('file:///etc/passwd?q=1', 'file:///etc/passwd?q=1'), false)
  assert.equal(formResultLanded('javascript://a/?q=1', 'javascript://a/?q=1'), false)
  assert.equal(formResultLanded('https://example.test/search?q=1&extra=2', 'https://example.test/search?q=1'), true)

  assert.deepEqual(sitePatternsFromInput('javascript:123'), { ok: false, reason: 'dangerous-scheme' })
  assert.deepEqual(sitePatternsFromInput('data:123'), { ok: false, reason: 'dangerous-scheme' })
  assert.deepEqual(sitePatternsFromInput('file:80'), { ok: false, reason: 'dangerous-scheme' })
  assert.equal(sitePatternsFromInput('localhost:3000').ok, true)
  assert.equal(sitePatternsFromInput('example.com', null).ok, true)
  // BRA-08 / http-svc-audit-1216 alignment: single trailing root dot is valid; empty DNS label ('..') returns null.
  assert.equal(defaultSiteForHost('sub.example.com.'), 'example.com')
  assert.equal(defaultSiteForHost('sub.example.com..'), null)
})

// ---- 5. egdesk-terminal-git-facts.mjs ----
test('terminal-git-facts: rejects .. path traversal escaping cwd and handles null env', async () => {
  const seenLstat = []
  const inspect = createGitTargetInspector({
    env: null,
    lstat: async p => { seenLstat.push(p); return { isDirectory: () => false, isFile: () => true } },
    execFile: (bin, args, opts, cb) => cb(null, ''),
  })
  const result = await inspect({
    cwd: '/work/app',
    paths: ['/work/app/../../etc/passwd', '/work/app/sub/../../../etc/shadow', '/work/app/src/ok.mjs'],
  })
  assert.deepEqual(seenLstat, ['/work/app/src/ok.mjs'])
  assert.equal(Object.hasOwn(result.targets, '/work/app/../../etc/passwd'), false)
  assert.equal(Object.hasOwn(result.targets, '/work/app/src/ok.mjs'), true)
})

// ---- 6. egdesk-command-runner.mjs ----
test('command-runner: abort clears hard/soft timers without leaking graceTimer or setting timedOut; null env safe', async () => {
  assert.equal(commandEnvironment(null).TERM, 'dumb')

  const timers = new Map()
  let nextTimer = 1
  const cleared = new Set()
  const fakeChild = new EventEmitter()
  fakeChild.stdout = new EventEmitter()
  fakeChild.stderr = new EventEmitter()
  fakeChild.kill = () => {}

  const run = createCommandRunner({
    spawn: () => fakeChild,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id },
    clearTimer: id => { cleared.add(id); timers.delete(id) },
    limits: { softNoticeMs: 50, timeoutMs: 100, killGraceMs: 25 },
  })

  const controller = new AbortController()
  const promise = run({ command: 'sleep 99', cwd: '/tmp', signal: controller.signal })
  assert.equal(timers.size, 2, 'softTimer and hardTimer armed')
  const [softId, hardId] = [...timers.keys()]

  controller.abort()
  assert.ok(cleared.has(softId), 'abort must clear softTimer')
  assert.ok(cleared.has(hardId), 'abort must clear hardTimer')
  assert.equal(timers.size, 1, 'only one graceTimer remains')
  const [graceId] = [...timers.keys()]

  fakeChild.emit('close', null, 'SIGTERM')
  const res = await promise
  assert.equal(res.aborted, true)
  assert.equal(res.timedOut, false)
  assert.ok(cleared.has(graceId), 'graceTimer cleared on close')
  assert.equal(timers.size, 0, 'zero leaked timers')
})

// ---- 7. egdesk-trackpad-three-finger.mjs ----
test('trackpad-three-finger: stale child stdout ignored after stop/restart and stdin EPIPE error does not crash', () => {
  const frames = []
  const children = []
  const makeChild = () => {
    const c = new EventEmitter()
    c.pid = 1000 + children.length
    c.exitCode = null
    c.killed = false
    c.stdout = new EventEmitter()
    c.stdout.setEncoding = () => {}
    c.stdin = Object.assign(new EventEmitter(), { end() {} })
    c.kill = () => { c.killed = true }
    children.push(c)
    return c
  }
  const svc = createTrackpadThreeFingerService({
    env: { [TRACKPAD_THREE_FINGER_FLAG]: 'on' },
    exists: () => true,
    spawn: makeChild,
    readSettings: async () => ({ ready: true, conflicts: [], unknown: [] }),
    broadcast: f => frames.push(f),
    log: () => {},
  })
  svc.startFor(4242)
  const first = children[0]
  // Emitting EPIPE error on stdin must NOT throw unhandled EventEmitter error
  assert.doesNotThrow(() => first.stdin.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })))

  svc.stop()
  // Late stdout from stopped child must be ignored completely
  first.stdout.emit('data', '{"event":"ready"}\n{"event":"start","t":1}\n')
  assert.equal(frames.length, 0, 'stopped child must not broadcast events')
  assert.equal(svc.snapshot().state, 'stopped')
  assert.equal(svc.snapshot().counts.start, 0)
})

// ---- 8. egdesk-host-agent.mjs ----
test('host-agent: stop() resolves when child emits error (no hang) and lineSplitter enforces limit on single-chunk line', async () => {
  // 1) stop() when child fails with 'error' instead of 'exit'
  let spawnedChild = null
  const agent1 = createHostAgent({
    executable: '/fake/egdesk-helper',
    makeSocketDirectory: () => ({ dir: '/tmp/f', socketPath: '/tmp/f/host.sock', cleanup() {} }),
    spawnDriver: () => {
      const c = new EventEmitter()
      c.pid = 9999
      c.stdout = new EventEmitter()
      c.stderr = new EventEmitter()
      c.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} })
      c.kill = () => {}
      spawnedChild = c
      return c
    },
  })
  const starting = agent1.start().catch(() => {})
  assert.ok(spawnedChild)
  const stopPromise = agent1.stop()
  spawnedChild.emit('error', new Error('ENOENT'))
  const stopResult = await Promise.race([
    stopPromise.then(() => 'stopped'),
    new Promise(resolve => setTimeout(() => resolve('hung'), 300)),
  ])
  assert.equal(stopResult, 'stopped', 'stop() must resolve when child emits error')
  await starting

  // 2) Single-chunk oversized ready line ending with '\n' must fail with protocol error
  let child2 = null
  const states = []
  const agent2 = createHostAgent({
    executable: '/fake/egdesk-helper',
    restart: { maxFailures: 1, baseMs: 50, maxMs: 50 },
    makeSocketDirectory: () => ({ dir: '/tmp/f2', socketPath: '/tmp/f2/host.sock', cleanup() {} }),
    spawnDriver: () => {
      const c = new EventEmitter()
      c.pid = 9998
      c.stdout = new EventEmitter()
      c.stderr = new EventEmitter()
      c.stdin = Object.assign(new EventEmitter(), { write() {}, end() {} })
      c.kill = () => {}
      child2 = c
      return c
    },
    onEvent: e => { if (e.type === 'host.state') states.push(e) },
  })
  const start2 = agent2.start().catch(err => err)
  child2.stdout.emit('data', Buffer.from(`{"v":1,"type":"ready","pad":"${'x'.repeat(5000)}"}\n`))
  const err2 = await start2
  assert.equal(err2?.code, 'HOST_AGENT_FAILED')
  assert.ok(states.some(s => s.code === 'protocol'), 'oversized single-chunk line must trigger protocol error')
})

// ---- 9. egdesk-native-capabilities.mjs ----
test('native-capabilities: resolveCodexExecutable skips directories named codex in PATH', t => {
  const root = tmp(t)
  const dir1 = path.join(root, 'p1')
  const dir2 = path.join(root, 'p2')
  mkdirSync(path.join(dir1, 'codex'), { recursive: true, mode: 0o755 })
  mkdirSync(dir2, { recursive: true, mode: 0o755 })
  const bin = path.join(dir2, 'codex')
  writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  chmodSync(bin, 0o755)
  const resolved = resolveCodexExecutable({ PATH: `${dir1}${path.delimiter}${dir2}` }, { platform: 'darwin' })
  assert.equal(resolved, path.join(os.tmpdir().startsWith('/var') || resolved.startsWith('/private') ? path.dirname(resolved) : dir2, 'codex'))
  assert.ok(resolved.endsWith(`${path.sep}p2${path.sep}codex`), `expected file in p2, got ${resolved}`)
})

// ---- 10. egdesk-pure-engine-probe.mjs ----
test('pure-engine-probe: sampleChildren handles prototype-key executable names without string corruption', () => {
  const res = sampleChildren(100, {
    run: () => '100 1 codex\n101 100 /usr/bin/toString\n102 100 /usr/bin/constructor\n103 100 /usr/bin/__proto__\n',
  })
  assert.equal(res.total, 3)
  assert.equal(res.byName.toString, 1)
  assert.equal(res.byName.constructor, 1)
  assert.equal(Object.getOwnPropertyDescriptor(res.byName, '__proto__')?.value, 1)
})

// ---- 11. Real-engine hooks (all 7 hooks!) ----
test('real-engine-browser-loop-hook: afterStaleSees requires next_step; non-string mentionsDates rejected; null guards & dispose()', () => {
  // Always-true boolean bug: non-next_step decision row after refusal must FAIL after_stale_sees
  const checks = checkBrowserLoop(
    { afterStaleSees: ['new line'] },
    {
      entry: { handled: true },
      acts: [{ type: 'click', ref: 'b1', rejected: true }],
      decisionRows: [{ names: ['browser_entry'], text: 'new line', actsSoFar: 1 }],
      delivered: true, reply: 'done',
    },
  )
  const afterStale = checks.find(c => c.check === 'browserLoop.after_stale_sees')
  assert.equal(afterStale?.ok, false, 'non-next_step decision row must not satisfy after_stale_sees')

  // Non-string object masquerading as YYYY-MM-DD rejected
  const bad = validateBrowserLoopExpect({ mentionsDates: [{ toString: () => '2026-12-15' }] }, { browserLoop: {} })
  assert.ok(bad.length > 0, 'non-string mentionsDates entry must fail validation')

  // Null args do not crash; dispose restores chat.send
  assert.doesNotThrow(() => checkBrowserLoop(null, null))
  const origSend = () => 'orig'
  const chat = { send: origSend }
  const hook = createBrowserLoopHook()
  hook.attach({ chat })
  assert.notEqual(chat.send, origSend)
  hook.dispose()
  assert.equal(chat.send, origSend, 'dispose() must restore original chat.send')
})

test('real-engine-briefing-hook: prototype-key item counts, timeout late-rejection safety, null guards & dispose()', async () => {
  assert.deepEqual(folderMaterials(null), [])
  assert.deepEqual(checkBriefingExpect(null, { outcome: 'presented' }), [])

  const origFeed = () => true
  let triggerFeed = null
  const origRun = async () => { triggerFeed?.({ method: 'item/completed', params: { item: { type: 'toString' } } }); return { via: 'fork' } }
  const fakeRun = { answerId: 'a1', conversationId: 'c1', runId: 'r1', status: 'completed', contextCapabilities: { read: true, reader: true, publishBriefing: true } }
  const chat = {
    canInternalTurn: () => true,
    runFor: () => fakeRun,
    internalText: async () => null,
    internalTurns: { feed: origFeed, run: origRun },
    decisionContext: {},
  }
  triggerFeed = m => chat.internalTurns.feed(m)

  // Track any unhandled rejections during timeout test
  const unhandled = []
  const onUnhandled = err => unhandled.push(err)
  process.on('unhandledRejection', onUnhandled)
  try {
    const hook = briefingHook.attach({
      chat,
      contexts: { publishOutput: async () => {}, proposeBriefing: async () => ({ id: 'p1', steps: [] }) },
      FLAG: { EGDESK_BRIEFING_FLOW: 'on', EGDESK_BRIEFING_PREFILL: 'on' },
      conversation: { folder: { '11-20.md': '11-20 login merged commit a1b2c3d', '11-22.md': '11-22 payment merged commit e4f5a6b' } },
      fetchImpl: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late-fail')), 60)),
      key: 'synthetic-key',
      limits: { timeoutMs: 10 },
    })
    assert.notEqual(chat.internalTurns.feed, origFeed)
    assert.notEqual(chat.internalTurns.run, origRun)
    assert.equal(typeof chat.decisionContext.briefingPrefill, 'function')

    hook.sendExtra({ text: '진행 상황 정리해줘' })
    await chat.internalTurns.run({ text: 'hello' })
    // Null run must not crash on run.answerId, and timeout + late rejection must not trigger unhandledRejection
    const rec = await hook.afterTurn({
      run: null,
      say: '진행 상황 정리해줘',
      answer: '진행 상황을 날짜 순서로 정리했습니다. 11-20 로그인 화면 병합(커밋 a1b2c3d, 테스트 120건), 11-22 결제 모듈 병합(커밋 e4f5a6b, 테스트 98건), 11-24 검색 화면 착수. 남은 일은 알림 설정 구현, 검색 성능 점검, 배포 체크리스트 작성입니다.',
      turnIndex: 0,
    })
    assert.equal(rec.outcome, 'error')
    assert.equal(rec.reason, 'timeout')
    assert.equal(rec.forkTrace[0].items.toString, 1, 'prototype key toString must be numeric count 1')

    // Wait past late-rejection timer to ensure call.catch() swallowed it cleanly
    await new Promise(r => setTimeout(r, 80))
    assert.equal(unhandled.length, 0, 'timeout followed by late rejection must not trigger unhandledRejection')

    hook.dispose()
    assert.equal(chat.internalTurns.feed, origFeed, 'dispose restores internal.feed')
    assert.equal(chat.internalTurns.run, origRun, 'dispose restores internal.run')
    assert.equal(Object.hasOwn(chat.decisionContext, 'briefingPrefill'), false, 'dispose removes added briefingPrefill')
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('real-engine-browser-answer-hook: non-string mentionsDates rejected, null guards & dispose()', () => {
  const bad = validateBrowserAnswerExpect({ mentionsDates: [{ toString: () => '2026-12-15' }] }, { browserTask: {} })
  assert.ok(bad.length > 0)
  assert.deepEqual(runDates(null), [])
  assert.doesNotThrow(() => checkBrowserAnswer(null, null))

  const origSend = () => 'orig'
  const chat = { send: origSend }
  const hook = createBrowserAnswerHook()
  hook.attach({ chat })
  assert.notEqual(chat.send, origSend)
  hook.dispose()
  assert.equal(chat.send, origSend)
})

test('real-engine-collab-hook: null guards, missing moves array, dispose stops timer & clears placement', async () => {
  assert.equal(identityLeak(null), false)
  assert.deepEqual(checkCollabExpect(null, {}), [])
  assert.doesNotThrow(() => checkCollabExpect({ twoRuns: true }, { twoRuns: { runs: [], inputsUnchanged: true, ownerBefore: 'a', ownerAfter: 'a' } }))

  let cleared = false
  const world = createCollabWorld({ setTimer: () => 42, clearTimer: id => { if (id === 42) cleared = true } })
  const hook = createCollabTurnHook({}, { world })
  assert.doesNotThrow(() => hook.attach(null))
  assert.equal(await hook.afterTurn(null), null)
  hook.attach({
    chat: { placementContextFor: () => null, heartbeatFor: () => null },
    FLAG: { EGDESK_PRESENCE: 'on' },
  })
  assert.ok(world.placement)
  hook.dispose()
  assert.equal(cleared, true)
  assert.equal(world.placement, null)
})

test('real-engine-proposals-hook & stages-hook: null/malformed payloads, NaN stage timestamp & dispose()', async () => {
  assert.deepEqual(judgeProposals(null, [null]), [])
  const ph = createProposalsHook(null)
  assert.doesNotThrow(() => ph.attach(null))
  assert.equal(await ph.afterTurn(null), null)
  ph.dispose()

  const stageChecks = judgeStages({ order: ['a'] }, [{ stage: 'a', at: Number.NaN }])
  assert.equal(stageChecks.find(c => c.check === 'stages.inTimeOrder')?.ok, false, 'NaN timestamp must fail inTimeOrder')
  const sh = createStagesHook()
  sh.attach({ chat: { turnStagesFor: () => null } })
  const sr = await sh.afterTurn({ run: { requestId: 'r1' }, expect: { stages: { order: [] } } })
  assert.deepEqual(sr.record.stages, [])
  sh.dispose()
  assert.equal(await sh.afterTurn({ run: { requestId: 'r1' } }), null)
})

test('real-engine-gitscene: prototype key in scenarioPlan, path traversal blocked in readRepo & afterTurn, dispose()', async t => {
  assert.throws(() => scenarioPlan('toString'), /unknown git scenario/)

  const dir = tmp(t)
  const secret = path.join(dir, 'secret.txt')
  writeFileSync(secret, '<<<<<<< leaked\n>>>>>>>\n', 'utf8')
  const repoDir = path.join(dir, 'repo')
  mkdirSync(path.join(repoDir, '.git'), { recursive: true })
  writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: ../../secret.txt\n', 'utf8')
  const info = readRepo(repoDir)
  assert.equal(info.sha, null, 'readRepo must not traverse outside .git via crafted HEAD ref')

  const hook = createGitSceneHook({ gitScenario: 'merge-conflict-v1' })
  hook.attach({ scratch: repoDir, chat: { runFor: () => ({ ownCommands: [] }) } })
  const res = await hook.afterTurn({ expect: { git: { conflictedFiles: ['../secret.txt'], markersRemain: true } }, run: {}, answer: '' })
  assert.equal(res.record.markers['../secret.txt'], false, 'afterTurn must not read files outside scratch via ..')
  assert.deepEqual(checkGit(null, null), [])
  hook.dispose()
})

// ---- 12. Production scripts/*.mjs ----
test('scripts/egdesk-desk-cli.mjs: single-quoted shell instructions, port validation, -- terminator, bounded stdin', async () => {
  const instr = buildDeskSetupInstructions({
    agent: 'claude-code',
    nodePath: '/tmp/$(touch_x)/node',
    mcpScriptPath: '/tmp/a`id`b/stdio.mjs',
    port: 39218,
  })
  assert.ok(instr.includes(`'/tmp/$(touch_x)/node'`), 'nodePath must be single-quoted for POSIX shells')
  assert.ok(instr.includes("'/tmp/a`id`b/stdio.mjs'"), 'mcpScriptPath must be single-quoted for POSIX shells')
  assert.throws(() => buildDeskSetupInstructions({ port: '39218; id' }), RangeError)

  const parsed = parseDeskCliArgs(['connect', '--from', 'a', '--', '--not-a-flag'])
  assert.deepEqual(parsed.positional, ['--not-a-flag'])
  assert.equal(parsed.flags[''], undefined)

  // Stdin larger than 4 MiB fails cleanly without OOM
  let errOut = ''
  const code = await runDeskCli(['arrange', '--stdin', '--port', '39218'], {
    stdin: Readable.from([Buffer.alloc(5 * 1024 * 1024, 0x61)]),
    stdout: { write() {} },
    stderr: { write(s) { errOut += s } },
    fetchImpl: async () => assert.fail('must not fetch on oversized stdin'),
  })
  assert.equal(code, 1)
  assert.match(errOut, /Cannot read stdin/)
})

test('scripts/run-firefox-mcp-target.mjs, claude-login-live-qa, validate-firefox-profile, journey-diff & start-verified-team-apps', async () => {
  // run-firefox-mcp-target: rejects out-of-range port 99999 in startUrl
  await assert.rejects(
    launchQaFirefox({ profile: '/tmp/p', executable: process.execPath, startUrl: 'http://127.0.0.1:99999/egdesk-qa/01234567890123456789' }),
    /QA start URL/,
  )
  // Static verification of Object.hasOwn CLI arg check (prototype key toString refused)
  const launcherSrc = readFileSync(path.join(SCRIPTS_DIR, 'run-firefox-mcp-target.mjs'), 'utf8')
  assert.match(launcherSrc, /Object\.hasOwn\(keys,\s*args\[i\]\)/)

  // claude-login-live-qa: rejects invalid port 0 and 99999
  assert.throws(() => parseClaudeQaArgs(['--out', '/tmp/x', '--marionette-port', '99999']), /port/)
  assert.throws(() => parseClaudeQaArgs(['--out', '/tmp/x', '--marionette-port', '00']), /port/)
  assert.throws(() => parseClaudeQaArgs(['--out', '/tmp/x', '--bridge', 'http://127.0.0.1:99999']), /loopback/)

  // validate-firefox-profile: rejects non-string and NUL byte with Unsafe Firefox profile
  assert.throws(() => validateFirefoxProfile(12345), /Unsafe Firefox profile/)
  assert.throws(() => validateFirefoxProfile('/tmp/a\0b'), /Unsafe Firefox profile/)

  // egdesk-journey-diff: passes '--' before app in git archive to prevent option injection
  const diffSrc = readFileSync(path.join(SCRIPTS_DIR, 'egdesk-journey-diff.mjs'), 'utf8')
  assert.match(diffSrc, /'archive',\s*sha,\s*'--',\s*app/)

  // start-verified-team-apps: port range 1..65535 & error listeners
  const teamSrc = readFileSync(path.join(SCRIPTS_DIR, 'start-verified-team-apps.mjs'), 'utf8')
  assert.match(teamSrc, /Number\(argv\[1\]\)>65535/)
  assert.match(teamSrc, /worker\.on\('error'/)
  assert.match(teamSrc, /worker\.stdin\.on\('error'/)
})
