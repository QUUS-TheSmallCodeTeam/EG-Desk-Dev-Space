// 임시 이름(승인 대기): browser-task-and-membership-audit-1216 회귀 테스트
// Pure-Node regression tests covering confirmed follow-up leads
// (egdesk-board-membership-talk, egdesk-engine-profiles), browser-task subsystem,
// and workbench/spatial/layout/focus-navigation UI modules.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'

import { createBoardMembershipTalk, membershipUndoable } from './egdesk-board-membership-talk.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { openEngineProfiles } from './egdesk-engine-profiles.mjs'
import { browserStepFor } from './egdesk-browser-task-turn.mjs'
import { outcomeCandidate, priorFromMemory, recordedChoice, safePath } from './egdesk-browser-task-memory.mjs'
import { createBrowserTaskTool, outcomeBody } from './egdesk-browser-task-tool.mjs'
import { createBrowserTaskStore, createDirectBrowserEntry } from './egdesk-browser-task.mjs'
import { worksitePlans } from '../overlay/resources/EGDeskAdjacentWorkbench.sys.mjs'
import { dockMenuMove } from '../overlay/resources/EGDeskDockLayout.sys.mjs'
import { sceneFromDesk } from '../overlay/resources/EGDeskCanvasDesignCheck.sys.mjs'
import { createWorkbenchArrange } from '../overlay/resources/EGDeskWorkbenchArrange.sys.mjs'
import { createStorylineController, normalizeStoryline } from '../overlay/resources/EGDeskSpatialTour.sys.mjs'
import { bindComposite, bindTooltipTriggers, nextCompositeIndex } from '../overlay/resources/EGDeskFocusNavigation.sys.mjs'
import { enumerateWorkScene, placeSurface, placementOptions } from '../overlay/resources/EGDeskWorkPlacement.sys.mjs'
import { createPrivateQaTempDirectory } from '../scripts/egdesk-qa-platform.mjs'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const choice = (value, confidence = 0.95) => ({
  type: 'choice',
  choice: value,
  confidence,
  probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }],
})

