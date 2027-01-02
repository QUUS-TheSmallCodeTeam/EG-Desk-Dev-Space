import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { loadCatalog, rootKeyOf } from '../src/indexer.mjs'
import { capabilityDeliveryScope } from '../src/readers.mjs'
import { beforeActionGuidance, directFeedbackGuidance } from '../src/resource-guidance.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { APP_DIR, PLUGIN_ROOT, WRAPPER, bytesContain, decisionBridge, fakeSecrets, fixtureRepo, hookRunner, installed } from './helpers.mjs'

const TABLE = `${APP_DIR}/docs/design/EGDESK_STATE_TABLE.md`
const PAIRED = `${APP_DIR}/scripts/egdesk-state-table-doc.test.mjs`
const TOPIC = 'semantic zoom 문턱값을 알려줘'
const ONTOLOGY_TASK = '온톨로지 md를 고쳐라. 따로 맡긴 작업이다.'
const tool = (name, args) => ({ toolCall: { name, args, id: 'tool-1' }, stepIdx: 5 })
const clientRequestId = 'fixture-1' // 없으면 붙는 안내는 handed-work.test.mjs가 따로 본다.
const t3Delegate = (task, args = {}) => tool('mcp_t3-code_delegate_task', { task, clientRequestId, mode: 'async', role: 'worker', target: 'codex', toolSummary: '맡기기', ...args })
const t3Call = (name, args) => tool('mcp_t3-code_tool_call', { name, arguments: args, toolSummary: '부르기' })
const t3Followup = (message, threadId = 'thread:delegated-task:fixture') => t3Call('t3_thread_send', { threadId, message, clientRequestId, mode: 'queue' })
const t3Direct = (message, threadId = 'thread:delegated-task:fixture') => tool('mcp_t3-code_t3_thread_send', { threadId, message, clientRequestId, mode: 'queue', toolSummary: '이어 시키기' })
/** 새 대화를 열어 시키는 두 도구. 직접 부른 것과 감싸 부른 것. */
const t3Opened = text => Object.entries({ create_threads: { threads: [{ title: '새 대화', prompt: text }], clientRequestId }, t3_thread_launch: { title: '새 대화', message: text, clientRequestId } })
  .flatMap(([name, args]) => [tool('mcp_t3-code_' + name, { ...args, toolSummary: '새 대화 열기' }), t3Call(name, args)])

function inStore({ env }, action) {
  const store = openDevWikiStore({ env })
  try { return action(store) } finally { store.close() }
}

function activity(repo, sessionId = 's1', channel = 'antigravity') {
  return inStore(repo, store => {
    store.rootKey = rootKeyOf(repo.root)
    return store.testActivity(sessionId, channel)
  })
}

const correctCss = store => store.recordCorrection({
  targetId: 'rule/surface-css', baseRev: 1, area: 'css', kind: 'rule', title: '새 스타일 위치',
  note: '추가할 스타일은 맨 아래에 둔다.', readWhen: '스타일을 고칠 때', why: '기존 구간을 보존한다.',
  evidence: { kind: 'said', quote: '끝에만 적어 주세요' }, userMessage: '앞은 그대로 두고 끝에만 적어 주세요.',
})

// 키가 하나만 더 있어도 protojson이 거부하므로 중첩된 객체까지 통째로 견준다.
function message(event, stdout) {
  if (!stdout) return ''
  const result = JSON.parse(stdout)
  const stop = event === 'Stop'
  assert.ok(stop || ['SessionStart', 'PreInvocation'].includes(event), event)
  const text = stop ? result.reason : result.injectSteps[0].systemMessage.systemMessage
  assert.ok(typeof text === 'string' && text.trim())
  assert.deepEqual(result, stop ? { decision: 'continue', reason: text } : { injectSteps: [{ systemMessage: { systemMessage: text } }] })
  return text
}

function runner({ env, root, dir }, conversationId = 's1') {
  return (event, fields = {}, extra = {}) => {
    const input = typeof fields === 'string' ? fields : JSON.stringify({
      conversationId, hookEventName: event, cwd: root, workspacePaths: [root], artifactDirectoryPath: dir,
      transcriptPath: path.join(dir, 'transcript.jsonl'), modelName: 'auto', lastUserInput: '', ...fields,
    })
    const result = spawnSync(WRAPPER, ['hook-agy', event], { cwd: dir, env: { ...env, ...extra }, input, encoding: 'utf8' })
    assert.deepEqual([result.status, result.stderr], [0, ''], event)
    return message(event, result.stdout)
  }
}

test('등록 파일과 antigravity-config는 다섯 시점의 배열, 명령, 기한이 맞고 본 저장소의 래퍼를 부른다', () => {
  const expected = wrapper => {
    const handler = (event, timeout = 10) => [{ type: 'command', command: `"${wrapper}" hook-agy ${event}`, timeout }]
    return { 'egdesk-dev-wiki': {
      SessionStart: handler('SessionStart'), PreInvocation: handler('PreInvocation'), Stop: handler('Stop'),
      PreToolUse: [{ matcher: 'read_file|edit_file|write_file|run_command|invoke_subagent|mcp_t3-code_delegate_task|mcp_t3-code_t3_thread_send|mcp_t3-code_create_threads|mcp_t3-code_t3_thread_launch|mcp_t3-code_pull_request_merge|mcp_t3-code_pull_request_create|mcp_t3-code_pull_request_update|mcp_t3-code_tool_call|mcp_t3-code_request_user_input|mcp_egdesk_egdesk|call_mcp_tool|ask_question', hooks: handler('PreToolUse', 5) }],
      PostToolUse: [{ matcher: 'edit_file|write_file|run_command|todo_write|update_plan|mcp_t3-code_pull_request_merge|mcp_t3-code_pull_request_create|mcp_t3-code_pull_request_update|mcp_t3-code_tool_call', hooks: handler('PostToolUse') }],
    } }
  }
  const template = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'hooks/antigravity-hooks.json'), 'utf8'))
  assert.deepEqual(template, expected('${CLAUDE_PLUGIN_ROOT}/bin/egdesk-dev-wiki'))
  const { env, plugin, addWorktree } = installed({ name: '저장소 $HOME' })
  const tree = addWorktree('작업 나무')
  const wrapper = path.join(tree, 'plugins/egdesk-dev-wiki/bin/egdesk-dev-wiki')
  const config = (...args) => JSON.parse(execFileSync(wrapper, ['antigravity-config', ...args], {
    cwd: tree, env: { ...env, GEMINI_API_KEY: fakeSecrets().google }, encoding: 'utf8',
  }))
  const result = config('--json')
  assert.deepEqual(result, config())
  assert.deepEqual(result, expected(path.join(plugin, 'bin/egdesk-dev-wiki').replace('$HOME', '\\$HOME')))
  const cwd = path.join(tree, '.agents')
  assert.equal(fs.existsSync(path.join(cwd, 'hooks.json')), false)
  fs.mkdirSync(cwd, { recursive: true })
  const input = JSON.stringify({ conversationId: 'c1', workspacePaths: [tree], hookEventName: 'SessionStart' })
  const stdout = execFileSync('/bin/sh', ['-c', result['egdesk-dev-wiki'].SessionStart[0].command], { cwd, input, env, encoding: 'utf8' })
  assert.match(message('SessionStart', stdout), /활성 구현 경로/)
})

test('세션 기준과 매 턴 첫 질문만 붙이고 같은 판, 잡담은 건너뛴다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const ask = (invocationNum, lastUserInput) => hook('PreInvocation', { invocationNum, lastUserInput })
  assert.match(hook('SessionStart', { cwd: undefined }), /활성 구현 경로/)
  assert.equal(ask(2, TOPIC), '')
  assert.equal(ask(0, '고마워'), '')
  assert.match(ask(0, TOPIC), /protocol\/semantic-zoom/)
  assert.equal(ask(1, TOPIC), '')
  assert.equal(hook('SessionStart'), '')
  assert.equal(ask(0, TOPIC), '')
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, TOPIC), false)
})

const refocusPrompt = '왜 계속 확인만 하고 있어?'
const testCommand = tool('run_command', { CommandLine: 'npm test' })
const pairedCommand = `node --test --test-concurrency=1 ${PAIRED}`
const normalStop = { terminationReason: 'NO_TOOL_CALL', fullyIdle: true }
const stopCheck = { EGDESK_DEV_WIKI_STOP_CHECK: 'on' }

function assertTestCue(text, count, stage) {
  const guide = beforeActionGuidance('refocus', 'test')
  assert.ok(guide)
  assert.equal(text.split(guide).length - 1, count, stage)
}

test('직접 지적을 받은 뒤 시험 명령에는 응답하지 않고 다음 모델 호출에서만 시험에 맞는 교정 안내를 한 번 보낸다', () => {
  const hook = runner(fixtureRepo())
  const direct = directFeedbackGuidance(refocusPrompt)
  assert.ok(direct)
  for (const turn of [{}, { turnId: 'again' }]) {
    const first = hook('PreInvocation', { invocationNum: 0, lastUserInput: refocusPrompt, ...turn })
    assert.ok(first.includes(direct))
    assertTestCue(first, 0, '직접 지적')
    assert.equal(hook('PreToolUse', { ...testCommand, ...turn }), '')
    assertTestCue(hook('PreInvocation', { invocationNum: 1, ...turn }), 1, '첫 시험')
    assert.equal(hook('PreToolUse', { ...testCommand, ...turn }), '')
    assertTestCue(hook('PreInvocation', { invocationNum: 2, ...turn }), 0, '같은 요청에서 다시 시험')
  }
})

function feedbackFixture({ root, env }, conversationId) {
  const invoke = async (event, fields, extra) => message(event, await runAntigravityHook(event, JSON.stringify({
    cwd: root, conversationId, hookEventName: event, ...fields,
  }), { env: { ...env, ...extra } }))
  const ask = (lastUserInput, fields) => invoke('PreInvocation', { invocationNum: 0, lastUserInput, ...fields })
  const queue = async fields => assert.equal(await invoke('PreToolUse', { ...testCommand, ...fields }), '')
  const next = fields => invoke('PreInvocation', { invocationNum: 1, ...fields })
  return { invoke, ask, queue, next }
}

const heavyOrder = '독립 작업을 동시에, 무거운 시험 한 번에 하나'
const creditOrder = '남은 구독 Fast, 소진 뒤 보유 크레딧 Standard'
const cancelHeavy = '무거운 시험 직렬 제한을 철회해'
const cancelCredit = '크레딧 쓰지 마'
const buildCommand = tool('run_command', { CommandLine: 'npm run build' })
const heavyHint = /무거운.*한 번에 하나/
const creditHint = /Fast|Standard|보유 크레딧/
const resourceHints = /무거운.*한 번에 하나|Fast|Standard|보유 크레딧/

function assertCreditPlan(text) {
  assert.match(text, /구독.*실측/)
  assert.match(text, /Fast.*소진.*보유 크레딧.*Standard/)
  assert.match(text, /결제.*충전.*(?:않|금지|불가)/)
  assert.doesNotMatch(text, /전환했습니다|결제했습니다|충전했습니다/)
}

