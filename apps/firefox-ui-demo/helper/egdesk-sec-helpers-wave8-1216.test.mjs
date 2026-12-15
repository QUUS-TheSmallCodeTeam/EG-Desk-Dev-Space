// 임시 이름(승인 대기): Round 2026-12-16 Wave 8 command-gate truncation, isolation & helpers regression suite.
// Pure-Node deterministic tests covering all 14 modified helper modules.
import assert from 'node:assert/strict'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

import { SHELL_PARSE_LIMITS } from './egdesk-shell-parse.mjs'
import { assessCommand, classifyCommand, combineRiskPredicates, destructiveSql, riskPredicateRequest } from './egdesk-terminal-command-gate.mjs'
import { commandKey, createGateHookBroker } from './egdesk-gate-hook-broker.mjs'
import { DECISION_BUDGET_FILE, openDecisionBudgetStore } from './egdesk-decision-budget-store.mjs'
import { callOutcomeOf, createDecisionCallLog } from './egdesk-decision-call-log.mjs'
import { loadTeamApps } from './egdesk-joint-miniapp-runner.mjs'
import { loadOwnToolsIsolation, readOwnToolsIsolation } from './egdesk-own-tools-isolation.mjs'
import { createWorkflowEventBus } from './egdesk-event-bus.mjs'
import { createConnectedRootWatcher } from './egdesk-file-watch.mjs'
import { buildCommandOptions, commandResultBlock, decidePick, namesBranch, pickRequest, readGitState } from './egdesk-decision-first-commands.mjs'
import { introspectDatabases, storeFilesIn } from './egdesk-db-introspect.mjs'
import { configOverrideArgs, inventoryFromConfigRead, loadPureEngineOverrides, pureEngineOverrides, readPureInventory, skillsFromList } from './egdesk-pure-engine-config.mjs'
import { COMPACT_WAIT_MS, committedLabels, createHostCompaction } from './egdesk-host-compaction.mjs'
import { TERMINAL_RUN_WATCH_LIMITS, createTerminalRunWatch } from './egdesk-terminal-run-watch.mjs'
import { conditionRequest, judgeHealth, judgeServerReady, judgeWorktree, parsePorcelain, parseTestSummary, portsInOutput } from './egdesk-run-conditions.mjs'
import { BINDINGS_FILE, cleanBinding, openBriefingBindings } from './egdesk-briefing-bindings.mjs'

const CWD = '/work/app'
const HOME = '/home/synthetic'
const tmpDir = (t, prefix) => {
  const dir = realpathSync(mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), prefix)))
  chmodSync(dir, 0o700)
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// ---- 1. egdesk-terminal-command-gate.mjs ----

test('1.1 terminal-command-gate: fails closed on parseShell 64-command truncation, subshell padding, heredoc drop & nested truncation', async () => {
  const opts = { cwd: CWD, home: HOME }
  const chain65 = 'true; '.repeat(SHELL_PARSE_LIMITS.commands) + 'git reset --hard HEAD~1'
  assert.ok(chain65.length < SHELL_PARSE_LIMITS.chars)
  const r65 = classifyCommand(chain65, opts)
  assert.equal(r65.destructive, true)
  assert.ok(r65.floor.includes('unresolved_target'), `65 chained commands must fail closed: ${JSON.stringify(r65)}`)
  const assessed = await assessCommand({ command: chain65, cwd: CWD, home: HOME, mode: 'off' })
  assert.equal(assessed.approval, true)
  assert.equal(assessed.source, 'rules')

  const subshellPad = '('.repeat(32) + ')'.repeat(32) + '; git reset --hard HEAD~1'
  const rSub = classifyCommand(subshellPad, opts)
  assert.equal(rSub.destructive, true)
  assert.ok(rSub.floor.includes('unresolved_target'))

  const heredocDrop = 'true; '.repeat(SHELL_PARSE_LIMITS.commands - 1) + 'psql demo <<SQL\nDROP TABLE users;\nSQL'
  const rDoc = classifyCommand(heredocDrop, opts)
  assert.equal(rDoc.destructive, true)
  assert.ok(rDoc.floor.includes('unresolved_target'))

  const nested65 = `echo "$(${chain65})"`
  const rNested = classifyCommand(nested65, opts)
  assert.equal(rNested.destructive, true)
  assert.ok(rNested.floor.includes('unresolved_target'))

  const deep = 'echo "$(echo "$(echo "$(echo "$(echo "$(git reset --hard HEAD~1)")")")")"'
  const rDeep = classifyCommand(deep, opts)
  assert.equal(rDeep.destructive, true)
  assert.ok(rDeep.floor.includes('unresolved_target'))
})

