import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

const MAIN = 'codex-default'
const WORK = 'codex-abcdef01'
const owner = value => createHash('sha256').update(value).digest('hex')

async function fixture(t) {
  const dataDir = createPrivateQaTempDirectory('egdesk-agent-account-')
  const open = () => openChatStore({ dataDir, ownerScope: 'local-desktop-test' })
  let store = open()
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }) })
  let active = MAIN, workReady = true, workOwner = 'account-work'
  const slots = new Map([[MAIN, 'available'], [WORK, 'available']])
  const calls = [], replies = [], threads = new Map()
  let serial = 0
  const key = slot => slot === MAIN ? 'account-main' : slot === WORK ? workOwner : null
  const profiles = {
    calls: [],
    runProfile(profileId, revision) {
      this.calls.push([profileId, revision])
      const n = revision ?? 3
      if (profileId === 'unknown-agent') throw Object.assign(new Error('Agent not found'), { code: 'PROFILE_NOT_FOUND' })
      const engineProfileId = profileId === 'work' && n !== 1 ? WORK : profileId === 'legacy' ? null : MAIN
      return { binding: { profileId, revision: n, hash: `${profileId}/${n}` }, developerInstructions: 'Fixture agent', model: { engine: 'codex', engineProfileId, modelId: 'saved-model', effort: null } }
    },
  }
  const engine = {
    id: 'codex', describe: () => ({ id: 'codex', version: '0.162.1', profiles: [...slots].map(([id, status]) => ({ id, status, active: id === active })) }),
    refresh: async () => ({}), dispose() {}, subscribe() { return () => {} },
    capabilities: () => new Set(['stream', 'resume', 'interrupt', 'modelSelect.perTurn']),
    async ensureReady(slot) { calls.push(['ensure', slot]); return this.isReady(slot) },
    isReady: (slot = active) => slots.get(slot) === 'available' && (slot !== WORK || workReady),
    ownerKey: (slot = active) => key(slot),
    request(method, params, slot = active) { throw new Error(`Unexpected ${method} for ${slot}`) },
    respond(id, result, error, slot = active) { replies.push({ id, result, error, slot }); return true },
    async startThread(params, slot = active) {
      calls.push(['thread/start', slot, params])
      const thread = { id: `thread-${++serial}`, turns: [] }; threads.set(thread.id, { slot, thread }); return { thread, model: params.model }
    },
    async resumeThread(params, slot = active) {
      calls.push(['thread/resume', slot, params]); assert.equal(threads.get(params.threadId)?.slot, slot)
      return { thread: threads.get(params.threadId).thread }
    },
    async startTurn(params, slot = active) {
      calls.push(['turn/start', slot, params]); assert.equal(threads.get(params.threadId)?.slot, slot)
      const turn = { id: `turn-${++serial}`, status: 'inProgress', items: [] }; threads.get(params.threadId).thread.turns.push(turn); return { turn }
    },
    async releaseThread() { return { status: 'unsubscribed' } },
    async interruptTurn(threadId, turnId, slot = active) { calls.push(['turn/interrupt', slot, { threadId, turnId }]) },
  }
  const runtime = () => {
    const chat = new CodexChatRuntime({ engines: [engine], profiles, store, requireStore: true, getOwnerKey: () => key(active) })
    chat.setConnection(true)
    return chat
  }
  const complete = (chat, run, slot) => {
    const turn = threads.get(run.conversationId).thread.turns.find(turn => run.runId === turn.id)
    turn.status = 'completed'
    return chat.handleNotification({ method: 'turn/completed', params: { threadId: run.conversationId, turn } }, 'codex', slot)
  }
  return { engine, runtime, complete, calls, replies, profiles, slots, get store() { return store },
    restart() { store.close(); store = open(); return runtime() },
    get active() { return active }, set active(id) { active = id },
    set workReady(value) { workReady = value }, set workOwner(value) { workOwner = value },
  }
}

const send = (chat, room, request, extra = {}) => chat.send({ clientThreadId: room, requestId: request, message: request, ...extra })
const runState = (chat, run) => chat.snapshot(run.conversationId).runs.find(row => row.runId === run.runId)

