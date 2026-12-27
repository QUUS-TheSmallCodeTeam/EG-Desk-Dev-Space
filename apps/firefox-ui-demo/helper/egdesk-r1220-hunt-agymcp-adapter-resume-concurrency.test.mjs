import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createAntigravityEngineAdapter } from './antigravity-engine-adapter.mjs'

function readySnapshot() {
  return {
    installed: true,
    version: '1.5.24',
    versionStatus: 'supported',
    auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
    models: [
      { id: 'model-a', displayName: 'Model A', isDefault: true, supportedEfforts: [], defaultEffort: null },
      { id: 'model-b', displayName: 'Model B', isDefault: false, supportedEfforts: [], defaultEffort: null },
      { id: 'model-c', displayName: 'Model C', isDefault: false, supportedEfforts: [], defaultEffort: null },
    ],
    checkedAt: Date.now(),
  }
}

test('ADAPTER-5a: live session mid-resumeThread setModel is protected from idle timer kill and claimRoom eviction', async t => {
  let setModelEntered = null
  const setModelStarted = new Promise(resolve => { setModelEntered = resolve })
  let releaseSetModel = null
  const setModelGate = new Promise(resolve => { releaseSetModel = resolve })
  let procAClosed = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    residentLimit: 1,
    idleTimeoutMs: 25,
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-A', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }
        },
        async setModel() {
          setModelEntered()
          await setModelGate
          if (state !== 'ready') {
            throw Object.assign(new Error('ACP process exited'), { code: 'ACP_PROCESS_EXITED' })
          }
          return {}
        },
        async close() {
          procAClosed++
          state = 'exited'
          onExit?.({ code: 0, signal: null })
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })

  const resumePromise = adapter.resumeThread({ threadId: 'sess-A', model: 'model-b' })
  await setModelStarted

  // Wait past idleTimeoutMs (25ms) AND attempt concurrent startThread at residentLimit=1
  await new Promise(r => setTimeout(r, 45))
  await assert.rejects(
    () => adapter.startThread({ cwd: os.tmpdir() }),
    err => err?.code === 'ENGINE_BUSY',
    'session actively running resumeThread must not be evicted by claimRoom',
  )
  assert.equal(procAClosed, 0, 'idle timer and claimRoom must not close procA during resumeThread setModel')

  releaseSetModel()
  const resumed = await resumePromise
  assert.equal(resumed.model, 'model-b')
  assert.equal(adapter.stats().residentProcesses, 1)
})

test('ADAPTER-5b: external resumeThread rejects with RUN_IN_PROGRESS while startTurn is awaiting setModel', async t => {
  let setModelEntered = null
  const setModelStarted = new Promise(resolve => { setModelEntered = resolve })
  let releaseSetModel = null
  const setModelGate = new Promise(resolve => { releaseSetModel = resolve })
  const setModelCalls = []

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-turn-race', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }, { id: 'model-c' }] } }
        },
        async setModel({ modelId }) {
          setModelCalls.push(modelId)
          if (modelId === 'model-b') {
            setModelEntered()
            await setModelGate
          }
          return {}
        },
        prompt() { return Promise.resolve({ stopReason: 'end_turn' }) },
        cancel() {},
        respond() {},
        async close() {
          state = 'exited'
          onExit?.({ code: 0, signal: null })
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })

  const turnPromise = adapter.startTurn({
    threadId: 'sess-turn-race',
    model: 'model-b',
    input: [{ type: 'text', text: 'hello' }],
  })
  await setModelStarted

  await assert.rejects(
    () => adapter.resumeThread({ threadId: 'sess-turn-race', model: 'model-c' }),
    err => err?.code === 'RUN_IN_PROGRESS',
    'external resumeThread must reject with RUN_IN_PROGRESS while startTurn is awaiting setModel',
  )

  releaseSetModel()
  await turnPromise
  await new Promise(r => setImmediate(r))
  assert.deepEqual(setModelCalls, ['model-b'])
})