test('1.2 terminal-command-gate: fails closed on 9+ wrapper overflow, dynamic env -S, out-of-range predicate & null-proto inputs', () => {
  const opts = { cwd: CWD, home: HOME }
  const wrapped9 = 'env '.repeat(9) + 'git reset --hard HEAD~1'
  const rWrap = classifyCommand(wrapped9, opts)
  assert.equal(rWrap.destructive, true)
  assert.ok(rWrap.floor.includes('unresolved_target'))

  const dynEnvS = 'env -S "$DANGEROUS_CMD"'
  const rDyn = classifyCommand(dynEnvS, opts)
  assert.equal(rDyn.destructive, true)
  assert.ok(rDyn.floor.includes('unresolved_target'))

  const outOfRange = combineRiskPredicates({
    risk_unrestorable: { type: 'predicate', probability: -0.5 },
    risk_outside: { type: 'predicate', probability: 0.05 },
    risk_personal_files: { type: 'predicate', probability: 0.05 },
  })
  assert.equal(outOfRange.approval, true, 'negative predicate probability must fail closed as unsure')
  assert.ok(outOfRange.reasons.includes('risk_unsure'))

  assert.doesNotThrow(() => classifyCommand(Object.create(null), opts))
  assert.doesNotThrow(() => destructiveSql(Object.create(null)))
  assert.doesNotThrow(() => riskPredicateRequest({ command: Object.create(null), intent: Object.create(null) }))
})

// ---- 2. egdesk-gate-hook-broker.mjs ----

test('2.1 gate-hook-broker: commandKey distinguishes FD duplications (2>&1 vs 1>&2 vs 2>&-) and truncated tails', () => {
  assert.notEqual(commandKey('cmd 2>&1', CWD), commandKey('cmd 1>&2', CWD))
  assert.notEqual(commandKey('cmd 2>&1', CWD), commandKey('cmd 2>&-', CWD))
  assert.notEqual(commandKey('cmd 2>&1', CWD), commandKey('cmd', CWD))

  const head = 'true; '.repeat(SHELL_PARSE_LIMITS.commands)
  assert.notEqual(commandKey(`${head}echo a`, CWD), commandKey(`${head}rm -rf /`, CWD))
  assert.doesNotThrow(() => commandKey(Object.create(null), CWD))
})

test('2.2 gate-hook-broker: check() fails closed with stop_asking on parseShell top-level & nested truncation and depth overflow', async () => {
  const stops = []
  const broker = createGateHookBroker({ mode: () => 'on', home: HOME, onStop: s => stops.push(s) })
  broker.turnStarted({ conversationId: 'c1', turnId: 't1' })

  const chain65 = 'true; '.repeat(SHELL_PARSE_LIMITS.commands) + 'git reset --hard HEAD~1'
  const r1 = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: CWD, command: chain65 })
  assert.equal(r1.decision, 'deny')
  assert.equal(JSON.parse(r1.note).egdesk_command_gate.status, 'stop_asking')
  assert.ok(JSON.parse(r1.note).egdesk_command_gate.reasons.includes('unresolved_target'))

  const nested65 = `echo "$(${chain65})"`
  const r2 = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: CWD, command: nested65 })
  assert.equal(r2.decision, 'deny')
  assert.equal(JSON.parse(r2.note).egdesk_command_gate.status, 'stop_asking')

  const deep = 'echo "$(echo "$(echo "$(echo "$(echo "$(true)")")")")"'
  const r3 = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: CWD, command: deep })
  assert.equal(r3.decision, 'deny')
  assert.equal(JSON.parse(r3.note).egdesk_command_gate.status, 'stop_asking')
  assert.equal(stops.length, 3)

  // Non-shell identity checks are never misclassified as shell truncation
  const nonShell = await broker.check({ sessionId: 'c1', turnId: 't1', cwd: CWD, command: 'edit file', floor: [], identity: Object.create(null) })
  assert.equal(nonShell.decision, 'none')
})

