import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openChatStore } from './egdesk-chat-store.mjs'

// L49: forgetConversation calls overlap no more: one runs at a time, in arrival order, and a failure does not stop the next.
test('concurrent forgets are serialized and a failure does not block the next', async () => {
  const proto = CodexChatRuntime.prototype
  let inflight = 0, max = 0; const order = []
  const fake = { forgetConversationNow: async (t) => { inflight++; max = Math.max(max, inflight); order.push(t); await new Promise(r => setTimeout(r, 5)); inflight--; if (t === 'b') throw new Error('boom'); return { accepted: true, t } } }
  const results = await Promise.allSettled(['a', 'b', 'c', 'd'].map(t => proto.forgetConversation.call(fake, t)))
  assert.deepEqual(order, ['a', 'b', 'c', 'd']); assert.equal(max, 1)
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'fulfilled', 'fulfilled'])
})

// Only the store holds the original message IDs. A failed cleanup must leave them available for a retry.
function memoryFixture(fault) {
  const calls = [], refs = []
  let present = true, pending = 1
  const step = name => {
    calls.push(name)
    if (fault === name) throw new Error('private detail')
  }
  const runtime = {
    forgetConversationNow: CodexChatRuntime.prototype.forgetConversationNow,
    store: {
      getConversation: () => present ? { conversationId: 'native' } : null,
      localMessageIds() { step('read'); return present ? ['a', 'b'] : [] },
      deleteConversation() {
        step('history')
        const deleted = present; present = false
        return { deleted, rows: deleted ? 2 : 0, backups: [] }
      },
    },
    runs: new Map(), heartbeats: new Map(), heartbeatThreads: new Map(), deletedConversations: new Set(),
    postedInstead: new Set(), stoppedCommands: new Map(), untoldCommands: new Map(), carriedInRun: new Map(), turnMemoryNoted: new Set(),
    turnMemoryDelivered: new Map(), contextDelivered: new Map(), turnMemoryShadow: new Map(), turnMemoryLatest: new Map(),
    conversationForgetters: new Map([
      ['pending_readings', () => { step('pending_readings'); const n = pending; pending = 0; return n }],
      ['conversation_memory', ({ messageRefs }) => { refs.push([...messageRefs]); step('conversation_memory'); return messageRefs.length }],
    ]),
    threadEngines: new Map(), operationSlot: () => null,
    engines: new Map([['codex', { threadDeleteSupported: () => true, deleteThread: () => step('engine') }]]),
    pendingSendPreparations: [{ deleted: () => step('guard') }], releaseDeletedCodexEfforts: () => step('release'),
  }
  // Supply the binding normally returned by the real store, without changing the failure steps.
  const lookup = runtime.store.getConversation
  runtime.store.getConversation = () => {
    const row = lookup()
    return row && { ...row, clientThreadId: 'room', localConversationId: 'local-room' }
  }
  runtime.threadEngineProfiles = new Map()
  runtime.deletedRunBindings = new WeakMap()
  const forget = () => CodexChatRuntime.prototype.forgetConversation.call(runtime, { clientThreadId: 'room' })
  return { runtime, calls, refs, forget, recover() { fault = null; calls.length = 0 } }
}

for (const failure of ['read', 'pending_readings', 'conversation_memory']) {
  test(`forget stops before deletion on ${failure} failure and retries with original references`, async () => {
    const { forget, calls, refs, recover } = memoryFixture(failure)
    await assert.rejects(forget(), error => error.httpStatus === 503 && !error.message.includes('private detail'))
    const steps = ['read', 'pending_readings', 'conversation_memory', 'engine', 'history', 'guard', 'release']
    assert.deepEqual(calls, steps.slice(0, steps.indexOf(failure) + 1))
    recover()
    const retry = await forget()
    assert.equal(retry.accepted, true)
    assert.deepEqual(calls, steps)
    assert.deepEqual(refs.at(-1), ['chat-message:a', 'chat-message:b'])
    assert.equal(retry.modules.pending_readings, failure === 'conversation_memory' ? 0 : 1)
    recover()
    const again = await forget()
    assert.deepEqual(again.modules, { pending_readings: 0, conversation_memory: 0 })
    assert.deepEqual(refs.at(-1), [])
    assert.deepEqual(calls, ['read', 'pending_readings', 'conversation_memory', 'history', 'guard'])
  })
}