test('1. egdesk-board-membership-talk: concurrent in-flight dedupe, saved.inserted===false, null-proto membershipOf, and strict runId guard', async t => {
  const dataDir = createPrivateQaTempDirectory('egdesk-btm-member-')
  const store = openChatStore({ dataDir, ownerScope: 'desktop/profile-a' })
  t.after(() => { try { store.close() } catch {} rmSync(dataDir, { recursive: true, force: true }) })
  store.createConversation({ clientThreadId: 'dm1', title: 't', createdAt: 1 })
  store.acceptRequest({ clientThreadId: 'dm1', requestId: 'req-1', fingerprint: 'f-1', ts: 2, localMessageId: 'm-1', message: { id: 'm-1', text: 'hi', role: 'user' } })

  const BOARDS = [{ id: 'b-plan', title: '가을 기획' }, { id: 'b-ship', title: '출고 점검' }]
  const SELF = { id: 'egd-chat-card-3', kind: 'chat', focused: false, self: true, boardId: null, title: '주간 회의 메모' }
  const makeBody = (runId, over = {}) => ({
    message: '이 카드를 출고 점검 보드에 넣어줘',
    clientThreadId: 'dm1',
    cards: [SELF],
    boards: BOARDS,
    membership: { [SELF.id]: null },
    turn: { conversationId: 'c1', runId, answerId: `ans-${runId}` },
    ...over,
  })
  const addResponse = {
    answers: {
      board_membership_intent: choice('add'),
      board_membership_intent_card: choice('card_1'),
      board_membership_intent_board: choice('board_2'),
    },
  }

  // 1a. Concurrent identical (clientThreadId, runId) on same instance -> only ONE client.decide call and ONE apply:true
  const gate = deferred()
  let decideCalls = 0
  const talk = createBoardMembershipTalk({
    enabled: () => true,
    store: () => store,
    client: {
      async decide() {
        decideCalls++
        return gate.promise
      },
    },
  })
  const p1 = talk.intent(makeBody('run-concurrent'))
  const p2 = talk.intent(makeBody('run-concurrent'))
  gate.resolve(addResponse)
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(decideCalls, 1, 'concurrent duplicate request must NOT call decision model twice')
  assert.equal(r1.apply, true)
  assert.equal(r1.status, 'add')
  assert.equal(r2.apply, false, 'second concurrent caller must NOT return apply: true')

  // 1b. Two separate instances racing against the same store -> saved.inserted === false must return apply: false
  const gA = deferred(), gB = deferred()
  const talkA = createBoardMembershipTalk({ enabled: () => true, store: () => store, client: { decide: () => gA.promise } })
  const talkB = createBoardMembershipTalk({ enabled: () => true, store: () => store, client: { decide: () => gB.promise } })
  const raceA = talkA.intent(makeBody('run-race-store'))
  const raceB = talkB.intent(makeBody('run-race-store'))
  await new Promise(resolve => setImmediate(resolve))
  gA.resolve(addResponse)
  const resA = await raceA
  gB.resolve(addResponse)
  const resB = await raceB
  assert.equal(resA.apply, true)
  assert.equal(resB.apply, false, 'loser receiving saved.inserted === false must NOT return apply: true')
  assert.equal(resB.status, 'add')
  assert.equal(resB.cardId, SELF.id)
  assert.equal(resB.boardId, 'b-ship')

  // 1c. Whitespace/NUL runId rejected BEFORE calling decision model; __proto__ cardId preserved in membershipOf (null-prototype)
  let protoCalls = 0
  const protoTalk = createBoardMembershipTalk({
    enabled: () => true,
    store: () => store,
    client: { async decide() { protoCalls++; return addResponse } },
  })
  assert.deepEqual(await protoTalk.intent(makeBody('   ')), { status: 'none', reason: 'invalid_input' })
  assert.deepEqual(await protoTalk.intent(makeBody('bad\0id')), { status: 'none', reason: 'invalid_input' })
  assert.equal(protoCalls, 0, 'invalid runId must be rejected before calling client.decide')

  // Undo with __proto__ cardId supplied via JSON.parse into intent()
  store.recordCardBoardTalk({
    clientThreadId: 'dm1', runId: 'run-proto-add', answerId: 'a-p', action: 'add',
    cardId: '__proto__', boardId: 'b-ship', prevBoardId: null, cardTitle: 'Proto Card',
    text: '카드 Proto Card을(를) 보드 출고 점검에 넣었습니다', ts: 100,
  })
  store.acceptRequest({ clientThreadId: 'dm1', requestId: 'req-2', fingerprint: 'f-2', ts: 101, localMessageId: 'm-2', message: { id: 'm-2', text: 'undo', role: 'user' } })
  const undoTalk = createBoardMembershipTalk({
    enabled: () => true,
    store: () => store,
    client: {
      async decide() {
        return { answers: { board_membership_intent: choice('undo') } }
      },
    },
  })
  const parsedMembership = JSON.parse('{"__proto__":"b-ship"}')
  const undoRes = await undoTalk.intent(makeBody('run-proto-undo', {
    message: '방금 옮긴 거 되돌려줘',
    cards: [],
    boards: BOARDS,
    membership: parsedMembership,
  }))
  assert.equal(undoRes.status, 'undo', 'membershipOf must keep __proto__ as an own key on a null-prototype object')
  assert.equal(undoRes.cardId, '__proto__')
  assert.equal(undoRes.apply, true)
  assert.equal(membershipUndoable({ last: { action: 'add', cardId: '0', boardId: 'b', prevBoardId: null, turnsSince: 1 }, membership: 'abc', boards: BOARDS }), false)
})