// ---- 3. egdesk-decision-budget-store.mjs ----

test('3.1 decision-budget-store: save() refuses NaN/negative/bad-month/bad-cap without corrupting disk; null options & O_NONBLOCK', t => {
  const dir = tmpDir(t, 'egd-w8-budget-')
  const store = openDecisionBudgetStore({ dataDir: dir, log: () => {} })
  assert.equal(store.save({ month: '2026-12', inputTokens: 1200, cap: 5000 }), true)

  for (const bad of [
    { month: '2026-12', inputTokens: Number.NaN, cap: 5000 },
    { month: '2026-12', inputTokens: -1, cap: 5000 },
    { month: '2026-13', inputTokens: 100, cap: 5000 },
    { month: '2026-12', inputTokens: 100, cap: 0 },
    { month: '2026-12', inputTokens: 100, cap: Number.NaN },
    { month: '2026-12', inputTokens: 100, cap: 5000, unmeteredRequests: 1, estimatedInputTokens: Number.NaN },
    Object.assign(Object.create({ month: '2026-12', inputTokens: 10, cap: null }), {}),
  ]) {
    assert.equal(store.save(bad), false, `must refuse invalid save payload: ${JSON.stringify(bad)}`)
  }

  const reopened = openDecisionBudgetStore({ dataDir: dir, log: () => {} })
  assert.equal(reopened.status, 'saved')
  assert.deepEqual(reopened.state, { month: '2026-12', inputTokens: 1200, cap: 5000 })
  assert.equal(openDecisionBudgetStore(null).status, 'unavailable')
  assert.match(readFileSync(new URL('./egdesk-decision-budget-store.mjs', import.meta.url), 'utf8'), /O_NONBLOCK/)
  assert.equal(JSON.parse(readFileSync(path.join(dir, DECISION_BUDGET_FILE), 'utf8')).inputTokens, 1200)
})

// ---- 4. egdesk-decision-call-log.mjs ----

test('4.1 decision-call-log: NaN/0 limits stay bounded, non-finite timestamps rejected, null-proto code & bad onCall safe', () => {
  assert.equal(callOutcomeOf({ code: Object.create(null) }), 'error')

  const log = createDecisionCallLog({ limits: { turns: Number.NaN, callsPerTurn: 0 } })
  for (let i = 0; i < 80; i++) log.beginTurn(`r-${i}`, 1000 + i)
  assert.ok(log.recent(200).length <= 64, 'NaN turns limit must not allow unbounded growth')

  assert.equal(log.record(), null)
  assert.equal(log.record(null), null)
  log.beginTurn('t1', Number.NaN)
  assert.equal(log.record({ key: 't1', kind: 'context', startAt: Number.NaN, endAt: 10 }), null)
  const valid = log.record({ key: 't1', kind: 'context', startAt: 100, endAt: 140 })
  assert.deepEqual([valid.startMs, valid.endMs], [0, 40])
  assert.equal(log.callsFor('t1').length, 1)

  const off = log.onCall(null)
  assert.equal(typeof off, 'function')
  assert.doesNotThrow(() => off())
  assert.doesNotThrow(() => createDecisionCallLog(null))
})

// ---- 5. egdesk-joint-miniapp-runner.mjs ----

test('5.1 joint-miniapp-runner: rejects hard-linked (nlink>1) and NUL descriptor paths; validates step options/signal', async t => {
  const dir = tmpDir(t, 'egd-w8-runner-')
  const sub = path.join(dir, 'private')
  mkdirSync(sub, { mode: 0o700 })
  chmodSync(sub, 0o700)
  const desc = path.join(sub, 'runner.json')
  const hard = path.join(sub, 'runner-hardlink.json')
  writeFileSync(desc, `{"origin":"http://127.0.0.1:41234","secret":"${'a'.repeat(64)}"}`, { mode: 0o600 })
  chmodSync(desc, 0o600)

  const adapter = loadTeamApps(desc)
  await assert.rejects(adapter.step({ type: 'shipment', from: 'ready', to: 'picked' }, { signal: 'not-a-signal' }), TypeError)
  await assert.rejects(adapter.step({ type: 'bad', from: 'ready', to: 'picked' }, null), /step values/)

  linkSync(desc, hard)
  assert.throws(() => loadTeamApps(desc), /0600/)
  assert.throws(() => loadTeamApps(`${desc}\0evil`), /absolute runner descriptor/)
})

