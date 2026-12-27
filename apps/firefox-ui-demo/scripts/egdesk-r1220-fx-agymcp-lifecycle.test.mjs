import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { createAntigravityEngineAdapter } from '../helper/antigravity-engine-adapter.mjs'

const threadId = 'session-a'
const input = [{ type: 'text', text: 'hello' }]
const models = { currentModelId: 'a', availableModels: [{ id: 'a' }, { id: 'b' }] }
const outcome = promise => promise.catch(error => error.code || 'unexpected')

// Pause exactly one ACP operation. close() deliberately leaves state() ready
// until its own gate opens, so ownership cannot be inferred from client state.
async function fixture(t, origin, phase) {
  const entered = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const closing = Promise.withResolvers()
  const clients = []
  const prompts = []
  let restarting = false
  let armed = false
  let paused = false
  let idle
  async function pause(point) {
    if (!armed || paused || phase !== point) return
    paused = true
    entered.resolve()
    await gate.promise
  }
  const adapter = createAntigravityEngineAdapter({
    snapshot: () => ({ installed: true, version: '1.5.24', versionStatus: 'supported',
      auth: { status: 'signedIn' }, models: models.availableModels, checkedAt: 1 }),
    defaultCwd: os.tmpdir(), resolveExecutable: () => '/fake',
    resumeFallbackEnabled: true,
    setTimer(fn) { idle = fn; return fn }, clearTimer() { idle = null },
    createClient({ onExit }) {
      let exited = false
      const client = {
        closes: 0,
        state: () => exited ? 'exited' : 'ready',
        info: () => ({ supportsLoadSession: true }),
        crash() { exited = true; onExit({ code: 1 }) },
        async start() { await pause(restarting ? 'restart' : 'start') },
        async newSession() { await pause('newSession'); return { sessionId: threadId, models } },
        async loadSession() {
          if (!paused && ['crash', 'restart', 'abort'].includes(phase)) {
            restarting = true
            client.crash()
            await pause('crash')
            throw new Error('exited')
          }
          if (!paused && ['summary', 'newSession'].includes(phase)) throw new Error('load failed')
          await pause('load')
          return { models }
        },
        async setModel() { await pause('model') },
        async prompt({ prompt }) { prompts.push({ client, prompt }); return { stopReason: 'end_turn' } },
        async close() {
          client.closes++
          await pause('abort')
          if (armed && (paused || phase !== 'restart')) await closing.promise
          if (!exited) { exited = true; onExit({ code: 0 }) }
        },
      }
      clients.push(client)
      return client
    },
  })
  function finish() { gate.resolve(); closing.resolve() }
  t.after(async () => { finish(); await adapter.dispose() })
  const release = () => adapter.releaseThread(threadId)
  const turn = () => outcome(adapter.startTurn({ threadId, input }))
  const resume = () => outcome(adapter.resumeThread({ threadId, model: 'b', priorMessages: async () => {
    await pause('summary'); return [{ role: 'user', text: 'prior' }]
  } }))
  if (origin !== 'missing') {
    await adapter.startThread({})
    if (origin === 'unloaded') assert.deepEqual(await release(), { status: 'unsubscribed' })
    if (origin === 'detached') clients[0].crash()
  }
  armed = true
  return { adapter, clients, prompts, release, turn, resume, finish, idle: () => idle(), entered: entered.promise }
}

const phases = ['start', 'load', 'crash', 'abort', 'restart', 'newSession', 'model', 'summary']
for (const origin of ['missing', 'unloaded', 'detached', 'live']) {
  for (const phase of origin === 'live' ? ['model'] : phases) {
    for (const event of ['commit', 'release', 'turn before commit', 'next generation']) {
      test(`${origin} / ${phase} / ${event}`, { timeout: 2000 }, async t => {
        const f = await fixture(t, origin, phase)
        const first = f.resume()
        await f.entered
        const count = f.clients.length
        const old = f.clients.at(-1)
        if (event === 'commit') {
          f.finish()
          const result = await first
          assert.equal(result.thread.id, threadId)
          if (['crash', 'abort', 'restart', 'newSession', 'summary'].includes(phase)) {
            assert.equal(result.resumeMode, 'summary_fallback')
          }
          assert.equal((await f.turn()).turn.status, 'inProgress')
          assert.equal(f.prompts[0].client, f.clients.at(-1))
          assert.equal(f.adapter.stats().residentProcesses, 1)
          assert.deepEqual(await f.release(), { status: 'unsubscribed' })
          return
        }
        const early = event === 'turn before commit' ? f.turn() : null
        const queued = event === 'next generation' ? f.resume() : null
        const rel = f.release()
        const immediate = f.turn()
        const again = f.release()
        const next = queued ? f.resume() : null
        f.finish()
        const [r1, r2, rejected, blocked, before] = await Promise.all([rel, again, first, immediate, early])
        const loaded = origin === 'detached' || origin === 'live'
        assert.deepEqual(r1, { status: loaded ? 'unsubscribed' : 'notLoaded' })
        assert.deepEqual(r2, { status: 'notLoaded' })
        assert.equal(rejected, origin === 'live' ? 'THREAD_NOT_LOADED' : 'ENGINE_UNAVAILABLE')
        assert.equal(blocked, 'THREAD_NOT_LOADED')
        if (early) assert.equal(before, 'THREAD_NOT_LOADED')
        assert.equal(old.closes, 1)
        assert.equal(f.prompts.length, 0)
        if (next) {
          assert.equal(await queued, 'THREAD_NOT_LOADED')
          assert.equal((await next).thread.id, threadId)
          old.crash() // stale exit cannot detach the new generation
          assert.equal((await f.turn()).turn.status, 'inProgress')
          assert.equal(f.prompts[0].client, f.clients.at(-1))
        }
        assert.equal(f.clients.length, count + Number(Boolean(next)))
        assert.equal(f.adapter.stats().residentProcesses, Number(Boolean(next)))
      })
    }
  }
}