test('2. egdesk-engine-profiles: Claude loginCommand blocks control-char injection and symlinked profile dirs', { skip: process.platform === 'win32' ? 'POSIX paths/symlinks' : false }, t => {
  const root = createPrivateQaTempDirectory('egdesk-btm-prof-')
  t.after(() => rmSync(root, { recursive: true, force: true }))

  // 2a. Newline in dataDir must NOT leak into Claude Terminal loginCommand (command injection)
  const nlDir = path.join(root, 'dir\nrm-rf')
  mkdirSync(nlDir, { mode: 0o700 })
  const nlStore = openEngineProfiles({ dataDir: nlDir, log: () => {}, randomId: () => '11112222' })
  const addedNl = nlStore.add({ engine: 'claude', label: 'Work' })
  assert.throws(
    () => nlStore.loginCommand(addedNl.id),
    err => err?.code === 'ENGINE_PROFILE_HOME_UNAVAILABLE' && err?.httpStatus === 409,
    'Claude loginCommand must reject control chars (\\n/\\r/\\0) in configDir',
  )

  // ESC control char blocked for Codex as well
  const escDir = path.join(root, 'dir\x1besc')
  mkdirSync(escDir, { mode: 0o700 })
  const escStore = openEngineProfiles({ dataDir: escDir, log: () => {}, randomId: () => '33334444', isolatedCodex: true })
  const addedCodex = escStore.add({ engine: 'codex', label: 'Codex' })
  assert.throws(
    () => escStore.loginCommand(addedCodex.id),
    err => err?.code === 'ENGINE_PROFILE_HOME_UNAVAILABLE' && err?.httpStatus === 409,
    'Codex loginCommand must reject ESC control chars in configDir',
  )

  // 2b. Symlinked Claude profile directory must be rejected by loginCommand
  const cleanDir = path.join(root, 'clean')
  let seq = 0
  const store = openEngineProfiles({ dataDir: cleanDir, log: () => {}, randomId: () => `aaaa000${++seq}` })
  const a = store.add({ engine: 'claude', label: 'A' })
  const b = store.add({ engine: 'claude', label: 'B' })
  const dirA = store.configDir(a.id)
  const dirB = store.configDir(b.id)
  rmSync(dirA, { recursive: true })
  symlinkSync(dirB, dirA)
  assert.throws(
    () => store.loginCommand(a.id),
    err => err?.code === 'ENGINE_PROFILE_HOME_UNAVAILABLE' && err?.httpStatus === 409,
    'Claude loginCommand must reject symlinked profile directory',
  )
})

test('3. egdesk-browser-task-turn: browserStepFor blocks Object.prototype keys in SCREEN_OP/HANDOFF_OF and non-string activity cardId', () => {
  assert.equal(browserStepFor({ taskId: 'bt_0123456789ab', seq: 1, op: 'toString' }, { clientThreadId: 't1' }), null)
  assert.equal(browserStepFor({ taskId: 'bt_0123456789ab', seq: 1, op: 'constructor' }, { clientThreadId: 't1' }), null)
  const endStep = browserStepFor({ taskId: 'bt_0123456789ab', seq: 2, op: 'end', code: 'toString', status: 'cannot' }, { clientThreadId: 't1' })
  assert.equal(endStep.op, 'blocked', 'prototype key code must not trigger handoff with a function reason')
  assert.equal(endStep.reason, undefined)
  assert.equal(endStep.status, 'cannot')
  assert.equal(browserStepFor({ taskId: 'bt_0123456789ab', seq: 3, op: 'activity', phase: 'start', cardId: 12345 }, { clientThreadId: 't1' }), null)
})

test('4. egdesk-browser-task-memory: invalid now, non-string safePath, non-array hosts, and empty recorded chose are handled safely', () => {
  for (const badNow of [NaN, Infinity, -Infinity, 1e16]) {
    assert.equal(
      outcomeCandidate({ taskId: 'bt_0123456789ab', goal: '확인', host: 'example.com', outcome: { status: 'done' }, now: badNow }),
      null,
      `outcomeCandidate must return null (not throw RangeError) for now=${badNow}`,
    )
  }
  assert.equal(safePath(undefined), '')
  assert.equal(safePath(null), '')
  assert.equal(safePath(''), '/')

  const fakePage = {
    id: 'browser-task/bt_0123456789ab',
    provenance: { kind: 'agent_note' },
    visibility: 'private',
    body: '브라우저 작업 기록\n요청: 확인\n사이트: example.com / 날짜: 2026-12-15\n작업을 완료했다.',
  }
  assert.equal(priorFromMemory([fakePage], { scope: null, hosts: null }), null)

  // Empty normalized recorded choice must NOT match every unrelated goal via "".includes("")
  const pick = recordedChoice(
    { goal: '이전 요청', resolved: [{ asked: 'choice_needed', chose: '[A1] ', at: '/list' }] },
    { url: 'https://example.com/list' },
    [{ value: '[L1] 다른 항목', item: { kind: 'navigate', element: {} } }],
    { goal: '완전히 다른 요청' },
  )
  assert.notEqual(pick?.kind, 'one', 'empty normalized recorded label must not match unrelated goal')
})

