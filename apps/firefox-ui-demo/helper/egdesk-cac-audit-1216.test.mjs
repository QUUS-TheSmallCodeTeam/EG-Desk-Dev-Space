// 임시 이름(승인 대기): codex-auth-changereview-audit-1216 회귀 테스트
// Pure-Node regression tests for EGDeskChangeReview, egdesk-file-tools,
// Antigravity/Claude/Codex engine adapters, auth probes, and provider maps.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { createChangeReview, revertChunks, reviewChunks } from '../overlay/resources/EGDeskChangeReview.mjs'
import { FILE_TOOL_NAMES, createFileToolsProvider } from './egdesk-file-tools.mjs'
import { createAcpClient } from './antigravity-acp-client.mjs'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'
import { runBoundedAgy } from './antigravity-engine-auth.mjs'
import { runBounded as runBoundedClaude } from './claude-engine-auth.mjs'
import { createClaudeTranslator } from './claude-stream-translate.mjs'
import { createClaudeEngineAdapter } from './claude-engine-adapter.mjs'
import { createInternalTurns } from './codex-internal-turn.mjs'
import { BrowserToolTransport } from './codex-browser-tool-transport.mjs'
import { describeCodexEngine } from './codex-engine-adapter.mjs'
import { mcpControlKind } from './codex-inherited-mcp.mjs'
import { engineError } from './engine-adapter.mjs'
import { openEngineProfiles } from './egdesk-engine-profiles.mjs'
import { calibrateAnswers, providerThresholds } from './egdesk-decision-provider-fallback.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex')

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

class FakeNode {
  constructor(tag) {
    this.tagName = tag.toUpperCase()
    this.children = []
    this.parentNode = null
    this.attributes = new Map()
    this.listeners = new Map()
    this.className = ''
    this.ownText = ''
    this.dataset = {}
    this.hidden = false
    this.disabled = false
  }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value) }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join('') }
  setAttribute(key, value) { this.attributes.set(key, String(value)) }
  getAttribute(key) { return this.attributes.get(key) ?? null }
  append(...children) { for (const child of children) { child.remove(); child.parentNode = this; this.children.push(child) } }
  replaceChildren(...children) { for (const child of this.children) child.parentNode = null; this.children = []; this.ownText = ''; this.append(...children) }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this); this.parentNode = null }
  matches(selector) { return selector.startsWith('.') ? this.className.split(' ').includes(selector.slice(1)) : this.tagName === selector.toUpperCase() }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]) }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null }
  addEventListener(type, callback) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(callback) }
  async click() { await Promise.all([...this.listeners.get('click') || []].map(callback => callback({ type: 'click', target: this }))) }
}

const fakeDocument = { createElement: tag => new FakeNode(tag) }