test('forget distinguishes missing reference results from an empty list, no store or no consumer', async () => {
  const { runtime, forget, refs, calls } = memoryFixture()
  for (const lookup of [undefined, () => null]) {
    runtime.store.localMessageIds = lookup
    await assert.rejects(forget(), { httpStatus: 503 })
    assert.deepEqual(calls, [])
  }
  runtime.store.localMessageIds = () => []
  assert.equal((await forget()).history.deleted, true)
  assert.deepEqual(refs, [[]])
  const noStore = memoryFixture()
  noStore.runtime.store = null
  assert.equal((await noStore.forget()).history, null)
  assert.deepEqual(noStore.calls, ['pending_readings', 'conversation_memory'])
  const unused = memoryFixture('read')
  unused.runtime.conversationForgetters.delete('conversation_memory')
  assert.equal((await unused.forget()).history.deleted, true)
})

test('forget preserves optional failures, engine remains and failed history guards', async () => {
  const partial = memoryFixture('engine')
  partial.runtime.conversationForgetters.set('work_placement', () => { throw new Error('optional') })
  const result = await partial.forget()
  assert.equal(result.accepted, true)
  assert.equal(result.modules.work_placement, 'failed')
  assert.equal(result.engineHistory[0].state, 'remains')
  assert.deepEqual(partial.calls.slice(-3), ['history', 'guard', 'release'])
  const failed = memoryFixture('history')
  assert.deepEqual((await failed.forget()).history, { deleted: false, failed: true })
  assert.deepEqual(failed.calls, ['read', 'pending_readings', 'conversation_memory', 'engine', 'history'])
})

const key = 'room'
function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'forget-serial-'))
  const store = openChatStore({ dataDir, ownerScope: 'synthetic' })
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const deny = () => assert.fail('no transport')
  const chat = new CodexChatRuntime({ request: deny, respond: deny, emit: deny, store })
  const calls = []
  const engine = chat.engines.get('codex')
  Object.assign(engine, { ensureReady: deny, threadDeleteSupported: () => true, deleteThread: async (id, slot, { recorded }) => {
    calls.push([id, slot, recorded]); return { state: 'deleted' }
  } })
  const create = localConversationId => store.createConversation({ clientThreadId: key, localConversationId })
  const replace = () => { store.deleteConversation(key); create('new') }
  const backup = (version, id) => {
    const path = join(dataDir, readdirSync(dataDir).find(name => name.endsWith('.sqlite')) + `.v${version}.bak`)
    writeFileSync(path, '', { mode: 0o600 })
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE threads (client_thread_id TEXT UNIQUE, local_conversation_id TEXT PRIMARY KEY)')
      db.prepare('INSERT INTO threads VALUES (?, ?)').run(key, id)
    } finally { db.close() }
    return () => {
      const copy = new DatabaseSync(path, { readOnly: true })
      try { return copy.prepare('SELECT local_conversation_id FROM threads WHERE client_thread_id=?').get(key)?.local_conversation_id }
      finally { copy.close() }
    }
  }
  return { chat, store, create, replace, backup, engine, calls }
}

for (const fail of [false, true]) test(`forget stops at a changed generation after native delete (rejected=${fail})`, async t => {
  const { chat, store, create, replace, backup, engine, calls } = fixture(t)
  create('old')
  store.bindNative({ clientThreadId: key, conversationId: 'left', engineId: 'codex', engineProfileId: 'first' })
  store.switchRoomAccount({ clientThreadId: key, engineProfileId: 'second' })
  store.bindNative({ clientThreadId: key, conversationId: 'current', engineId: 'codex', engineProfileId: 'second' })
  const entered = Promise.withResolvers(), resume = Promise.withResolvers(), remove = engine.deleteThread
  engine.deleteThread = async (...args) => {
    const result = await remove(...args); entered.resolve(); await resume.promise
    if (fail) throw Error('offline failure')
    return result
  }
  const pending = chat.forgetConversation({ clientThreadId: key })
  await entered.promise
  replace()
  const saved = backup(1, 'new')
  const preparation = chat.beginSendPreparation(); preparation.bind({ clientThreadId: key })
  const dispatch = { clientThreadId: key, localConversationId: 'new' }
  chat.pendingCodexDispatches.add(dispatch)
  resume.resolve()
  const out = await pending
  assert.deepEqual([store.getConversation(key)?.localConversationId, saved()], ['new', 'new'])
  assert.deepEqual(calls, [['current', 'second', true]])
  assert.equal(out.history.deleted, false)
  assert.equal(chat.pendingCodexDispatches.has(dispatch), true)
  assert.doesNotThrow(() => preparation.check()); preparation.release()
})