test('5. egdesk-browser-task-tool: zero-step max_steps and non-finite maxSteps terminate cleanly without infinite loop', async () => {
  const RUN = { clientThreadId: 'conv-1', runId: 'run-1', browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } }
  const parse = res => JSON.parse(res.contentItems[0].text)

  // 5a. runDirectTask returns max_steps with 0 steps -> must break after 1 segment, not spin infinitely
  let calls = 0
  const zeroStepBrowser = {
    directEntryEnabled: () => true,
    reflexScope: () => ({}),
    async runDirectTask() {
      calls++
      if (calls > 5) throw new Error('infinite loop detected')
      return { outcome: 'max_steps', reason: 'step_limit', steps: [], state: {} }
    },
  }
  const tool = createBrowserTaskTool({ browser: zeroStepBrowser, messageOf: () => '확인해줘' })
  const out = parse(await tool.handle(RUN, { arguments: { goal: '확인해줘' } }))
  assert.equal(calls, 1, 'zero-step max_steps must terminate immediately after 1 segment')
  assert.equal(out.status, 'cannot')
  assert.equal(out.code, 'step_limit')

  // 5b. Non-finite maxSteps (NaN / Infinity) sanitized to finite integer
  const seenMaxSteps = []
  const finiteBrowser = {
    directEntryEnabled: () => true,
    reflexScope: () => ({}),
    async runDirectTask(_run, req) {
      seenMaxSteps.push(req.maxSteps)
      return { outcome: 'done', steps: [{ step: 1 }], state: {} }
    },
  }
  for (const badBudget of [NaN, Infinity, -5]) {
    const tTool = createBrowserTaskTool({ browser: finiteBrowser, messageOf: () => '확인해줘', maxSteps: badBudget })
    const res = parse(await tTool.handle(RUN, { arguments: { goal: '확인해줘' } }))
    assert.equal(res.status, 'done')
  }
  assert.equal(seenMaxSteps.length, 3)
  for (const n of seenMaxSteps) assert.ok(Number.isInteger(n) && n >= 1, `expected finite integer maxSteps, got ${n}`)
})

test('6. egdesk-browser-task-tool: non-HTTP(S) outside URLs blocked and concurrent new-goal call on same conversation returns TASK_BUSY', async () => {
  const task = { offered: [] }
  const dangerous = [
    { label: 'XSS', href: 'javascript:alert(1)' },
    { label: 'Local File', href: 'file:///etc/passwd' },
    { label: 'Data URI', href: 'data:text/html,<script>1</script>' },
  ]
  const blocked = outcomeBody(task, { outcome: 'escalated', reason: 'blocked' }, { outside: dangerous })
  assert.equal(blocked.status, 'cannot', 'javascript:/file:/data: links must never be offered as outside_site options')
  assert.deepEqual(task.offered, [])

  const mixed = outcomeBody(task, { outcome: 'escalated', reason: 'blocked' }, {
    outside: [...dangerous, { label: 'Docs', href: 'https://docs.example.com/guide' }],
  })
  assert.equal(mixed.status, 'needs_guidance')
  assert.equal(mixed.code, 'outside_site')
  assert.deepEqual(mixed.options, [{ id: 'o1', label: 'Docs', site: 'docs.example.com' }])

  // Concurrent new-goal call on same conversation while task 1 is in flight must reject with TASK_BUSY
  const gate = deferred()
  let runs = 0
  const browser = {
    directEntryEnabled: () => true,
    reflexScope: () => ({}),
    async runDirectTask() {
      runs++
      return gate.promise
    },
  }
  const tool = createBrowserTaskTool({ browser, messageOf: () => 'goal' })
  const RUN = { clientThreadId: 'conv-busy', runId: 'r1', browserBinding: { cards: [{ cardId: 'c1', permission: 'interact' }] } }
  const first = tool.handle(RUN, { arguments: { goal: 'goal' } })
  await new Promise(resolve => setImmediate(resolve))
  const second = JSON.parse((await tool.handle(RUN, { arguments: { goal: 'goal' } })).contentItems[0].text)
  assert.equal(second.code, 'TASK_BUSY', 'concurrent new-goal call on same conversation must get TASK_BUSY')
  assert.equal(runs, 1, 'second concurrent call must not launch a second overlapping runDirectTask')
  gate.resolve({ outcome: 'done', steps: [] })
  assert.equal(JSON.parse((await first).contentItems[0].text).status, 'done')
})