test('saved revisions isolate two concurrent accounts; request slot hints cannot change routing, and per-turn overrides do not move a running model', async t => {
  const f = await fixture(t), chat = f.runtime()
  const [a, b] = await Promise.all([
    send(chat, 'main', 'one', { profileId: 'work', profileRevision: 1, engineProfileId: WORK }),
    send(chat, 'work', 'two', { profileId: 'work', engineProfileId: MAIN }),
  ])
  assert.deepEqual(f.profiles.calls, [['work', 1], ['work', undefined]], 'runtime resolved one trusted revision per send')
  assert.deepEqual([runState(chat, a).engine.engineProfileId, runState(chat, b).engine.engineProfileId], [MAIN, WORK])
  assert.deepEqual([runState(chat, a).accountIdentity.ownerHash, runState(chat, b).accountIdentity.ownerHash], [owner('account-main'), owner('account-work')])
  assert.equal(f.active, MAIN)
  const approval = { id: 'work/1', method: 'item/commandExecution/requestApproval', params: { threadId: b.conversationId, turnId: b.runId, itemId: 'cmd', command: 'pwd' } }
  await chat.handleServerRequest(approval, 'codex', MAIN)
  assert.equal(runState(chat, b).pendingApprovals.length, 0, 'another slot cannot inject a callback into the work thread')
  await chat.handleServerRequest(approval, 'codex', WORK)
  const approvalId = runState(chat, b).pendingApprovals[0].approvalId
  await chat.replyApproval({ ...b, approvalId, decision: 'decline' })
  assert.equal(f.replies.at(-1).slot, WORK)
  await assert.rejects(send(chat, 'work', 'blocked', { conversationId: b.conversationId, model: 'new-model' }), { code: 'RUN_IN_PROGRESS' })
  assert.equal(runState(chat, b).parentTurnConfiguration.model, 'saved-model')
  await f.complete(chat, b, WORK)
  const next = await send(chat, 'work', 'next', { conversationId: b.conversationId, profileId: 'work', model: 'new-model' })
  assert.equal(runState(chat, next).parentTurnConfiguration.model, 'new-model')
  assert.deepEqual(f.calls.filter(([op]) => op === 'turn/start').map(([, slot, params]) => [slot, params.model]), [[MAIN, 'saved-model'], [WORK, 'saved-model'], [WORK, 'new-model']])
  chat.setConnection('codex', false, { engineProfileId: WORK, processLost: true })
  assert.equal(runState(chat, next).status, 'failed')
  assert.equal(runState(chat, a).status, 'inProgress')
  assert.equal(f.active, MAIN)
})

test('persisted binding survives store/runtime restart and refuses a different saved slot or changed owner before native dispatch', async t => {
  const f = await fixture(t), chat = f.runtime()
  const first = await send(chat, 'work', 'first', { profileId: 'work' })
  await f.complete(chat, first, WORK)
  const restarted = f.restart()
  const route = { conversationId: first.conversationId, clientThreadId: 'work' }
  assert.deepEqual(restarted.requestEngineRoute(route, { verifyAccount: false }), { engineId: 'codex', engineProfileId: WORK })
  assert.equal(f.store.getConversation('work').engineProfileId, WORK)
  const before = f.calls.length
  await assert.rejects(send(restarted, 'work', 'conflict', { ...route, profileId: 'main', model: 'new-model' }), { code: 'ENGINE_PROFILE_CONFLICT', httpStatus: 409 })
  assert.equal(f.calls.length, before)
  await restarted.resume(route)
  assert.equal(runState(restarted, first).engine.engineProfileId, WORK)
  const next = await send(restarted, 'work', 'next', route)
  assert.equal(runState(restarted, next).engine.engineProfileId, WORK)
  assert.deepEqual(f.calls.slice(before).filter(([op]) => op !== 'ensure').map(([op, slot]) => [op, slot]), [['thread/resume', WORK], ['turn/start', WORK]])
  await f.complete(restarted, next, WORK)
  const nativeBefore = f.calls.filter(([op]) => op !== 'ensure').length
  f.workOwner = 'changed-work-owner'
  await assert.rejects(send(restarted, 'work', 'other-owner', route), { code: 'NATIVE_ACCOUNT_MISMATCH' })
  await assert.rejects(restarted.resume(route), { code: 'NATIVE_ACCOUNT_MISMATCH' })
  assert.equal(f.calls.filter(([op]) => op !== 'ensure').length, nativeBefore)
  assert.equal(f.active, MAIN)
})