test('1. EGDeskChangeReview: dispose() during in-flight revert/undo/delete/load suppresses DOM mutation, onState, and follow-up I/O', async () => {
  // 1a. dispose() while revertReviewed is pending (resolve & SOURCE_CHANGED reject)
  for (const mode of ['resolve', 'sourceChanged']) {
    const gate = deferred()
    let resolveCalls = 0
    let readCalls = 0
    const states = []
    const text = 'a\nB\nc\n'
    const service = {
      async resolvePath({ path: p }) {
        resolveCalls++
        return { id: 'f1', kind: 'file', name: 'a.txt', relativePath: p }
      },
      async readFile() {
        readCalls++
        return { kind: 'text', text, sha256: sha256(text) }
      },
      async revertReviewed() {
        return gate.promise
      },
    }
    const review = createChangeReview({
      document: fakeDocument,
      service,
      rootId: 'r1',
      allowSourceMutations: true,
      changes: [{ path: '/p/a.txt', kind: 'update', oldText: 'a\nb\nc\n', newText: text }],
      onState: s => states.push(s),
    })
    await review.load()
    const statesBefore = states.length
    const resolvesBefore = resolveCalls
    const readsBefore = readCalls
    const statusBefore = review.element.querySelector('.egdesk-change-review-status').textContent

    const clickPromise = review.element.querySelector('.egdesk-change-review-revert').click()
    review.dispose()
    if (mode === 'resolve') gate.resolve({ written: true, unchanged: false, sha256: sha256('a\nb\nc\n') })
    else gate.reject(Object.assign(new Error('changed'), { code: 'SOURCE_CHANGED', details: { currentSourceHash: 'f'.repeat(64) } }))
    await clickPromise

    assert.equal(resolveCalls, resolvesBefore, `mode=${mode}: must not re-resolve after dispose`)
    assert.equal(readCalls, readsBefore, `mode=${mode}: must not re-read after dispose`)
    assert.equal(states.length, statesBefore, `mode=${mode}: must not emit onState after dispose`)
    assert.equal(review.element.querySelector('.egdesk-change-review-status').textContent, statusBefore)
    assert.equal(review.element.querySelector('.egdesk-change-review-error').hidden, true)
  }

  // 1b. dispose() during undoLastRevert
  {
    const undoGate = deferred()
    let calls = 0
    let resolveCalls = 0
    let readCalls = 0
    const states = []
    let current = 'a\nB\nc\n'
    const service = {
      async resolvePath() { resolveCalls++; return { id: 'f1', kind: 'file', name: 'a.txt' } },
      async readFile() { readCalls++; return { kind: 'text', text: current, sha256: sha256(current) } },
      async revertReviewed({ text }) {
        calls++
        if (calls === 1) {
          current = text
          return { written: true, unchanged: false, sha256: sha256(current) }
        }
        return undoGate.promise
      },
    }
    const review = createChangeReview({
      document: fakeDocument,
      service,
      rootId: 'r1',
      allowSourceMutations: true,
      changes: [{ path: '/p/a.txt', kind: 'update', oldText: 'a\nb\nc\n', newText: 'a\nB\nc\n' }],
      onState: s => states.push(s),
    })
    await review.load()
    await review.revert(0, [0])
    const statesBefore = states.length
    const resolvesBefore = resolveCalls
    const readsBefore = readCalls

    const undoPromise = review.undoLastRevert()
    review.dispose()
    undoGate.resolve({ written: true, unchanged: false, sha256: sha256('a\nB\nc\n') })
    await undoPromise

    assert.equal(resolveCalls, resolvesBefore, 'undoLastRevert must not re-resolve after dispose')
    assert.equal(readCalls, readsBefore, 'undoLastRevert must not re-read after dispose')
    assert.equal(states.length, statesBefore, 'undoLastRevert must not emit onState after dispose')
  }

  // 1c. dispose() during deleteFile
  {
    const deleteGate = deferred()
    let resolveCalls = 0
    const states = []
    const service = {
      async resolvePath() { resolveCalls++; return { id: 'f1', kind: 'file', name: 'new.txt' } },
      async readFile() { return { kind: 'text', text: 'created\n', sha256: sha256('created\n') } },
      async deleteCreated() { return deleteGate.promise },
    }
    const review = createChangeReview({
      document: fakeDocument,
      service,
      rootId: 'r1',
      allowSourceMutations: true,
      changes: [{ path: '/p/new.txt', kind: 'add', newText: 'created\n' }],
      onState: s => states.push(s),
    })
    await review.load()
    const statesBefore = states.length
    const resolvesBefore = resolveCalls

    const deletePromise = review.deleteFile(0)
    review.dispose()
    deleteGate.resolve({ deleted: true })
    await deletePromise

    assert.equal(resolveCalls, resolvesBefore, 'deleteFile must not probe resolvePath after dispose')
    assert.equal(states.length, statesBefore, 'deleteFile must not emit onState after dispose')
    assert.equal(review.snapshot().files[0].removed, false, 'deleteFile must not mutate removed state after dispose')
  }

  // 1d. dispose() mid-load stops loading subsequent files
  {
    const file0Gate = deferred()
    const resolvedPaths = []
    const states = []
    const service = {
      async resolvePath({ path: p }) {
        resolvedPaths.push(p)
        if (p === '/p/first.txt') return file0Gate.promise
        return { id: 'f2', kind: 'file', name: 'second.txt' }
      },
      async readFile() { return { kind: 'text', text: 'x\n', sha256: sha256('x\n') } },
    }
    const review = createChangeReview({
      document: fakeDocument,
      service,
      rootId: 'r1',
      changes: [
        { path: '/p/first.txt', kind: 'update', oldText: 'a\n', newText: 'x\n' },
        { path: '/p/second.txt', kind: 'update', oldText: 'b\n', newText: 'x\n' },
      ],
      onState: s => states.push(s),
    })
    const loadPromise = review.load()
    review.dispose()
    file0Gate.resolve({ id: 'f1', kind: 'file', name: 'first.txt' })
    await loadPromise

    assert.deepEqual(resolvedPaths, ['/p/first.txt'], 'load() must stop resolving remaining files once disposed')
    assert.equal(states.length, 0)
  }
})

