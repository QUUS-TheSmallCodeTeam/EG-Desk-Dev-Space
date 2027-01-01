import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CODEMAP_BRIDGE_CODES,
  CODEMAP_RUST_FLAG,
  assertLoopbackRequest,
  createCodeMapBridge,
  createCodeMapToolProvider,
  isCodeMapRustEnabled,
  isLoopbackHost,
  resolveCodeMapExecutable,
  trackCodeMapRoots,
} from './egdesk-codemap-bridge.mjs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RUST_DIR = path.resolve(HERE, '..', 'helper-rust', 'code-map')
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'r2-test',
  GIT_AUTHOR_EMAIL: 'r2-test@example.invalid',
  GIT_COMMITTER_NAME: 'r2-test',
  GIT_COMMITTER_EMAIL: 'r2-test@example.invalid',
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function makeGitRepo(baseDir, name = 'repo') {
  const root = path.join(baseDir, name)
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.mjs'), "import { bee } from './b.mjs'\nexport function alpha() { return bee() }\n")
  fs.writeFileSync(path.join(root, 'src', 'b.mjs'), 'export function bee() { return 2 }\n')
  execFileSync('git', ['-C', root, 'init', '-q', '-b', 'main'], { env: GIT_ENV })
  execFileSync('git', ['-C', root, 'add', '-A'], { env: GIT_ENV })
  execFileSync('git', ['-C', root, 'commit', '-q', '-m', 'init'], { env: GIT_ENV })
  return fs.realpathSync(root)
}

function makeFakeSpawn(behavior) {
  const spawns = []
  const spawnDriver = (bin, args, opts) => {
    const child = new EventEmitter()
    child.pid = 40_000 + spawns.length
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killed = false
    child.kill = signal => {
      child.killed = true
      setImmediate(() => child.emit('exit', null, signal || 'SIGTERM'))
    }
    const received = []
    let buf = ''
    child.stdin.on('data', chunk => {
      buf += chunk.toString('utf8')
      let idx
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 1)
        received.push(line)
        behavior?.({ child, line, index: spawns.length - 1, received, bin, args, opts })
      }
    })
    child.stdin.on('end', () => {
      if (!child.killed) setImmediate(() => child.emit('exit', 0, null))
    })
    spawns.push({ bin, args, opts, child, received })
    return child
  }
  return { spawnDriver, spawns }
}