test('자원 지시는 두 조건을 함께 기억하되 시험·빌드 예약마다 다음 호출에 직렬 조건만 한 번 알린다', async () => {
  const repo = fixtureRepo()
  const { ask, invoke, queue, next } = feedbackFixture(repo, 'resources')
  assert.match(await invoke('SessionStart'), /활성 구현 경로/)
  const first = await ask(heavyOrder)
  assert.match(first, heavyHint)
  assert.doesNotMatch(first, creditHint)
  const both = await ask(creditOrder)
  assert.match(both, heavyHint)
  assertCreditPlan(both)
  const resumed = await invoke('SessionStart')
  assert.match(resumed, heavyHint)
  assertCreditPlan(resumed)

  // 이미 전달한 일반 시험 기준과 달리 직렬 조건은 다음 시험에도 필요하다.
  let invocationNum = 0
  for (const batch of [[testCommand], [buildCommand], [testCommand, buildCommand]]) {
    for (const command of batch) await queue(command)
    const notice = await next({ invocationNum: ++invocationNum })
    assert.equal(notice.split('\n').filter(line => heavyHint.test(line)).length, 1)
    assert.doesNotMatch(notice, creditHint)
    assert.doesNotMatch(await next({ invocationNum: ++invocationNum }), resourceHints)
  }
  await queue(tool('run_command', { CommandLine: 'git status' }))
  assert.doesNotMatch(await next({ invocationNum: ++invocationNum }), resourceHints)
  for (const prompt of [heavyOrder, creditOrder]) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, prompt), false)
})

test('자원 지시는 자동 발신과 인용으로 설정하거나 철회할 수 없고 다른 대화와 섞이지 않는다', async () => {
  const repo = fixtureRepo()
  const { ask, invoke, queue, next } = feedbackFixture(repo, 'owner')
  const other = feedbackFixture(repo, 'other')
  const indirect = async prompt => {
    assert.doesNotMatch(await ask(prompt, { isAutomation: true }), resourceHints)
    assert.doesNotMatch(await ask('> ' + prompt), resourceHints)
    assert.doesNotMatch(await ask('[assistant-quote-1]\n' + prompt), resourceHints)
  }
  assert.match(await invoke('SessionStart'), /활성 구현 경로/)
  await indirect(heavyOrder)
  await indirect(creditOrder)
  assert.doesNotMatch(await invoke('SessionStart'), resourceHints)
  await ask(heavyOrder)
  await ask(creditOrder)
  await indirect(cancelHeavy)
  await indirect(cancelCredit)
  const otherStatus = await other.ask('현재 조건이 뭐야?')
  assert.match(otherStatus, /이 대화/)
  assert.doesNotMatch(otherStatus, resourceHints)
  await queue()
  await other.queue()
  const notice = await other.next()
  assert.match(notice, /rule\/hygiene-tests/)
  assert.doesNotMatch(notice, resourceHints)
  await other.ask(cancelCredit)
  await other.ask(cancelHeavy)
  const ownNotice = await next()
  assert.match(ownNotice, heavyHint)
  assert.doesNotMatch(ownNotice, creditHint)
  const retained = await invoke('SessionStart')
  assert.match(retained, heavyHint)
  assertCreditPlan(retained)
})

test('자원 지시보다 중단이 우선하고 재개와 예약 전달에는 철회하지 않은 조건만 반영한다', async () => {
  const { ask, invoke, queue, next } = feedbackFixture(fixtureRepo(), 'paused-resources')
  await invoke('SessionStart')
  await ask(heavyOrder)
  assertCreditPlan(await ask(creditOrder))
  await queue(buildCommand)
  const paused = await next({ lastUserInput: '잠시 중단' })
  assert.match(paused, /작업을 중단했습니다/)
  assert.doesNotMatch(paused, resourceHints)
  await queue(testCommand)
  const withdrawn = await ask(cancelCredit)
  assert.match(withdrawn, /작업을 중단했습니다/)
  assert.doesNotMatch(withdrawn, resourceHints)
  const resumed = await ask('이제 재개해')
  assert.match(resumed, /작업 중단이 해제/)
  assert.doesNotMatch(resumed, creditHint)
  const remaining = await invoke('SessionStart')
  assert.match(remaining, heavyHint)
  assert.doesNotMatch(remaining, creditHint)
  await queue()
  assert.match(await next(), heavyHint)

  await ask(creditOrder)
  await queue(buildCommand)
  const changed = await ask(cancelHeavy)
  assert.doesNotMatch(changed, heavyHint)
  assertCreditPlan(changed)
  await queue()
  assert.doesNotMatch(await next(), resourceHints)
  const creditOnly = await invoke('SessionStart')
  assert.doesNotMatch(creditOnly, heavyHint)
  assertCreditPlan(creditOnly)
})

const deadlineOrder = '그럼 내일 오전 9시까지 남은 42% 다 써서 온톨로지 완성해봐.'
const earlierOrder = '마감을 내일 오전 7시로 바꿔'
const earlierDeadline = /작업 마감 · 2026-12-28 07:00 KST/

test('첫 호출에서 당긴 마감을 자정 뒤 후속 차수의 상대 날짜로 다시 연장하지 않는다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const { ask, queue, next } = feedbackFixture(fixtureRepo(), 'deadline-replay')
  assert.match(await ask(deadlineOrder), /작업 마감 · 2026-12-28 09:00 KST/)
  const changed = await ask(earlierOrder)
  assert.match(changed, earlierDeadline)
  assert.match(changed, /지시 당시 잔량 42%/)

  // 같은 '내일'을 다시 계산하면 29일이 된다. 시험 안내는 저장된 28일 마감을 따른다.
  t.mock.timers.setTime(Date.parse('2026-12-27T15:01:00.000Z'))
  await queue()
  const replay = await next({ lastUserInput: earlierOrder })
  assert.match(replay, earlierDeadline)
  assert.doesNotMatch(replay, /작업 마감 · 2026-12-29/)
  await next({ invocationNum: 2, lastUserInput: deadlineOrder })
  assert.match(await ask('마감이 언제야?'), earlierDeadline)
  t.mock.timers.setTime(Date.parse('2026-12-27T22:01:00.000Z'))
  const expired = await ask('진행 상황을 알려 줘')
  assert.match(expired, /마감 시각이 지났습니다\. 마감 경과는 중단 지시가 아닙니다\./)
  assert.doesNotMatch(expired, /새 작업이나 위임을 시작하지|진행분을 정리/)
})

test('마감을 모델을 부를 때마다 되풀이하지 않고 시험을 돌렸거나 마감이 지났을 때 한 번 알린다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const { ask, queue, next } = feedbackFixture(fixtureRepo(), 'deadline-once')
  const nineKst = /작업 마감 · 2026-12-28 09:00 KST/
  assert.match(await ask(deadlineOrder), nineKst)
  const call = invocationNum => next({ invocationNum, lastUserInput: deadlineOrder })
  for (const n of [1, 2, 3]) assert.equal(await call(n), '')
  await queue()
  assert.match(await call(4), nineKst)
  await queue()
  assert.doesNotMatch(await call(5), nineKst)
  t.mock.timers.setTime(Date.parse('2026-12-28T00:30:00.000Z'))
  assert.match(await call(6), /마감 시각이 지났습니다/)
  for (const n of [7, 8]) assert.equal(await call(n), '')
  assert.match(await ask('진행 상황을 알려 줘'), /마감 시각이 지났습니다/)
})

test('끝을 정해 잠깐 시킨 일은 그때가 지난 뒤 모델을 부를 때 한 번만 돌아갈 때라고 알린다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const { ask, next } = feedbackFixture(fixtureRepo(), 'detour')
  const order = '이거 먼저 두 시간 하고 하던 거 계속해'
  await ask(order)
  const call = invocationNum => next({ invocationNum, lastUserInput: order })
  assert.equal(await call(1), '')
  t.mock.timers.setTime(Date.parse('2026-12-27T10:01:00.000Z'))
  assert.match(await call(2), /잠깐 먼저 시킨 일의 끝\(2026-12-27 19:00 KST\)이 지났습니다/)
  assert.equal(await call(3), '')
})

test('마감이 지나도 예약한 시험 안내와 자식의 작업자 조건은 그대로 이어진다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const repo = fixtureRepo()
  const parent = feedbackFixture(repo, 'late-owner')
  await parent.ask(deadlineOrder)
  await parent.ask(heavyOrder)
  await parent.ask('작업자 최소 4명으로 해')
  t.mock.timers.setTime(Date.parse('2026-12-28T03:00:00.000Z'))
  await parent.ask('걍 해')
  await parent.queue()
  const test = await parent.next({ lastUserInput: '걍 해' })
  assert.match(test, /마감 시각이 지났습니다/)
  assert.match(test, heavyHint)
  await parent.queue(tool('invoke_subagent', { Prompt: ONTOLOGY_TASK }))
  assert.match(await parent.next({ invocationNum: 2, lastUserInput: '걍 해' }), /최소 4개/)
  const child = await feedbackFixture(repo, 'late-child').invoke('SessionStart', { rootConversationId: 'late-owner' })
  assert.match(child, /최소 4개/)
  assert.match(child, /마감 시각이 지났습니다/)
})

test('지난 마감 다음이든 처음이든 끝내 달라는 날짜와 시각을 새 마감으로 저장하고 자식과 후속 차수에 알린다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const repo = fixtureRepo()
  const late = feedbackFixture(repo, 'finish-late')
  await late.ask(deadlineOrder)
  t.mock.timers.setTime(Date.parse('2026-12-28T04:00:00.000Z')) // 한국 시각 28일 오후 1시
  assert.match(await late.ask('진행 상황을 알려 줘'), /마감 시각이 지났습니다/)
  const order = '오늘 오후 6시까지 끝내줘'
  for (const [id, { ask, queue, next }] of [['finish-late', late], ['finish-first', feedbackFixture(repo, 'finish-first')]]) {
    const saved = await ask(order)
    await queue()
    const later = await next({ lastUserInput: order })
    const child = await feedbackFixture(repo, id + '-child').invoke('SessionStart', { rootConversationId: id })
    for (const text of [saved, later, child, await ask('마감이 언제야?')]) {
      assert.match(text, /작업 마감 · 2026-12-28 18:00 KST/, id)
      assert.doesNotMatch(text, /확인 필요|지났습니다|잔량 42%/, id)
    }
    const unclear = await ask('7시까지 끝내줘')
    assert.match(unclear, /마감 시각 확인 필요/, id)
    assert.match(unclear, /작업 마감 · 2026-12-28 18:00 KST/, id)
  }
})

test('위임 뒤 바뀐 마감과 속도는 시작 시 같은 부모에서만 읽고 기존 소진 후 조건을 유지한다', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const repo = fixtureRepo()
  const parent = feedbackFixture(repo, 'deadline-owner')
  await parent.ask(deadlineOrder)
  assertCreditPlan(await parent.ask(creditOrder))
  await parent.queue(tool('invoke_subagent', { Prompt: ONTOLOGY_TASK }))
  await parent.ask(earlierOrder)
  const standard = '코덱스 standard 속도로 이제 돌려줘'
  await parent.ask(standard)

  const start = (id, rootConversationId) => feedbackFixture(repo, id).invoke('SessionStart', { rootConversationId })
  const other = await start('other-child', 'other-owner')
  assert.match(other, /활성 구현 경로/)
  assert.doesNotMatch(other, /작업 마감 ·|지시 당시 잔량|Codex 속도 ·|보유 크레딧/)
  const own = await start('deadline-child', 'deadline-owner')
  assert.match(own, earlierDeadline)
  assert.match(own, /Codex 속도 · Standard/)
  assert.match(own, /보유 크레딧.*Standard/)
  assert.doesNotMatch(own, /작업 마감 · 2026-12-28 09:00|구독.*Fast|Codex 속도 · Fast/)
  const speedOnly = await feedbackFixture(repo, 'other-owner').ask(standard)
  assert.match(speedOnly, /Codex 속도 · Standard/)
  assert.doesNotMatch(speedOnly, /보유 크레딧.*Standard|구독.*Fast/)
})