test('a replacing module cannot hand the next module or engine the new room', async t => {
  const { chat, store, create, replace, calls } = fixture(t)
  create('old'); store.bindNative({ clientThreadId: key, conversationId: 'old-native', engineId: 'codex' })
  let later = 0
  chat.onForgetConversation('first', replace)
  chat.onForgetConversation('later', () => ++later)
  await chat.forgetConversation(key)
  assert.deepEqual([later, calls.length, store.getConversation(key)?.localConversationId], [0, 0, 'new'])
})

test('a replacement between the runtime check and the store transaction survives', async t => {
  const { chat, store, create } = fixture(t)
  create('old')
  const remove = store.deleteConversation
  store.deleteConversation = (...args) => { remove(key); create('new'); return remove(...args) }
  const out = await chat.forgetConversation(key)
  assert.equal(store.getConversation(key)?.localConversationId, 'new')
  assert.equal(out.history.deleted, false)
})

test('delete scrubs only matching backup generations', async t => {
  const { chat, create, backup } = fixture(t)
  create('old')
  const one = backup(1, 'old'), two = backup(2, 'new'), three = backup(3, 'old')
  const out = await chat.forgetConversation(key)
  assert.equal(out.history.deleted, true)
  assert.deepEqual([one(), two(), three()], [undefined, 'new', undefined])
})

test('a confirmed zero-row retry still scrubs a retained backup and cancels a prepared first send', async t => {
  const { chat, store, backup } = fixture(t)
  const preparation = chat.beginSendPreparation()
  const later = backup(4, 'old')
  const { history } = await chat.forgetConversation(key)
  assert.equal(history.deleted, false); assert.equal(history.rows, 0); assert.equal(later(), undefined)
  preparation.bind({ clientThreadId: key })
  assert.throws(() => preparation.check(), { code: 'CONVERSATION_NOT_FOUND' })
  preparation.release()
  assert.equal(store.getConversation(key), null)
})

for (const mode of ['unreadable', 'missing result', 'recreated after commit', 'committed']) {
  test(`forget releases prepared sends and run ownership only after verified deletion: ${mode}`, async t => {
    const { chat, store, create } = fixture(t)
    create('old')
    const remove = store.deleteConversation
    if (mode === 'unreadable') store.getConversation = () => { throw Error('read failed') }
    if (mode === 'missing result') store.deleteConversation = () => undefined
    if (mode === 'recreated after commit') store.deleteConversation = (...args) => {
      const result = remove(...args); create('new'); return result
    }
    const run = { clientThreadId: key, status: 'completed' }
    chat.ontologyEvidenceFingerprintOn = () => true
    chat.runs.set('run', run); chat.ownedRuns.add(run)
    const preparation = chat.beginSendPreparation(); preparation.bind({ clientThreadId: key })
    const out = await chat.forgetConversation(key)
    const committed = mode === 'committed'
    assert.equal(out.history?.deleted === true, committed)
    assert.equal(chat.ownedRuns.has(run), !committed)
    assert.equal(chat.runs.has('run'), !committed)
    if (committed) assert.throws(() => preparation.check(), { code: 'CONVERSATION_NOT_FOUND' })
    else assert.doesNotThrow(() => preparation.check())
    preparation.release()
  })
}