test('7. egdesk-browser-task: store bounds, zero-step loop break, forget() aborts without resurrecting or writing memory, and prototype-key safety', async () => {
  // 7a. Store bounds: maxTasks <= 0 / NaN and ttlMs = NaN must not infinite-loop or drop tasks
  const storeZero = createBrowserTaskStore({ maxTasks: 0, ttlMs: NaN })
  const created = storeZero.create({ conversationKey: 'c1', cardId: 'card-1', goal: 'test' })
  assert.ok(storeZero.active('c1') === created)

  // 7b. Prototype keys in LAST_KIND_OF_TOOL via store.progress
  storeZero.progress(created, { step: 1, action: 'toString' })
  assert.equal(storeZero.brief('c1').last, 'acted', 'prototype key action must map to acted, not Object.prototype.toString')

  // 7c. Zero-step max_steps in loopSegments breaks cleanly instead of infinite loop
  let segCalls = 0
  const storeLoop = createBrowserTaskStore()
  const entryLoop = createDirectBrowserEntry({
    store: storeLoop,
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: { async decide() { return { answers: { browser_entry: { type: 'predicate', probability: 0.95 }, browser_entry_answer: { type: 'predicate', probability: 0.05 }, browser_entry_card_0: { type: 'predicate', probability: 0.95 } } } } },
        isDecisionCurrent: () => true,
      }),
      async runDirectTask() {
        segCalls++
        if (segCalls > 5) throw new Error('infinite loop detected in loopSegments')
        return { outcome: 'max_steps', reason: 'step_limit', steps: [], state: {} }
      },
    },
  })
  const runCard = { clientThreadId: 'c-loop', runId: 'r-loop', browserBinding: { cards: [{ cardId: 'toString', permission: 'interact' }] } }
  // Also tests prototype key cardId: 'toString' with empty hosts/titles (must not leak Object.prototype.toString)
  const loopRes = await entryLoop.handle({ run: runCard, conversationKey: 'c-loop', message: '확인해줘', hosts: {}, titles: {} })
  assert.equal(segCalls, 1, 'zero-step max_steps in loopSegments must not spin infinitely')
  assert.equal(loopRes.handled, true)
  assert.equal(storeLoop.brief('c-loop')?.host ?? null, null, 'prototype key cardId must not resolve hosts.toString')

  // 7d. store.forget() while runDirectTask is in flight aborts signal, keeps status cancelled, and NEVER calls outcomeSink
  const inFlight = deferred()
  let capturedSignal = null
  let sinkCalls = 0
  const storeForget = createBrowserTaskStore()
  const calibrationRecords = []
  const entryForget = createDirectBrowserEntry({
    store: storeForget,
    outcomeSink: async () => { sinkCalls++; return { status: 'written' } },
    calibration: { record: r => calibrationRecords.push(r) },
    provider: {
      directEntryEnabled: () => true,
      reflexScope: () => ({
        client: { async decide() { return { answers: { browser_entry: { type: 'predicate', probability: 0.95 }, browser_entry_answer: { type: 'predicate', probability: 0.05 }, browser_entry_card_0: { type: 'predicate', probability: 0.95 } } } } },
        isDecisionCurrent: () => true,
      }),
      async runDirectTask(_run, req) {
        capturedSignal = req.signal
        return inFlight.promise
      },
    },
  })
  const forgetRun = { clientThreadId: 'c-forget', runId: 'r-forget', browserBinding: { cards: [{ cardId: 'card-1', permission: 'interact' }] } }
  const handlePromise = entryForget.handle({ run: forgetRun, conversationKey: 'c-forget', message: '작업 진행해줘', hosts: { 'card-1': 'portal.example.com' } })
  await new Promise(resolve => setImmediate(resolve))
  const taskBeforeForget = storeForget.active('c-forget')
  assert.ok(taskBeforeForget)
  assert.equal(capturedSignal?.aborted, false)
  storeForget.forget('c-forget')
  assert.equal(capturedSignal?.aborted, true, 'store.forget() must abort the running task AbortController')
  assert.equal(taskBeforeForget.status, 'cancelled')
  // In-flight runDirectTask resolves with done + prototype-key decision.kind for STEP_KIND_WOULD check
  inFlight.resolve({
    outcome: 'done',
    steps: [{ url: 'https://portal.example.com/a', decision: { kind: 'toString', next: { confidence: 0.9, margin: 0.5 }, options: 2 } }],
    state: {},
  })
  const forgetRes = await handlePromise
  assert.deepEqual(forgetRes, { handled: false, reason: 'task_cancelled' })
  assert.equal(taskBeforeForget.status, 'cancelled', 'cancelled task must NOT be resurrected to done')
  assert.equal(sinkCalls, 0, 'forgotten/cancelled task must NEVER write to ontology outcomeSink')
  const stepCal = calibrationRecords.find(r => r.judgments?.some(j => j.q === 'next_step'))
  assert.equal(stepCal?.judgments.find(j => j.q === 'next_step')?.would, 'hold', 'prototype key decision.kind must map to hold, not function')
})