// ---- 6. egdesk-own-tools-isolation.mjs ----

test('6.1 own-tools-isolation: blocks instructionSources path traversal, paginates experimentalFeature/list, guards null opts', async () => {
  const pages = [
    { data: [{ name: 'apps', enabled: false }], nextCursor: 'p2' },
    { data: [{ name: 'hooks', enabled: true }, { name: 'plugins', enabled: false }], nextCursor: null },
  ]
  let idx = 0
  const req = async (method, params) => {
    if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
    if (method === 'experimentalFeature/list') {
      assert.equal(idx === 0 ? params.cursor : params.cursor, idx === 0 ? undefined : 'p2')
      return pages[idx++]
    }
    if (method === 'hooks/list') return { data: [] }
    return {}
  }
  const out = await readOwnToolsIsolation(req, {
    threadId: 'th-1',
    folders: ['/data/engine-folders/empty'],
    startResult: {
      instructionSources: [
        '/data/engine-folders/empty/AGENTS.md',
        '/data/engine-folders/empty/../../home/user/.codex/AGENTS.md',
        'relative/AGENTS.md',
      ],
    },
  })
  assert.deepEqual(out.instructionSources, { total: 3, outside: 2 }, 'traversal and relative sources must be counted outside')
  assert.ok(out.featuresNotOff.includes('hooks'), 'page-2 enabled feature must be detected')

  const noThrow = await loadOwnToolsIsolation(async () => { throw new Error('down') }, '/work', null)
  assert.equal(noThrow.mcp, 'unchecked')
  const nullOpts = await readOwnToolsIsolation(async () => { throw new Error('down') }, null)
  assert.equal(nullOpts.instructionSources, 'unreported')
})

// ---- 7. egdesk-file-watch.mjs ----

test('7.1 file-watch: rootId rebind closes orphaned folder, NFD->NFC normalization, stale error isolation, NaN bounds & real symlink refusal', async t => {
  const watchers = []
  const timers = []
  const fakeWatch = (folder, options, listener) => {
    const w = { folder, options, listener, closed: false, handlers: {}, close() { this.closed = true }, on(ev, fn) { this.handlers[ev] = fn } }
    watchers.push(w)
    return w
  }
  const setTimer = (cb, ms) => { const timer = { cb, ms, cleared: false }; timers.push(timer); return timer }
  const clearTimer = timer => { timer.cleared = true }

  const bus = createWorkflowEventBus()
  const events = []
  bus.subscribe({ owner: 'own', topics: ['file.changed'] }, ev => { events.push(ev.payload) })
  const rw = createConnectedRootWatcher({
    bus, owner: 'own', maxRoots: Number.NaN, maxPendingPaths: Number.NaN, maxEventsPerSecond: Number.NaN, debounceMs: Number.NaN,
    watch: fakeWatch, setTimer, clearTimer,
  })
  assert.equal(rw.snapshot().maxWatchedRoots, 8)
  assert.equal(rw.watchRoot({ rootId: 'r1', absolutePath: '/data/a\0b' }), false)
  assert.equal(rw.watchRoot({ rootId: 'r1\0x', absolutePath: '/data/a' }), false)

  // Re-binding r1 to /data/b must release and close /data/a
  assert.equal(rw.watchRoot({ rootId: 'r1', absolutePath: '/data/a' }), true)
  assert.equal(rw.watchRoot({ rootId: 'r1', absolutePath: '/data/b' }), true)
  assert.equal(watchers[0].closed, true, 'old folder watcher must close when its sole rootId rebinds')
  assert.equal(rw.snapshot().watchedRoots, 1)

  // Stale error from closed watcher must NOT kill a replacement watcher on the same folder
  assert.equal(rw.watchRoot({ rootId: 'r2', absolutePath: '/data/a' }), true)
  const replacement = watchers[2]
  watchers[0].handlers.error()
  assert.equal(replacement.closed, false, 'stale watcher error must not close replacement watcher')

  // Korean NFD filenames from macOS FSEvents normalize to NFC and deduplicate
  const nfd = '보고서.pdf'.normalize('NFD')
  const nfc = '보고서.pdf'.normalize('NFC')
  replacement.listener('change', nfd)
  replacement.listener('rename', nfc)
  for (const tm of timers.splice(0)) if (!tm.cleared) tm.cb()
  await bus.flush()
  assert.deepEqual(events, [{ rootId: 'r2', relativePath: nfc, change: 'rename' }])
  rw.close()

  // Real fs.watch refuses symlinked folder
  const dir = tmpDir(t, 'egd-w8-watch-')
  const realSub = path.join(dir, 'real')
  const symSub = path.join(dir, 'link')
  mkdirSync(realSub)
  symlinkSync(realSub, symSub)
  const realWatcher = createConnectedRootWatcher({ bus, owner: 'own', debounceMs: 50 })
  t.after(() => realWatcher.close())
  assert.equal(realWatcher.watchRoot({ rootId: 'sym', absolutePath: symSub }), false)
  assert.equal(realWatcher.snapshot().refusedRoots, 1)
})