for (const mode of ['recreated', 'initially absent', 'same run key', 'different store', 'disabled']) {
  test(`the evidence flag callback cannot hand a new run to an earlier forget: ${mode}`, async t => {
    const { chat, store, create } = fixture(t)
    const absent = mode === 'initially absent'
    if (!absent) create('old')
    const old = { clientThreadId: key, localConversationId: 'old', status: 'completed' }
    if (!absent) { chat.runs.set('previous', old); chat.ownedRuns.add(old) }
    const next = { clientThreadId: key, localConversationId: 'new', status: 'completed' }
    const id = mode === 'same run key' ? 'previous' : 'next'
    const dispatch = { clientThreadId: key, localConversationId: 'new' }
    const prior = chat.beginSendPreparation(); prior.bind({ clientThreadId: key })
    let bound, reading, calls = 0, atEntry
    chat.decisionContext = { ontologyEvidenceFingerprint() {
      calls++; atEntry = store.getConversation(key)
      if (mode === 'different store') chat.store = fixture(t).store
      else if (mode !== 'same run key') create('new')
      chat.runs.set(id, next); chat.ownedRuns.add(next)
      bound = chat.beginSendPreparation(); bound.bind({ clientThreadId: key })
      reading = chat.beginSendPreparation()
      chat.pendingCodexDispatches.add(dispatch)
      return mode !== 'disabled'
    } }
    const { history } = await chat.forgetConversation(key)
    assert.equal(calls, 1); assert.equal(atEntry, null)
    assert.equal(history.deleted, !absent)
    assert.throws(() => prior.check(), { code: 'CONVERSATION_NOT_FOUND' }); prior.release()
    reading.bind({ clientThreadId: key })
    for (const preparation of [bound, reading]) { assert.doesNotThrow(() => preparation.check()); preparation.release() }
    assert.ok(chat.pendingCodexDispatches.has(dispatch) && !dispatch.historyDeleted)
    assert.equal(chat.runs.get(id), next)
    assert.ok(chat.ownedRuns.has(next))
    if (mode === 'recreated' || absent || mode === 'disabled') assert.equal(store.getConversation(key).localConversationId, 'new')
    if (mode === 'different store' || mode === 'disabled') assert.ok(chat.ownedRuns.has(old))
  })
}

test('an identical replacement is not the original run, while an unchanged sibling is still retired', async t => {
  const { chat, create } = fixture(t)
  create('old')
  const original = { clientThreadId: key, localConversationId: 'old', status: 'completed' }
  const sibling = { ...original }, replacement = { ...original }
  chat.runs.set('same', original); chat.ownedRuns.add(original)
  chat.runs.set('sibling', sibling); chat.ownedRuns.add(sibling)
  chat.decisionContext = { ontologyEvidenceFingerprint() {
    chat.runs.set('same', replacement); chat.ownedRuns.add(replacement)
    return true
  } }
  const { history } = await chat.forgetConversation(key)
  assert.equal(history.deleted, true)
  assert.equal(chat.runs.get('same'), replacement)
  assert.equal(chat.ownedRuns.has(replacement), true)
  assert.equal(chat.runs.has('sibling'), false)
  assert.equal(chat.ownedRuns.has(sibling), false)
})

for (const mode of ['row only', 'new run', 'reused key', 'empty with run', 'empty row only']) {
  test(`recreating a room in the flag callback retires only the previous runs: ${mode}`, async t => {
    const { chat, store, create, calls } = fixture(t)
    const empty = mode.startsWith('empty')
    const bind = id => {
      create(id)
      store.bindNative({ clientThreadId: key, conversationId: `thread-${id}`, engineId: 'codex', engineProfileId: `slot-${id}` })
    }
    const register = (id, generation) => {
      const run = { clientThreadId: key, localConversationId: generation, conversationId: generation && `thread-${generation}`, status: 'completed' }
      chat.runs.set(id, run); chat.ownedRuns.add(run)
      return run
    }
    if (!empty) bind('A')
    const prior = register('prior', empty ? null : 'A')
    const sibling = register('sibling', empty ? null : 'A')
    const nextId = mode === 'reused key' ? 'prior' : 'next'
    let next, preparation
    chat.decisionContext = { ontologyEvidenceFingerprint() {
      bind('B')
      if (!mode.endsWith('row only')) next = register(nextId, 'B')
      preparation = chat.beginSendPreparation(); preparation.bind({ clientThreadId: key })
      return true
    } }
    const first = await chat.forgetConversation(key)
    assert.equal(first.history.deleted, !empty)
    assert.equal(store.getConversation(key).localConversationId, 'B')
    assert.doesNotThrow(() => preparation.check()); preparation.release()
    if (next) { assert.equal(chat.runs.get(nextId), next); assert.equal(chat.ownedRuns.has(next), true) }
    assert.equal(chat.runs.has('sibling'), false); assert.equal(chat.ownedRuns.has(sibling), false)
    assert.notEqual(chat.runs.get('prior'), prior)
    assert.equal(chat.ownedRuns.has(prior), false)
    chat.decisionContext.ontologyEvidenceFingerprint = true
    const second = await chat.forgetConversation(key)
    assert.equal(second.history.deleted, true)
    assert.deepEqual(second.engineHistory.map(row => row.conversationId), ['thread-B'])
    assert.deepEqual(calls, [...(empty ? [] : [['thread-A', 'slot-A', true]]), ['thread-B', 'slot-B', true]])
  })
}