test('8. EGDeskAdjacentWorkbench: missing viewport, omitted obstacles, and zoom<=0/NaN fail safely without TypeError or Infinity/NaN', () => {
  const cards = [
    { id: 'c1', rect: { x: 0, y: 0, width: 300, height: 200 }, movable: true, pinned: false, minWidth: 200, minHeight: 150 },
    { id: 'c2', rect: { x: 40, y: 40, width: 300, height: 200 }, movable: true, pinned: false, minWidth: 200, minHeight: 150 },
  ]
  assert.doesNotThrow(() => worksitePlans({ viewport: null, camera: { x: 0, y: 0, zoom: 1 }, cards, obstacles: [], links: [] }, cards, 'c1'))
  assert.doesNotThrow(() => worksitePlans({ viewport: { x: 0, y: 0, width: 1000, height: 700 }, camera: { x: 0, y: 0, zoom: 1 }, cards, links: [] }, cards, 'c1'))
  const wallCoveringAll = { x: -50000, y: -50000, width: 100000, height: 100000 }
  for (const zoom of [0, -1, NaN]) {
    const scene = {
      viewport: { x: 0, y: 0, width: 1000, height: 700 },
      camera: { x: 0, y: 0, zoom },
      cards,
      obstacles: [wallCoveringAll],
      links: [],
    }
    const plans = worksitePlans(scene, cards, 'c1')
    assert.equal(plans.workbench?.adjacent ?? false, false, `zoom=${zoom} must not fabricate an adjacent plan bypassing walls`)
  }
})

test('9. EGDeskDockLayout: dockMenuMove sanitizes NaN and fractional indexes', () => {
  assert.equal(dockMenuMove({ index: NaN, key: 'ArrowDown', cards: 4, tools: 7 }), 0)
  assert.equal(dockMenuMove({ index: NaN, key: 'ArrowUp', cards: 4, tools: 7 }), 11)
  assert.equal(dockMenuMove({ index: Infinity, key: 'ArrowDown', cards: 4, tools: 7 }), 0)
  assert.equal(dockMenuMove({ index: 4.5, key: 'ArrowRight', cards: 4, tools: 7 }), -1)
  assert.equal(dockMenuMove({ index: 4.5, key: 'ArrowLeft', cards: 4, tools: 7 }), -1)
})

test('10. EGDeskCanvasDesignCheck: sceneFromDesk ignores Object.prototype keys in refs and labels', () => {
  const scene = sceneFromDesk({
    cards: [{ id: 'toString', rect: { x: 0, y: 0, width: 200, height: 150 }, kind: '메모', maySendDescriptor: true, movable: true, pinned: false }],
    links: [],
  }, { refs: {}, labels: {} })
  assert.deepEqual(scene.cards[0].refs, [])
  assert.equal(scene.cards[0].label, undefined)
})