test('a missing, disabled, offline or unsigned saved slot fails closed; null selections use the active account', async t => {
  const f = await fixture(t), chat = f.runtime()
  f.slots.delete(WORK)
  await assert.rejects(send(chat, 'missing', 'missing', { profileId: 'work' }), { code: 'ENGINE_PROFILE_UNAVAILABLE' })
  f.slots.set(WORK, 'disabled')
  await assert.rejects(send(chat, 'disabled', 'disabled', { profileId: 'work' }), { code: 'ENGINE_PROFILE_UNAVAILABLE' })
  f.slots.set(WORK, 'available'); f.workReady = false
  await assert.rejects(send(chat, 'offline', 'offline', { profileId: 'work' }), { code: 'ENGINE_UNAVAILABLE' })
  f.workReady = true; f.workOwner = null
  await assert.rejects(send(chat, 'unsigned', 'unsigned', { profileId: 'work' }), { code: 'NATIVE_ACCOUNT_UNVERIFIED' })
  await assert.rejects(send(chat, 'unknown', 'unknown', { profileId: 'unknown-agent' }), { code: 'PROFILE_NOT_FOUND' })
  assert.equal(f.calls.some(([op]) => op === 'thread/start' || op === 'turn/start'), false)
  for (const room of ['missing', 'disabled', 'offline', 'unsigned', 'unknown']) assert.equal(f.store.getConversation(room), null)
  const plain = await send(chat, 'legacy', 'legacy', { profileId: 'legacy', engineProfileId: WORK })
  assert.equal(runState(chat, plain).engine.engineProfileId, MAIN)
  assert.equal(f.active, MAIN)
})

test('persistent checks the routed slot, preserves approval/interrupt and resets from its own checkpoint after restart', async t => {
  const f = await fixture(t), chat = f.runtime(), describe = f.engine.describe
  const model = 'gpt-6.3-astra', pick = { profileId: 'work', engineProfileId: WORK, model, effort: 'persistent' }
  const offered = [{ id: model, supportedEfforts: ['low', 'persistent'], defaultEffort: 'low' }]
  let version = null, listed = null, signedIn = true
  f.engine.describe = () => ({ ...describe(), version: '0.177.3', profiles: describe().profiles.map(row => ({ ...row,
    auth: { status: row.id === MAIN || signedIn ? 'signedIn' : 'signedOut', method: 'chatgpt' } })) })
  f.engine.slotCapabilities = slot => slot === WORK ? { version } : null
  f.engine.models = slot => slot === WORK ? listed : offered
  await assert.rejects(send(chat, 'work', 'missing', pick), { code: 'EFFORT_UNSUPPORTED' })
  listed = offered
  await assert.rejects(send(chat, 'work', 'unknown', pick), { code: 'EFFORT_UNSUPPORTED' })
  version = '0.169.0'
  await assert.rejects(send(chat, 'work', 'old', pick), { code: 'EFFORT_UNSUPPORTED' })
  version = '0.177.3'; signedIn = false
  await assert.rejects(send(chat, 'work', 'out', pick), { code: 'EFFORT_UNSUPPORTED' })
  assert.equal(f.store.getConversation('work'), null)
  assert.equal(f.calls.some(([op]) => op === 'thread/start' || op === 'turn/start'), false)
  signedIn = true
  await assert.rejects(send(chat, 'work', 'conflicting-hint', { ...pick, engineProfileId: MAIN }), { code: 'EFFORT_UNSUPPORTED' })
  await assert.rejects(send(chat, 'work', 'no-slot', { profileId: 'work', model, effort: 'persistent' }), { code: 'EFFORT_UNSUPPORTED' })
  assert.equal(f.store.getConversation('work'), null)
  assert.equal(f.calls.some(([op]) => op === 'thread/start' || op === 'turn/start'), false)
  const first = await send(chat, 'work', 'go', pick)
  const approval = { id: 'work/1', method: 'item/commandExecution/requestApproval', params: { threadId: first.conversationId, turnId: first.runId, itemId: 'cmd', command: 'pwd' } }
  await chat.handleServerRequest(approval, 'codex', WORK)
  const approvalId = runState(chat, first).pendingApprovals[0].approvalId
  await chat.replyApproval({ ...first, approvalId, decision: 'decline' })
  assert.equal(f.replies.at(-1).slot, WORK)
  await chat.interrupt(first)
  assert.deepEqual(f.calls.at(-1), ['turn/interrupt', WORK, { threadId: first.conversationId, turnId: first.runId }])
  await f.complete(chat, first, WORK)
  const restarted = f.restart(), route = { conversationId: first.conversationId, clientThreadId: 'work' }
  await restarted.resume(route) // fixture omits reasoningEffort and model, so the durable checkpoint is the only proof
  const replay = await send(restarted, 'work', 'go', pick)
  assert.equal(replay.runId, first.runId)
  await assert.rejects(send(restarted, 'work', 'go', { ...pick, effort: 'low' }), { code: 'REQUEST_CONFLICT' })
  const next = await send(restarted, 'work', 'ordinary', route)
  assert.equal(next.accepted, true)
  assert.deepEqual(f.calls.filter(([op]) => op === 'turn/start').map(([, slot, p]) => [slot, p.model, p.effort]), [[WORK, model, 'persistent'], [WORK, model, 'low']])
  await f.complete(restarted, next, WORK)
  f.workOwner = 'a-different-owner'
  await assert.rejects(send(restarted, 'work', 'changed', { ...route, ...pick }), { code: 'NATIVE_ACCOUNT_MISMATCH' })
  assert.equal(f.calls.filter(([op]) => op === 'turn/start').length, 2)
})