test('the same run object retargeted during the flag callback is not a cleanup candidate', async t => {
  const { chat, create } = fixture(t)
  create('old')
  const run = { clientThreadId: key, localConversationId: 'old', conversationId: 'old-native', runId: 'one', status: 'completed' }
  chat.runs.set('slot', run); chat.ownedRuns.add(run)
  chat.decisionContext = { ontologyEvidenceFingerprint() {
    run.conversationId = 'new-native'; run.runId = 'two'
    return true
  } }
  assert.equal((await chat.forgetConversation(key)).history.deleted, true)
  assert.equal(chat.runs.get('slot'), run)
  assert.equal(chat.ownedRuns.has(run), true)
})

test('a retained run from A never goes to the account of B, even when still active', async t => {
  const { chat, store, create, calls, engine } = fixture(t)
  create('A')
  store.bindNative({ clientThreadId: key, conversationId: 'thread-A', engineId: 'codex', engineProfileId: 'slot-A' })
  const run = { clientThreadId: key, localConversationId: 'A', conversationId: 'thread-A', status: 'completed' }
  chat.runs.set('prior', run); chat.ownedRuns.add(run)
  chat.decisionContext = { ontologyEvidenceFingerprint: false }
  await chat.forgetConversation(key)
  assert.ok(chat.ownedRuns.has(run))
  create('B')
  store.bindNative({ clientThreadId: key, conversationId: 'thread-B', engineId: 'codex', engineProfileId: 'slot-B' })
  chat.decisionContext.ontologyEvidenceFingerprint = true
  let ids, interrupts = 0
  chat.onForgetConversation('memory', event => { ids = event.conversationIds })
  engine.interruptTurn = () => { interrupts++ }
  run.status = 'inProgress'
  const result = await chat.forgetConversation(key)
  assert.equal(result.history.deleted, true)
  assert.deepEqual(ids, ['thread-B'])
  assert.deepEqual(calls, [['thread-A', 'slot-A', true], ['thread-B', 'slot-B', true]])
  assert.equal(interrupts, 0); assert.ok(!run.stopRequested)
  assert.equal(chat.runs.get('prior'), run); assert.ok(chat.ownedRuns.has(run))
})

for (const mode of ['same id in another store', 'missing local id']) {
  test(`forget does not reuse a committed run binding: ${mode}`, async t => {
    const { chat, store, create, calls } = fixture(t)
    create('A')
    store.bindNative({ clientThreadId: key, conversationId: 'thread-A', engineId: 'codex', engineProfileId: 'slot-A' })
    const swap = mode === 'same id in another store'
    const prior = { clientThreadId: key, localConversationId: swap ? 'A' : null, conversationId: 'thread-A', status: 'completed' }
    chat.runs.set('prior', prior); chat.ownedRuns.add(prior)
    chat.decisionContext = { ontologyEvidenceFingerprint() {
      if (swap) chat.store = fixture(t).store
      chat.store.createConversation({ clientThreadId: key, localConversationId: swap ? 'A' : 'B' })
      chat.store.bindNative({ clientThreadId: key, conversationId: 'thread-B', engineId: 'codex', engineProfileId: 'slot-B' })
      return swap
    } }
    assert.equal((await chat.forgetConversation(key)).history.deleted, true)
    assert.ok(chat.ownedRuns.has(prior))
    chat.decisionContext.ontologyEvidenceFingerprint = true
    assert.equal((await chat.forgetConversation(key)).history.deleted, true)
    assert.deepEqual(calls, [['thread-A', 'slot-A', true], ['thread-B', 'slot-B', true]])
    assert.equal(chat.runs.get('prior'), prior); assert.ok(chat.ownedRuns.has(prior))
  })
}