test('11. EGDeskWorkbenchArrange: live() fails closed when camera zoom <= 0 or NaN (no Infinity obstacles, no bogus HTTP/notice on open)', async () => {
  const memoNode = {
    id: 'memo-1',
    isConnected: true,
    hidden: false,
    dataset: {},
    _memoRecord: { id: 'm1', seq: 1, text: 'hello', updatedAt: 10 },
    classList: { contains: () => false },
    querySelector: () => null,
    getClientRects: () => [{ width: 240, height: 160 }],
    getBoundingClientRect: () => ({ x: 10, y: 10, left: 10, top: 10, right: 250, bottom: 170, width: 240, height: 160 }),
  }
  const obsNode = {
    id: 'obs-1',
    hidden: false,
    matches: () => false,
    getBoundingClientRect: () => ({ x: 100, y: 100, left: 100, top: 100, right: 300, bottom: 250, width: 200, height: 150 }),
    hasAttribute: () => false,
  }
  const doc = {
    getElementById: id => (id === 'memo-1' ? memoNode : null),
    querySelectorAll: sel => (sel === '.egd-memo-card' ? [memoNode] : sel.includes('.egd-canvas-card') ? [memoNode, obsNode] : []),
  }
  const win = {
    getComputedStyle: () => ({ visibility: 'visible', minWidth: '230px', minHeight: '150px' }),
    addEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  }
  const httpCalls = []
  const notices = []
  const arrange = createWorkbenchArrange({
    window: win,
    document: doc,
    canvas: () => ({ isConnected: true }),
    projections: () => [],
    meta: () => null,
    moving: () => false,
    safe: () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }),
    camera: () => ({ x: 0, y: 0, zoom: 0 }),
    geometry: () => ({ x: 0, y: 0, width: 240, height: 160, zIndex: 1 }),
    context: () => 'ctx',
    http: async (method, url) => { httpCalls.push([method, url]); return { status: 200, body: {} } },
    notice: msg => notices.push(msg),
  })
  await arrange.open('@desk')
  assert.equal(httpCalls.length, 0, 'zoom=0 must fail closed before issuing decision HTTP requests')
  assert.equal(notices.length, 0, 'zoom=0 must not show a misleading no-cards notice')
  assert.equal(arrange.designScene('@desk'), null)
})

test('12. EGDeskSpatialTour: goToStep rejects NaN/zero rects (rolls back auto-unfold, no NaN camera) and normalizeStoryline handles now:NaN', () => {
  const norm = normalizeStoryline({ steps: [{ targetId: 'c1' }] }, { now: NaN })
  assert.equal(norm.ok, true)
  assert.ok(!norm.storyline.id.includes('NaN'))
  assert.ok(Number.isFinite(norm.storyline.createdAt))

  const collapseCalls = []
  const cameraCalls = []
  const frames = {
    getFrameForCard: () => ({ id: 'frame-1', collapsed: true }),
    toggleCollapse: (id, collapsed) => collapseCalls.push([id, collapsed]),
  }
  for (const badRect of [
    { x: NaN, y: 0, width: 300, height: 200 },
    { x: 0, y: 0, width: 0, height: 200 },
    { x: 0, y: 0, width: Infinity, height: 200 },
  ]) {
    collapseCalls.length = 0
    cameraCalls.length = 0
    const ctl = createStorylineController({
      applyCamera: cam => cameraCalls.push(cam),
      resolveTarget: () => ({ rect: badRect, element: null }),
      getEntityFrames: () => frames,
      reducedMotion: true,
    })
    ctl.register({ steps: [{ targetId: 'c1', zoom: 'micro' }] })
    assert.equal(ctl.goToStep(0), false, `invalid rect ${JSON.stringify(badRect)} must fail cleanly`)
    assert.equal(cameraCalls.length, 0, 'applyCamera must never be called with NaN/invalid rect')
    assert.deepEqual(collapseCalls, [['frame-1', false], ['frame-1', true]], 'auto-unfolded frame must be rolled back on invalid rect')
    ctl.dispose()
  }
})