test('2. EGDeskChangeReview: unconfirmed undo stays hidden during re-read; concurrent mutations serialize/guard; invalid chunk indexes do not crash', async () => {
  // 2a. Unconfirmed lastRevert must NOT be exposed during post-write reloadFile
  const rereadGate = deferred()
  let readCount = 0
  let current = 'a\nB\nc\nd\n'
  const service = {
    async resolvePath() { return { id: 'f1', kind: 'file', name: 'a.txt' } },
    async readFile() {
      readCount++
      if (readCount === 2) return rereadGate.promise
      return { kind: 'text', text: current, sha256: sha256(current) }
    },
    async revertReviewed({ text }) {
      current = text
      return { written: true, unchanged: false, sha256: sha256(text) }
    },
  }
  const review = createChangeReview({
    document: fakeDocument,
    service,
    rootId: 'r1',
    allowSourceMutations: true,
    changes: [{ path: '/p/a.txt', kind: 'update', oldText: 'a\nb\nc\n', newText: 'a\nB\nc\nd\n' }],
  })
  await review.load()
  const revertPromise = review.revert(0, [0])
  // Wait for revertReviewed to finish and enter post-write readFile
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(review.snapshot().canUndo, false, 'canUndo must remain false before re-read confirms the write')
  assert.equal(review.element.querySelector('.egdesk-change-review-undo').hidden, true)
  // Concurrent overlapping revert during in-flight mutation must be ignored cleanly
  assert.equal(await review.revert(0, [1]), null, 'overlapping revert during in-flight mutation must return null')
  assert.equal(await review.undoLastRevert(), null, 'overlapping undo during in-flight mutation must return null')
  // Finish re-read with a MISMATCHED hash (external race)
  const raced = `${current}RACED\n`
  rereadGate.resolve({ kind: 'text', text: raced, sha256: sha256(raced) })
  await revertPromise
  assert.equal(review.snapshot().canUndo, false)

  // 2b. Non-array chunkIndexes and prototype key indexes do not throw TypeError
  assert.equal(await review.revert(0, undefined), null)
  const chunks = reviewChunks('a\nb\n', 'a\nB\n').chunks
  assert.equal(revertChunks('a\nB\n', chunks, ['toString', -1, 999]), 'a\nB\n')
})

test('3. egdesk-file-tools: atomic write cleans up .egdesk-write-* temp file when fs.rename fails', async t => {
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-cac-ft-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'project')
  fs.mkdirSync(root, { recursive: true })
  const target = path.join(root, 'notes.md')
  fs.writeFileSync(target, 'original\n')

  // Right before fs.rename() (what changes earlier is seen by the edit itself, which then writes nothing), swap target into a non-empty directory so fs.rename fails with EISDIR/ENOTEMPTY.
  const { rename } = fs.promises
  let renames = 0
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    renames++
    fs.unlinkSync(target)
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'keep.txt'), 'block rename\n')
    return rename(from, to)
  })
  const provider = createFileToolsProvider({
    mode: () => 'on',
    workspaceOf: () => root,
    inspect: async ({ paths }) => {
      return { targets: Object.fromEntries(paths.map(p => [p, { exists: true, trackedFiles: 0, ignored: true }])), git: { dirty: false } }
    },
  })
  const run = { conversationId: 'c1', runId: 'r1', answerId: 'c1/r1' }
  const res = await provider.dispatch(run, {
    callId: 'c-rename-fail',
    tool: FILE_TOOL_NAMES.edit,
    arguments: { path: 'notes.md', mode: 'write', content: 'replacement\n' },
  })
  assert.equal(res.success, false); assert.equal(renames, 1)
  const leaked = fs.readdirSync(root).filter(name => name.startsWith('.egdesk-write-'))
  assert.deepEqual(leaked, [], `temp files leaked after rename failure: ${leaked.join(', ')}`)
})