test('an identical replacement registered before interrupt is not the original active run', async t => {
  const { chat, create, engine } = fixture(t)
  create('A')
  const prior = { clientThreadId: key, localConversationId: 'A', conversationId: 'thread-A', runId: 'turn', status: 'inProgress' }
  const next = { ...prior }
  chat.runs.set('slot', prior); chat.ownedRuns.add(prior)
  chat.hostCompaction = { forget() { chat.runs.set('slot', next); chat.ownedRuns.add(next) } }
  chat.decisionContext = { ontologyEvidenceFingerprint: true }
  let interrupts = 0
  engine.interruptTurn = () => { interrupts++ }
  assert.equal((await chat.forgetConversation(key)).history.deleted, true)
  assert.equal(interrupts, 0); assert.ok(!next.stopRequested)
  assert.equal(chat.runs.get('slot'), next); assert.ok(chat.ownedRuns.has(next))
  assert.equal(chat.ownedRuns.has(prior), false)
})

for (const phase of ['cancel', 'release']) for (const change of ['turn', 'replacement', 'binding', 'hold', 'finished', 'unchanged']) {
  test(`forget rechecks the active run after a throwing ${phase} callback: ${change}`, async t => {
    const { chat, store, create, engine, calls } = fixture(t)
    create('A')
    store.bindNative({ clientThreadId: key, conversationId: 'native-A', engineId: 'codex', engineProfileId: 'slot-A' })
    chat.decisionContext = { ontologyEvidenceFingerprint: true }
    const log = []
    const run = { clientThreadId: key, localConversationId: 'A', conversationId: 'native-A', runId: 'turn-A', status: 'inProgress' }
    chat.runs.set('slot', run); chat.ownedRuns.add(run)
    const hold = { phase: 'turn', turnId: 'turn-A' }
    if (change === 'hold') chat.browserRunHolds.set(run, hold)
    let next = run
    const reenter = () => {
      if (change === 'turn') run.runId = 'turn-B'
      if (change === 'replacement') {
        next = { ...run, stopRequested: false }
        chat.runs.set('slot', next); chat.ownedRuns.add(next)
      }
      if (change === 'binding') run.antigravityLiveBinding = { release() { log.push('release-B') } }
      if (change === 'hold') hold.turnId = 'turn-B'
      if (change === 'finished') run.status = 'completed'
      throw Error('synthetic callback failure')
    }
    run.antigravityLiveBinding = { release() { log.push('release-A'); if (phase === 'release') reenter() } }
    chat.toolProviders.push({ cancelRun() { log.push('first'); if (phase === 'cancel') reenter() } }, { cancelRun() { log.push('second') } })
    engine.interruptTurn = (_id, turn) => { log.push(turn) }
    const result = await chat.forgetConversation(key)
    assert.equal(result.history.deleted, true)
    assert.deepEqual(calls, [['native-A', 'slot-A', true]])
    const expected = ['first', 'second', 'release-A', 'turn-A']
    assert.deepEqual(log, change === 'unchanged' ? expected : expected.slice(0, phase === 'cancel' ? 1 : 3))
    assert.equal(result.interrupted, change === 'unchanged' ? 1 : 0)
    if (change === 'unchanged' || change === 'finished') {
      assert.equal(chat.runs.has('slot'), false); assert.equal(chat.ownedRuns.has(run), false)
    } else {
      assert.equal(chat.runs.get('slot'), next); assert.ok(chat.ownedRuns.has(next))
    }
  })
}