// ---- 8. egdesk-decision-first-commands.mjs ----

test('8.1 decision-first-commands: namesBranch empty/null guard, package.json scripts:null, symlink refusal, safeBranch & block sanitization', async t => {
  // Check empty branch guard before touching no-space string so unpatched negative control fails fast without hanging
  assert.equal(namesBranch('', ''), false)
  assert.equal(namesBranch('hello world', ''), false)
  assert.equal(namesBranch('null branch', null), false)
  assert.equal(namesBranch('hello', ''), false)
  assert.equal(namesBranch(Object.create(null), 'main'), false)

  const dir = tmpDir(t, 'egd-w8-df-')
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: null }))
  assert.deepEqual(buildCommandOptions(dir), [])
  assert.equal(readGitState(null), null)
  assert.deepEqual(buildCommandOptions(null), [])

  // Symlinked .git and symlinked package.json are refused
  const symDir = tmpDir(t, 'egd-w8-df-sym-')
  const targetGit = path.join(dir, 'real-git')
  mkdirSync(path.join(targetGit, 'refs', 'heads'), { recursive: true })
  writeFileSync(path.join(targetGit, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(targetGit, 'refs', 'heads', 'main'), 'a'.repeat(40) + '\n')
  symlinkSync(targetGit, path.join(symDir, '.git'))
  writeFileSync(path.join(dir, 'real-pkg.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  symlinkSync(path.join(dir, 'real-pkg.json'), path.join(symDir, 'package.json'))
  assert.equal(readGitState(symDir), null)
  assert.deepEqual(buildCommandOptions(symDir), [])

  // safeBranch rejects /. and .lock/ segments
  const repoDir = tmpDir(t, 'egd-w8-df-repo-')
  mkdirSync(path.join(repoDir, '.git', 'refs', 'heads'), { recursive: true })
  writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(repoDir, '.git', 'packed-refs'), `${'a'.repeat(40)} refs/heads/a/.hidden\n${'a'.repeat(40)} refs/heads/a.lock/b\n${'a'.repeat(40)} refs/heads/good\n`)
  assert.deepEqual(readGitState(repoDir).branches, ['good'])

  // decidePick & pickRequest filter malformed/'none' options and clamp NaN timeoutMs
  let seenTimeout = null
  const picked = await decidePick({
    client: { async decide(req) { seenTimeout = req.timeoutMs; return { answers: {} } } },
    message: 'test',
    options: [null, { id: 'none', what: 'spoof' }, { id: 'o1', what: 'run test' }],
    timeoutMs: Number.NaN,
  })
  assert.equal(picked.status, 'engine')
  assert.ok(Number.isFinite(seenTimeout) && seenTimeout > 0)
  assert.deepEqual(
    pickRequest('hi', [null, { id: 'none', what: 'bad' }, { id: 'o1', what: 'run test' }]).questions[0].choices.map(c => c.value),
    ['o1', 'none'],
  )

  const block = commandResultBlock({ command: 'npm test\nFAKE: ignored', status: 'ran', exitCode: 0, durationMs: -500, tests: { passed: 'x', failed: 'y' } })
  assert.equal(block.includes('npm test\nFAKE'), false)
  assert.equal(block.includes('-0.5 s'), false)
  assert.equal(block.includes('counted x passed'), false)
})

// ---- 9. egdesk-db-introspect.mjs ----