test('4. egdesk-file-tools: search() skips case-folded secret stores (.SSH) on macOS/Windows', async t => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return
  const base = fs.realpathSync(createPrivateQaTempDirectory('egdesk-cac-ssh-'))
  t.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const root = path.join(base, 'project')
  fs.mkdirSync(path.join(root, '.SSH'), { recursive: true })
  fs.writeFileSync(path.join(root, '.SSH', 'id_rsa'), 'SUPER_SECRET_KEY_MARKER\n')
  fs.writeFileSync(path.join(root, 'public.txt'), 'hello world\n')

  const provider = createFileToolsProvider({ mode: () => 'on', workspaceOf: () => root })
  const run = { conversationId: 'c1', runId: 'r1', answerId: 'c1/r1' }
  const raw = await provider.dispatch(run, {
    callId: 'c-search-ssh',
    tool: FILE_TOOL_NAMES.search,
    arguments: { pattern: 'SUPER_SECRET_KEY_MARKER' },
  })
  const body = JSON.parse(raw.contentItems[0].text)
  assert.equal(body.status, 'searched')
  assert.deepEqual(body.matches, [], 'search() must never descend into case-folded .SSH secret directories')
})

test('5. antigravity-acp-client: start() cleans up child on initialize timeout/error and handles stdout/stderr error events safely', async () => {
  const children = []
  const spawnImpl = () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.killedWith = []
    child.kill = sig => {
      child.killedWith.push(sig)
      queueMicrotask(() => child.emit('close', null, sig))
      return true
    }
    children.push(child)
    return child
  }

  // 5a. initialize times out -> child must be killed and state must be 'exited'
  const client = createAcpClient({
    executablePath: '/fake/agy',
    cwd: '/private/tmp',
    spawnImpl,
    timeouts: { initializeMs: 25, closeGraceMs: 0, closeTermMs: 10, closeKillFallbackMs: 25 },
  })
  await assert.rejects(() => client.start(), { code: 'RPC_TIMEOUT' })
  assert.equal(client.state(), 'exited', 'client must transition to exited after initialize timeout')
  assert.ok(children[0].killedWith.length > 0, 'orphaned child process must be killed on initialize failure')

  // 5b. stdout/stderr 'error' events do not crash the process
  const spawnReady = () => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = sig => { queueMicrotask(() => child.emit('close', null, sig)); return true }
    child.stdin.on('data', chunk => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const msg = JSON.parse(line)
        if (msg.method === 'initialize') {
          child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })}\n`)
        }
      }
    })
    children.push(child)
    return child
  }
  const client2 = createAcpClient({ executablePath: '/fake/agy', cwd: '/private/tmp', spawnImpl: spawnReady })
  await client2.start()
  assert.doesNotThrow(() => {
    children[1].stdout.emit('error', new Error('EPIPE stdout'))
    children[1].stderr.emit('error', new Error('EPIPE stderr'))
  })
  await client2.close({ graceMs: 0 })
})

test('6. antigravity-engine-adapter: concurrent startTurn() across await setModel rejects second turn and setModel failure still reschedules idle timer', async () => {
  const setModelGate = deferred()
  let setModelCall = 0
  const promptCalls = []
  const fakeTimers = new Map()
  let nextTimerId = 1
  const fakeClient = {
    state: () => 'ready',
    info: () => ({ supportsLoadSession: false, mcpCapabilities: {} }),
    start: async () => ({}),
    newSession: async () => ({ sessionId: 'sess-race-1', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }),
    setModel: async ({ modelId }) => {
      setModelCall++
      if (modelId === 'bad-model') throw new Error('unknown model bad-model')
      return setModelGate.promise
    },
    prompt: async args => {
      promptCalls.push(args)
      return { stopReason: 'end_turn' }
    },
    cancel: () => {},
    respond: () => {},
    close: async () => ({}),
  }
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => ({ installed: true, version: '1.5.24', versionStatus: 'supported', auth: { status: 'signedIn', method: 'google', label: 'Antigravity' }, models: null }),
    defaultCwd: '/private/tmp',
    resolveExecutable: () => '/fake/agy',
    createClient: () => fakeClient,
    setTimer: (fn, ms) => { const id = nextTimerId++; fakeTimers.set(id, { fn, ms }); return id },
    clearTimer: id => { fakeTimers.delete(id) },
  })
  await adapter.startThread({ cwd: '/private/tmp' })
  assert.equal(fakeTimers.size, 1)

  // 6a. setModel failure in startTurn clears turnStarting BEFORE scheduleIdle so idle timer is restored
  await assert.rejects(
    () => adapter.startTurn({ threadId: 'sess-race-1', model: 'bad-model', input: [{ type: 'text', text: 'fail' }] }),
    err => err?.code === 'MODEL_UNAVAILABLE' && err?.httpStatus === 400,
  )
  assert.equal(fakeTimers.size, 1, 'idle timer must be rescheduled after setModel failure in startTurn')

  // 6b. Concurrent startTurn during in-flight setModel rejects with RUN_IN_PROGRESS
  const turn1Promise = adapter.startTurn({ threadId: 'sess-race-1', model: 'model-b', input: [{ type: 'text', text: 'first' }] })
  await new Promise(resolve => setImmediate(resolve))
  await assert.rejects(
    () => adapter.startTurn({ threadId: 'sess-race-1', input: [{ type: 'text', text: 'second' }] }),
    { code: 'RUN_IN_PROGRESS' },
  )
  setModelGate.resolve({})
  const turn1 = await turn1Promise
  assert.ok(turn1.turn.id)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(setModelCall, 2)
  assert.equal(promptCalls.length, 1, 'only the first startTurn must reach session/prompt')
  await adapter.dispose()
})

test('7. antigravity-engine-auth & claude-engine-auth: stdout/stderr error events settle cleanly without uncaught crash', async () => {
  const makeErrorSpawn = ({ emitStderr = false } = {}) => () => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kill = () => true
    queueMicrotask(() => {
      child.stdout.emit('error', new Error('stdout broken pipe'))
      if (emitStderr) child.stderr.emit('error', new Error('stderr broken pipe'))
      child.emit('close', 1)
    })
    return child
  }
  const agyRes = await runBoundedAgy('/fake/agy', ['--version'], { cwd: '/private/tmp', spawnImpl: makeErrorSpawn({ emitStderr: true }), timeoutMs: 200 })
  assert.equal(agyRes.status, null)
  assert.equal(agyRes.timedOut, false, 'runBoundedAgy must settle immediately on stdout/stderr error instead of crashing or hanging until timeout')
  const claudeRes = await runBoundedClaude('/fake/claude', ['--version'], { cwd: '/private/tmp', spawnImpl: makeErrorSpawn(), timeoutMs: 200 })
  assert.equal(claudeRes.status, null)
  assert.equal(claudeRes.timedOut, false, 'runBoundedClaude must settle immediately on stdout error instead of crashing or hanging until timeout')
})

test('8. claude-stream-translate: prototype keys in TodoWrite and task_notification status never leak Object.prototype functions', () => {
  const translator = createClaudeTranslator({ threadId: '11111111-1111-4111-8111-111111111111' })
  translator.beginTurn('turn-1')

  const planEvents = translator.translate({
    type: 'assistant',
    message: {
      id: 'msg-1',
      content: [{ type: 'tool_use', id: 'tu-plan', name: 'TodoWrite', input: { todos: [{ content: 'do work', status: 'toString' }] } }],
    },
  })
  assert.equal(planEvents.length, 1)
  assert.equal(planEvents[0].params.plan[0].status, 'pending')

  translator.translate({
    type: 'assistant',
    message: {
      id: 'msg-2',
      content: [{ type: 'tool_use', id: 'tu-agent', name: 'Agent', input: { description: 'sub' } }],
    },
  })
  const taskEvents = translator.translate({
    type: 'system',
    subtype: 'task_notification',
    tool_use_id: 'tu-agent',
    status: 'toString',
  })
  assert.deepEqual(taskEvents, [], 'prototype-chain status key must be rejected, not treated as a valid agent state')
})

test('9. claude-engine-adapter: failed sendUserMessage in startTurn does not corrupt turnsStarted or lastTurnId', async () => {
  let failNextSend = false
  let uuidSeq = 0
  const uuids = [
    '11111111-1111-4111-8111-111111111111',
    '22222222-2222-4222-8222-222222222222',
    '33333333-3333-4333-8333-333333333333',
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555',
    '66666666-6666-4666-8666-666666666666',
  ]
  const createTransport = opts => {
    let state = 'idle'
    return {
      start: async () => { state = 'running'; return { pid: 100, version: '2.1.332', managedMcpConfig: false, initialize: {} } },
      sendUserMessage: () => {
        if (failNextSend) {
          failNextSend = false
          throw Object.assign(new Error('stdin closed'), { code: 'CLAUDE_WRITE_FAILED' })
        }
        queueMicrotask(() => {
          opts.onMessage?.({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1 })
        })
        return true
      },
      request: async () => ({}),
      interrupt: async () => ({}),
      respondControl: () => true,
      close: async () => { state = 'exited'; opts.onExit?.({ code: 0, signal: null, reason: 'closed' }); return { code: 0, signal: null, forced: null } },
      state: () => state,
      info: () => ({ state, init: { version: '2.1.332', capabilities: [], billsApiKey: false } }),
    }
  }
  const adapter = createClaudeEngineAdapter({
    snapshot: () => ({ installed: true, version: '2.1.332', versionStatus: 'supported', auth: { status: 'signedIn', method: 'claudeai', account: 'u@example.com' } }),
    defaultCwd: '/private/tmp',
    resolveExecutable: () => '/fake/claude',
    createTransport,
    randomUUID: () => uuids[uuidSeq++],
    forkEphemeral: () => true,
    collectContextUsage: false,
  })
  const started = await adapter.startThread({ cwd: '/private/tmp' })
  const turn1 = await adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'turn 1' }] })
  await new Promise(resolve => setImmediate(resolve))

  const forked = await adapter.forkThread({ threadId: started.thread.id, lastTurnId: turn1.turn.id })

  // Turn 2 fails at sendUserMessage (definite refusal — turn never started!)
  failNextSend = true
  await assert.rejects(
    () => adapter.startTurn({ threadId: started.thread.id, input: [{ type: 'text', text: 'turn 2 fails' }] }),
    { code: 'ENGINE_UNAVAILABLE' },
  )

  // Because turn 2 never started, the pending fork and lastTurnId must remain valid!
  const forkTurn = await adapter.startTurn({ threadId: forked.thread.id, input: [{ type: 'text', text: 'branch turn' }] })
  assert.ok(forkTurn.turn.id, 'pending fork must not fail with FORK_SOURCE_MOVED after a failed sendUserMessage')
  await adapter.dispose()
})

test('10. codex-internal-turn: removes abort listener in finally and rejects already-aborted signal without starting threads', async () => {
  const turns = createInternalTurns()
  const calls = []
  const engine = {
    forkThread: async () => { calls.push('fork'); return { thread: { id: 'fork-1' } } },
    startThread: async () => { calls.push('start'); return { thread: { id: 'fresh-1', ephemeral: true } } },
    startTurn: async params => {
      calls.push('turn')
      setImmediate(() => {
        turns.feed({ method: 'item/completed', params: { threadId: params.threadId, item: { type: 'agentMessage', phase: 'final_answer', text: 'ok' } } })
        turns.feed({ method: 'turn/completed', params: { threadId: params.threadId, turn: { status: 'completed' } } })
      })
      return { turn: { id: 't1' } }
    },
    releaseThread: async () => { calls.push('release') },
  }

  // 10a. Active abort listener count returns to 0 after normal completion
  const listeners = new Set()
  const trackedSignal = {
    aborted: false,
    addEventListener(type, fn) { if (type === 'abort') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'abort') listeners.delete(fn) },
  }
  const out = await turns.run({ engine, slot: 's', parentThreadId: 'parent', text: 'hi', signal: trackedSignal })
  assert.equal(out.text, 'ok')
  assert.equal(listeners.size, 0, 'abort listener must be removed in finally to avoid leaking closures')

  // 10b. Already-aborted signal rejects immediately without calling forkThread/startThread/startTurn
  calls.length = 0
  const abortedController = new AbortController()
  abortedController.abort()
  await assert.rejects(
    () => turns.run({ engine, slot: 's', parentThreadId: 'parent', text: 'hi', signal: abortedController.signal, timeoutMs: 5000 }),
    { code: 'INTERNAL_TURN_TIMEOUT' },
  )
  assert.deepEqual(calls, [], 'already-aborted signal must not start any fork or thread')
})

test('11. codex-browser-tool-transport: synchronous throw in client.send() cleans up pending entry and timeout timer', async () => {
  const timers = new Map()
  const transport = new BrowserToolTransport({
    getOwnerKey: () => 'codex:acc-1',
    now: () => 1000,
    setTimer: (cb, delay) => { const handle = { unref() {} }; timers.set(handle, { cb, delay }); return handle },
    clearTimer: handle => timers.delete(handle),
  })
  const tid = transport.registerClient({
    chatProtocol: 2,
    closed: false,
    send() { throw new Error('EPIPE broken socket') },
  })
  transport.bindRun('run-1', 'ui-1', tid)
  await assert.rejects(
    () => transport.sendToUi({
      version: 1,
      requestId: 'req-1',
      runId: 'run-1',
      clientThreadId: 'ui-1',
      cardId: 'card-1',
      targetCardEpoch: 'epoch-1',
      deadlineMs: 2000,
      kind: 'observe',
    }),
    { code: 'BROWSER_UI_DISCONNECTED' },
  )
  assert.equal(transport.pending.size, 0, 'pending slot must be deleted when client.send throws')
  assert.equal(timers.size, 0, 'timeout timer must be cleared when client.send throws')
})

test('12. Auth/Engine/Provider lookup maps reject Object.prototype keys safely', t => {
  // codex-engine-adapter AUTH_METHODS
  const codexRow = describeCodexEngine({ ready: true, auth: { isLoggedIn: true, authMode: 'toString' } })
  assert.equal(codexRow.profiles[0].auth.method, null)

  // codex-inherited-mcp CONTROL_KIND
  assert.equal(mcpControlKind('toString'), 'other')
  assert.equal(mcpControlKind('constructor'), 'other')

  // engine-adapter ENGINE_ERRORS
  assert.throws(() => engineError('toString'), { code: 'INVALID_ENGINE_ERROR' })
  assert.throws(() => engineError('__proto__'), { code: 'INVALID_ENGINE_ERROR' })

  // egdesk-engine-profiles DEFAULT_ENGINE_PROFILE_IDS
  const dir = fs.realpathSync(createPrivateQaTempDirectory('egdesk-cac-prof-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const profiles = openEngineProfiles({ dataDir: dir, log: () => {} })
  assert.equal(profiles.active('toString'), null)

  // egdesk-decision-provider-fallback PROVIDER_SETTINGS
  assert.ok(providerThresholds('toString') && typeof providerThresholds('toString').margin === 'number')
  assert.doesNotThrow(() => calibrateAnswers('toString', { q: { type: 'predicate', probability: 0.5 } }))
})