function writeFakeBin(dir, name = 'code-map') {
  const bin = path.join(dir, name)
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  fs.writeFileSync(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  return bin
}

test('flag EGDESK_CODEMAP_RUST is strictly default off and spawns zero processes when off', async t => {
  for (const val of [undefined, '', 'off', '0', '1', 'true', 'ON', 'on ']) {
    assert.equal(isCodeMapRustEnabled({ [CODEMAP_RUST_FLAG]: val }), false, String(val))
  }
  assert.equal(isCodeMapRustEnabled({ [CODEMAP_RUST_FLAG]: 'on' }), true)

  const { spawnDriver, spawns } = makeFakeSpawn()
  const bridge = createCodeMapBridge({ env: {}, spawnDriver })
  t.after(() => bridge.close())

  assert.equal(bridge.isEnabled(), false)
  assert.equal(bridge.status().state, 'disabled')
  await assert.rejects(bridge.context({ cwd: '/tmp' }), err => err.code === CODEMAP_BRIDGE_CODES.DISABLED)
  await assert.rejects(bridge.refresh({ cwd: '/tmp', path: 'a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.DISABLED)
  await assert.rejects(bridge.links({ cwd: '/tmp', path: 'a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.DISABLED)
  assert.deepEqual(await bridge.onFilesChanged([{ rootId: 'r1', relativePath: 'a.mjs' }]), [])
  assert.equal(spawns.length, 0, 'disabled bridge must never spawn a process')
  assert.deepEqual(await bridge.close(), { closed: true, spawned: false })
})

test('lazy startup, sanitized child env, loopback and path guards, and 0-byte secret protection', async t => {
  const dir = makeTempDir('eg-cm-guard-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const allowedRoot = path.join(dir, 'allowed')
  const outsideRoot = path.join(dir, 'outside')
  fs.mkdirSync(allowedRoot, { recursive: true })
  fs.mkdirSync(outsideRoot, { recursive: true })
  const fakeBin = writeFakeBin(dir)

  const { spawnDriver, spawns } = makeFakeSpawn(({ child, line }) => {
    const req = JSON.parse(line)
    child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { echoMethod: req.method, params: req.params } }) + '\n')
  })

  const secretKey = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-')
  const bridge = createCodeMapBridge({
    env: {
      [CODEMAP_RUST_FLAG]: 'on',
      OPENAI_API_KEY: secretKey,
      ANTHROPIC_API_KEY: secretKey,
      HOME: dir,
      TMPDIR: dir,
    },
    executable: fakeBin,
    allowedRoots: [allowedRoot],
    spawnDriver,
  })
  t.after(() => bridge.close())

  // Lazy startup: constructor spawns nothing
  assert.equal(bridge.status().state, 'idle')
  assert.equal(spawns.length, 0)

  // Loopback helper checks
  assert.equal(isLoopbackHost('127.0.0.1'), true)
  assert.equal(isLoopbackHost('127.0.0.1:39218'), true)
  assert.equal(isLoopbackHost('[::1]:39218'), true)
  assert.equal(isLoopbackHost('192.168.1.5'), false)
  assert.equal(isLoopbackHost('example.com'), false)
  assert.equal(assertLoopbackRequest({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: '127.0.0.1:39218' } }), true)
  assert.throws(
    () => assertLoopbackRequest({ socket: { remoteAddress: '10.0.0.9' }, headers: { host: '127.0.0.1:39218' } }),
    err => err.code === CODEMAP_BRIDGE_CODES.LOOPBACK_REQUIRED,
  )

  // Path & URL & secret validation rejects BEFORE spawning any process
  await assert.rejects(bridge.context({ cwd: 'relative/path' }), err => err.code === CODEMAP_BRIDGE_CODES.PATH_DENIED)
  await assert.rejects(bridge.context({ cwd: 'https://evil.example/repo' }), err => err.code === CODEMAP_BRIDGE_CODES.LOOPBACK_REQUIRED)
  await assert.rejects(bridge.context({ cwd: outsideRoot }), err => err.code === CODEMAP_BRIDGE_CODES.PATH_DENIED)
  await assert.rejects(bridge.context({ cwd: allowedRoot, path: '../outside/a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.PATH_DENIED)
  await assert.rejects(bridge.context({ cwd: allowedRoot, path: path.join(outsideRoot, 'a.mjs') }), err => err.code === CODEMAP_BRIDGE_CODES.PATH_DENIED)
  await assert.rejects(bridge.refresh({ cwd: allowedRoot, path: 'src/a.mjs#alpha' }), err => err.code === CODEMAP_BRIDGE_CODES.INVALID_PARAMS)
  await assert.rejects(bridge.context({ cwd: allowedRoot, query: `leak ${secretKey}`, rejectSecrets: true }), err => err.code === CODEMAP_BRIDGE_CODES.SECRET_BLOCKED)
  await assert.rejects(bridge.refresh({ cwd: allowedRoot, path: 'src/a.mjs', session: secretKey }), err => err.code === CODEMAP_BRIDGE_CODES.SECRET_BLOCKED)
  assert.equal(spawns.length, 0, 'rejected calls must never spawn the Rust process')

  // Prompt containing a secret is scrubbed to 0 secret bytes before hitting child stdin
  const res = await bridge.context({ cwd: allowedRoot, prompt: `please check alpha using ${secretKey} right now` })
  assert.equal(spawns.length, 1)
  assert.deepEqual(spawns[0].args, ['serve', '--stdio'])
  assert.equal(spawns[0].opts.env.OPENAI_API_KEY, undefined, 'parent secret env vars must never enter child env')
  assert.equal(spawns[0].opts.env.ANTHROPIC_API_KEY, undefined)
  assert.equal(spawns[0].received.length, 1)
  assert.equal(spawns[0].received[0].includes(secretKey), false, '0 bytes of secret may ever reach child stdin')
  assert.equal(res.params.prompt.includes('alpha'), true)
  assert.equal(res.params.prompt.includes(secretKey), false)

  // stderr secret masking in status()
  spawns[0].child.stderr.write(`debug error ${secretKey}\n`)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(bridge.status().stderrTail.includes(secretKey), false)
})

test('timeout tears down hung stdio worker and abnormal exit recovers automatically on next call', async t => {
  const dir = makeTempDir('eg-cm-recover-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const fakeBin = writeFakeBin(dir)

  const { spawnDriver, spawns } = makeFakeSpawn(({ child, line, index }) => {
    const req = JSON.parse(line)
    if (index === 0) {
      // First worker hangs forever -> triggers timeout
      return
    }
    if (index === 1) {
      // Second worker crashes abruptly mid-request
      setImmediate(() => child.emit('exit', 137, null))
      return
    }
    // Third worker succeeds
    child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { ok: true, worker: index } }) + '\n')
  })

  const bridge = createCodeMapBridge({
    env: { [CODEMAP_RUST_FLAG]: 'on' },
    executable: fakeBin,
    spawnDriver,
    requestTimeoutMs: 80,
    stopTimeoutMs: 80,
    maxRestarts: 4,
  })
  t.after(() => bridge.close())

  // 1) Timeout on hung worker 0
  await assert.rejects(bridge.links({ cwd: dir, path: 'src/a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.TIMEOUT)
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0].child.killed, true)

  // 2) Abnormal exit on crashing worker 1
  await assert.rejects(bridge.links({ cwd: dir, path: 'src/a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.DISCONNECTED)
  assert.equal(spawns.length, 2)

  // 3) Automatic recovery on worker 2
  const recovered = await bridge.links({ cwd: dir, path: 'src/a.mjs' })
  assert.equal(spawns.length, 3)
  assert.deepEqual(recovered, { ok: true, worker: 2 })
  assert.equal(bridge.status().restarts, 2)
})

test('tool restrictions also apply before reading a workspace memo or a concept for the prompt', () => {
  const runtime = Object.create(CodexChatRuntime.prototype)
  runtime.codeMap = { enabled: () => true }
  const folder = (engine, context = {}, ceiling = null) =>
    runtime.codeMapTurnFolder(engine, { prefetchFolder: HERE, ...context }, ceiling)
  for (const engine of ['codex', 'claude']) {
    assert.equal(folder(engine), HERE)
    for (const option of [{ stateless: true }, { cardTurn: true }, { executionPolicy: 'browser-bounded' }, { prefetchFolder: null }]) {
      assert.equal(folder(engine, option), null)
    }
    assert.equal(folder(engine, {}, { mcp: 'none' }), null)
  }
  for (const engine of ['antigravity', 'other']) assert.equal(folder(engine), null)
  runtime.codeMap.enabled = () => false
  assert.equal(folder('codex'), null)
})

test('the same read catalog reaches workspace turns in Codex and Claude only', () => {
  let enabled = true
  const provider = createCodeMapToolProvider({ isEnabled: () => enabled })
  const runtime = Object.create(CodexChatRuntime.prototype)
  runtime.toolProviders = [provider]
  runtime.codeMap = { provider }
  const catalog = (engineId, options = {}, policy = null) =>
    runtime.collectToolSpecs(policy, { engineId, codeMapFolder: HERE, ...options })
  const names = ['map_overview', 'map_search', 'map_node']
  const codex = catalog('codex')
  assert.deepEqual(codex.specs.map(s => s.name), names)
  assert.equal(codex.specs.some(s => 'cwd' in s.inputSchema.properties), false)
  assert.deepEqual(catalog('claude').specs, codex.specs)
  assert.deepEqual(catalog('codex', { toolCeiling: { files: 'read' } }).manifest, codex.manifest)
  assert.deepEqual(catalog('codex', { forManifest: true, codeMapFolder: null }).manifest, codex.manifest)
  assert.deepEqual(catalog('antigravity').specs, [])
  assert.deepEqual(catalog('codex', { codeMapFolder: null }).specs, [])
  assert.deepEqual(catalog('codex', { toolCeiling: { mcp: 'none' } }).specs, [])
  assert.deepEqual(catalog('codex', {}, 'browser-bounded').specs, [])
  enabled = false
  assert.deepEqual(catalog('codex').specs, [])
})

test('a code map tool cannot select its folder, write, cross runs or transmit a secret', async t => {
  const root = fs.realpathSync(makeTempDir('eg-cm-tool-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  let deliver
  const { spawnDriver, spawns } = makeFakeSpawn(({ child, line }) => {
    const req = JSON.parse(line)
    deliver = text => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { has_map: true, text } }) + '\n')
  })
  const bridge = createCodeMapBridge({ env: { [CODEMAP_RUST_FLAG]: 'on' }, executable: writeFakeBin(root), allowedRoots: [root], spawnDriver })
  t.after(() => bridge.close())
  const provider = createCodeMapToolProvider(bridge)
  const run = { status: 'inProgress', engineId: 'codex' }
  const call = (tool, args = {}, owner = run) => provider.dispatch(owner, { tool, arguments: args })
  const secret = ['sk', 'proj', 'abcdefghijklmnopqrstuvwxyz123456'].join('-')
  assert.equal((await call('map_overview')).success, false)
  provider.bindRun(run, root)
  for (const [tool, args] of [['map_search', { cwd: root, query: 'x' }], ['map_note', {}], ['map_refresh', {}],
    ['map_node', { path: '../elsewhere' }], ['map_search', { query: secret }], ['map_search', { query: 'a', limit: -1 }]]) {
    assert.equal((await call(tool, args)).success, false, tool)
  }
  assert.equal((await call('map_overview', {}, { ...run })).success, false)
  for (const restriction of [{ cardTurn: true }, { stateless: true }, { executionPolicy: 'browser-bounded' },
    { toolCeiling: { mcp: 'none' } }, { engineId: 'antigravity' }]) {
    const restricted = { ...run, ...restriction }
    provider.bindRun(restricted, root)
    assert.equal((await call('map_overview', {}, restricted)).success, false)
  }
  const other = { ...run }
  provider.bindRun(other, path.dirname(root))
  assert.equal((await call('map_overview', {}, other)).success, false)
  assert.equal(spawns.length, 0, 'forbidden calls write zero bytes, including to startup')
  const answer = call('map_search', { query: '일정' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(JSON.parse(spawns[0].received[0]).method, 'codemap/read')
  assert.deepEqual(JSON.parse(spawns[0].received[0]).params, { cwd: root, name: 'map_search', arguments: { query: '일정' } })
  deliver(secret)
  const blocked = await answer
  assert.equal(blocked.success, false)
  assert.ok(!JSON.stringify(blocked).includes(secret))
  const late = call('map_overview')
  await new Promise(resolve => setImmediate(resolve))
  provider.cancelRun(run)
  deliver('private after close')
  assert.equal((await late).success, false)
  assert.equal((await call('map_overview')).success, false)
})

test('live Rust code-map serve --stdio integration: context, links, refresh, file.changed, and clean close', async t => {
  const bin = resolveCodeMapExecutable({ helperRustDir: RUST_DIR })
  const dir = makeTempDir('eg-cm-live-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const repoRoot = makeGitRepo(dir)

  // Track workflow roots helper
  const fakeWorkflow = { watchRoot: () => true, releaseRoot: () => {} }
  const roots = trackCodeMapRoots(fakeWorkflow)
  fakeWorkflow.watchRoot({ rootId: 'repo-1', absolutePath: repoRoot })
  assert.equal(roots.resolveRoot('repo-1'), repoRoot)

  const bridge = createCodeMapBridge({
    env: { [CODEMAP_RUST_FLAG]: 'on' },
    executable: bin,
    resolveRoot: roots.resolveRoot,
    allowedRoots: () => roots.roots(),
  })
  t.after(() => bridge.close())

  // 1) Lazy start: not spawned yet
  assert.equal(bridge.status().pid, null)

  const provider = createCodeMapToolProvider(bridge)
  const run = { status: 'inProgress', engineId: 'claude' }
  provider.bindRun(run, repoRoot)
  const tool = (tool, args = {}) => provider.dispatch(run, { tool, arguments: args })
  assert.match((await tool('map_overview')).contentItems[0].text, /NO_MAP/)

  // 2) Read-only links works even before map.sqlite exists and creates no DB
  const preLinks = await bridge.links({ cwd: repoRoot, path: 'src/a.mjs' })
  assert.equal(preLinks.exists, true)
  assert.equal(preLinks.read_only, true)
  assert.equal(preLinks.auto_confirmed, false)
  assert.equal(preLinks.confirmable, true)
  assert.deepEqual(preLinks.imports, ['src/b.mjs'])
  assert.equal(fs.existsSync(path.join(repoRoot, '.git', 'code-map', 'map.sqlite')), false)
  assert.ok(Number.isInteger(bridge.status().pid))

  // 3) Scan + add note via Rust CLI, then query context & links over the live stdio bridge
  execFileSync(bin, ['--cwd', repoRoot, 'scan'], { env: GIT_ENV })
  const noteRaw = execFileSync(bin, ['--cwd', repoRoot, '--json', 'note', 'src/a.mjs#alpha', 'alpha calls bee ZEBRA-R2'], { env: GIT_ENV, encoding: 'utf8' })
  assert.equal((await tool('map_overview')).success, true)
  assert.match((await tool('map_node', { path: 'src/a.mjs' })).contentItems[0].text, /alpha/)
  assert.match((await tool('map_search', { query: 'ZEBRA' })).contentItems[0].text, /ZEBRA-R2/)
  const note = JSON.parse(noteRaw)

  const ctx = await bridge.context({ cwd: repoRoot, prompt: 'check ZEBRA-R2 contract', includeOverview: true })
  assert.equal(ctx.has_map, true)
  assert.equal(ctx.notes.some(n => n.id === note.id), true)
  assert.match(ctx.context_text, /ZEBRA-R2/)

  const linksAfter = await bridge.links({ cwd: repoRoot, path: 'src/a.mjs', includeCommits: true })
  assert.equal(linksAfter.read_only, true)
  assert.ok(Array.isArray(linksAfter.commit_relations) && linksAfter.commit_relations.length > 0)

  // 4) Edit file and trigger onFilesChanged -> codemap/refresh marks note stale
  fs.writeFileSync(path.join(repoRoot, 'src', 'a.mjs'), "import { bee } from './b.mjs'\nexport function alpha() { return bee() + 1 }\n")
  const refreshed = await bridge.onFilesChanged([{ rootId: 'repo-1', relativePath: 'src/a.mjs' }])
  assert.equal(refreshed.length, 1)
  assert.equal(refreshed[0].ok, true)
  assert.equal(refreshed[0].result.mode, 'files')
  assert.equal(refreshed[0].result.file_changed, true)
  assert.equal(refreshed[0].result.stale_ids.includes(note.id), true)

  // 5) Clean close exits child cleanly and rejects further calls
  const closed = await bridge.close()
  assert.deepEqual(closed, { closed: true, spawned: true })
  assert.equal(bridge.status().state, 'closed')
  await assert.rejects(bridge.links({ cwd: repoRoot, path: 'src/a.mjs' }), err => err.code === CODEMAP_BRIDGE_CODES.CLOSED)
})

test('codex-bridge-server.mjs wires EGDESK_CODEMAP_RUST strictly behind default-off guard', () => {
  const server = fs.readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  assert.match(server, /import \{ createCodeMapBridge, createCodeMapToolProvider, isCodeMapRustEnabled, trackCodeMapRoots \} from '\.\/egdesk-codemap-bridge\.mjs'/)
  assert.match(server, /import \{ codeMapConceptText, reconcileCodeLinksForFiles \} from '\.\/egdesk-ontology-codemap-sync\.mjs'/)
  const start = server.indexOf('if (isCodeMapRustEnabled(process.env)) {')
  assert.ok(start > 0, 'EGDESK_CODEMAP_RUST guard block present')
  const end = server.indexOf('\n}\n', start)
  assert.ok(end > start, 'EGDESK_CODEMAP_RUST guard block closes cleanly')
  const block = server.slice(start, end)
  assert.match(block, /createCodeMapBridge\(/)
  assert.match(block, /chat\.registerToolProvider\(chat\.codeMap\.provider\)/)
  assert.match(block, /topics: \['file\.changed'\]/)
  assert.match(block, /codeMapBridge\.onFilesChanged/)
  assert.match(block, /reconcileCodeLinksForFiles\(/)
  assert.match(block, /concepts: \(params, result\) => codeMapConceptText\(\{ store: ontologyStore, codeMap: codeMapBridge, params, result \}\)/)
  assert.match(block, /chat\.codeMap =/)
  assert.match(block, /enabled: \(\) => codeMapBridge\.isEnabled\(\)/)
  assert.match(block, /codeMapBridge\.close\(\)/)
  assert.match(block, /process\.once\('exit', \(\) => \{ try \{ codeMapBridge\?\.disposeSync\?\.\(\) \} catch \{\} \}\)/)
  assert.match(server, /codeMapBridge: \(\) => codeMapBridge/)
  assert.match(server, /\.\.\.\(codeMapBridge \? \{ codeMapRust: true \} : \{\}\)/)
})