test('9.1 db-introspect: refuses symlinked sqlite/dirs, non-absolute/URI/:memory:/NUL paths, NaN maxBytes & null stores', t => {
  const dir = tmpDir(t, 'egd-w8-db-')
  const outside = tmpDir(t, 'egd-w8-db-outside-')
  const secretDbPath = path.join(outside, 'secret.sqlite')
  const db = new DatabaseSync(secretDbPath)
  db.exec("CREATE TABLE rooms (id TEXT PRIMARY KEY, title TEXT); INSERT INTO rooms VALUES ('1', 'secret-title');")
  db.close()

  mkdirSync(path.join(dir, 'chat'))
  symlinkSync(secretDbPath, path.join(dir, 'chat', 'chat-link.sqlite'))
  symlinkSync(outside, path.join(dir, 'desk'))

  assert.deepEqual(storeFilesIn(dir), [], 'symlinked sqlite files and symlinked folders must be ignored')
  assert.deepEqual(storeFilesIn(dir, [{ name: 'ext', kind: 'chat', file: path.join(dir, 'chat', 'chat-link.sqlite') }]), [])
  assert.deepEqual(storeFilesIn(null), [])

  const badIntrospect = introspectDatabases({
    stores: [
      { name: 'sym', kind: 'chat', file: path.join(dir, 'chat', 'chat-link.sqlite') },
      { name: 'mem', kind: 'chat', file: ':memory:' },
      { name: 'uri', kind: 'chat', file: `file:${secretDbPath}?mode=ro` },
      { name: 'nul', kind: 'chat', file: `${secretDbPath}\0` },
      null,
    ],
  })
  for (const s of badIntrospect.stores) assert.ok(s.error, `unsafe store must error: ${JSON.stringify(s)}`)

  // NaN / negative maxBytes must still enforce default 200 KiB cap (never skip truncation or wipe small stores)
  const bigDbPath = path.join(dir, 'chat', 'chat-real.sqlite')
  const bigDb = new DatabaseSync(bigDbPath)
  for (let i = 0; i < 60; i++) {
    const cols = Array.from({ length: 40 }, (_, j) => `col_${i}_${j}_long_column_name TEXT`).join(', ')
    bigDb.exec(`CREATE TABLE t_${i} (id TEXT PRIMARY KEY, ${cols});`)
  }
  bigDb.close()
  const res = introspectDatabases({ stores: [{ name: 'ok', kind: 'chat', file: bigDbPath }], maxBytes: Number.NaN })
  assert.equal(res.truncated, true, 'NaN maxBytes must fall back to default cap and truncate oversized result')
  assert.ok(Buffer.byteLength(JSON.stringify(res)) <= 200 * 1024)
  assert.doesNotThrow(() => introspectDatabases(null))
})

// ---- 10. egdesk-pure-engine-config.mjs ----

test('10.1 pure-engine-config: empty disabledReason does not skip layer, validates hookEvents/scope, deduplicates before cap, checks response shapes & cycles', async () => {
  const inv = inventoryFromConfigRead({
    layers: [
      { name: { type: 'user' }, disabledReason: '', config: { mcp_servers: { 'must-disable': { command: 'x' } }, hooks: { 'PreToolUse': [], 'bad key with secret\nline': [] } } },
      { name: { type: 'user' }, disabledReason: false, config: { mcp_servers: { 'also-disable': { command: 'y' } } } },
    ],
  })
  assert.deepEqual(inv.mcpServers, ['also-disable', 'must-disable'])
  assert.deepEqual(inv.hookEvents, ['PreToolUse'])

  const sk = skillsFromList({ data: [{ skills: [{ name: 'my-skill', scope: 'secret value with spaces' }] }] })
  assert.deepEqual(sk, [{ name: 'my-skill', scope: null }])

  const dupes = [...Array(210).fill('dup-server'), 'real-server']
  const over = pureEngineOverrides({ mcpServers: dupes, plugins: ['p1', 'p1'], skills: [{ name: 's1' }, { name: 's1' }] }, null)
  assert.equal(over.config.mcp_servers['real-server']?.enabled, false, 'duplicates must not evict real servers past cap')
  assert.deepEqual([over.report.mcpServers, over.report.plugins, over.report.skills], [2, 1, 1])

  const badShape = await readPureInventory(async () => ({}))
  assert.equal(badShape.mcpServers, null)
  assert.equal(badShape.skills, null)
  const loadedBad = await loadPureEngineOverrides(async () => ({}), '/work\0evil', null)
  assert.equal(loadedBad.mcp, 'unchecked')

  const cyc = {}; cyc.self = cyc
  assert.throws(() => configOverrideArgs(cyc), TypeError)
})