for (const origin of ['missing', 'unloaded', 'detached', 'live']) {
  test(`${origin} / stable / turn and repeated release`, async t => {
    const f = await fixture(t, origin, 'none')
    const loaded = origin === 'live' || origin === 'detached'
    const turn = await f.turn()
    if (loaded) assert.equal(turn.turn.status, 'inProgress')
    else assert.equal(turn, 'THREAD_NOT_LOADED')
    const first = f.release()
    const second = f.release()
    const late = f.turn()
    f.finish()
    assert.deepEqual(await first, { status: loaded ? 'unsubscribed' : 'notLoaded' })
    assert.deepEqual(await second, { status: 'notLoaded' })
    assert.equal(await late, 'THREAD_NOT_LOADED')
    assert.equal(f.prompts.length, Number(loaded))
    assert.equal(f.adapter.stats().residentProcesses, 0)
  })
}

test('idle close / turn waiting on close must not restart after release', async t => {
  const f = await fixture(t, 'live', 'none')
  f.idle()
  const turn = f.turn()
  const rel = f.release()
  f.finish()
  assert.deepEqual(await rel, { status: 'unsubscribed' })
  assert.equal(await turn, 'THREAD_NOT_LOADED')
  assert.equal(f.clients.length, 1)
  assert.equal(f.prompts.length, 0)
})

for (const phase of ['load', 'crash', 'restart']) {
  test(`unloaded / ${phase} / single release then immediate turn`, async t => {
    const f = await fixture(t, 'unloaded', phase)
    const first = f.resume()
    await f.entered
    const count = f.clients.length
    const release = f.release()
    const turn = f.turn()
    f.finish()
    assert.equal(await first, 'ENGINE_UNAVAILABLE')
    const blocked = await turn
    assert.deepEqual([blocked, f.prompts.length, f.clients.length], ['THREAD_NOT_LOADED', 0, count])
    assert.deepEqual(await release, { status: 'notLoaded' })
    assert.equal(f.adapter.stats().residentProcesses, 0)
  })
}

test('live / synchronous release from turn notification must not dispatch a prompt', async t => {
  const f = await fixture(t, 'live', 'none')
  let release
  f.adapter.subscribe({ notification(_engine, message) {
    if (message.method === 'turn/started') release = f.release()
  } })
  const turn = f.turn()
  f.finish()
  await turn
  assert.deepEqual(await release, { status: 'unsubscribed' })
  assert.equal(f.prompts.length, 0)
  assert.equal(f.adapter.stats().activeTurns, 0)
})

test('live / warm resume crashes during model change before release', async t => {
  const f = await fixture(t, 'live', 'model')
  const first = f.resume()
  await f.entered
  f.clients[0].crash()
  const release = f.release()
  const turn = f.turn()
  f.finish()
  assert.equal(await first, 'THREAD_NOT_LOADED')
  assert.equal(await turn, 'THREAD_NOT_LOADED')
  assert.deepEqual(await release, { status: 'unsubscribed' })
  assert.equal(f.clients.length, 1)
})

test('live / turn awaiting setModel must not overwrite the model after release', async t => {
  const f = await fixture(t, 'live', 'model')
  const turn = outcome(f.adapter.startTurn({ threadId, input, model: 'b' }))
  await f.entered
  const release = f.release()
  f.finish()
  assert.equal(await turn, 'THREAD_NOT_LOADED')
  assert.deepEqual(await release, { status: 'unsubscribed' })
  assert.equal(f.prompts.length, 0)
})

test('live / closing / queued resume cancelled by second release and replaced once', async t => {
  const f = await fixture(t, 'live', 'none')
  const first = f.release()
  const queued = f.resume()
  const second = f.release()
  const next = f.resume()
  f.finish()
  assert.deepEqual(await first, { status: 'unsubscribed' })
  assert.deepEqual(await second, { status: 'notLoaded' })
  assert.equal(await queued, 'THREAD_NOT_LOADED')
  assert.equal((await next).thread.id, threadId)
  assert.equal(f.clients[0].closes, 1)
  assert.equal(f.clients.length, 2)
  assert.equal((await f.turn()).turn.status, 'inProgress')
})

test('unloaded / release and dispose share the pending client close', async t => {
  const f = await fixture(t, 'unloaded', 'load')
  const first = f.resume()
  await f.entered
  const release = f.release()
  const disposed = f.adapter.dispose()
  let done = false
  disposed.then(() => { done = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(done, false, 'dispose must wait for the detached client to close')
  f.finish()
  await Promise.all([first, release, disposed])
  assert.equal(f.clients[1].closes, 1)
  assert.equal(f.adapter.stats().residentProcesses, 0)
})