test('persistent: a lost or contradictory account reply leaves only a reset obligation across a real SQLite reopen', async t => {
  for (const slot of [MAIN, WORK]) for (const lost of [true, false]) {
    const f = await fixture(t), describe = f.engine.describe, start = f.engine.startTurn
    const model = 'gpt-6.3-astra', profile = slot === WORK ? { profileId: 'work', engineProfileId: WORK } : {}
    f.engine.describe = () => ({ ...describe(), version: '0.177.3', profiles: describe().profiles.map(row => ({ ...row,
      auth: { status: 'signedIn', method: 'chatgpt' } })) })
    f.engine.slotCapabilities = () => ({ version: '0.177.3' })
    f.engine.models = () => [{ id: model, supportedEfforts: ['medium', 'persistent'], defaultEffort: 'medium' }]
    f.engine.startTurn = async (params, account) => {
      const accepted = await start(params, account)
      assert.equal(account, slot)
      if (lost) throw Error('synthetic lost acknowledgement')
      return { ...accepted, model: 'other' }
    }
    const pick = { ...profile, model, effort: 'persistent' }
    await assert.rejects(send(f.runtime(), 'ui', 'go', pick), { dispatchStatus: 'unknown', resumeRequired: true })
    const conversationId = f.store.getConversation('ui').conversationId
    f.engine.startTurn = start
    f.engine.resumeThread = async p => ({ thread: { id: p.threadId, turns: [] } })
    const back = f.restart()
    await back.resume({ clientThreadId: 'ui', conversationId })
    assert.equal((await send(back, 'ui', 'go', pick)).dispatchStatus, 'unknown')
    // The room is now pinned. No new Agent model or UI effort was selected.
    await send(back, 'ui', 'next', { conversationId })
    assert.deepEqual(f.calls.filter(([op]) => op === 'turn/start').map(([, account, p]) => [account, p.model, p.effort]),
      [[slot, model, 'persistent'], [slot, model, 'medium']])
  }
})