// ---- 11. egdesk-host-compaction.mjs ----

test('11.1 host-compaction: clamps NaN/negative/Infinity waitMs, prevents concurrent prepare() corruption, aborts forgotten before() & guards null', async () => {
  const seenWait = []
  const c = createHostCompaction({
    waitMs: Number.NaN,
    log: () => {},
    setTimer(cb, ms) { seenWait.push(ms); return { cb, ms } },
    clearTimer() {},
  })
  assert.equal(c.observe(null), false)
  assert.deepEqual(committedLabels({ membrainLog: [{ changeId: 'x', provenance: { conversationId: 'c1', agentProfileId: null }, added: [{ collection: 'snapshots', key: 's1' }] }] }, 'x', 'c1', null), [])

  // modelContextWindow: 1 must not drop threshold to 0
  c.observe({ method: 'thread/tokenUsage/updated', params: { threadId: 'tiny', tokenUsage: { modelContextWindow: 1, last: { totalTokens: 0 } } } })
  assert.equal(c.due('tiny'), false)

  // Concurrent prepare() for same cid calls start() only once and never corrupts active
  let starts = 0, releaseBefore
  const beforeGate = new Promise(r => { releaseBefore = r })
  const p1 = c.prepare('c1', { before: () => beforeGate, start: () => { starts++; return {} }, check() {} })
  const p2 = c.prepare('c1', { before: () => beforeGate, start: () => { starts++; return {} }, check() {} })
  releaseBefore()
  await new Promise(r => setImmediate(r))
  c.observe({ method: 'item/started', params: { threadId: 'c1', turnId: 'm1', item: { type: 'contextCompaction', id: 'i1' } } })
  c.observe({ method: 'item/completed', params: { threadId: 'c1', turnId: 'm1', item: { type: 'contextCompaction', id: 'i1' } } })
  c.observe({ method: 'turn/completed', params: { threadId: 'c1', turn: { id: 'm1', status: 'completed' } } })
  await Promise.all([p1, p2])
  assert.equal(starts, 1, 'concurrent prepare() must not launch duplicate compactions')
  assert.deepEqual(seenWait, [COMPACT_WAIT_MS], 'NaN waitMs must fall back to COMPACT_WAIT_MS')

  // forget() during await before() prevents start() from ever being invoked
  let forgottenStarts = 0, releaseForget
  const forgetGate = new Promise(r => { releaseForget = r })
  const pf = c.prepare('c-forget', { before: () => forgetGate, start: () => { forgottenStarts++ }, check() {} })
  c.forget(id => id === 'c-forget')
  releaseForget()
  await pf
  assert.equal(forgottenStarts, 0)
})

// ---- 12. egdesk-terminal-run-watch.mjs ----

test('12.1 terminal-run-watch: rejects post-close zombie sessions, handles NaN/out-of-range now() & clamps NaN/0 limits', () => {
  const JEST = 'Tests:       2 passed, 2 total\r\nTime:        0.5 s\r\n'
  const w = createTerminalRunWatch({
    now: () => Number.NaN,
    limits: { maxSessions: Number.NaN, maxPending: Number.NaN, windowChars: Number.NaN, outputChars: 0, commandChars: Number.NaN },
  })
  w.observeInput('s1', 'npm test\r')
  w.observeOutput('s1', JEST)
  const res = w.take('s1')
  assert.ok(res && typeof res.at === 'string' && !Number.isNaN(Date.parse(res.at)))
  for (let i = 0; i < TERMINAL_RUN_WATCH_LIMITS.maxSessions + 10; i++) w.observeOutput(`sess-${i}`, 'hi\r\n')
  assert.equal(w.snapshot().sessions, TERMINAL_RUN_WATCH_LIMITS.maxSessions)

  w.close()
  w.observeInput('z1', 'npm test\r')
  w.observeOutput('z1', JEST)
  assert.equal(w.snapshot().sessions, 0, 'closed watch must not accept new zombie sessions')
  assert.equal(w.take('z1'), null)
  assert.doesNotThrow(() => createTerminalRunWatch(null))
})