test('ADAPTER-5c: releaseThread aborts an in-flight resumeThread instead of letting it resurrect a live process', async t => {
  let loadEntered = null
  const loadStarted = new Promise(resolve => { loadEntered = resolve })
  let releaseLoad = null
  const loadGate = new Promise(resolve => { releaseLoad = resolve })
  let closedCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async loadSession() {
          loadEntered()
          await loadGate
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          closedCount++
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const resumePromise = adapter.resumeThread({ threadId: 'sess-rel-race', cwd: os.tmpdir() })
  await loadStarted

  const releasePromise = adapter.releaseThread('sess-rel-race')
  releaseLoad()

  await assert.rejects(() => resumePromise, err => err?.code === 'ENGINE_UNAVAILABLE')
  await releasePromise
  assert.equal(adapter.stats().residentProcesses, 0, 'released thread must not retain a resurrected live process')
  assert.ok(closedCount >= 1, 'aborted resume process must be closed')
})

test('ADAPTER-5d: releaseThread cancels queued second resumeThread so it cannot resurrect a released session', async t => {
  let load1Entered = null
  const load1Started = new Promise(resolve => { load1Entered = resolve })
  let releaseLoad1 = null
  const load1Gate = new Promise(resolve => { releaseLoad1 = resolve })
  let spawnCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      const idx = ++spawnCount
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async loadSession() {
          if (idx === 1) {
            load1Entered()
            await load1Gate
          }
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const resume1 = adapter.resumeThread({ threadId: 'sess-queued-rel', cwd: os.tmpdir() })
  await load1Started
  const resume2 = adapter.resumeThread({ threadId: 'sess-queued-rel', cwd: os.tmpdir() })
  const releasePromise = adapter.releaseThread('sess-queued-rel')
  releaseLoad1()

  await assert.rejects(() => resume1, err => err?.code === 'ENGINE_UNAVAILABLE')
  await assert.rejects(() => resume2, err => err?.code === 'THREAD_NOT_LOADED')
  const relResult = await releasePromise
  assert.deepEqual(relResult, { status: 'notLoaded' })
  assert.equal(spawnCount, 1, 'queued resume2 must not spawn a second ACP process after releaseThread')
  assert.equal(adapter.stats().residentProcesses, 0)
})

test('ADAPTER-5e: releaseThread returns notLoaded when an already-unloaded session has a failing resumeThread in flight', async t => {
  let loadEntered = null
  const loadStarted = new Promise(resolve => { loadEntered = resolve })
  let releaseLoad = null
  const loadGate = new Promise(resolve => { releaseLoad = resolve })
  let mode = 'new'

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resumeFallbackEnabled: false,
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-unloaded-fail', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async loadSession() {
          if (mode === 'fail-load') {
            loadEntered()
            await loadGate
            throw new Error('session not found')
          }
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })
  const firstRel = await adapter.releaseThread('sess-unloaded-fail')
  assert.deepEqual(firstRel, { status: 'unsubscribed' })

  mode = 'fail-load'
  const failingResume = adapter.resumeThread({ threadId: 'sess-unloaded-fail', cwd: os.tmpdir() })
  await loadStarted
  const secondRelPromise = adapter.releaseThread('sess-unloaded-fail')
  releaseLoad()

  await assert.rejects(() => failingResume)
  const secondRel = await secondRelPromise
  assert.deepEqual(secondRel, { status: 'notLoaded' }, 'already-unloaded session must still report notLoaded')
  assert.equal(adapter.stats().residentProcesses, 0)
})

test('ADAPTER-5f: releaseThread during live-proc reuse resumeThread setModel rejects resume and closes process', async t => {
  let setModelEntered = null
  const setModelStarted = new Promise(resolve => { setModelEntered = resolve })
  let releaseSetModel = null
  const setModelGate = new Promise(resolve => { releaseSetModel = resolve })

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-reuse-rel', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }
        },
        async setModel() {
          setModelEntered()
          await setModelGate
          return {}
        },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })
  const resumePromise = adapter.resumeThread({ threadId: 'sess-reuse-rel', model: 'model-b' })
  await setModelStarted
  const releasePromise = adapter.releaseThread('sess-reuse-rel')
  releaseSetModel()

  await assert.rejects(() => resumePromise, err => err?.code === 'THREAD_NOT_LOADED')
  const relRes = await releasePromise
  assert.deepEqual(relRes, { status: 'unsubscribed' })
  assert.equal(adapter.stats().residentProcesses, 0)
})