test('늦은 지시로 중단하거나 읽기 전용을 요청하면 선별 중이던 첫 호출도 기존 수정 권고를 거둔다', async () => {
  const repo = fixtureRepo()
  const advice = directFeedbackGuidance(refocusPrompt)
  assert.ok(advice)
  for (const [id, request, warning] of [
    ['pause', '잠시 중단', /작업을 중단했습니다/],
    ['read', '이번 요청은 읽기 전용', /읽기 전용입니다/],
  ]) {
    const { ask, next } = feedbackFixture(repo, id)
    // 각 첫 호출은 지시를 기록한 뒤 페이지 선별을 기다린다. 같은 동기 구간에서
    // 두 요청을 시작해 첫 응답을 조립하기 전에 다음 요청의 제한이 기록되게 한다.
    const choosing = ask(refocusPrompt, { turnId: 'first' })
    const restricting = ask(request, { turnId: 'second' })
    const [first, second] = await Promise.all([choosing, restricting])
    for (const text of [first, second]) {
      assert.match(text, warning, id)
      assert.ok(!text.includes(advice), id)
    }
    assert.match(await next({ turnId: 'second' }), warning)
  }
})

test('늦은 지시가 다른 대화나 같은 번호의 Common 채널에 있으면 첫 호출의 권고를 유지한다', async () => {
  const repo = fixtureRepo()
  const id = 'shared'
  const advice = directFeedbackGuidance(refocusPrompt)
  assert.ok(advice)
  const [first, other, common] = await Promise.all([
    feedbackFixture(repo, id).ask(refocusPrompt),
    feedbackFixture(repo, 'other').ask('잠시 중단'),
    runHook('UserPromptSubmit', JSON.stringify({
      cwd: repo.root, session_id: id, prompt: '이번 요청은 읽기 전용',
    }), { env: repo.env }),
  ])
  assert.match(other, /작업을 중단했습니다/)
  assert.match(JSON.parse(common).hookSpecificOutput.additionalContext, /읽기 전용입니다/)
  assert.ok(first.includes(advice))
  assert.doesNotMatch(first, /작업을 중단했습니다|읽기 전용입니다/)
})

test('늦은 지시를 대조할 때 자식은 부모의 중단을 따르며 부모 대신 중단하거나 재개할 수 없다', async () => {
  const repo = fixtureRepo()
  const rootConversationId = 'parent'
  const parent = feedbackFixture(repo, rootConversationId)
  const child = feedbackFixture(repo, 'child')
  const [first, attempted] = await Promise.all([
    parent.ask(refocusPrompt, { rootConversationId }),
    child.ask('잠시 중단', { rootConversationId }),
  ])
  const advice = directFeedbackGuidance(refocusPrompt)
  assert.ok(advice && first.includes(advice))
  assert.doesNotMatch(first + attempted, /작업을 중단했습니다/)
  const [paused, inherited] = await Promise.all([
    parent.ask('잠시 중단', { rootConversationId }),
    child.ask('재개', { rootConversationId }),
  ])
  assert.match(paused, /작업을 중단했습니다/)
  assert.match(inherited, /작업을 중단했습니다/)
  assert.match(await parent.next({ rootConversationId }), /작업을 중단했습니다/)
})

test('반복 호출에 들어온 직접 중단과 읽기 전용만 추가하고 재개·위임·인용은 조건을 바꾸지 않는다', async () => {
  const repo = fixtureRepo()
  const { ask, queue, next } = feedbackFixture(repo, 'interruption')
  await ask(refocusPrompt)
  await queue()
  const interrupted = await next({ lastUserInput: '잠시 중단' })
  assert.match(interrupted, /작업을 중단했습니다/)
  assertTestCue(interrupted, 0, '반복 호출로 온 중단')
  assert.match(await next({ lastUserInput: '재개' }), /작업을 중단했습니다/)
  assert.match(await next({ lastUserInput: '이번 요청은 읽기 전용' }), /작업을 중단했습니다/)
  assert.match(await ask('재개'), /중단이 해제/)
  await queue()
  assertTestCue(await next(), 0, '중단 전에 예약한 교정')
  const again = feedbackFixture(repo, 'second')
  for (const fields of [{ senderThreadId: 'worker', lastUserInput: '중단' }, { isAutomation: true, lastUserInput: '잠시 중단' },
    { lastUserInput: '> 잠시 중단' }, { lastUserInput: '[assistant-quote-1]\n잠시 중단' }]) {
    assert.equal(await again.next(fields), '')
  }
  assert.match(await again.next({ lastUserInput: '이번 요청은 읽기 전용' }), /읽기 전용입니다/)
  assert.match(await again.next({ lastUserInput: '일 계속해' }), /읽기 전용입니다/)
  assert.match(await again.ask('새 질문이야'), /읽기 전용 조건이 끝/)
})

test('늦은 지시로 읽기 전용 요청을 중단하면 새 요청에서 직접 재개할 때까지 두 조건을 보존한다', async () => {
  const repo = fixtureRepo()
  const id = 'late-pause'
  const { ask, next } = feedbackFixture(repo, id)
  const state = () => inStore(repo, store => {
    store.rootKey = rootKeyOf(repo.root)
    return store.sessionRules(id, 'antigravity')
  })
  const turn = { turnId: 'reading' }
  assert.match(await ask('이번 요청은 읽기 전용', turn), /읽기 전용입니다/)
  const initial = state()
  assert.equal(initial.action.readOnly, true)
  assert.equal(initial.action.paused, false)

  const stopped = await next({ ...turn, lastUserInput: '잠시 중단' })
  const held = state()
  assert.equal(held.action.paused, true)
  assert.equal(held.action.readOnly, true)
  assert.deepEqual(held.changes.map(row => row.kind), ['readOnlyStarted', 'paused'])
  const assertStopped = text => {
    assert.match(text, /작업을 중단했습니다.*멈추세요/)
    assert.doesNotMatch(text, /중단이 해제|읽기 전용 조건이 끝/)
    assert.deepEqual(state(), held)
  }
  assertStopped(stopped)
  const replay = { ...turn, invocationNum: 2, lastUserInput: '재개' }
  assertStopped(await next(replay))
  assertStopped(await next({ ...replay, isAutomation: true }))
  // 첫 호출로 들어온 자동 알림도 직접 재개로 승격하지 않는다.
  assertStopped(await ask('재개', { ...turn, isAutomation: true }))

  const resumed = await ask('재개', { turnId: 'new' })
  assert.match(resumed, /중단이 해제/)
  assert.match(resumed, /기존 권한이 넓어지지/)
  assert.doesNotMatch(resumed, /작업을 중단했습니다|읽기 전용입니다/)
  const ended = state()
  assert.equal(ended.action, null)
  assert.deepEqual(ended.changes.map(row => row.kind), ['readOnlyStarted', 'paused', 'resumed', 'readOnlyEnded'])
})

async function assertCueExpired({ next, queue }) {
  assertTestCue(await next(), 0, '이전에 예약한 시험')
  await queue()
  assertTestCue(await next({ invocationNum: 2 }), 0, '새로 예약한 시험')
}

test('턴 번호가 없어도 새 질문에는 직전 요청에서 예약한 시험 교정이 섞이지 않는다', async () => {
  const hook = feedbackFixture(fixtureRepo(), 'question')
  await hook.ask(refocusPrompt)
  await hook.queue()
  const question = await hook.ask(TOPIC)
  assert.match(question, /protocol\/semantic-zoom/)
  assertTestCue(question, 0, '다음 질문')
  await assertCueExpired(hook)
})

test('같은 대화를 다시 열면 턴 번호 없이 예약한 시험 교정을 이어서 보내지 않는다', async () => {
  const hook = feedbackFixture(fixtureRepo(), 'resume')
  assert.match(await hook.invoke('SessionStart'), /활성 구현 경로/)
  await hook.ask(refocusPrompt)
  await hook.queue()
  assertTestCue(await hook.invoke('SessionStart'), 0, '같은 대화 다시 열기')
  await assertCueExpired(hook)
})

test('Stop 점검이 기본으로 꺼져 있어도 정상 종료는 이번 요청의 교정 안내를 정리한다', async () => {
  const hook = feedbackFixture(fixtureRepo(), 'stop')
  await hook.ask(refocusPrompt)
  await hook.queue()
  assert.equal(await hook.invoke('Stop', normalStop), '')
  await assertCueExpired(hook)
})

test('교정 안내는 지적한 대화의 같은 턴에만 전달하고 하위 작업자와 예약 발화는 건너뛴다', async () => {
  const repo = fixtureRepo()
  const turn = { turnId: 'current' }
  for (const [name, origin] of [
    ['child', { rootConversationId: 'parent' }], ['scheduled', { isScheduled: true }], ['other', { turnId: 'other' }],
  ]) {
    const { ask, queue, next } = feedbackFixture(repo, name)
    const outside = { ...turn, ...origin }
    if (name !== 'other') {
      assertTestCue(await ask(refocusPrompt, outside), 0, name)
      await queue(turn)
      assertTestCue(await next(turn), 0, name)
    }
    await ask(refocusPrompt, turn)
    await queue(outside)
    assertTestCue(await next(turn), 0, name)
    await queue(turn)
    assertTestCue(await next(outside), 0, name)
    await queue(turn)
    assertTestCue(await next(turn), 1, name)
  }
})

test('중단하면 예약된 교정 안내가 사라지고 중단 중의 시험도 재개 뒤에 안내를 남기지 않는다', async () => {
  const { ask, queue, next } = feedbackFixture(fixtureRepo(), 'paused')
  await ask(refocusPrompt)
  await queue()
  const paused = await ask('잠시 중단')
  assert.match(paused, /작업을 중단했습니다/)
  assertTestCue(paused, 0, '중단 요청')
  await queue()
  const follow = await next()
  assert.match(follow, /작업을 중단했습니다/)
  assertTestCue(follow, 0, '중단 중')
  const resumed = await ask('이제 재개해')
  assert.match(resumed, /작업 중단이 해제/)
  assertTestCue(resumed, 0, '직접 재개')
  await queue()
  assertTestCue(await next(), 0, '재개 뒤의 시험')
})

test('중단이나 읽기 전용이면 시험 요청을 기록하지 않고 Stop 점검도 자동으로 계속하지 않는다', async () => {
  const repo = fixtureRepo()
  for (const [id, prompt, warning] of [
    ['paused', '잠시 중단', /작업을 중단했습니다/], ['reading', '이번 요청은 읽기 전용', /읽기 전용입니다/],
  ]) {
    const { invoke, ask } = feedbackFixture(repo, id)
    assert.equal(await invoke('PostToolUse', tool('edit_file', { Path: TABLE })), '')
    const edited = activity(repo, id)
    assert.deepEqual(edited.edits.map(row => row.file), [TABLE])
    assert.match(await ask(prompt), warning)
    for (const command of [tool('run_command', { CommandLine: pairedCommand }), testCommand]) {
      assert.equal(await invoke('PreToolUse', command), '')
      assert.deepEqual(activity(repo, id), edited, id)
    }
    assert.equal(await invoke('Stop', normalStop, stopCheck), '', id)
    assert.match(await ask('이제 재개해'), /작업 중단이 해제|읽기 전용 조건이 끝/)
    assert.ok((await invoke('Stop', normalStop, stopCheck)).includes(PAIRED), id)
  }
})