test('observed persistent state survives SQLite reopen without a confirmed persistent turn, separately for each account', async t => {
  for (const slot of [MAIN, WORK]) for (const observation of ['start', 'resume', 'unexpected', 'settings']) {
    const f = await fixture(t), describe = f.engine.describe, start = f.engine.startTurn, open = f.engine.startThread
    const model = 'gpt-6.3-astra', profile = slot === WORK ? { profileId: 'work' } : {}
    const offered = [{ id: model, supportedEfforts: ['medium', 'persistent'], defaultEffort: 'medium' }]
    let listed = observation === 'start' ? null : offered, resumeState = null
    // Saved account selection only; this Agent has no model override.
    const load = f.profiles.runProfile.bind(f.profiles)
    f.profiles.runProfile = (...args) => { const row = load(...args); row.model.modelId = null; return row }
    f.engine.describe = () => ({ ...describe(), version: '0.177.3', profiles: describe().profiles.map(row => ({ ...row,
      auth: { status: 'signedIn', method: 'chatgpt' } })) })
    f.engine.slotCapabilities = () => ({ version: '0.177.3' })
    f.engine.models = () => listed
    f.engine.startThread = async (...args) => ({ ...await open(...args), model, reasoningEffort: observation === 'start' ? 'persistent' : 'medium' })
    f.engine.resumeThread = async p => ({ thread: { id: p.threadId, turns: [] }, ...resumeState })
    const chat = f.runtime(), first = () => send(chat, 'ui', 'first', profile)
    const events = name => f.store.listEvents('ui', { limit: 500 }).events.filter(e => e.event === name)
    if (observation === 'start') {
      await assert.rejects(first(), { code: 'EFFORT_UNSUPPORTED', dispatchStatus: 'rejected' })
      assert.equal(events('native.thread.bound')[0].details.resetEffortModel, model)
      assert.equal(f.calls.some(([op]) => op === 'turn/start'), false)
    } else if (observation === 'unexpected') {
      f.engine.startTurn = async (...args) => ({ ...await start(...args), reasoningEffort: 'persistent' })
      await assert.rejects(first(), { code: 'EFFORT_UNSUPPORTED', resumeRequired: true })
      assert.equal(f.calls.filter(([op, id]) => op === 'turn/interrupt' && id === slot).length, 1)
      assert.equal(events('run.configuration').length, 0)
      f.engine.startTurn = start
    } else {
      const run = await first()
      await f.complete(chat, run, slot)
      if (observation === 'resume') {
        const back = f.restart()
        listed = null; resumeState = { model, reasoningEffort: 'persistent' }
        await back.resume({ clientThreadId: 'ui', conversationId: run.conversationId })
        await assert.rejects(send(back, 'ui', 'refused', { conversationId: run.conversationId }), { code: 'EFFORT_UNSUPPORTED', dispatchStatus: 'rejected' })
        resumeState = null
      } else {
        const notice = effort => ({ method: 'thread/settings/updated', params: { threadId: run.conversationId, threadSettings: { model, effort } } })
        await chat.handleNotification(notice('persistent'), 'codex', slot === MAIN ? WORK : MAIN)
        assert.equal(events('native.effort.reset').length, 0)
        await chat.handleNotification(notice('persistent'), 'codex', slot)
        await chat.handleNotification(notice('medium'), 'codex', slot)
        assert.equal(events('native.effort.reset').length, 1)
        assert.equal(events('run.configuration').length, 1)
        assert.notEqual(events('run.configuration')[0].details.configuration.effortSource, 'native-turn')
      }
    }
    listed = offered
    const conversationId = f.store.getConversation('ui').conversationId
    const back = f.restart()
    await back.resume({ clientThreadId: 'ui', conversationId })
    const next = await send(back, 'ui', 'next', { conversationId })
    const last = () => f.calls.filter(([op]) => op === 'turn/start').at(-1)
    assert.deepEqual([last()[1], last()[2].model, last()[2].effort], [slot, model, 'medium'], observation)
    assert.equal(events('native.effort.reset').at(-1).details.resetEffortModel, null)
    await f.complete(back, next, slot)
    const again = f.restart()
    await send(again, 'ui', 'last', { conversationId })
    assert.equal(last()[2].effort, undefined, 'a confirmed ordinary reset retires the obligation')
  }
})

const astra = 'gpt-6.3-astra'
function advertisePersistent(f) {
  const describe = f.engine.describe, load = f.profiles.runProfile.bind(f.profiles)
  f.profiles.runProfile = (...args) => { const row = load(...args); row.model.modelId = null; return row }
  f.engine.describe = () => ({ ...describe(), version: '0.177.3', profiles: describe().profiles.map(row => ({ ...row,
    auth: { status: 'signedIn', method: 'chatgpt' } })) })
  f.engine.slotCapabilities = () => ({ version: '0.177.3' })
  f.engine.models = () => [{ id: astra, supportedEfforts: ['medium', 'persistent'], defaultEffort: 'medium' }]
  f.engine.resumeThread = async p => ({ thread: { id: p.threadId, turns: [] } })
}
const signalEffort = (chat, slot, threadId, effort = 'persistent', model = astra) => chat.handleNotification({
  method: 'thread/settings/updated', params: { threadId, ...(effort ? { threadSettings: { model, effort } } : {}) },
}, 'codex', slot)