test('ADAPTER-5g: releaseThread does not wait for or kill a newer resume2 started in resume1 rejection microtask', async t => {
  let load1Entered = null
  const load1Started = new Promise(resolve => { load1Entered = resolve })
  let releaseLoad1 = null
  const load1Gate = new Promise(resolve => { releaseLoad1 = resolve })
  let spawnCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      const idx = ++spawnCount
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async loadSession() {
          if (idx === 1) {
            load1Entered()
            await load1Gate
          }
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const r1 = adapter.resumeThread({ threadId: 'sess-next-gen', cwd: os.tmpdir() })
  let r2Promise = null
  const r1Handled = r1.catch(err => {
    r2Promise = adapter.resumeThread({ threadId: 'sess-next-gen', cwd: os.tmpdir() })
    return err
  })

  await load1Started
  const relPromise = adapter.releaseThread('sess-next-gen')
  releaseLoad1()

  const r1Err = await r1Handled
  assert.equal(r1Err?.code, 'ENGINE_UNAVAILABLE')
  const [r2Res, relRes] = await Promise.all([r2Promise, relPromise])
  assert.equal(r2Res.thread.id, 'sess-next-gen')
  assert.deepEqual(relRes, { status: 'notLoaded' }, 'older releaseThread must not claim unsubscribed on newer resume2')
  assert.equal(spawnCount, 2)
  assert.equal(adapter.stats().residentProcesses, 1, 'newer resume2 process must stay alive after older releaseThread resolves')
})

test('ADAPTER-5h: older releaseThread does not kill a slower newer resume2 still in loadSession when resume1 finishes', async t => {
  let load1Entered = null
  const load1Started = new Promise(resolve => { load1Entered = resolve })
  let releaseLoad1 = null
  const load1Gate = new Promise(resolve => { releaseLoad1 = resolve })
  let load2Entered = null
  const load2Started = new Promise(resolve => { load2Entered = resolve })
  let releaseLoad2 = null
  const load2Gate = new Promise(resolve => { releaseLoad2 = resolve })
  let spawnCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      const idx = ++spawnCount
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async loadSession() {
          if (idx === 1) {
            load1Entered()
            await load1Gate
          } else if (idx === 2) {
            load2Entered()
            await load2Gate
          }
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  const r1 = adapter.resumeThread({ threadId: 'sess-next-gen-slow', cwd: os.tmpdir() })
  let r2Promise = null
  const r1Handled = r1.catch(err => {
    r2Promise = adapter.resumeThread({ threadId: 'sess-next-gen-slow', cwd: os.tmpdir() })
    return err
  })

  await load1Started
  const relPromise = adapter.releaseThread('sess-next-gen-slow')
  releaseLoad1()

  await r1Handled
  await load2Started
  // Older releaseThread MUST resolve promptly without waiting for newer resume2's load2Gate
  const relRes = await Promise.race([
    relPromise,
    new Promise(resolve => setTimeout(() => resolve({ timedOut: true }), 150)),
  ])
  if (relRes?.timedOut) {
    releaseLoad2()
    await Promise.allSettled([relPromise, r2Promise])
    assert.fail('older releaseThread blocked waiting for newer resume2')
  }
  assert.deepEqual(relRes, { status: 'notLoaded' })

  releaseLoad2()
  const r2Res = await r2Promise
  assert.equal(r2Res.thread.id, 'sess-next-gen-slow')
  assert.equal(adapter.stats().residentProcesses, 1)
})

test('ADAPTER-5i: releaseThread closes existing loaded proc0 and rejects subsequent startTurn when resume2 in r1.catch fails with MODEL_UNAVAILABLE', async t => {
  let setModelEntered = null
  const setModelStarted = new Promise(resolve => { setModelEntered = resolve })
  let releaseSetModel = null
  const setModelGate = new Promise(resolve => { releaseSetModel = resolve })
  let closeCalls = 0
  let proc0CloseCalls = 0
  let spawnCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      const idx = ++spawnCount
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-rel-2l', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }
        },
        async loadSession() {
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }
        },
        async setModel({ modelId }) {
          if (modelId === 'model-b') {
            setModelEntered()
            await setModelGate
            return {}
          }
          if (modelId === 'model-bad') {
            await new Promise(r => setTimeout(r, 10))
            throw Object.assign(new Error('Unknown model'), { code: -32602 })
          }
          return {}
        },
        prompt() { return Promise.resolve({ stopReason: 'end_turn' }) },
        async close() {
          closeCalls++
          if (idx === 1) proc0CloseCalls++
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })
  const r1 = adapter.resumeThread({ threadId: 'sess-rel-2l', model: 'model-b' })
  let r2Promise = null
  const r1Handled = r1.catch(err => {
    r2Promise = adapter.resumeThread({ threadId: 'sess-rel-2l', model: 'model-bad' })
    return err
  })

  await setModelStarted
  const relPromise = adapter.releaseThread('sess-rel-2l')
  releaseSetModel()

  const r1Err = await r1Handled
  assert.equal(r1Err?.code, 'THREAD_NOT_LOADED')
  const relRes = await relPromise
  await assert.rejects(() => r2Promise, err => err?.code === 'MODEL_UNAVAILABLE')

  assert.deepEqual(relRes, { status: 'unsubscribed' })
  assert.equal(proc0CloseCalls, 1)
  assert.equal(spawnCount, 2)
  assert.equal(closeCalls, 2)
  assert.equal(adapter.stats().residentProcesses, 0)
  await assert.rejects(
    () => adapter.startTurn({ threadId: 'sess-rel-2l', input: [{ type: 'text', text: 'should not run' }] }),
    err => err?.code === 'THREAD_NOT_LOADED',
  )
})

