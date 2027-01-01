// a1 (L1): the bridge's slot for Browser task step lines (developer flag EGDESK_BROWSER_STEPS_UI, default off).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { BROWSER_STEP_FRAME_TYPE, BROWSER_STEPS_UI_FLAG, browserStepFrame, browserStepsUiMode, createBrowserStepsChannel } from './egdesk-browser-steps-channel.mjs'

const step = (extra = {}) => ({ threadId: 'thread-a', taskId: 'task-1', cardId: 'browser-a', seq: 0, op: 'egdesk_browser_fill', target: '검색칸',
  valueName: '검색어', value: '우산 TYPED', ok: true, ms: 280, by: 'decision', ...extra })

test('the flag is off unless it says on', () => {
  assert.equal(BROWSER_STEPS_UI_FLAG, 'EGDESK_BROWSER_STEPS_UI')
  assert.equal(browserStepsUiMode({}), 'off')
  assert.equal(browserStepsUiMode({ EGDESK_BROWSER_STEPS_UI: 'true' }), 'off')
  assert.equal(browserStepsUiMode({ EGDESK_BROWSER_STEPS_UI: 'on' }), 'on')
})

test('a frame carries the room, task, order, labels and the NAME of a value, never what was typed', () => {
  const frame = browserStepFrame(step(), { now: () => 5000 })
  assert.deepEqual(frame, { type: BROWSER_STEP_FRAME_TYPE, v: 1, clientThreadId: 'thread-a', taskId: 'task-1', seq: 0, op: 'fill',
    cardId: 'browser-a', target: '검색칸', valueName: '검색어', ok: true, ms: 280, by: 'decision', ts: 5000 })
  assert.equal(JSON.stringify(frame).includes('TYPED'), false)
  assert.equal(browserStepFrame(step({ ts: 42 })).ts, 42, 'the runtime\'s own time is kept')
  assert.equal(browserStepFrame({ ...step(), taskId: '' }), null)
  assert.equal(browserStepFrame(null), null)
})

test('while off nothing is sent; while on one checked frame per step; other events pass unchanged', () => {
  let mode = 'off'
  const sent = []
  const channel = createBrowserStepsChannel({ mode: () => mode, broadcast: frame => sent.push(frame), now: () => 7 })
  assert.equal(channel.enabled(), false)
  assert.equal(channel.publish(step()), false)
  assert.equal(channel.gate({ type: BROWSER_STEP_FRAME_TYPE, ...step() }), null, 'a frame emitted another way is dropped too')
  assert.deepEqual(sent, [])
  const chatEvent = { type: 'chat.event', v: 2, event: 'browserTask.step', seq: 9, details: step() }
  assert.equal(channel.gate(chatEvent), chatEvent, 'a numbered chat event is never dropped (no gap in the stream)')
  mode = 'on'
  assert.equal(channel.enabled(), true)
  assert.equal(channel.publish(step()), true)
  assert.equal(channel.publish({ nothing: true }), false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].type, BROWSER_STEP_FRAME_TYPE)
  assert.equal(sent[0].ts, 7)
  const gated = channel.gate({ ...sent[0] })
  assert.deepEqual(gated, sent[0], 'checking a frame again changes nothing')
  const throwing = createBrowserStepsChannel({ mode: () => { throw new Error('x') }, broadcast: () => {} })
  assert.equal(throwing.enabled(), false)
  const failing = createBrowserStepsChannel({ mode: () => 'on', broadcast: () => { throw new Error('closed') } })
  assert.equal(failing.publish(step()), false)
  assert.throws(() => createBrowserStepsChannel({ mode: () => 'on' }), /broadcast/)
})