test('persistent: identical observations during a reset supersede a bare ACK, unrelated notices do not, including across SQLite reopen', async t => {
  for (const slot of [MAIN, WORK]) for (const timing of ['before', 'after', 'unrelated']) {
    const f = await fixture(t); advertisePersistent(f)
    const chat = f.runtime(), start = f.engine.startTurn, other = slot === MAIN ? WORK : MAIN
    const first = await send(chat, 'ui', 'initial', { model: astra, effort: 'persistent', ...(slot === WORK ? { profileId: 'work', engineProfileId: slot } : {}) })
    await f.complete(chat, first, slot)
    const route = { conversationId: first.conversationId }
    f.engine.startTurn = async (p, account) => {
      const reply = await start(p, account)
      assert.deepEqual([account, p.model, p.effort], [slot, astra, 'medium'])
      await signalEffort(chat, other, p.threadId)
      await signalEffort(chat, slot, 'other-thread')
      if (timing === 'before') for (let i = 0; i < 100; i++) await signalEffort(chat, slot, p.threadId)
      await signalEffort(chat, slot, p.threadId, null)
      await signalEffort(chat, slot, p.threadId, 'medium')
      return reply
    }
    const ordinary = await send(chat, 'ui', 'ordinary', { ...route, model: astra, effort: 'medium' })
    if (timing === 'after') await signalEffort(chat, slot, first.conversationId)
    await f.complete(chat, ordinary, slot)
    const events = f.store.listEvents('ui', { limit: 500 }).events
    const resets = events.filter(e => e.event === 'native.effort.reset').map(e => e.details.resetEffortModel)
    assert.deepEqual(resets, timing === 'before' ? [astra] : timing === 'after' ? [astra, null, astra] : [astra, null])
    assert.deepEqual(events.filter(e => e.event === 'run.configuration').map(e => e.details.configuration.effortSource), ['turn-request', 'turn-request'])
    f.engine.startTurn = start
    const again = f.restart(), last = await send(again, 'ui', 'again', route)
    const starts = () => f.calls.filter(([op]) => op === 'turn/start').map(([, account, p]) => [account, p.model, p.effort])
    assert.deepEqual(starts().at(-1), [slot, timing === 'unrelated' ? undefined : astra, timing === 'unrelated' ? undefined : 'medium'])
    await f.complete(again, last, slot)
    await send(f.restart(), 'ui', 'restored', route)
    assert.deepEqual(starts().at(-1), [slot, undefined, undefined])
  }
})

test('persistent: early notices apply only to an in-flight matching slot and verified returned id; unbound floods stay bounded', async t => {
  for (const slot of [MAIN, WORK]) for (const mode of ['match', 'unrelated', 'flood', 'epoch']) {
    const f = await fixture(t); advertisePersistent(f)
    const chat = f.runtime(), open = f.engine.startThread, other = slot === MAIN ? WORK : MAIN
    const profile = slot === WORK ? { profileId: 'work' } : {}
    await signalEffort(chat, slot, 'thread-1') // no start outstanding
    const states = chat.engineStates.size
    for (let n = 0; n < 512; n++) await signalEffort(chat, 'unknown-' + n, 'unbound-' + n)
    assert.equal(chat.engineStates.size, states)
    assert.equal(chat.openingCodexThreads.size, 0)
    f.engine.startThread = async (...args) => {
      const { thread } = await open(...args)
      await signalEffort(chat, other, thread.id)
      await signalEffort(chat, slot, 'unrelated')
      await signalEffort(chat, slot, thread.id, null)
      if (mode === 'flood') for (let i = 0; i < 512; i++) await signalEffort(chat, slot, 'unbound-' + i)
      if (mode !== 'unrelated') await signalEffort(chat, slot, thread.id, 'persistent', 'not-a-routing-instruction')
      const [pending] = chat.openingCodexThreads
      assert.ok(pending.ids.size <= 32)
      assert.equal(Boolean(pending.overflow), mode === 'flood')
      if (mode === 'epoch') chat.reset('codex', { engineProfileId: slot })
      return { thread, model: astra }
    }
    const attempt = send(chat, 'ui', 'ordinary', profile)
    if (mode === 'epoch') {
      await assert.rejects(attempt, { code: 'ACCOUNT_CHANGED' })
      assert.equal(f.calls.some(([op]) => op === 'turn/start'), false)
    } else {
      const sent = await attempt
      const params = f.calls.find(([op]) => op === 'turn/start')[2]
      assert.deepEqual([params.model, params.effort], mode === 'unrelated' ? [undefined, undefined] : [astra, 'medium'])
      await f.complete(chat, sent, slot)
      const binding = f.store.listEvents('ui', { limit: 100 }).events.find(e => e.event === 'native.thread.bound')
      assert.equal(binding.details.resetEffortModel, mode === 'unrelated' ? undefined : astra)
      assert.equal(chat.threadSessions.size <= 1, true)
    }
    assert.equal(chat.openingCodexThreads.size, 0)
  }
})