test('도구가 여러 번 돌아도 파일 규칙은 같은 대화의 다음 호출에만 붙는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const other = runner(repo, 's2')
  for (const name of ['read_file', 'read_file', 'edit_file']) assert.equal(hook('PreToolUse', tool(name, { Path: repo.css })), '')
  assert.equal(other('PreInvocation', { invocationNum: 1 }), '')
  const next = hook('PreInvocation', { invocationNum: 1, lastUserInput: TOPIC })
  assert.equal(next.match(/\[rule\/surface-css,/g)?.length, 1)
  assert.doesNotMatch(next, /protocol\/semantic-zoom/)
  assert.equal(hook('PreToolUse', tool('write_file', { Path: repo.css })), '')
  assert.equal(hook('PreInvocation', { invocationNum: 2 }), '')
  assert.equal(other('PreToolUse', tool('run_command', { CommandLine: `cat "${repo.css}"` })), '')
  const both = other('PreInvocation', { invocationNum: 0, lastUserInput: TOPIC })
  assert.match(both, /rule\/surface-css/)
  assert.match(both, /protocol\/semantic-zoom/)
  assert.equal(other('PreInvocation', { invocationNum: 1 }), '')
})

function preToolFixture() {
  const repo = fixtureRepo({ extraEnv: { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) } })
  const { invoke } = feedbackFixture(repo, 's1')
  const channels = (root = repo.root) => inStore(repo, store => {
    const scope = capabilityDeliveryScope(repo.env, root, { pinnedOnly: true })
    const summary = store.preToolEntrySummary(scope)
    assert.equal(summary.stage, 'pre_tool_entry')
    return summary.channels
  })
  return { repo, invoke, channels }
}

test('같은 작업 사본의 읽기, 편집, 명령은 실행 전 훅 진입만 세고 편집 후 기록과 구분한다', async () => {
  const { repo, invoke, channels } = preToolFixture()
  const edit = tool('edit_file', { Path: TABLE })
  const write = tool('write_file', { Path: repo.css })
  assert.deepEqual(channels(), {})
  for (const call of [tool('read_file', { Path: repo.css }), edit, write, tool('run_command', { CommandLine: 'git status' })]) {
    assert.equal(await invoke('PreToolUse', call), '')
  }
  const expected = { antigravity: { read: 1, edit: 2, command: 1 } }
  assert.deepEqual(channels(), expected)
  assert.deepEqual(activity(repo).edits, [])
  assert.equal(await invoke('PostToolUse', edit), '')
  assert.equal(await invoke('PostToolUse', { ...write, error: 'failed' }), '')
  assert.deepEqual(activity(repo).edits.map(row => row.file), [TABLE])
  assert.deepEqual(channels(), expected)
})

test('시작 사본과 도구 대상이 다르면 어느 쪽에도 실행 전 진입을 더하지 않는다', async () => {
  const { repo, invoke, channels } = preToolFixture()
  const other = repo.addWorktree('도구 대상')
  const Path = path.join(other, TABLE)
  for (const name of ['read_file', 'edit_file', 'write_file']) {
    assert.equal(await invoke('PreToolUse', tool(name, { Path })), '')
  }
  assert.equal(await invoke('PreToolUse', tool('run_command', { Cwd: other, CommandLine: 'git status' })), '')
  assert.deepEqual(channels(), {})
  assert.deepEqual(channels(other), {})
  assert.equal(await invoke('PreToolUse', { cwd: other, ...tool('read_file', { Path }) }), '')
  assert.deepEqual(channels(other), { antigravity: { read: 1 } })
  assert.deepEqual(channels(), {})
})

test('위임과 미등록 도구, 잘못된 입력, 세션이나 프로필이 없는 호출과 읽기 전용 훅은 진입 집계에서 뺀다', async () => {
  const { repo, invoke, channels } = preToolFixture()
  const read = tool('read_file', { Path: repo.css })
  for (const call of [
    tool('invoke_subagent', { Prompt: ONTOLOGY_TASK }), t3Delegate(ONTOLOGY_TASK), t3Followup(ONTOLOGY_TASK), t3Direct(ONTOLOGY_TASK),
    t3Delegate(ONTOLOGY_TASK, { Path: repo.css, CommandLine: 'git status' }),
    tool('unknown_tool', { Path: repo.css, CommandLine: 'git status' }),
    tool('edit_file', { Path: null }), tool('run_command', { CommandLine: 1 }),
    { ...read, conversationId: undefined }, { ...read, conversationId: 'x'.repeat(201) },
  ]) assert.equal(await invoke('PreToolUse', call), '')
  assert.equal(await invoke('PreToolUse', read, { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: undefined }), '')
  assert.equal(await invoke('PreToolUse', read, { EGDESK_DEV_WIKI_READONLY: 'on' }), '')
  assert.deepEqual(channels(), {})
})

test('하위 작업자는 부모가 넘긴 쪽만 차례로 받고 시작 알림이 반복돼도 다음 몫을 가져가지 않는다', () => {
  const repo = fixtureRepo()
  const parent = runner(repo, 'parent')
  for (const Prompt of [ONTOLOGY_TASK, TOPIC]) assert.equal(parent('PreToolUse', tool('invoke_subagent', { Prompt })), '')
  assert.doesNotMatch(parent('SessionStart', { rootConversationId: 'parent' }), /concept\/ontology|protocol\/semantic-zoom/)
  assert.equal(parent('PreInvocation', { invocationNum: 1 }), '')
  const start = (id, rootConversationId = 'parent') => runner(repo, id)('SessionStart', { rootConversationId, lastUserInput: '' })
  assert.doesNotMatch(start('other', 'unrelated'), /concept\/ontology|protocol\/semantic-zoom/)
  const first = start('one')
  assert.match(first, /활성 구현 경로/)
  assert.match(first, /concept\/ontology/)
  assert.doesNotMatch(first, /protocol\/semantic-zoom/)
  assert.equal(start('one'), '')
  const second = start('two')
  assert.match(second, /protocol\/semantic-zoom/)
  assert.doesNotMatch(second, /concept\/ontology/)
  assert.doesNotMatch(start('three'), /concept\/ontology|protocol\/semantic-zoom/)
  for (const text of [ONTOLOGY_TASK, TOPIC]) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, text), false)
})

test('사용자가 작업을 중단하면 대기하던 위임과 중단 중 시도한 위임은 사라지고 재개 후 맡긴 일만 전달된다', () => {
  const repo = fixtureRepo()
  const rootConversationId = 'parent'
  const parent = runner(repo, rootConversationId)
  const ask = lastUserInput => parent('PreInvocation', { rootConversationId, invocationNum: 0, lastUserInput })
  const assign = Prompt => parent('PreToolUse', { rootConversationId, ...tool('invoke_subagent', { Prompt }) })
  const start = id => runner(repo, id)('SessionStart', { rootConversationId })

  assert.equal(assign(ONTOLOGY_TASK), '')
  assert.match(ask('잠시 중단'), /작업을 중단했습니다/)
  assert.equal(assign(ONTOLOGY_TASK), '')
  // 중단 중에 작업자를 시작해서 대기하던 위임을 대신 소비하지 않는다.
  assert.match(ask('이제 재개해'), /작업 중단이 해제/)
  assert.equal(assign(TOPIC), '')
  const first = start('first')
  assert.match(first, /protocol\/semantic-zoom/)
  assert.doesNotMatch(first, /concept\/ontology|작업을 중단했습니다/)
  const next = start('next')
  assert.match(next, /활성 구현 경로/)
  assert.doesNotMatch(next, /concept\/ontology|protocol\/semantic-zoom/)
})

const pendingKeys = (repo, id, root = repo.root) => inStore(repo, store => store.deliveries(id, '#agy-pending:' + rootKeyOf(root)).map(item => item.key))
const maxRule = '동시 에이전트는 최대 3개입니다. 상한까지 채울 의무는 없습니다.'
const compareNote = '위임할 인원과 전체 동시 인원 기준을 대조하세요. 하위 과제 수는 별도로 확인하세요.'
const clash = '위임 내용의 최대 1개가 최소 3개 기준과 충돌할 수 있습니다. 실행 전에 같은 범위인지 확인하세요.'
const small = 'Codex 에이전트 1명만 해'

/** 고정 프로필을 지정한 저장소에서 Antigravity가 준비한 안내의 횟수까지 본다. */
function delegationFixture(id = 'delegation') {
  const repo = fixtureRepo({ extraEnv: { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: 'c'.repeat(64) } })
  const counts = () => inStore(repo, store => {
    const { guidancePrepared, ...rest } = store.localDecisionSummary(capabilityDeliveryScope(repo.env, repo.root, { pinnedOnly: true }))?.channels.antigravity ?? {}
    return rest
  })
  return { repo, counts, pending: () => pendingKeys(repo, id), ...feedbackFixture(repo, id) }
}

test('위임문의 인원이 사용자가 정한 기준과 어긋나면 다음 모델 호출에 경고를 한 번 전하고 대조와 충돌을 센다', async () => {
  for (const [i, call] of [tool('invoke_subagent', { Prompt: small }), t3Delegate(small), t3Followup(small), t3Direct(small), t3Call('delegate_task', { task: small, clientRequestId }), ...t3Opened(small)].entries()) {
    const label = call.toolCall.name + i
    const { repo, counts, pending, ask, queue, next } = delegationFixture()
    await ask('Codex 에이전트 최소 3명으로 해')
    const before = counts()
    assert.deepEqual([before.delegationChecked, before.delegationConflict], [undefined, undefined], label)
    // 도구 시점의 표준 출력은 그대로 비어 있고, 안내만 대기열에 남는다.
    await queue(call)
    const keys = pending()
    assert.equal(keys.length, 1, label)
    assert.ok(keys[0].startsWith('choice:worker:') && keys[0].endsWith(clash), label)
    const after = counts()
    assert.deepEqual([after.delegationChecked, after.delegationConflict, after.rulePrepared], [1, 1, before.rulePrepared + 1], label)
    const text = await next()
    assert.equal(text.split(clash).length, 2, label)
    assert.match(text, /최소 3개입니다/)
    assert.deepEqual(pending(), [], label)
    assert.deepEqual(counts(), after, '안내를 전할 때 다시 세지 않는다')
    assert.doesNotMatch(await next({ invocationNum: 2 }), /충돌/, label)
    assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, small), false, '맡긴 글은 저장하지 않는다')
  }
})