test('ADAPTER-5j: releaseThread closes existing loaded proc0 when resume2 in r1.catch fails validation immediately (INVALID_CWD)', async t => {
  let setModelEntered = null
  const setModelStarted = new Promise(resolve => { setModelEntered = resolve })
  let releaseSetModel = null
  const setModelGate = new Promise(resolve => { releaseSetModel = resolve })
  let closeCalls = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      let state = 'ready'
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-rel-2p', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }, { id: 'model-b' }] } }
        },
        async setModel() {
          setModelEntered()
          await setModelGate
          return {}
        },
        async close() {
          closeCalls++
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })
  const r1 = adapter.resumeThread({ threadId: 'sess-rel-2p', model: 'model-b' })
  let r2Promise = null
  const r1Handled = r1.catch(err => {
    r2Promise = adapter.resumeThread({ threadId: 'sess-rel-2p', cwd: 'relative/invalid' })
    return err
  })

  await setModelStarted
  const relPromise = adapter.releaseThread('sess-rel-2p')
  releaseSetModel()

  const r1Err = await r1Handled
  assert.equal(r1Err?.code, 'THREAD_NOT_LOADED')
  const relRes = await relPromise
  await assert.rejects(() => r2Promise, err => err?.code === 'INVALID_CWD')

  assert.deepEqual(relRes, { status: 'unsubscribed' })
  assert.equal(closeCalls, 1)
  assert.equal(adapter.stats().residentProcesses, 0)
})

test('ADAPTER-5k: releaseThread clears session.loaded after proc crash during cold resume1 even when resume2 in r1.catch fails INVALID_CWD', async t => {
  let crashProc0 = null
  let load1Entered = null
  const load1Started = new Promise(resolve => { load1Entered = resolve })
  let releaseLoad1 = null
  const load1Gate = new Promise(resolve => { releaseLoad1 = resolve })
  let spawnCount = 0

  const adapter = createAntigravityEngineAdapter({
    snapshot: readySnapshot,
    defaultCwd: os.tmpdir(),
    resolveExecutable: () => '/usr/bin/agy-fake',
    createClient({ onExit }) {
      const idx = ++spawnCount
      let state = 'ready'
      if (idx === 1) {
        crashProc0 = () => { state = 'exited'; onExit?.({ code: 1, signal: null }) }
      }
      return {
        state: () => state,
        info: () => ({ supportsLoadSession: true, mcpCapabilities: { http: false } }),
        async start() { return this.info() },
        async newSession() {
          return { sessionId: 'sess-rel-2s', models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async loadSession() {
          if (idx === 2) {
            load1Entered()
            await load1Gate
          }
          return { models: { currentModelId: 'model-a', availableModels: [{ id: 'model-a' }] } }
        },
        async setModel() { return {} },
        prompt() { return Promise.resolve({ stopReason: 'end_turn' }) },
        async close() {
          if (state !== 'exited') {
            state = 'exited'
            onExit?.({ code: 0, signal: null })
          }
        },
      }
    },
  })
  t.after(() => adapter.dispose())

  await adapter.startThread({ cwd: os.tmpdir() })
  crashProc0()

  const r1 = adapter.resumeThread({ threadId: 'sess-rel-2s', cwd: os.tmpdir() })
  let r2Promise = null
  const r1Handled = r1.catch(err => {
    r2Promise = adapter.resumeThread({ threadId: 'sess-rel-2s', cwd: 'relative/invalid' })
    return err
  })

  await load1Started
  const relPromise = adapter.releaseThread('sess-rel-2s')
  releaseLoad1()

  const r1Err = await r1Handled
  assert.equal(r1Err?.code, 'ENGINE_UNAVAILABLE')
  const relRes = await relPromise
  await assert.rejects(() => r2Promise, err => err?.code === 'INVALID_CWD')

  assert.deepEqual(relRes, { status: 'unsubscribed' })
  assert.equal(adapter.stats().residentProcesses, 0)
  await assert.rejects(
    () => adapter.startTurn({ threadId: 'sess-rel-2s', input: [{ type: 'text', text: 'should not auto-resume' }] }),
    err => err?.code === 'THREAD_NOT_LOADED',
  )
  assert.equal(spawnCount, 2)
})