test('persistent: concurrent starts consult their own slot and returned thread only, even if replies arrive in reverse order', async t => {
  const f = await fixture(t); advertisePersistent(f)
  const chat = f.runtime(), open = f.engine.startThread
  const ready = Promise.withResolvers(), waiting = []
  f.engine.startThread = async (...args) => {
    const { thread } = await open(...args)
    const release = Promise.withResolvers()
    waiting.push({ id: thread.id, slot: args[1] ?? MAIN, release })
    if (waiting.length === 3) ready.resolve()
    await release.promise
    return { thread, model: astra }
  }
  const starts = Promise.all([send(chat, 'a', 'one'), send(chat, 'b', 'two'), send(chat, 'c', 'three', { profileId: 'work' })])
  await ready.promise
  const [first, second] = waiting.filter(t => t.slot === MAIN), work = waiting.find(t => t.slot === WORK)
  await signalEffort(chat, MAIN, first.id)
  await signalEffort(chat, WORK, second.id)
  await signalEffort(chat, MAIN, work.id)
  for (const { release } of waiting.reverse()) release.resolve()
  await starts
  const byId = new Map(f.calls.filter(([op]) => op === 'turn/start').map(([, slot, p]) => [p.threadId, [slot, p.effort]]))
  assert.deepEqual(byId.get(first.id), [MAIN, 'medium'])
  assert.deepEqual(byId.get(second.id), [MAIN, undefined])
  assert.deepEqual(byId.get(work.id), [WORK, undefined])
  assert.equal(chat.openingCodexThreads.size, 0)
})

test('persistent: only a committed deletion retires that room, late notices do not disable another account', async t => {
  for (const slot of [MAIN, WORK]) {
    const f = await fixture(t); advertisePersistent(f)
    const chat = f.runtime(), other = slot === MAIN ? WORK : MAIN
    const pick = id => ({ model: astra, effort: 'persistent', ...(id === WORK ? { profileId: 'work', engineProfileId: id } : {}) })
    const selected = await send(chat, 'selected', 'one', pick(slot))
    const kept = await send(chat, 'kept', 'two', pick(other))
    await f.complete(chat, selected, slot); await f.complete(chat, kept, other)
    const cid = selected.conversationId, target = chat.threads.get(cid), remove = f.store.deleteConversation
    f.store.deleteConversation = () => { throw Error('synthetic deletion failed') }
    assert.equal((await chat.forgetConversation('selected')).history.failed, true)
    assert.equal(chat.threadSessions.get(cid).resetRequired, true)
    await signalEffort(chat, slot, cid)
    assert.equal(chat.threadEffortLifetimes.get(target).generation, 1)
    f.store.deleteConversation = remove
    assert.equal((await chat.forgetConversation('selected')).history.deleted, true)
    assert.equal(chat.threadSessions.has(cid), false)
    assert.equal(chat.threadEffortLifetimes.has(target), false)
    assert.equal(chat.threadSessions.get(kept.conversationId).resetRequired, true)
    await signalEffort(chat, slot, cid); await signalEffort(chat, slot, cid, null)
    assert.equal(f.store.getConversation('selected'), null)
    assert.equal(chat.storeHealthy, true)
    await send(chat, 'kept', 'three', { conversationId: kept.conversationId })
    assert.equal(f.calls.filter(([op]) => op === 'turn/start').at(-1)[2].effort, 'medium')
    assert.equal(chat.threadSessions.size, 0)
    await send(chat, 'fresh', 'four')
  }
})