test('위임 경고는 새 질문에도 이어 전하되 그 사이 인원 기준이 바뀌었거나 중단했거나 다른 대화이면 전하지 않는다', async () => {
  const { repo, counts, pending, ask, queue, next } = delegationFixture()
  const order = 'Codex 에이전트 최소 3명으로 해'
  await ask(order)
  await queue(t3Delegate(small))
  assert.equal(await feedbackFixture(repo, 'neighbor').next(), '')
  assert.ok((await ask(TOPIC)).includes(clash), '모델 호출 없이 다음 질문이 와도 남아 있다')
  await queue(t3Delegate(small))
  assert.doesNotMatch(await ask('Codex 에이전트 최소 5명으로 해'), /최소 3개|충돌/, '바뀐 기준에는 옛 대조를 붙이지 않는다')
  assert.deepEqual(pending(), [])
  await ask(order)
  await queue(t3Delegate(small))
  assert.doesNotMatch(await ask('잠시 중단'), /충돌/)
  const paused = counts()
  await queue(t3Delegate(small))
  assert.deepEqual([pending(), counts()], [[], paused], '중단 중의 위임은 적재하지도 세지도 않는다')
  await ask('이제 재개해')
  // 상한이 겹치지만 충돌은 아닌 위임은 대조만 세고, 사용자 지시인지 되묻는다.
  const resumed = counts()
  await queue(t3Delegate('전체 동시 Codex 에이전트 최대 3명으로 제한해'))
  assert.match(await next(), /최소 3개[^\n]*상한으로 삼지[^\n]*추가 상한이 실제 사용자 지시인지/)
  assert.deepEqual([counts().delegationChecked, counts().delegationConflict], [resumed.delegationChecked + 1, resumed.delegationConflict])
  // 두 번 어긋난 위임을 한 번에 전할 때 같은 기준은 되풀이하지 않는다.
  await queue(t3Delegate(small))
  await queue(t3Direct('Codex 에이전트 2명만 해'))
  const both = await next()
  assert.match(both, /최대 1개가 최소 3개/)
  assert.match(both, /최대 2개가 최소 3개/)
  assert.equal(both.match(/동시 Codex 에이전트는 최소 3개입니다/g).length, 1)
})

test('읽기 전용 요청 중의 위임은 어긋난 인원만 알리고 인원 기준이 없으면 아무것도 적재하거나 세지 않는다', async () => {
  const { counts, pending, ask, queue, next } = delegationFixture()
  await queue(t3Delegate(small))
  assert.deepEqual([pending(), counts()], [[], {}])
  await ask('Codex 에이전트 최소 3명으로 해')
  await ask('이번 요청은 읽기 전용')
  const before = counts()
  await queue(t3Delegate(ONTOLOGY_TASK))
  assert.deepEqual([pending(), counts()], [[], before])
  await queue(t3Delegate(small))
  assert.deepEqual([counts().delegationChecked, counts().delegationConflict], [1, 1])
  const text = await next()
  assert.match(text, /읽기 전용입니다/)
  assert.ok(text.includes(clash))
})

test('T3 Code에 맡기거나 이어 시키는 호출은 invoke_subagent와 같은 위임 교정을 예약하고 관련 없는 호출은 무시한다', async () => {
  const repo = fixtureRepo()
  const guide = beforeActionGuidance('refocus', 'delegate')
  assert.ok(guide)
  const queued = id => pendingKeys(repo, id)
  const calls = [tool('invoke_subagent', { Prompt: ONTOLOGY_TASK }), t3Delegate(ONTOLOGY_TASK), t3Followup(ONTOLOGY_TASK), t3Direct(ONTOLOGY_TASK),
    t3Call('delegate_task', { task: ONTOLOGY_TASK, clientRequestId }), ...t3Opened(ONTOLOGY_TASK)]
  for (const [i, call] of calls.entries()) {
    const id = 'delegating-' + i
    const { ask, queue, next } = feedbackFixture(repo, id)
    assert.match(await ask('작업자 최대 3명으로 해'), /최대 3개/)
    await ask(refocusPrompt)
    await queue(call)
    assert.deepEqual(queued(id), ['choice:feedback:delegate', 'choice:worker:' + maxRule + '\n' + compareNote], call.toolCall.name)
    assert.ok((await next()).includes(guide), call.toolCall.name)
    await queue(call)
    assert.doesNotMatch(await next({ invocationNum: 2 }), new RegExp(guide.slice(0, 20)), '같은 요청에서는 한 번만 알린다')
    for (const [prompt, warning, resumed] of [['잠시 중단', /작업을 중단했습니다/, /중단이 해제/], ['이번 요청은 읽기 전용', /읽기 전용입니다/, /읽기 전용 조건이 끝/]]) {
      assert.match(await ask(prompt), warning)
      await queue(call)
      assert.deepEqual(queued(id), [], call.toolCall.name + prompt)
      assert.match(await ask('이제 재개해'), resumed)
    }
  }
  const { ask, queue } = feedbackFixture(repo, 'unrelated')
  await ask(refocusPrompt)
  for (const call of [
    t3Delegate(''), t3Delegate(' \n'), t3Delegate(undefined), t3Delegate(7), t3Delegate({ text: ONTOLOGY_TASK }),
    t3Followup(''), t3Followup(' '), t3Followup(7), t3Followup(ONTOLOGY_TASK, 'thread:ordinary'), t3Followup(ONTOLOGY_TASK, 'thread:delegated-task:'),
    t3Followup(ONTOLOGY_TASK, 'thread:delegated-task-copy:fixture'), t3Followup(ONTOLOGY_TASK, null), t3Followup(ONTOLOGY_TASK, ['thread:delegated-task:fixture']),
    t3Call('t3_thread_list', { limit: 5 }), t3Call('task_cancel', { taskId: 'node:delegated-task:fixture', message: ONTOLOGY_TASK, threadId: 'thread:delegated-task:fixture' }),
    t3Direct(''), t3Direct(' '), t3Direct(7), t3Direct(ONTOLOGY_TASK, 'thread:ordinary'), t3Direct(ONTOLOGY_TASK, 'thread:delegated-task:'),
    t3Direct(ONTOLOGY_TASK, ['thread:delegated-task:fixture']), t3Call('delegate_task', { task: ' ' }), t3Call('delegate_task', ONTOLOGY_TASK),
    t3Call('tool_call', { name: 'delegate_task', arguments: { task: ONTOLOGY_TASK } }), t3Call('constructor', { task: ONTOLOGY_TASK }), t3Call(['delegate_task'], { task: ONTOLOGY_TASK }),
    t3Call('t3_thread_send', undefined), t3Call('t3_thread_send', null), t3Call('t3_thread_send', [ONTOLOGY_TASK]), t3Call(undefined, { message: ONTOLOGY_TASK, threadId: 'thread:delegated-task:fixture' }),
    ...t3Opened(' '), ...t3Opened(undefined), t3Call('create_threads', { threads: [] }), t3Call('create_threads', { threads: ONTOLOGY_TASK }), t3Call('create_threads', [ONTOLOGY_TASK]),
    tool('mcp_t3-code_task_status', { taskId: 'x', task: ONTOLOGY_TASK }), tool('mcp_other_delegate_task', { task: ONTOLOGY_TASK }),
    tool('mcp_t3-code_t3_thread_send_copy', { threadId: 'thread:delegated-task:fixture', message: ONTOLOGY_TASK }),
  ]) {
    await queue(call)
    assert.deepEqual(queued('unrelated'), [], JSON.stringify(call.toolCall))
  }
  const untouched = fixtureRepo()
  await feedbackFixture(untouched, 'idle').queue(t3Call('t3_thread_list', {}))
  assert.equal(fs.existsSync(untouched.env.EGDESK_DATA_DIR), false, '관련 없는 호출로 데이터 폴더를 만들지 않는다')
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, ONTOLOGY_TASK), false)
})

test('T3 Code의 독립 작업은 같은 대화의 다음 하위 작업자가 받을 글을 남기거나 가져가지 않는다', () => {
  const repo = fixtureRepo()
  const parent = runner(repo, 'parent')
  const start = id => runner(repo, id)('SessionStart', { rootConversationId: 'parent' })
  for (const call of [t3Delegate(ONTOLOGY_TASK), t3Followup(ONTOLOGY_TASK), t3Direct(ONTOLOGY_TASK), ...t3Opened(ONTOLOGY_TASK)]) assert.equal(parent('PreToolUse', call), '')
  assert.doesNotMatch(start('before'), /concept\/ontology/)
  assert.equal(parent('PreToolUse', tool('invoke_subagent', { Prompt: TOPIC })), '')
  assert.equal(parent('PreToolUse', t3Delegate(ONTOLOGY_TASK)), '')
  const child = start('child')
  assert.match(child, /protocol\/semantic-zoom/)
  assert.doesNotMatch(child, /concept\/ontology/)
  assert.doesNotMatch(start('after'), /concept\/ontology|protocol\/semantic-zoom/)
})

test('부모 세션 번호가 같아도 다른 채널이나 작업 폴더의 위임을 가져오거나 중단으로 지우지 않는다', () => {
  const repo = fixtureRepo()
  const other = { ...repo, root: repo.addWorktree('다른 작업 폴더') }
  const rootConversationId = 'shared-parent'
  const parent = runner(repo, rootConversationId)
  const start = (where, id) => runner(where, id)('SessionStart', { rootConversationId })
  const common = hookRunner(repo.env, repo.root)
  const commonStart = agent_id => common('SubagentStart', { session_id: rootConversationId, agent_id })

  assert.equal(parent('PreToolUse', tool('invoke_subagent', { Prompt: ONTOLOGY_TASK })), '')
  for (const text of [commonStart('common-first'), start(other, 'other-first')]) {
    assert.match(text, /활성 구현 경로/)
    assert.doesNotMatch(text, /concept\/ontology/)
  }
  assert.match(start(repo, 'own'), /concept\/ontology/)

  assert.equal(common.tool('spawn_agent', { message: TOPIC }, { session_id: rootConversationId }), '')
  assert.equal(runner(other, rootConversationId)('PreToolUse', tool('invoke_subagent', { Prompt: ONTOLOGY_TASK })), '')
  const empty = start(repo, 'own-next')
  assert.match(empty, /활성 구현 경로/)
  assert.doesNotMatch(empty, /concept\/ontology|protocol\/semantic-zoom/)
  assert.match(parent('PreInvocation', { invocationNum: 0, lastUserInput: '잠시 중단' }), /작업을 중단했습니다/)
  const otherWork = start(other, 'other-next')
  assert.match(otherWork, /concept\/ontology/)
  assert.doesNotMatch(otherWork, /protocol\/semantic-zoom|작업을 중단했습니다/)
  const commonWork = commonStart('common-next')
  assert.match(commonWork, /protocol\/semantic-zoom/)
  assert.doesNotMatch(commonWork, /concept\/ontology|작업을 중단했습니다/)
})

test('작업 폴더가 없으면 첫 EG-Desk 작업 공간을 찾고 이미 본 파일의 새 대기 정정도 예약한다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  fs.mkdirSync(path.join(repo.dir, '.git'))
  const where = { cwd: undefined, workspacePaths: [repo.dir, repo.root, path.join(repo.root, 'docs')] }
  const read = () => hook('PreToolUse', { ...where, ...tool('read_file', { Path: path.relative(repo.root, repo.css) }) })
  assert.match(hook('SessionStart', where), /활성 구현 경로/)
  assert.equal(read(), '')
  assert.match(hook('PreInvocation', { ...where, invocationNum: 1 }), /rule\/surface-css/)
  const fix = inStore(repo, correctCss)
  assert.equal(read(), '')
  assert.ok(inStore(repo, store => store.deliveries('s1', '#agy-pending:' + rootKeyOf(repo.root))).some(item => item.key === fix.id))
  const next = hook('PreInvocation', { ...where, invocationNum: 2 })
  assert.match(next, /추가할 스타일은 맨 아래에 둔다/)
  assert.doesNotMatch(next, /\[rule\/surface-css,/)
  assert.equal(hook('PreInvocation', { ...where, invocationNum: 3 }), '')
})