for (const phase of ['cancel', 'release']) test(`forget cannot follow a changed live account after ${phase}`, async t => {
  const { chat, store, create, engine, calls } = fixture(t)
  create('A')
  store.bindNative({ clientThreadId: key, conversationId: 'native-A', engineId: 'codex', engineProfileId: 'slot-A' })
  chat.threadEngines.set('native-A', 'codex'); chat.threadEngineProfiles.set('native-A', 'slot-A')
  const run = { clientThreadId: key, localConversationId: 'A', conversationId: 'native-A', runId: 'turn-A', status: 'inProgress' }
  chat.runs.set('slot', run); chat.ownedRuns.add(run)
  const prep = chat.beginSendPreparation(); prep.bind({ clientThreadId: key })
  const swap = () => chat.threadEngineProfiles.set('native-A', 'slot-B')
  let interrupted = false
  chat.toolProviders.push({ cancelRun() { if (phase === 'cancel') swap() } })
  run.antigravityLiveBinding = { release() { if (phase === 'release') swap() } }
  engine.interruptTurn = () => { interrupted = true }
  const result = await chat.forgetConversation(key)
  assert.deepEqual([interrupted, calls], [false, []])
  assert.deepEqual(result.history, { deleted: false, failed: true })
  assert.equal(store.getConversation(key).localConversationId, 'A')
  assert.equal(chat.runs.get('slot'), run); assert.ok(chat.ownedRuns.has(run))
  assert.doesNotThrow(() => prep.check()); prep.release()
})

test('forget cannot start memory cleanup or deletion without a proven conversation generation', async () => {
  for (const row of [{ conversationId: 'native' }, { clientThreadId: 'room' }, { localConversationId: 'local-room' }, undefined]) {
    const { runtime, forget, calls, refs } = memoryFixture()
    runtime.store.getConversation = () => row
    assert.deepEqual((await forget()).history, { deleted: false, failed: true })
    assert.deepEqual(calls, [])
    assert.deepEqual(refs, [])
  }
})

for (const phase of ['cancel', 'release']) for (const conflict of ['engine', 'profile']) {
  test(`forget resumes only unfinished work on the original route after ${phase} changes ${conflict}`, async t => {
    const { chat, store, create, engine, calls } = fixture(t)
    create('A')
    const cid = 'native-A'
    store.bindNative({ clientThreadId: key, conversationId: cid, engineId: 'codex', engineProfileId: 'slot-A' })
    chat.threadEngines.set(cid, 'codex'); chat.threadEngineProfiles.set(cid, 'slot-A')
    chat.decisionContext = { ontologyEvidenceFingerprint: true }
    const run = { clientThreadId: key, localConversationId: 'A', conversationId: cid, runId: 'turn-A', status: 'inProgress' }
    chat.runs.set('slot', run); chat.ownedRuns.add(run)
    const steps = []
    const change = () => {
      if (conflict === 'engine') chat.threadEngines.set(cid, 'claude')
      else chat.threadEngineProfiles.set(cid, 'slot-B')
      throw Error('route changed')
    }
    chat.toolProviders.push({ cancelRun() { steps.push('cancel'); if (phase === 'cancel') change() } }, { cancelRun() { steps.push('next') } })
    run.antigravityLiveBinding = { release() { steps.push('release'); if (phase === 'release') change() } }
    engine.interruptTurn = (...args) => steps.push(args)
    const prep = chat.beginSendPreparation(); prep.bind({ clientThreadId: key })
    const first = chat.forgetConversation(key), queued = chat.forgetConversation(key)
    for (const attempt of [first, queued]) assert.deepEqual((await attempt).history, { deleted: false, failed: true })
    assert.deepEqual((await chat.forgetConversation(key)).history, { deleted: false, failed: true })
    assert.equal(store.getConversation(key).localConversationId, 'A'); assert.deepEqual(calls, [])
    assert.ok(chat.ownedRuns.has(run)); assert.doesNotThrow(() => prep.check())
    chat.threadEngines.delete(cid); chat.threadEngineProfiles.delete(cid)
    assert.equal((await chat.forgetConversation(key)).history.deleted, true)
    assert.deepEqual(steps, ['cancel', 'next', 'release', [cid, 'turn-A', 'slot-A']])
    assert.deepEqual(calls, [[cid, 'slot-A', true]])
    assert.equal(chat.ownedRuns.has(run), false); assert.equal(run.antigravityLiveBinding, null)
    assert.throws(() => prep.check(), { code: 'CONVERSATION_NOT_FOUND' }); prep.release()
  })
}