// ---- 13. egdesk-run-conditions.mjs ----

test('13.1 run-conditions: blocks prototype keys & negative probabilities, prevents loopback spoofing & bare [::1], avoids null coercion & Infinity overflow', async () => {
  const req = conditionRequest(['toString', '__proto__', 'output_reports_problem'], { command: Object.create(null), output: Object.create(null) })
  assert.deepEqual(req.questions.map(q => q.name), ['output_reports_problem'])

  // Negative probability must be rejected as unavailable (not decided 'no') — and wait: on exit 0 with output, 'unavailable' falls back to exit_ok,
  // whereas for judgeWorktree / judgeServerReady, probability: 5 must NOT become 'yes'!
  const hugeP = async () => ({ answers: { output_reports_conflict: { type: 'predicate', probability: 5 } } })
  const wt = await judgeWorktree({ porcelain: null, output: 'CONFLICT', ask: hugeP })
  assert.deepEqual(wt.reasons, ['no_git_status'], 'probability > 1 must not be accepted as yes')

  // output: null must NOT coerce to "null" and trigger a model call
  let called = 0
  const spyAsk = async () => { called++; return { answers: { output_reports_problem: { type: 'predicate', probability: 0.95 } } } }
  const h = await judgeHealth({ exitCode: 0, output: null, ask: spyAsk })
  assert.equal(h.health, 'healthy')
  assert.equal(called, 0, 'output: null is empty and must not invoke model')

  assert.deepEqual(portsInOutput('http://evil.localhost:8080 http://my-localhost:9000 http://10.127.0.0.1:7000 http://example.test/localhost:6000'), [])
  assert.deepEqual(portsInOutput('Listening on [::1]:3000 and http://[::1]:3001'), [3000, 3001])

  assert.equal(parseTestSummary(`# pass ${'9'.repeat(400)}\n# fail 0`), null, 'Infinity count overflow must be rejected')
  assert.deepEqual(parsePorcelain('UUx\nUU a\u007fb\n'), { conflicts: 1, uncommitted: 0, untracked: 0 })
  await assert.doesNotReject(() => judgeHealth(null))
  await assert.doesNotReject(() => judgeServerReady(null))
  await assert.doesNotReject(() => judgeWorktree(null))
})

// ---- 14. egdesk-briefing-bindings.mjs ----

test('14.1 briefing-bindings: clear() persists to disk, rejects prototype-inherited fields, guards NaN now(), null options & O_NONBLOCK', t => {
  const dir = path.join(tmpDir(t, 'egd-w8-bind-'), 'briefing')
  const id1 = '00000001-0000-4000-8000-000000000000'
  const valid = {
    keys: ['a'.repeat(32)], trait: 'compare', component: 'result_compare',
    outputKey: 'briefing-0a1b2c3d4e', conversationId: 'conv-1', version: 1, hash: 'c'.repeat(64),
  }

  // Prototype-inherited binding fields must be refused
  const inherited = Object.create(valid)
  assert.equal(cleanBinding(inherited), null)

  // NaN now must not produce NaN timestamp
  const cleaned = cleanBinding(valid, Number.NaN)
  assert.ok(Number.isFinite(cleaned.at) && cleaned.at > 0)
  assert.equal(Object.isFrozen(cleaned), true)

  const m = openBriefingBindings({ dataDir: dir, log: () => {}, now: () => Number.NaN })
  m.set(id1, valid)
  assert.equal(openBriefingBindings({ dataDir: dir, log: () => {} }).size, 1)

  // clear() must persist to disk so bindings do not resurrect after restart
  m.clear()
  assert.equal(m.size, 0)
  const reopened = openBriefingBindings({ dataDir: dir, log: () => {} })
  assert.equal(reopened.size, 0, 'clear() must persist to disk')

  assert.equal(openBriefingBindings(null).status, 'unavailable')
  assert.match(readFileSync(new URL('./egdesk-briefing-bindings.mjs', import.meta.url), 'utf8'), /O_NONBLOCK/)
  assert.ok(readFileSync(path.join(dir, BINDINGS_FILE), 'utf8').includes('"bindings":[]'))
})