test('예약한 뒤 닫힌 대기 정정은 보내지 않고 예약을 비운다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const read = tool('read_file', { Path: repo.css })
  hook('PreToolUse', read)
  assert.match(hook('PreInvocation', { invocationNum: 1 }), /rule\/surface-css/)
  const fix = inStore(repo, correctCss)
  hook('PreToolUse', read)
  inStore(repo, store => store.resolveCorrection(fix.id, 'rejected'))
  assert.equal(hook('PreInvocation', { invocationNum: 2 }), '')
  assert.deepEqual(inStore(repo, store => store.deliveries('s1', '#agy-pending:' + rootKeyOf(repo.root))), [])
})

test('사람이 적용한 긴 쪽은 요지로 한 번만 알리고 본문은 다음 질문에서 받을 수 있다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  hook('SessionStart')
  const body = '스타일을 마지막 구간에만 추가한다. '.repeat(220).trim()
  assert.ok(body.length > 3600)
  inStore(repo, store => {
    const fix = correctCss(store)
    store.applyCorrections({ targetId: 'rule/surface-css', baseRev: 1, applies: [fix.id], body, note: '추가 위치를 명시했다.', why: '기존 구간을 보존한다.' })
  })
  assert.equal(hook('PreToolUse', tool('read_file', { Path: repo.css })), '')
  const brief = hook('PreInvocation', { invocationNum: 1 })
  assert.match(brief, /\[rule\/surface-css, 2판\]\n요지 · .+\n전문은 wiki_get으로 확인할 수 있어요\./)
  assert.ok(!brief.includes(body) && brief.length <= 4000)
  for (const invocationNum of [2, 3, 0]) assert.equal(hook('PreInvocation', { invocationNum }), '')
  assert.deepEqual(inStore(repo, store => store.deliveries('s1', '#agy-pending:' + rootKeyOf(repo.root))), [])
  assert.ok(hook('PreInvocation', { invocationNum: 0, lastUserInput: 'CSS 동결 구간이 어디까지야?' }).includes(body))
})

test('파일 40개를 한 명령으로 읽어도 첫 호출에서 예약을 비우고 다음 도구의 예약은 따로 받는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const files = [...new Set(loadCatalog().pages.flatMap(page => page.fileGlobs ?? []).filter(glob => !glob.includes('*')))].slice(0, 40)
  assert.equal(files.length, 40)
  assert.equal(hook('PreToolUse', tool('run_command', { CommandLine: `git diff -- ${files.join(' ')}` })), '')
  assert.ok(inStore(repo, store => store.deliveries('s1', '#agy-pending:' + rootKeyOf(repo.root))).length > 6)
  const notice = hook('PreInvocation', { invocationNum: 1 })
  assert.ok(notice.length > 0 && notice.length <= 4000)
  assert.deepEqual(inStore(repo, store => store.deliveries('s1', '#agy-pending:' + rootKeyOf(repo.root))), [])
  for (const invocationNum of [2, 3, 0]) assert.equal(hook('PreInvocation', { invocationNum }), '')
  assert.equal(hook('PostToolUse', tool('edit_file', { Path: TABLE })), '')
  assert.ok(hook('PreInvocation', { invocationNum: 1 }).includes(PAIRED))
})

test('첫 질문과 도구가 같은 쪽을 골라도 한 번만 붙고 잘못된 호출 번호로는 예약을 소비하지 않는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  assert.equal(hook('PreToolUse', tool('read_file', { Path: repo.css })), '')
  for (const invocationNum of [undefined, -1, '0']) assert.equal(hook('PreInvocation', { invocationNum }), '')
  const first = hook('PreInvocation', { invocationNum: 0, lastUserInput: 'CSS 동결 구간이 어디까지야?' })
  assert.equal(first.match(/\[rule\/surface-css,/g)?.length, 1)
  assert.equal(hook('PreInvocation', { invocationNum: 1 }), '')
})

test('편집 전 규칙과 직후 짝 시험 및 낡음을 모아 알리고 도구 결과에는 손대지 않는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const edit = tool('edit_file', { Path: TABLE })
  assert.equal(hook('PreToolUse', edit), '')
  assert.equal(hook('PostToolUse', edit), '')
  const file = path.join(repo.root, 'ontology/index.md')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('## Boundary\n', '## Boundary\n\n추가한 줄\n'))
  assert.equal(hook('PostToolUse', tool('write_file', { Path: file })), '')
  const next = hook('PreInvocation', { invocationNum: 1 })
  assert.ok(next.includes(`${TABLE}에 짝지은 시험`) && next.includes(PAIRED))
  assert.match(next, /요지를 쓴 뒤 원문이 바뀜/)
  assert.match(next, /egdesk-ontology-store.test.mjs/)
  assert.equal(hook('PostToolUse', edit), '')
  assert.equal(hook('PreInvocation', { invocationNum: 2 }), '')
})

test('Stop은 편집에 성공했고 짝 시험 요청이 없는 정상 종료에만 한 번 이어 간다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const edit = tool('write_file', { Path: TABLE })
  assert.equal(hook('PostToolUse', { ...edit, error: 'failed' }), '')
  assert.equal(hook('Stop', {}, stopCheck), '')
  assert.deepEqual(activity(repo), { edits: [], requests: [], unspecified: null })
  assert.equal(hook('PostToolUse', edit), '')
  assert.equal(hook('Stop'), '')
  assert.equal(hook('Stop', { continuationActive: true }, stopCheck), '')
  assert.equal(hook('Stop', { ...normalStop, fullyIdle: false }, stopCheck), '')
  for (const terminationReason of ['ERROR', 'USER_CANCELED', 'MAX_INVOCATIONS']) assert.equal(hook('Stop', { terminationReason }, stopCheck), '')
  assert.ok(hook('Stop', normalStop, stopCheck).includes(PAIRED))
  assert.equal(hook('Stop', {}, stopCheck), '')
})

test('시험 요청은 편집한 판에 남고 안내를 재생해도 바뀌지 않으며 재편집한 뒤에는 다시 확인한다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const edit = tool('write_file', { Path: TABLE })
  const cmd = tool('run_command', { CommandLine: `${pairedCommand} && git commit -m "수정"` })
  assert.equal(hook('PostToolUse', edit), '')
  const edited = activity(repo)
  const rev = edited.edits[0]?.rev
  assert.ok(Number.isSafeInteger(rev))
  assert.deepEqual(edited, { edits: [{ file: TABLE, rev }], requests: [], unspecified: null })
  assert.equal(hook('PreToolUse', cmd), '')
  const requested = { ...edited, requests: [{ file: PAIRED, rev }] }
  assert.deepEqual(activity(repo), requested)
  const notice = hook('PreInvocation', { invocationNum: 1 })
  assert.match(notice, /커밋/)
  assert.match(notice, /rule\/hygiene-tests/)
  assert.match(notice, /시험 요청됨 · 실행과 결과 미확인/)
  assert.ok(notice.includes(`${TABLE}에 짝지은 시험`) && notice.includes(PAIRED))
  assert.doesNotMatch(notice, /시험 요청 기록 없음|아직 돌린 기록이 없는 것/)
  assert.deepEqual(activity(repo), requested, '편집 안내를 재생할 때는 편집 판을 유지한다')
  assert.equal(hook('Stop', normalStop, stopCheck), '')
  assert.equal(hook('PreToolUse', cmd), '')
  assert.equal(hook('PreInvocation', { invocationNum: 2 }), '')
  assert.deepEqual(activity(repo), requested)

  assert.equal(hook('PostToolUse', edit), '')
  const updated = activity(repo)
  assert.deepEqual(updated, { ...requested, edits: [{ file: TABLE, rev: rev + 1 }] })
  assert.equal(hook('PostToolUse', cmd), '')
  assert.deepEqual(activity(repo), updated, '셸의 사후 알림으로 새 판의 시험 요청을 만들지 않는다')
  assert.equal(hook('PreToolUse', tool('run_command', { CommandLine: 'git push' })), '')
  const push = hook('PreInvocation', { invocationNum: 3 })
  assert.match(push, /시험 요청 기록 없음/)
  assert.ok(push.includes(PAIRED))
  assert.doesNotMatch(push, /시험 요청됨/)
  assert.deepEqual(activity(repo), updated)
  assert.ok(hook('Stop', normalStop, stopCheck).includes(PAIRED))
  assert.equal(hook('Stop', normalStop, stopCheck), '')
})

test('다른 폴더의 동명 시험이나 다른 작업 사본의 요청으로 현재 편집의 짝 시험을 대신하지 않는다', async () => {
  const repo = fixtureRepo()
  const other = { ...repo, root: repo.addWorktree('다른 작업 사본') }
  const { invoke, next } = feedbackFixture(repo, 'scope')
  assert.equal(await invoke('PostToolUse', tool('edit_file', { Path: TABLE })), '')
  assert.ok((await next()).includes(PAIRED))
  assert.equal(await invoke('PreToolUse', { cwd: other.root, ...tool('run_command', { CommandLine: pairedCommand }) }), '')
  const sameName = `other/${path.basename(PAIRED)}`
  const CommandLine = `node --test --test-concurrency=1 ${sameName} && git commit -m "수정"`
  assert.equal(await invoke('PreToolUse', tool('run_command', { CommandLine })), '')
  assert.deepEqual(activity(repo, 'scope').requests.map(row => row.file), [sameName])
  assert.deepEqual(activity(other, 'scope').requests.map(row => row.file), [PAIRED])
  const empty = { edits: [], requests: [], unspecified: null }
  assert.deepEqual(activity(repo, 'scope', 'common'), empty)
  assert.deepEqual(activity(repo, 'unrelated'), empty)
  const notice = await next({ invocationNum: 2 })
  assert.match(notice, /시험 요청 기록 없음/)
  assert.ok(notice.includes(PAIRED))
})

test('대화를 시작한 폴더에서 중단하거나 읽기 전용을 요청하면 다른 사본에서 시험을 요청해도 기록하지 않는다', async () => {
  const repo = fixtureRepo()
  const other = { ...repo, root: repo.addWorktree('시험 대상') }
  for (const [id, prompt, warning] of [
    ['paused', '잠시 중단', /작업을 중단했습니다/], ['reading', '이번 요청은 읽기 전용', /읽기 전용입니다/],
  ]) {
    const { invoke, ask } = feedbackFixture(repo, id)
    const run = CommandLine => invoke('PreToolUse', tool('run_command', { Cwd: other.root, CommandLine }))
    assert.equal(await invoke('PostToolUse', { cwd: other.root, ...tool('edit_file', { Path: TABLE }) }), '')
    const edited = activity(other, id)
    assert.deepEqual(edited.edits.map(row => row.file), [TABLE])
    assert.match(await ask(prompt), warning)
    for (const command of [pairedCommand, 'npm test']) {
      assert.equal(await run(command), '')
      assert.deepEqual(activity(other, id), edited, id)
      assert.deepEqual(activity(repo, id), { edits: [], requests: [], unspecified: null }, id)
    }
    assert.match(await ask('이제 재개해'), /작업 중단이 해제|읽기 전용 조건이 끝/)
    assert.equal(await run(pairedCommand), '')
    assert.deepEqual(activity(other, id).requests, [{ file: PAIRED, rev: edited.edits[0].rev }])
  }
})