for (const conflict of ['engine', 'profile']) test(`forget checks the previous account's ${conflict} before touching the current one`, async t => {
  const { chat, store, create, calls } = fixture(t)
  create('A')
  store.bindNative({ clientThreadId: key, conversationId: 'earlier', engineId: 'codex', engineProfileId: 'one' })
  store.switchRoomAccount({ clientThreadId: key, engineProfileId: 'two' })
  store.bindNative({ clientThreadId: key, conversationId: 'current', engineId: 'codex', engineProfileId: 'two' })
  chat.threadEngines.set('earlier', conflict === 'engine' ? 'claude' : 'codex')
  chat.threadEngineProfiles.set('earlier', conflict === 'profile' ? 'two' : 'one')
  assert.deepEqual((await chat.forgetConversation(key)).history, { deleted: false, failed: true })
  assert.deepEqual(calls, [])
  chat.threadEngines.set('earlier', 'codex'); chat.threadEngineProfiles.delete('earlier')
  assert.equal((await chat.forgetConversation(key)).history.deleted, true)
  assert.deepEqual(calls, [['current', 'two', true], ['earlier', 'one', false]])
})

test('a stored account switch during cancel preserves the new binding and resumes the earlier segment on retry', async t => {
  const { chat, store, create, engine, calls } = fixture(t)
  create('A')
  store.bindNative({ clientThreadId: key, conversationId: 'earlier', engineId: 'codex', engineProfileId: 'one' })
  const run = { clientThreadId: key, localConversationId: 'A', conversationId: 'earlier', runId: 'turn-A', status: 'inProgress' }
  chat.runs.set('slot', run); chat.ownedRuns.add(run)
  const steps = []
  chat.toolProviders.push({ cancelRun() {
    steps.push('cancel')
    store.switchRoomAccount({ clientThreadId: key, engineProfileId: 'two' })
    store.bindNative({ clientThreadId: key, conversationId: 'current', engineId: 'codex', engineProfileId: 'two' })
  } })
  run.antigravityLiveBinding = { release() { steps.push('release') } }
  engine.interruptTurn = (...args) => steps.push(args)
  const prep = chat.beginSendPreparation(); prep.bind({ clientThreadId: key })
  assert.deepEqual((await chat.forgetConversation(key)).history, { deleted: false, failed: true })
  assert.equal(store.getConversation(key).conversationId, 'current')
  assert.doesNotThrow(() => prep.check()); assert.deepEqual(steps, ['cancel']); assert.deepEqual(calls, [])
  assert.equal((await chat.forgetConversation(key)).history.deleted, true)
  assert.deepEqual(steps, ['cancel', 'release', ['earlier', 'turn-A', 'one']])
  assert.deepEqual(calls, [['current', 'two', true], ['earlier', 'one', false]])
  assert.throws(() => prep.check(), { code: 'CONVERSATION_NOT_FOUND' }); prep.release()
})

test('forget refuses drifted live slot on retry when stored row lacks engineProfileId, and succeeds once restored', async t => {
  const { chat, store, create, calls } = fixture(t)
  create('A')
  store.bindNative({ clientThreadId: key, conversationId: 'native-A', engineId: 'codex' })
  const run = {
    clientThreadId: key,
    localConversationId: 'A',
    conversationId: 'native-A',
    runId: 'turn-A',
    status: 'completed',
    engine: { id: 'codex', engineProfileId: 'slot-A' },
  }
  chat.runs.set('slot-run', run); chat.ownedRuns.add(run)
  chat.threadEngines.set('native-A', 'codex')
  chat.threadEngineProfiles.set('native-A', 'slot-A')
  let failOnce = true
  chat.onForgetConversation('conversation_memory', () => {
    if (failOnce) {
      failOnce = false
      chat.threadEngineProfiles.set('native-A', 'slot-B')
      throw new Error('transient memory failure')
    }
    return 1
  })
  await assert.rejects(() => chat.forgetConversation(key), { httpStatus: 503 })
  assert.deepEqual(calls, [])
  // Even after the run is terminal or removed, retry must NOT dispatch deleteThread to drifted slot-B.
  chat.runs.delete('slot-run')
  const drifted = await chat.forgetConversation(key)
  assert.deepEqual(drifted.history, { deleted: false, failed: true })
  assert.deepEqual(calls, [])
  assert.ok(store.getConversation(key))
  // Restoring the original slot-A lets the retry complete cleanly.
  chat.threadEngineProfiles.set('native-A', 'slot-A')
  const restored = await chat.forgetConversation(key)
  assert.equal(restored.history.deleted, true)
  assert.deepEqual(calls, [['native-A', 'slot-A', true]])
})