test('persistent: deletion crossing a thread start, resume or turn reply cannot rebind or write into the deleted room', async t => {
  for (const phase of ['opening', 'resuming', 'activating', 'resetting', 'lost']) {
    const f = await fixture(t); advertisePersistent(f)
    const chat = f.runtime(), pick = { model: astra, effort: 'persistent', profileId: 'work', engineProfileId: WORK }
    const gate = Promise.withResolvers(), arrived = Promise.withResolvers()
    const op = phase === 'opening' ? 'startThread' : phase === 'resuming' ? 'resumeThread' : 'startTurn'
    let existing
    if (phase === 'resuming' || phase === 'resetting') {
      existing = await send(chat, 'ui', 'one', pick)
      await f.complete(chat, existing, WORK)
    }
    const original = f.engine[op]
    f.engine[op] = async (p, slot) => {
      const result = await original(p, slot)
      arrived.resolve(p.threadId || result.thread.id)
      await gate.promise
      if (phase === 'lost') throw Error('synthetic acknowledgement loss')
      return phase === 'resuming' ? { ...result, model: astra, reasoningEffort: 'persistent' } : result
    }
    const request = phase === 'resuming' ? chat.resume({ clientThreadId: 'ui', conversationId: existing.conversationId })
      : send(chat, 'ui', 'delayed', existing ? { conversationId: existing.conversationId } : pick)
    const reply = request.catch(error => error)
    const cid = await arrived.promise
    assert.equal((await chat.forgetConversation('ui')).history.deleted, true, phase)
    assert.equal(chat.openingCodexThreads.size + chat.pendingCodexDispatches.size, 0)
    await signalEffort(chat, WORK, cid)
    gate.resolve()
    const error = await reply
    if (phase !== 'lost') assert.equal(error.code, 'CONVERSATION_NOT_FOUND', phase)
    else assert.equal(error.message, 'synthetic acknowledgement loss')
    if (phase !== 'resuming') assert.equal(error.dispatchStatus, phase === 'opening' ? 'rejected' : 'unknown')
    assert.equal(chat.storeHealthy, true, phase)
    assert.equal(chat.threadSessions.has(cid), false, phase)
    assert.equal(chat.threadEffortLifetimes.has(chat.threads.get(cid)), false, phase)
    assert.equal(chat.pendingCodexDispatches.size + chat.pendingStarts.size + chat.pendingResumes.size + chat.openingCodexThreads.size, 0)
    assert.equal(f.store.getConversation('ui'), null)
    assert.equal(f.calls.filter(([op]) => op === 'turn/interrupt').length, ['activating', 'resetting'].includes(phase) ? 1 : 0)
    f.engine[op] = original
    await signalEffort(chat, WORK, cid)
    assert.equal((await send(chat, 'fresh', 'fresh')).accepted, true)
  }
})

test('persistent: failed local deletion during an ordinary ACK preserves a new observation; committed deletion still retires it when engine history remains', async t => {
  const f = await fixture(t); advertisePersistent(f)
  const chat = f.runtime(), start = f.engine.startTurn, remove = f.store.deleteConversation
  const first = await send(chat, 'room', 'initial', { model: astra, effort: 'persistent' })
  await f.complete(chat, first, MAIN)
  const gate = Promise.withResolvers(), arrived = Promise.withResolvers(), cid = first.conversationId
  f.engine.startTurn = async (...args) => { const reply = await start(...args); arrived.resolve(); await gate.promise; return reply }
  f.engine.threadDeleteSupported = () => true
  f.engine.deleteThread = async () => { throw Error('native history remains') }
  f.store.deleteConversation = () => { throw Error('local deletion failed') }
  const attempt = send(chat, 'room', 'ordinary', { conversationId: cid })
  await arrived.promise
  const failed = await chat.forgetConversation('room')
  assert.equal(failed.history.failed, true)
  await signalEffort(chat, MAIN, cid)
  gate.resolve()
  assert.equal((await attempt).accepted, true)
  assert.equal(chat.threadSessions.get(cid).resetRequired, true)
  assert.equal(chat.storeHealthy, true)
  f.store.deleteConversation = remove
  const done = await chat.forgetConversation('room')
  assert.equal(done.history.deleted, true)
  assert.equal(done.engineHistory[0].state, 'remains')
  await signalEffort(chat, MAIN, cid)
  assert.equal(chat.threadSessions.size, 0)
  assert.equal(chat.storeHealthy, true)
})