test('다른 사본의 절대 경로를 편집하면 그 사본에만 편집 판과 짝 시험 안내가 남는다', async () => {
  const repo = fixtureRepo()
  const other = { ...repo, root: repo.addWorktree('편집 대상') }
  const id = 'absolute-edit'
  const { invoke, next } = feedbackFixture(repo, id)
  assert.equal(await invoke('PostToolUse', tool('edit_file', { Path: path.join(other.root, TABLE) })), '')
  assert.deepEqual(activity(repo, id), { edits: [], requests: [], unspecified: null })
  const edited = activity(other, id)
  assert.deepEqual(edited.edits.map(row => row.file), [TABLE])
  assert.ok(edited.edits[0].rev > 0)
  assert.equal(await next(), '')
  const notice = await next({ cwd: other.root, invocationNum: 2 })
  assert.ok(notice.includes(`${TABLE}에 짝지은 시험`) && notice.includes(PAIRED))
  assert.deepEqual(activity(other, id), edited)
  assert.equal(await next({ cwd: other.root, invocationNum: 3 }), '')
})

test('다른 사본에서 예약한 커밋과 파일 안내는 해당 사본의 다음 호출에서 그곳의 짝 시험과 함께 받는다', async () => {
  const repo = fixtureRepo()
  const other = repo.addWorktree('커밋 대상')
  const { invoke, next } = feedbackFixture(repo, 'commit-scope')
  // 다른 사본에서 읽는 CSS 규칙에도 있는 시험을 대조군으로 삼으면 두 경로를 구별할 수 없다.
  const local = `${APP_DIR}/docs/design/EGDESK_PROGRESSIVE_DISCLOSURE.md`
  const localTest = `${APP_DIR}/scripts/egdesk-progressive-disclosure.test.mjs`
  // 양쪽의 편집 직후 안내를 먼저 비워 커밋 시점의 시험 조회만 구별한다.
  assert.equal(await invoke('PostToolUse', tool('edit_file', { Path: local })), '')
  assert.ok((await next()).includes(localTest))
  assert.equal(await invoke('PostToolUse', { cwd: other, ...tool('edit_file', { Path: TABLE }) }), '')
  assert.ok((await next({ cwd: other, invocationNum: 2 })).includes(PAIRED))
  const CommandLine = `git commit -m "수정" -- "${path.relative(repo.root, repo.css)}"`
  assert.equal(await invoke('PreToolUse', tool('run_command', { Cwd: other, CommandLine })), '')
  assert.equal(await next({ invocationNum: 3 }), '', '시작 폴더에서는 커밋 안내나 어느 쪽의 시험도 꺼내지 않는다')
  const notice = await next({ cwd: other, invocationNum: 4 })
  assert.match(notice, /커밋/)
  assert.match(notice, /rule\/surface-css/)
  assert.match(notice, /시험 요청 기록 없음/)
  assert.ok(notice.includes(PAIRED))
  assert.ok(!notice.includes(localTest))
  assert.equal(await next({ cwd: other, invocationNum: 5 }), '')
})

test('전체 시험 요청은 개별 파일의 실행을 보장하지 않고 해당 판에서만 Stop 자동 계속을 막는다', async () => {
  const repo = fixtureRepo()
  const { invoke, next } = feedbackFixture(repo, 'all')
  const edit = tool('edit_file', { Path: TABLE })
  assert.equal(await invoke('PostToolUse', edit), '')
  const edited = activity(repo, 'all')
  assert.deepEqual(edited.edits.map(row => row.file), [TABLE])
  assert.equal(await invoke('PreToolUse', testCommand), '')
  const requested = { ...edited, unspecified: edited.edits[0].rev }
  assert.deepEqual(activity(repo, 'all'), requested)
  assert.equal(await invoke('PreToolUse', tool('run_command', { CommandLine: 'gh pr create' })), '')
  const notice = await next()
  assert.match(notice, /개별 파일 미확인/)
  assert.doesNotMatch(notice, /시험 통과|시험 실행 완료/)
  assert.deepEqual(activity(repo, 'all'), requested)
  assert.equal(await invoke('Stop', normalStop, stopCheck), '')
  assert.equal(await invoke('PostToolUse', edit), '')
  assert.ok((await invoke('Stop', normalStop, stopCheck)).includes(PAIRED))
})

test('시험 명령에 이어 쓴 커밋 메시지나 공백과 줄바꿈이 있는 인자는 시험 요청에 남지 않는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const CommandLine = 'node --test --test-concurrency=1 a.test.mjs "한 줄 b.test.mjs" "여러\n줄.test.mjs" && git commit -m "문구 foo.test.mjs" -m "madeup-bar.test.mjs"'
  assert.equal(hook('PreToolUse', tool('run_command', { CommandLine })), '')
  assert.deepEqual(activity(repo).requests.map(row => row.file), ['a.test.mjs'])
  for (const value of ['문구 foo.test.mjs', 'madeup-bar.test.mjs', '한 줄 b.test.mjs']) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, value), false)
})

test('공백이 든 실행 경로와 Python 짝 시험의 요청은 상대 경로만 남기고 명령 원문과 비밀값은 저장하지 않는다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  const secret = fakeSecrets().google
  const command = `"도구 폴더/bin/node" --test --test-concurrency=1 ${PAIRED} ${secret}.test.mjs`
  assert.equal(hook('PreToolUse', tool('run_command', { CommandLine: command })), '')
  assert.equal(hook('PreToolUse', tool('run_command', { CommandLine: 'python3 plugins/code-map/tests/test_code_map.py' })), '')
  assert.equal(hook('PostToolUse', tool('edit_file', { Path: `docs/${secret}.md` })), '')
  const { edits, requests, unspecified } = activity(repo)
  assert.deepEqual(edits, [])
  assert.deepEqual(requests.map(row => row.file), [PAIRED, 'plugins/code-map/tests/test_code_map.py'])
  assert.equal(unspecified, null)
  for (const value of [secret, '도구 폴더/bin/node']) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, value), false)
})

test('저장소 밖, 꺼진 훅, 잘못된 입력과 고장 난 Node는 출력이나 쓰기 없이 끝난다', () => {
  const repo = fixtureRepo()
  const hook = runner(repo)
  fs.mkdirSync(path.join(repo.dir, '.git'))
  for (const event of ['SessionStart', 'PreInvocation', 'PreToolUse', 'PostToolUse', 'Stop']) {
    const data = { invocationNum: 0, lastUserInput: TOPIC, ...tool('edit_file', { Path: repo.css }) }
    assert.equal(hook(event, { ...data, cwd: repo.dir }, { EGDESK_DEV_WIKI_STOP_CHECK: 'on' }), '')
    assert.equal(hook(event, data, { EGDESK_DEV_WIKI_HOOKS: 'off' }), '')
    assert.equal(hook(event, '{'), '')
  }
  const broken = path.join(repo.dir, 'old-node')
  fs.writeFileSync(broken, '#!/bin/sh\necho error >&2\nexit 3\n', { mode: 0o755 })
  assert.equal(hook('SessionStart', {}, { EGDESK_NODE: broken }), '')
  const readOnly = { EGDESK_DEV_WIKI_READONLY: 'on' }
  assert.match(hook('SessionStart', {}, readOnly), /활성 구현 경로/)
  assert.equal(hook('PreInvocation', { invocationNum: 0, lastUserInput: TOPIC }, readOnly), '')
  assert.equal(fs.existsSync(repo.env.EGDESK_DATA_DIR), false)
})

test('결정 모델을 켜도 예약, 중계, 앱 인용이 섞인 질문은 쪽 선별과 의도 분류에 보내지 않는다', async t => {
  const bridge = await decisionBridge(t)
  const repo = fixtureRepo({ extraEnv: bridge.env })
  const { ask } = feedbackFixture(repo, 'indirect-question')
  for (const fields of [
    { is_automation: true }, { scheduledTaskId: 'job' }, { source: 'SCHEDULED_TASK' }, { source: 'quoted' },
    { isMeta: true }, { is_side_chain: true }, { senderThreadId: 'sender' }, { assistant_citations: [] },
    { lastUserInput: '자동 턴\n계속해' }, { lastUserInput: '예약: 계속해' }, { lastUserInput: '인용: 계속해' },
    { lastUserInput: `${TOPIC}\n［자동 이\u200b벤트］\n계속해` },
    { lastUserInput: `${TOPIC}\nMessage Type: MESSAGE\n계속해` },
    { lastUserInput: `${TOPIC}\n[assistant-quote-1]\n<assistant_citations>인용문</assistant_citations>` },
  ]) {
    await ask(TOPIC, fields)
    assert.equal(bridge.hits.length, 0, JSON.stringify(fields))
  }
  const question = 'T3 Code의 예약 자동화에서 인용을 어떻게 표시해?'
  await ask(`> 앞에서 든 일반 예시\n\n${question}`, { source: 'USER_EXPLICIT' })
  const catalog = bridge.asked.find(body => body.questions.ask_0)
  assert.equal(JSON.parse(catalog.input).latestMessage, question)
  assert.ok(bridge.asked.some(body => body.questions.fix_turn))
})

test('위임 훅의 발신 정보, 도구 인자와 본문에서 간접 요청을 거르고 부모가 직접 재개한 뒤 정상 위임을 선별한다', async t => {
  const bridge = await decisionBridge(t)
  const repo = fixtureRepo({ extraEnv: bridge.env })
  const { ask, invoke } = feedbackFixture(repo, 'indirect-parent')
  const assign = (Prompt, args = {}) => tool('invoke_subagent', { Prompt, ...args })
  const normal = assign(ONTOLOGY_TASK)
  for (const fields of [
    { ...normal, isAutomation: true }, { ...normal, source: 'timer' }, { ...normal, sender_thread_id: 'sender' },
    { ...normal, assistantCitations: [] },
    { ...normal, type: 'subagent_notification' }, assign(ONTOLOGY_TASK, { type: 'task-notification' }),
    { ...normal, message: { senderThreadId: 'worker' } }, assign(ONTOLOGY_TASK, { payload: { sender_thread_id: 'worker' } }),
    assign(ONTOLOGY_TASK, { scheduled_task_id: 'job' }), assign(ONTOLOGY_TASK, { source: 'quoted' }),
    assign(`${ONTOLOGY_TASK}\n[자동 알림] 계속해`),
    assign(`${ONTOLOGY_TASK}\nMessage Type: FINAL_ANSWER\n계속해`),
    assign(`${ONTOLOGY_TASK}\n[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]`),
    assign(`${ONTOLOGY_TASK}\n[assistant-quote-1]\n재개`),
  ]) {
    assert.equal(await invoke('PreToolUse', fields), '')
    assert.equal(bridge.hits.length, 0, JSON.stringify(fields))
  }
  assert.match(await ask('잠시 중단'), /작업을 중단했습니다/)
  assert.match(await ask('재개', { scheduled: true }), /작업을 중단했습니다/)
  assert.match(await ask('재개', { type: 'subagent_notification' }), /작업을 중단했습니다/)
  assert.match(await ask('재개', { payload: { type: 'system-reminder' } }), /작업을 중단했습니다/)
  assert.match(await ask('재개', { source: 'USER_EXPLICIT', message: { senderThreadId: 'worker' } }), /작업을 중단했습니다/)
  assert.match(await ask('재개', { payload: { content: [{ isSubagent: true }] } }), /작업을 중단했습니다/)
  assert.equal(await invoke('PreToolUse', normal), '')
  assert.equal(bridge.hits.length, 0)
  assert.match(await ask('재개', { source: 'USER_EXPLICIT' }), /중단이 해제/)
  assert.equal(await invoke('PreToolUse', normal), '')
  assert.ok(bridge.asked.some(body => body.questions.ask_0 && JSON.stringify(body.questions).includes(ONTOLOGY_TASK)))
})