test('the bridge sends frames only through the gate, offers the slot to the runtime and lists the capability only when on', () => {
  const source = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(source, /function broadcast\(event, chatProtocol = 0\) \{\n  \/\/ a1 \(L1\)[^\n]*\n  if \(event\?\.type === BROWSER_STEP_FRAME_TYPE && !\(event = browserSteps\.gate\(event\)\)\) return\n/)
  assert.match(source, /const browserSteps = createBrowserStepsChannel\(\{ mode: \(\) => browserStepsUiMode\(\), broadcast: frame => broadcast\(frame, 2\) \}\)/)
  assert.match(source.slice(source.indexOf('decisionContext: {')), /browserEntry: browserEntryConfig,\n[^\n]*\n    browserSteps,\n/)
  assert.match(source, /        channelContext: true,\n        \.\.\.\(browserSteps\.enabled\(\) \? \{ browserSteps: true \} : \{\}\),\n/)
})

test('live steps keep only the runtime run identity across the bridge gate, never a supplied payload identity', async () => {
  const { CodexChatRuntime } = await import('./codex-chat-runtime.mjs')
  const frames = []
  const channel = createBrowserStepsChannel({ mode: () => 'on', broadcast: frame => frames.push(channel.gate(frame)) })
  const runtime = { decisionContext: { browserSteps: channel }, deletedConversations: new Set() }
  const event = { ...step(), op: 'fill', runId: 'wrong', clientThreadId: 'wrong', accountId: 'PRIVATE' }
  for (const runId of ['run-a', 'run-b', undefined, '/private/path', 'bad\nID', 'a'.repeat(301)]) {
    const run = { runId, clientThreadId: runId === 'run-b' ? 'room-b' : 'room-a' }
    assert.equal(CodexChatRuntime.prototype.browserTaskStep.call(runtime, run, event), true)
  }
  assert.deepEqual(frames.map(f => f.runId), ['run-a', 'run-b', undefined, undefined, undefined, undefined])
  assert.deepEqual(frames.slice(0, 2).map(f => f.clientThreadId), ['room-a', 'room-b'])
  assert.doesNotMatch(JSON.stringify(frames), /PRIVATE|TYPED|wrong|private/)
  assert.equal(channel.gate({ ...frames[0], runId: 'wrong' }).runId, undefined)
  assert.equal(Object.isFrozen(frames[0]), true)
  const other = createBrowserStepsChannel({ mode: () => 'on', broadcast() {} })
  assert.equal(other.gate(frames[0]).runId, undefined, 'a different channel cannot claim this run')
  assert.equal(channel.gate(frames[0]).runId, 'run-a')
  assert.equal(browserStepFrame(event).runId, undefined)
})

test('only a current runtime run can attach its identity after replacement or cancellation', async () => {
  const { CodexChatRuntime } = await import('./codex-chat-runtime.mjs')
  const frames = []
  const channel = createBrowserStepsChannel({ mode: () => 'on', broadcast: frame => frames.push(channel.gate(frame)) })
  const run = { runId: 'r', conversationId: 'c', answerId: 'c/r', clientThreadId: 'room', status: 'inProgress', engineProfileId: 'profile-a' }
  const runtime = { decisionContext: { browserSteps: channel }, deletedConversations: new Set(), runs: new Map([[run.answerId, run]]),
    threads: new Map([['c', { clientThreadId: 'room' }]]), threadEngineProfiles: new Map([['c', 'profile-a']]) }
  const send = owner => CodexChatRuntime.prototype.browserTaskStep.call(runtime, owner, { taskId: 't', cardId: 'a', op: 'press', ok: true, seq: 1 })
  send(run); send({ ...run, engineProfileId: 'profile-b' })
  run.stopRequested = true; send(run)
  run.stopRequested = false; run.status = 'completed'; send(run)
  run.status = 'inProgress'; runtime.threadEngineProfiles.set('c', 'profile-b'); send(run)
  runtime.threadEngineProfiles.set('c', 'profile-a'); runtime.threads.get('c').clientThreadId = 'another'; send(run)
  runtime.threads.get('c').clientThreadId = 'room'; send(run)
  assert.deepEqual(frames.map(frame => frame.runId), ['r', undefined, undefined, undefined, undefined, undefined, 'r'])
  assert.doesNotMatch(JSON.stringify(frames), /profile-|engineProfileId/)
})

// Compile the actual receiver and Card display boundary. No socket, browser, grant
// service, tool dispatch or test-only channel: the only input is a live frame.
async function activitySurface() {
  const { withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
  const { CodexChatRuntime } = await import('./codex-chat-runtime.mjs')
  const ChatState = await import('../overlay/resources/EGDeskChatState.sys.mjs')
  const SurfaceState = await import('../overlay/resources/EGDeskSurfaceState.sys.mjs')
  const { createAgentCameraFollowController } = await import('../overlay/resources/EGDeskAgentCameraFollow.sys.mjs')
  const src = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
  const compile = (first, last, deps, result) => {
    const from = src.indexOf(first), to = src.indexOf(last, from + 1)
    assert.ok(from > 0 && to > from, first)
    return new Function(...Object.keys(deps), src.slice(from, to) + '\nreturn ' + result)(...Object.values(deps))
  }
  const protocol = ChatState.createChatProtocolState()
  const room = { id: 'room', type: 'dm', conversationId: 'conv' }
  const codex = { threads: [room], chatProtocol: protocol, browserStepsUi: true, authStatus: { isLoggedIn: true, authMode: 'chatgpt', accountId: 'fixture' } }
  const card = { id: 'card', isConnected: true, dataset: {}, addEventListener() {}, removeEventListener() {} }
  const document = { getElementById: id => id === card.id ? card : null, querySelectorAll: () => [card] }
  const camera = createAgentCameraFollowController({ resolveCardElement: () => card })
  const state = { codex, agentCameraFollow: camera }
  const bindings = new Map([['grant', { clientThreadId: room.id, binding: { cardId: card.id }, permission: 'interact' }]])
  const badge = () => ({ dataset: {}, setAttribute() {}, getAttribute() {} })
  const timers = new Map()
  const { disposeAgentControl, hasBrowserWrite } = compile('    // ---- BRW-13: Agent activity on this Card', '    const toolDialogs = createBrowserToolDialogObserver(xulBrowser);', {
    card, state, document, SurfaceState, runtime: null, agentBadge: badge(), agentHandButton: badge(), browserToolRunBindings: bindings,
    browserToolCancelledRuns: new Set(), browserToolCardPermission: () => bindings.get('grant')?.permission,
    window: { setTimeout(fn, ms) { timers.set(fn, ms); return fn }, clearTimeout(fn) { timers.delete(fn) } },
  }, '({ disposeAgentControl, hasBrowserWrite })')
  const receive = compile('    const handleEvent = (event) => {', '    const connect = async () =>', {
    state, document, protocol, ChatState, syncProtocolRun() {}, emit() {}, boardEarlyEvents: { hold() {} },
    InputContext: { contextSourceRefreshSignal: () => false },
  }, 'handleEvent')
  let seq = 0
  const chat = (event, runId, details = {}) => {
    const requestId = 'req-' + runId
    if (event === 'run.started') ChatState.registerChatRequest(protocol, { clientThreadId: room.id, localThreadId: room.id, requestId }, codex.authStatus)
    receive({ type: 'chat.event', v: 2, provider: 'codex', event, streamId: 's', seq: ++seq, ts: seq, details,
      requestId, clientThreadId: room.id, conversationId: room.conversationId, runId })
  }
  const frames = [], signals = []
  let enabled = true
  const channel = createBrowserStepsChannel({ mode: () => enabled ? 'on' : 'off', broadcast: raw => frames.push(channel.gate(raw)) })
  const runtime = { decisionContext: { browserSteps: channel }, deletedConversations: new Set() }
  const task = { taskId: 'shared', cardId: card.id }
  const publish = (run, event) => CodexChatRuntime.prototype.browserTaskStep.call(runtime, run, event)
  const segment = async (run, work = () => {}) => {
    const index = frames.length
    await withBrowserTaskActivity(run, task, (owner, event) => { signals.push(event); publish(owner, event) }, work)
    assert.equal(frames.length, index + 2)
    return frames.slice(index)
  }
  const check = (working, writing = working) => {
    assert.equal(card.dataset.egdTaskWorking === 'true', working)
    assert.deepEqual(camera.getState().activeAgentWriteCardIds, writing ? [card.id] : [])
    assert.equal(bindings.size, 1)
    assert.equal(codex.browserSteps, undefined)
  }
  return { segment, frames, signals, task, channel, publish, chat, receive, check, bindings, timers, codex, enabled(value) { enabled = value },
    hasBrowserWrite, close() { disposeAgentControl(); camera.destroy(); assert.equal(timers.size, 0) } }
}

test('activity identity belongs only to the original pair and the publishing channel, even without a run id', async t => {
  const h = await activitySurface(); t.after(h.close)
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  const [start, stop] = await h.segment(run)
  assert.match(start.activityId, /^[a-f0-9]{32}$/)
  assert.equal(start.activityId, stop.activityId)
  assert.equal(start.runId, undefined)
  assert.ok(Object.isFrozen(start) && Object.isFrozen(stop))
  assert.equal(h.channel.gate(start).activityId, start.activityId)
  assert.equal(createBrowserStepsChannel({ mode: () => 'on', broadcast() {} }).gate(start).activityId, undefined)
  assert.equal(h.channel.gate({ ...start }).activityId, undefined)
  assert.equal(browserStepFrame(start).activityId, undefined)
  assert.ok(h.publish(run, { ...h.signals[0], activityId: start.activityId }))
  assert.ok(h.publish(run, h.signals[0]))
  assert.ok(h.channel.publish(start, null, start.activityId))
  assert.ok(h.frames.slice(2).every(f => !f.activityId))
  assert.ok(!JSON.stringify([run, h.task, h.signals]).includes(start.activityId))
  assert.deepEqual(h.signals.map(e => e.seq), [0, 0])
  assert.equal(h.publish(run, { ...step(), op: 'press', activityId: start.activityId }), true)
  assert.equal(h.frames.at(-1).activityId, undefined)
})

test('activity delivery: replay, stop before start and identical zero-step retries cannot mix with legacy activity', async t => {
  const h = await activitySurface(); t.after(h.close)
  const run = { clientThreadId: 'room', runId: 'r' }
  h.chat('run.started', 'r')
  const [a, endA] = await h.segment(run)
  const [b, endB] = await h.segment(run, () => { run.quiet = true })
  assert.notEqual(a.activityId, b.activityId)
  assert.equal(b.runId, 'r'); assert.equal(endB.runId, undefined)
  h.receive(a); h.check(true); h.receive(endA); h.receive(a); h.check(false)
  h.receive(b); h.receive(endA); h.receive(endA); h.check(true)
  for (const extra of [{ cardId: 'other' }, { clientThreadId: 'other' }, { taskId: 'other' }, { activityId: undefined }]) {
    h.receive({ ...endB, ...extra }); h.check(true)
  }
  h.receive(endB); h.check(false)
  const [c, endC] = await h.segment(run)
  h.receive(endC); h.receive(c); h.check(false)
  const [d, endD] = await h.segment(run)
  h.receive({ ...d, activityId: undefined }); h.receive(d); h.receive(endD); h.check(true)
  h.receive({ ...endD, activityId: undefined }); h.check(false)
})

for (const terminal of ['completed', 'failed', 'cancelled', 'interrupted', 'RUNTIME_LOST']) {
  test(`activity delivery: missing finally at ${terminal} cannot swallow a quiet retry's normal stop`, async t => {
    const h = await activitySurface(); t.after(h.close)
    const run = { clientThreadId: 'room', runId: 'r' }
    h.chat('run.started', 'r')
    await assert.rejects(h.segment(run, () => { run.stopRequested = true; throw Error('fixture abort') }), /fixture abort/)
    const [start, late] = h.frames
    h.receive(start); h.chat('run.stop_requested', 'r'); h.check(true)
    h.chat('run.unavailable', 'r', { error: { code: 'CONNECTION_LOST' } }); h.check(true)
    if (terminal === 'RUNTIME_LOST') h.chat('run.unavailable', 'r', { error: { code: terminal } })
    else h.chat('run.completed', 'r', { status: terminal })
    h.check(false)
    const [next, stop] = await h.segment({ ...run, quiet: true })
    h.receive(next); h.receive(late); h.receive(start); h.check(true)
    h.receive(stop); h.check(false)
    const [retry, done] = await h.segment({ ...run, quiet: true })
    h.receive(retry); h.receive(done); h.check(false)
  })
}

test('activity delivery: a changed account cannot confirm an owner; exact finally still works and display has a finite lifetime', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const h = await activitySurface(); t.after(h.close)
  h.chat('run.started', 'r')
  const run = { clientThreadId: 'room', runId: 'r' }
  const [a, end] = await h.segment(run, () => { run.quiet = true })
  h.receive(a); h.codex.authStatus.accountId = 'replacement'; h.chat('run.completed', 'r'); h.check(true)
  h.receive(end); h.check(false)
  const [quiet] = await h.segment(run)
  h.bindings.get('grant').permission = 'observe'
  h.receive(quiet); h.check(true, false)
  const [[refresh, delay]] = h.timers
  assert.ok(delay > 0 && delay <= 30 * 60_000)
  t.mock.timers.tick(30 * 60_000)
  h.bindings.get('grant').permission = 'interact'
  assert.equal(h.hasBrowserWrite(), false, 'a late timer cannot revive work on a fresh grant')
  h.timers.delete(refresh); refresh(); h.check(false)
})

test('activity delivery: the same room and task can have independent calls, and quiet can end before finally', async t => {
  const h = await activitySurface(); t.after(h.close)
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  h.chat('run.started', 'r')
  h.task.eventSeq = 4
  const [a, endA] = await h.segment(run, () => { run.quiet = false })
  const [b, endB] = await h.segment(run)
  assert.deepEqual([a.runId, endA.runId], [undefined, 'r'])
  h.receive(a); h.receive(b); h.receive(endA); h.check(true)
  h.receive({ ...endB, seq: 3 }); h.check(true)
  h.receive(endB); h.check(false)
  const [fresh, stop] = await h.segment(run)
  h.codex.browserStepsUi = false; h.receive(fresh); h.check(false)
  h.codex.browserStepsUi = true; h.receive(fresh); h.check(true)
  h.receive({ ...stop, activityId: 'malformed' }); h.check(true)
  h.receive(stop); h.check(false)
})

for (const drop of ['lost', 'ui', 'channel']) {
  test(`activity delivery: ${drop} stop on quiet failure cannot capture the next idle grant`, async t => {
    const h = await activitySurface(); t.after(h.close)
    const { createBrowserTaskStore } = await import('./egdesk-browser-task.mjs')
    const { createBrowserTaskTool } = await import('./egdesk-browser-task-tool.mjs')
    const store = createBrowserTaskStore()
    const task = store.create({ conversationKey: 'room', cardId: 'card', goal: 'fixture' })
    const run = { clientThreadId: 'room', runId: 'r', quiet: true, browserBinding: { cards: [{ cardId: 'card', permission: 'interact' }] } }
    const pending = []
    const tool = createBrowserTaskTool({ store, onStep: h.publish, browser: { reflexScope() { throw Error('unexpected decision') }, runDirectTask() {
      const wait = Promise.withResolvers(); pending.push(wait); return wait.promise
    } } })
    const invoke = async () => JSON.parse((await tool.handle(run, { arguments: { cardId: 'card' } })).contentItems[0].text)
    const send = frame => h.receive(JSON.parse(JSON.stringify(frame)))
    h.chat('run.started', 'r')
    const first = invoke()
    assert.equal((await invoke()).code, 'TASK_BUSY')
    assert.equal(h.frames.length, 1)
    const start = h.frames[0]
    send(start); h.check(true)
    if (drop === 'channel') h.enabled(false)
    pending.shift().reject(Error('fixture failure'))
    assert.equal((await first).code, 'tool_failed')
    if (drop === 'ui') {
      h.codex.browserStepsUi = false; send(h.frames.at(-1)); h.codex.browserStepsUi = true
    }
    h.enabled(true)
    const old = h.frames[1]
    assert.equal(!!old, drop !== 'channel')
    h.check(true)
    if (drop !== 'channel') assert.ok(store.retry(task))
    if (drop === 'ui') run.quiet = false
    const second = invoke(), next = h.frames.at(-1)
    assert.equal(next.seq, 0); assert.equal(next.taskId, start.taskId)
    assert.notEqual(next.activityId, start.activityId)
    send(next); send(start); h.check(true)
    pending.shift().reject(Error('fixture retry failure'))
    assert.equal((await second).code, 'tool_failed')
    send(h.frames.at(-1)); h.check(false)
    if (old) { send(old); send(old) }
    send(start); h.chat('run.completed', 'r'); h.check(false)
    assert.equal(h.hasBrowserWrite(), false)
    assert.ok(!JSON.stringify([task, run]).includes(start.activityId))
  })
}

test('activity delivery: legacy stop can acquire or lose its run id without reaching paired work', async t => {
  const h = await activitySurface(); t.after(h.close)
  const legacy = (phase, runId) => {
    assert.ok(h.channel.publish({ ...h.task, clientThreadId: 'room', phase, op: 'activity', seq: 0 }, runId))
    h.receive(h.frames.at(-1))
  }
  h.chat('run.started', 'r'); legacy('start', 'r'); h.chat('run.completed', 'r'); h.check(false)
  h.chat('run.started', 'next'); legacy('start', 'next'); legacy('stop'); h.check(false)
  legacy('start'); legacy('stop', 'next'); h.check(false)
  legacy('start', 'next'); legacy('stop', 'other'); h.check(true); legacy('stop', 'next'); h.check(false)
})

test('activity predecessor requires the original channel, a settled call and the same run and task objects', async t => {
  const h = await activitySurface(); t.after(h.close)
  const { withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
  const { CodexChatRuntime } = await import('./codex-chat-runtime.mjs')
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  h.chat('run.started', 'r')
  const frames = []
  const channel = createBrowserStepsChannel({ mode: () => 'on', broadcast: frame => frames.push(channel.gate(frame)) })
  const runtime = { decisionContext: { browserSteps: channel }, deletedConversations: new Set() }
  const secondChannel = (r, e) => CodexChatRuntime.prototype.browserTaskStep.call(runtime, r, e)
  const hold = Promise.withResolvers()
  const pending = withBrowserTaskActivity(run, h.task, h.publish, () => hold.promise)
  const start = h.frames[0]
  h.receive(start)
  const [concurrent, done] = await h.segment(run)
  assert.equal(concurrent.previousActivityId, undefined)
  h.receive(concurrent); h.receive(done); h.check(true)
  hold.resolve(); await pending
  const old = h.frames.at(-1)
  for (const replacement of [{ ...run }, { ...run, runId: 'other' }, { ...run, engineProfileId: 'replacement' }]) {
    const [next, end] = await h.segment(replacement)
    assert.equal(next.previousActivityId, undefined)
    h.receive(next); h.receive(end); h.check(true)
  }
  await withBrowserTaskActivity(run, { ...h.task }, h.publish, () => {})
  assert.equal(h.frames.at(-2).previousActivityId, undefined)
  h.receive(h.frames.at(-2)); h.receive(h.frames.at(-1)); h.check(true)
  const [next, end] = await h.segment(run)
  assert.equal(next.previousActivityId, start.activityId)
  assert.equal(end.previousActivityId, start.activityId)
  assert.equal(h.channel.gate({ ...next }).previousActivityId, undefined)
  assert.equal(channel.gate(next).previousActivityId, undefined)
  assert.equal(h.channel.gate(next).previousActivityId, start.activityId)
  assert.equal(browserStepFrame(next).previousActivityId, undefined)
  assert.equal(h.publish(run, { ...h.signals[0], previousActivityId: start.activityId }), true)
  assert.equal(h.frames.at(-1).previousActivityId, undefined)
  await withBrowserTaskActivity(run, h.task, secondChannel, () => {})
  assert.equal(frames[0].previousActivityId, undefined)
  assert.ok(!JSON.stringify([run, h.task, h.signals]).includes(start.activityId))
  h.receive(end); h.receive(next); h.receive(old); h.receive(start); h.check(false)
})

for (const gap of ['channel start', 'hidden middle', 'lost stop then hidden start', 'resumed in a different run']) {
  test(`activity delivery: recover a settled task after ${gap} without touching a concurrent call`, async t => {
    const h = await activitySurface(); t.after(h.close)
    const { createBrowserTaskStore, withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
    const task = createBrowserTaskStore().create({ conversationKey: 'room', cardId: 'card', goal: 'fixture' })
    const run = { clientThreadId: 'room', runId: 'old', quiet: true }
    const call = (owner, work) => withBrowserTaskActivity(owner, task, h.publish, work)
    const deliver = frame => h.receive(structuredClone(frame))
    const first = Promise.withResolvers()
    const pending = call(run, () => first.promise)
    const start = h.frames.at(-1)
    deliver(start); h.check(true)
    // This call is still running when the first one reaches finally.
    const other = Promise.withResolvers()
    const parallel = call(run, () => other.promise)
    const parallelStart = h.frames.at(-1)
    deliver(parallelStart)
    first.resolve(); await pending
    const oldStop = h.frames.at(-1)
    if (gap === 'hidden middle') {
      h.codex.browserStepsUi = false
      deliver(oldStop)
      await call(run, () => {})
      deliver(h.frames.at(-2)); deliver(h.frames.at(-1))
      h.check(true); h.codex.browserStepsUi = true
    }
    if (gap === 'lost stop then hidden start') {
      // The only surviving proof about the first invocation arrives on an
      // intermediate start while hidden; neither of its neighbours is delivered.
      await call(run, () => {})
      h.codex.browserStepsUi = false; deliver(h.frames.at(-2)); h.check(true)
      h.codex.browserStepsUi = true
    }
    const next = gap === 'resumed in a different run' ? { ...run, runId: 'new', quiet: false } : run
    const count = h.frames.length
    if (gap === 'channel start') h.enabled(false)
    await call(next, () => { h.enabled(true) })
    if (gap !== 'channel start') deliver(h.frames[count])
    else assert.equal(h.frames.length, count + 1)
    const stop = h.frames.at(-1)
    assert.equal(stop.phase, 'stop')
    deliver(stop); deliver(stop); h.check(true)
    other.resolve(); await parallel
    assert.equal(h.frames.at(-1).activityId, parallelStart.activityId)
    deliver(h.frames.at(-1)); h.check(false)
    deliver(start); deliver(oldStop); h.check(false)
    assert.ok(!JSON.stringify([run, task, h.signals]).includes(start.activityId))
  })
}

test('activity delivery: a settled series survives arbitrary missing intermediate pairs, not a concurrent fork', async t => {
  const h = await activitySurface(); t.after(h.close)
  const { withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  const deliver = frame => h.receive(JSON.parse(JSON.stringify(frame)))
  const [first] = await h.segment(run)
  deliver(first)
  const lost = []
  for (let i = 0; i < 40; i++) lost.push(await h.segment(run))
  const hold = Promise.withResolvers()
  const pending = withBrowserTaskActivity(run, h.task, h.publish, () => hold.promise)
  const live = h.frames.at(-1)
  deliver(live)
  const [fork, done] = await h.segment(run)
  deliver(fork); deliver(done); h.check(true)
  hold.resolve(); await pending
  deliver(h.frames.at(-1)); h.check(false)
  for (const [start] of lost.reverse()) deliver(start)
  h.check(false)
})

for (const phase of ['start', 'stop', 'hidden stop']) {
  test(`activity delivery: 1.stop and the whole next pair missing, recover on ${phase}`, async t => {
    const h = await activitySurface(); t.after(h.close)
    const run = { clientThreadId: 'room', runId: 'r', quiet: true }
    const [first] = await h.segment(run); h.receive(first)
    const [lost] = await h.segment(run)
    const [start, stop] = await h.segment(run)
    if (phase === 'start') { h.receive(start); h.check(true) }
    if (phase === 'hidden stop') h.codex.browserStepsUi = false
    h.receive(stop)
    if (phase === 'hidden stop') { h.check(true); h.codex.browserStepsUi = true; h.chat('run.started', 'next') }
    h.check(false); h.receive(lost); h.check(false)
  })
}

test('legacy activity: an ended tagged run cannot consume the manual row that overlapped it', async t => {
  const h = await activitySurface(); t.after(h.close)
  const send = (phase, runId) => {
    h.channel.publish({ ...h.task, clientThreadId: 'room', phase, op: 'activity', seq: 0 }, runId)
    h.receive(h.frames.at(-1))
  }
  h.chat('run.started', 'r'); send('start', 'r'); send('start')
  h.chat('run.completed', 'r'); send('stop', 'r'); send('stop', 'r'); h.check(true)
  send('stop'); h.check(false)
  h.chat('run.started', 'other'); send('start'); send('stop', 'other'); h.check(false)
})

test('activity series: only a genuine successor on this channel can attest a missing interval', async t => {
  const h = await activitySurface(); t.after(h.close)
  const { withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  const [first] = await h.segment(run); h.receive(first)
  const [middle] = await h.segment(run)
  assert.equal(middle.activitySeries, first.activityId + ':1')
  assert.equal(h.channel.gate(middle).activitySeries, middle.activitySeries)
  const foreign = createBrowserStepsChannel({ mode: () => 'on', broadcast() {} })
  for (const copy of [h.channel.gate({ ...middle }), foreign.gate(middle), browserStepFrame(middle)]) {
    assert.equal(copy.activitySeries, undefined); assert.equal(copy.previousActivityId, undefined)
  }
  assert.ok(!JSON.stringify([run, h.task, h.signals]).includes(first.activityId))
  h.enabled(false)
  await withBrowserTaskActivity(run, h.task, h.publish, () => h.enabled(true))
  const end = h.frames.at(-1)
  assert.equal(end.phase, 'stop'); h.receive(end); h.check(false)
})

test('legacy overlap: two unrelated retired tags cannot block a legitimate new tag', async t => {
  const h = await activitySurface(); t.after(h.close)
  const send = (phase, runId) => {
    h.channel.publish({ ...h.task, clientThreadId: 'room', phase, op: 'activity', seq: 0 }, runId)
    h.receive(h.frames.at(-1))
  }
  send('start')
  for (const id of ['a', 'b']) { h.chat('run.started', id); send('start', id); h.chat('run.completed', id) }
  send('stop', 'a'); send('stop', 'b'); h.check(true)
  h.chat('run.started', 'c'); send('stop', 'c'); h.check(false)
})

test('activity series: evicting replay metadata does not orphan a live non-root segment', async t => {
  const h = await activitySurface(); t.after(h.close)
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  await h.segment(run)
  const [two] = await h.segment(run); h.receive(two)
  for (let i = 0; i < 256; i++) {
    const unrelated = { ...run }
    await h.segment(unrelated)
    const [a, b] = await h.segment(unrelated)
    h.receive(a); h.receive(b); h.check(true)
  }
  await h.segment(run)
  const [next, end] = await h.segment(run)
  h.receive(next); h.receive(end); h.check(false)
})

for (const reverse of [false, true]) for (const loss of ['first', 'both', 'gate']) {
  test(`activity delivery: recover concurrent siblings after ${loss} loss (reverse=${reverse})`, async t => {
    const h = await activitySurface(); t.after(h.close)
    const { createBrowserTaskStore, withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
    const task = createBrowserTaskStore().create({ conversationKey: 'room', cardId: 'card', goal: 'fixture' })
    const begin = id => {
      const done = Promise.withResolvers()
      const pending = withBrowserTaskActivity({ clientThreadId: 'room', runId: id, quiet: true }, task, h.publish, () => done.promise)
      h.receive(structuredClone(h.frames.at(-1)))
      return async () => { done.resolve(); await pending }
    }
    const ends = [begin('a'), begin('b')]
    if (reverse) ends.reverse()
    if (loss === 'gate') h.enabled(false)
    await ends[0](); h.check(true)
    await ends[1]()
    const earlier = h.frames.slice()
    if (loss === 'first') { h.receive(h.frames.at(-1)); h.check(false) }
    h.enabled(true)
    const finish = begin('next'); h.check(true)
    await finish(); h.receive(h.frames.at(-1)); h.check(false)
    for (const old of earlier.reverse()) h.receive(structuredClone(old))
    h.check(false)
  })
}

test('activity delivery: a sibling still working prevents a generation-wide retirement', async t => {
  const h = await activitySurface(); t.after(h.close)
  const { withBrowserTaskActivity } = await import('./egdesk-browser-task.mjs')
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  const wait = Promise.withResolvers()
  const pending = withBrowserTaskActivity(run, h.task, h.publish, () => wait.promise)
  const first = h.frames.at(-1); h.receive(first)
  for (let i = 0; i < 3; i++) {
    const [next, stop] = await h.segment(run)
    h.receive(next); h.receive(stop); h.check(true)
  }
  wait.resolve(); await pending; h.receive(h.frames.at(-1)); h.check(false)
})

test('activity delivery: a hidden stop ends its write before the next event, not a live peer', async t => {
  const h = await activitySurface(); t.after(h.close)
  const [a, doneA] = await h.segment({ clientThreadId: 'room', runId: 'a', quiet: true })
  const [b, doneB] = await h.segment({ clientThreadId: 'room', runId: 'b', quiet: true })
  h.receive(a); h.receive(b); h.codex.browserStepsUi = false
  h.receive(doneA); assert.equal(h.hasBrowserWrite(), true)
  h.receive(doneB); assert.equal(h.hasBrowserWrite(), false)
  h.codex.browserStepsUi = true; assert.equal(h.hasBrowserWrite(), false)
  h.chat('run.started', 'new'); h.check(false)
})

test('activity generation: provenance stays with a single publishing channel and never enters stored work', async t => {
  const h = await activitySurface(); t.after(h.close)
  const run = { clientThreadId: 'room', runId: 'r', quiet: true }
  const [start, stop] = await h.segment(run)
  const other = createBrowserStepsChannel({ mode: () => 'on', broadcast() {} })
  for (const frame of [start, stop]) {
    assert.ok(frame.activityGeneration)
    assert.equal(h.channel.gate(frame).activityGeneration, frame.activityGeneration)
    for (const copy of [h.channel.gate({ ...frame }), other.gate(frame), browserStepFrame(frame)]) assert.equal(copy.activityGeneration, undefined)
  }
  assert.ok(!JSON.stringify([run, h.task, h.signals]).includes(start.activityGeneration))
  assert.equal(h.channel.publish({ ...start, activityGeneration: stop.activityGeneration }), true)
  assert.equal(h.frames.at(-1).activityGeneration, undefined)
})