test('13. EGDeskFocusNavigation: prototype-key role fallback, integer index validation, and tooltip destroy() cleanup', () => {
  // 13a. nextCompositeIndex rejects NaN and fractional current
  assert.equal(nextCompositeIndex({ count: 3, current: NaN, intent: 'next' }), 0)
  assert.equal(nextCompositeIndex({ count: 3, current: NaN, intent: 'previous' }), 2)
  assert.equal(nextCompositeIndex({ count: 3, current: 1.5, intent: 'none' }), -1)

  // 13b. bindComposite with prototype-key role="toString" falls back to toolbar selector and focusItem(1.5) doesn't crash
  const seenSelectors = []
  const fakeItem = {
    tagName: 'BUTTON',
    tabIndex: -1,
    focused: false,
    parentNode: null,
    getAttribute: () => null,
    hasAttribute: () => false,
    focus() { this.focused = true },
  }
  const fakeRoot = {
    ownerDocument: { activeElement: null },
    attrs: { role: 'toString' },
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null },
    setAttribute(k, v) { this.attrs[k] = v },
    querySelectorAll(sel) { seenSelectors.push(sel); return [fakeItem] },
    addEventListener() {},
    removeEventListener() {},
  }
  fakeItem.parentNode = fakeRoot
  const binding = bindComposite(fakeRoot)
  assert.equal(typeof seenSelectors[0], 'string', 'role="toString" must fall back to toolbar selector, not undefined')
  assert.ok(seenSelectors[0].includes('button'))
  assert.doesNotThrow(() => binding.focusItem(1.5))
  assert.equal(fakeItem.focused, false)
  binding.destroy()

  // 13c. bindTooltipTriggers.destroy() disposes owned controller timers
  const listeners = new Map()
  const fakeTrigger = {
    attrs: { 'data-egd-tooltip': '설명', 'aria-label': '이름' },
    parentNode: null,
    getAttribute(k) { return Object.hasOwn(this.attrs, k) ? this.attrs[k] : null },
    setAttribute(k, v) { this.attrs[k] = v },
    removeAttribute(k) { delete this.attrs[k] },
    matches(sel) { return sel === '[data-egd-tooltip]' },
    contains() { return false },
  }
  const tipRoot = {
    ownerDocument: { addEventListener() {}, removeEventListener() {} },
    parentNode: null,
    addEventListener(type, fn) { listeners.set(type, fn) },
    removeEventListener(type) { listeners.delete(type) },
  }
  fakeTrigger.parentNode = tipRoot
  const bound = bindTooltipTriggers(tipRoot, { isFocusVisible: () => true })
  listeners.get('focusin')({ target: fakeTrigger })
  assert.ok(bound.controller.getState().pendingId, 'warmup timer should be pending')
  bound.destroy()
  assert.equal(bound.controller.getState().pendingId, null, 'destroy() must dispose owned tooltip controller and clear pending timers')
})

test('14. EGDeskWorkPlacement: placementOptions rejects Infinity/sub-pixel sizes and placeSurface clears deadline timer + sanitizes NaN deadlineMs', async () => {
  const inputs = {
    presence: [{ member: 'self', self: true, active: true, viewport: { x: 0, y: 0, width: 1200, height: 800 }, lastInputAgeMs: 1000 }],
    cards: [{ id: 'c-rel', rect: { x: 1300, y: 100, width: 320, height: 220 }, kind: 'memo', creator: 'user', maySend: true, label: '관련 카드', excerpt: '내용' }],
    tasks: [{ id: 't1', state: 'running', requester: 'self', waiting: ['self'], ownerMustAct: false, surfaces: [] }],
  }
  const scene = enumerateWorkScene(inputs)
  assert.deepEqual(placementOptions(scene, { taskId: 't1', surface: { kind: 'file', size: { width: Infinity, height: 200 } } }), [])
  assert.deepEqual(placementOptions(scene, { taskId: 't1', surface: { kind: 'file', size: { width: 0.4, height: 200 } } }), [])

  const scheduled = []
  const cleared = []
  let tid = 100
  const placed = await placeSurface({
    scene: () => inputs,
    request: { taskId: 't1', surface: { kind: 'file', size: { width: 400, height: 300 } } },
    judge: async () => ({ kind: 'beside_related', related: 'R1' }),
    deadlineMs: NaN,
    setTimer: (_fn, ms) => { const id = ++tid; scheduled.push({ id, ms }); return id },
    clearTimer: id => cleared.push(id),
  })
  assert.ok(placed?.rect)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].ms, 6000, 'NaN deadlineMs must fall back to 6000ms instead of passing NaN to setTimer')
  assert.deepEqual(cleared, [scheduled[0].id], 'placeSurface must clear its deadline timer after judge resolves')
})