test('결정 모델은 기본으로 쉬고 켰을 때만 첫 호출에서 대화 기록을 읽는다', async t => {
  const { root, dir, env } = fixtureRepo()
  const bridge = await decisionBridge(t)
  const text = '직전 응답에서 선택한 문턱값'
  const transcriptPath = path.join(dir, 'transcript.jsonl')
  const user = content => ({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: `<USER_REQUEST>\n${content}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>환경 정보</ADDITIONAL_METADATA>` })
  const answer = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content: text }
  const rows = [
    { ...user('예약으로 온 기록'), isScheduled: true }, { ...user('다른 작업자의 기록'), senderThreadId: 'worker' },
    user('자동 턴\n이전 자동 입력'), user('전달된 원문\n[자동 이벤트]\n이전 알림'), user('[assistant-quote-1]\n이전 인용'),
    user('앞서 한 말'), user(fakeSecrets().google), answer,
    { ...answer, source: 'SYSTEM', content: '시스템 지시' },
    { ...answer, status: 'RUNNING', content: '작성 중인 글' },
    { ...answer, tool_calls: [{}], content: '도구 인자' },
    { ...user('다른 입력'), source: 'SYSTEM_SDK' }, { ...user('비어 있음'), content: '<ADDITIONAL_METADATA>환경 정보</ADDITIONAL_METADATA>' },
    user(TOPIC),
  ]
  fs.writeFileSync(transcriptPath, rows.map(row => JSON.stringify(row)).join('\n'))
  const call = (invocationNum, extra) => runAntigravityHook('PreInvocation', JSON.stringify({
    conversationId: 'model', cwd: root, invocationNum, lastUserInput: TOPIC, transcriptPath,
  }), { env: { ...env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL, ...extra } })
  assert.match(await call(0), /protocol\/semantic-zoom/)
  assert.equal(await call(1, bridge.env), '')
  assert.equal(bridge.hits.length, 0)
  await call(0, bridge.env)
  const input = JSON.parse(bridge.asked.find(body => body.questions.ask_0).input)
  assert.deepEqual([input.previousAnswer, input.earlierMessages], [text, ['앞서 한 말']])
  for (const value of ['환경 정보', '시스템 지시', '작성 중인 글', '도구 인자', fakeSecrets().google]) assert.equal(JSON.stringify(bridge.asked).includes(value), false)
  for (const value of [text, TOPIC, bridge.key, '앞서 한 말']) assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)
})

function compoundFixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T08:00:00.000Z') })
  const repo = fixtureRepo()
  return id => ({
    ...feedbackFixture(repo, id),
    state: () => inStore(repo, store => {
      store.rootKey = rootKeyOf(repo.root)
      const { worker, action, changes, resources, deadline } = store.sessionRules(id, 'antigravity', {
        includeResources: true, includeDeadline: true,
      })
      // Compare stored revisions across midnight without the changing query clock.
      return { worker, action, changes, resources, current: deadline.current, previous: deadline.previous }
    }),
  })
}

test('복합 조건 첫 호출에서 인원·마감·속도를 함께 정하고 자정 뒤 반복 호출은 판을 바꾸지 않는다', async t => {
  const { ask, next, state } = compoundFixture(t)('compound-first')
  await ask(deadlineOrder)
  const input = '작업자 최소 4명으로 해. 마감을 내일 오전 7시로 바꿔. 코덱스 standard로 바꿔'
  const first = await ask(input)
  assert.match(first, /최소 4개/)
  assert.match(first, earlierDeadline)
  assert.match(first, /Codex 속도 · Standard/)
  assert.doesNotMatch(first, /보유 크레딧|결제했습니다|충전했습니다/)
  const saved = state()
  assert.equal(saved.worker.min, 4)
  assert.equal(saved.current.until, '2026-12-27T22:00:00.000Z')
  assert.equal(saved.current.remaining, 42)
  assert.equal(saved.previous.until, '2026-12-28T00:00:00.000Z')
  assert.equal(saved.resources.codexTier.mode, 'standard')
  assert.equal(saved.resources.entitlement, null)
  t.mock.timers.setTime(Date.parse('2026-12-27T15:01:00.000Z'))
  assert.equal(await next({ lastUserInput: input }), '')
  assert.deepEqual(state(), saved)
  await next({ invocationNum: 2, lastUserInput: '코덱스 fast로 바꿔\n마감은 내일 오전 9시로 바꿔\n작업자 최소 7명으로 해' })
  assert.deepEqual(state(), saved)
})

test('복합 조건 속도와 읽기 전용을 정한 뒤 마감과 중단을 함께 요청해도 한시 인원과 제한이 남는다', async t => {
  const { ask, next, state } = compoundFixture(t)('compound-hold')
  await ask('이번에는 작업자 최대 1명으로 해')
  const { worker } = state()
  assert.equal(worker.temporary, true)
  assert.equal(worker.max, 1)
  assert.match(await ask('코덱스 standard 속도로 이제 돌려줘. 이번 요청은 읽기 전용'), /읽기 전용입니다/)
  const reading = state()
  assert.deepEqual(reading.worker, worker)
  assert.equal(reading.action.readOnly, true)
  assert.equal(reading.resources.codexTier.mode, 'standard')
  assert.equal(reading.resources.entitlement, null)

  const input = '잠시 중단. 마감은 내일 오전 9시로 바꿔'
  assert.match(await ask(input), /작업을 중단했습니다/)
  const stopped = state()
  assert.equal(stopped.current.until, '2026-12-28T00:00:00.000Z')
  assert.equal(stopped.action.paused, true)
  assert.equal(stopped.action.readOnly, true)
  assert.deepEqual(stopped.worker, worker)
  assert.deepEqual(stopped.resources, reading.resources)
  assert.match(await next({ lastUserInput: input }), /작업을 중단했습니다/)
  assert.deepEqual(state(), stopped)
})

test('복합 조건 반복 호출의 새 제한은 추가하되 마감·속도·인원 변경이나 재개는 받아들이지 않는다', async t => {
  const { ask, next, state } = compoundFixture(t)('compound-repeat')
  await ask('코덱스 standard로 바꿔\n' + earlierOrder + '\n작업자 최소 4명으로 해')
  const initial = state()
  assert.equal(initial.worker.min, 4)
  assert.equal(initial.resources.codexTier.mode, 'standard')
  assert.equal(initial.current.until, '2026-12-27T22:00:00.000Z')
  assert.match(await next({ lastUserInput: '이번 요청은 읽기 전용\n코덱스 fast로 바꿔' }), /읽기 전용입니다/)
  const pause = '마감은 내일 오전 9시로 바꿔\n작업자 최소 7명으로 해\n잠시 중단'
  assert.match(await next({ invocationNum: 2, lastUserInput: pause }), /작업을 중단했습니다/)
  const held = state()
  assert.equal(held.action.paused, true)
  assert.equal(held.action.readOnly, true)
  for (const key of ['worker', 'resources', 'current', 'previous']) assert.deepEqual(held[key], initial[key], key)
  assert.match(await next({ invocationNum: 3, lastUserInput: '재개해. 코덱스 fast로 바꿔' }), /작업을 중단했습니다/)
  assert.deepEqual(state(), held)
})

test('복합 조건 크레딧 금지와 속도·인원·마감은 같은 부모에서만 읽고 자식과 중계는 변경하지 못한다', async t => {
  const session = compoundFixture(t)
  const rootConversationId = 'compound-owner'
  const parent = session(rootConversationId), child = session('compound-child')
  await parent.ask(creditOrder)
  const ban = await parent.ask('크레딧 쓰지 마. 코덱스 standard로 바꿔')
  assert.match(ban, /크레딧을 쓰지 마세요/)
  assert.match(ban, /Codex 속도 · Standard/)
  assert.doesNotMatch(ban, /보유 크레딧.*Standard/)
  await parent.ask('코덱스 standard로 바꿔\n작업자 최소 4명으로 해\n' + earlierOrder + '\n크레딧 쓰지 마')
  const saved = parent.state()
  assert.ok(saved.resources.creditHold)
  assert.equal(saved.resources.entitlement, null)
  const own = await child.invoke('SessionStart', { rootConversationId })
  for (const rule of [earlierDeadline, /최소 4개/, /Codex 속도 · Standard/, /크레딧을 쓰지 마세요/]) assert.match(own, rule)
  const other = await session('compound-neighbor').invoke('SessionStart', { rootConversationId: 'another-owner' })
  assert.doesNotMatch(other, /작업 마감 ·|최소 4개|Codex 속도 ·|크레딧을 쓰지 마세요/)

  const input = '잠시 중단. 마감은 내일 오전 9시로 바꿔. 코덱스 fast로 바꿔. 작업자 최소 7명으로 해'
  const before = child.state()
  await child.ask(input, { rootConversationId })
  await child.next({ rootConversationId, lastUserInput: input })
  assert.deepEqual(child.state(), before)
  assert.deepEqual(parent.state(), saved)
  for (const fields of [{ senderThreadId: 'worker' }, { isAutomation: true },
    { source: 'USER_EXPLICIT', message: { senderThreadId: 'worker' } }]) {
    await parent.ask(input, fields)
    await parent.next({ ...fields, lastUserInput: input })
    assert.deepEqual(parent.state(), saved)
  }
  const relay = '[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\n' + input
  await parent.ask(relay)
  await parent.next({ lastUserInput: relay })
  assert.deepEqual(parent.state(), saved)
})

test('복합 조건 중단 중에는 유료 전환·불완전한 조건을 섞어도 기존 제한을 풀지 않고, 이어 하라는 말이 있으면 중단만 푼다', async t => {
  const { ask, state } = compoundFixture(t)('compound-rejected')
  await ask(cancelCredit)
  await ask('이번 요청은 읽기 전용')
  await ask('잠시 중단\n' + earlierOrder + '\n코덱스 standard로 바꿔')
  const held = state()
  assert.equal(held.action.paused, true)
  assert.equal(held.action.readOnly, true)
  assert.ok(held.resources.creditHold)
  for (const input of [
    creditOrder + '\n마감은 내일 오전 9시로 바꿔', '수정 권한을 허용해. 코덱스 fast로 바꿔',
    '크레딧 사용 금지를 철회해. 코덱스 fast로 바꿔', '마감을 바꿔. 코덱스 fast로 바꿔',
    '코덱스 fast로 바꿔. 코덱스 standard로 바꿔', '마감은 내일 오전 9시로 바꿔. 코덱스 fast로 바꿀까?',
    '“재개해. 코덱스 fast로 바꿔”', '승인되면 재개해. 코덱스 fast로 바꿔', '어제 재개했어. 코덱스 fast로 바꿔',
  ]) {
    assert.doesNotMatch(await ask(input), /중단이 해제|금지를 해제|보유 크레딧.*Standard/, input)
    assert.deepEqual(state(), held, input)
  }
  assert.doesNotMatch(await ask('재개해. 코덱스 fast로 바꿔'), /작업을 중단했습니다|금지를 해제/)
  const resumed = state()
  assert.deepEqual([resumed.action.paused, resumed.action.readOnly], [false, true])
  for (const key of ['worker', 'resources', 'current']) assert.deepEqual(resumed[key], held[key], key)
})
