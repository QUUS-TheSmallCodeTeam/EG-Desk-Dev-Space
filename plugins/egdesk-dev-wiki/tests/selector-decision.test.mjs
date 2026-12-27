// 결정 모델로 한 번 더 고르기 시험. 요청은 본체의 실제 중계 처리기와 클라이언트를 지나고, 바깥으로 나가는 마지막 한 걸음만 가짜다. 실제 API는 부르지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readConversation } from '../src/conversation.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { loadCatalog, rootKeyOf } from '../src/indexer.mjs'
import { promptDigest } from '../src/prompt-trace.mjs'
import { capabilityDeliveryScope } from '../src/readers.mjs'
import { openIndexDatabase, storagePaths } from '../src/schema.mjs'
import { createDecisionLedger, MONTHLY_USD_CAP, RESERVE_TOKENS } from '../src/decision-ledger.mjs'
import { decisionSummary, rankPicks } from '../src/selector-decision.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { bytesContain, decisionAnswers, decisionBridge, fakeSecrets, fixtureRepo, hookRunner, isolatedEnv, mcpClient, optionFor, tempDir, transcript, WRAPPER } from './helpers.mjs'

const idsIn = text => [...text.matchAll(/^## .*\[([^\],]+), \d+판\]$/gm)].map(match => match[1])
const ledgerRows = env => {
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  try { return db.prepare('SELECT * FROM decision_ledger ORDER BY rowid').all().map(row => ({ ...row })) } finally { db.close() }
}
/** 훅 하나를 이 프로세스에서 돌린다. */
const hookIn = (env, root) => async (event, input, extra = {}) => {
  const out = await runHook(event, JSON.stringify({ session_id: 's1', cwd: root, hook_event_name: event, ...input }), { env: { ...env, ...extra } })
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
}
const QUERY = 'semantic zoom 문턱값과 미니맵'
const [ONTOLOGY, ZOOM, DECISION] = ['concept/ontology', 'protocol/semantic-zoom', 'protocol/decision-model'].map(id => loadCatalog().pages.find(page => page.id === id).title)
/** 1차에서는 이름으로, 2차에서는 확률로 고르는 답. */
const choosing = (wanted, second) => body => {
  if (body.questions.ask_0) return decisionAnswers(body, { weights: { ask_0: Object.fromEntries(wanted.map(text => [optionFor(body, text), 0.9 / wanted.length])) } })
  if (body.questions.pick_0) return decisionAnswers(body, { weights: { pick_0: Object.fromEntries(Object.entries(second).map(([text, p]) => [optionFor(body, text), p])) } })
  return decisionAnswers(body)
}

// 훅이 닫힌 뒤 별도 연결로 같은 개발 폴더와 시험 프로필에 저장된 건수만 확인한다.
function routeFixture() {
  const { dir, env, root } = fixtureRepo()
  env.EGDESK_DEV_WIKI_ONTOLOGY_DIR = path.join(dir, 'world')
  env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE = 'c'.repeat(64)
  fs.mkdirSync(path.join(env.EGDESK_DEV_WIKI_ONTOLOGY_DIR, env.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE), { recursive: true, mode: 0o700 })
  const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
  assert.match(scope, /^[a-f0-9]{64}$/)
  const routes = () => {
    const wiki = openDevWikiStore({ env })
    try { return wiki.decisionRouteSummary(scope).channels } finally { wiki.close() }
  }
  return { env, root, routes }
}

test('Codex 대화별 결정은 승인한 작업 폴더와 주 대화의 직접 질문에만 적용된다', async t => {
  const { env, root, routes } = routeFixture()
  const other = fixtureRepo().root
  const bridge = await decisionBridge(t)
  const id = '019abcdef-standalone-session'
  const shell = { ...env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  const cli = (action, extra = {}, cwd = root) => spawnSync(WRAPPER, ['decision-session', action],
    { env: { ...shell, CODEX_THREAD_ID: id, ...extra }, cwd, encoding: 'utf8' })
  const check = (action, extra, cwd) => {
    const result = cli(action, extra, cwd)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(!result.stdout.includes(id))
    return JSON.parse(result.stdout)
  }
  const hook = hookRunner(shell, root).async
  const request = { session_id: id, prompt: QUERY }
  assert.equal(check('status').enabled, false)
  for (const invalid of [{ CODEX_THREAD_ID: '' }, { CODEX_SESSION_ID: 'unrelated' }, { EGDESK_DEV_WIKI_READONLY: 'on' }])
    assert.notEqual(cli('on', invalid).status, 0)
  const current = { optedIn: true, enabled: true, source: 'session' }
  assert.deepEqual(check('on'), current)
  assert.deepEqual(check('status'), current)
  const doctor = spawnSync(WRAPPER, ['doctor', '--json'], { env: { ...shell, CODEX_SESSION_ID: id }, cwd: root, encoding: 'utf8' })
  assert.equal(doctor.status, 0, doctor.stderr)
  const report = JSON.parse(doctor.stdout)
  assert.equal(report.decision.enabled, false)
  assert.deepEqual(report.decisionSession, current)
  assert.ok(!doctor.stdout.includes(id))
  assert.equal(check('status', {}, other).enabled, false)
  assert.equal(check('status', { CODEX_THREAD_ID: 'different' }).enabled, false)
  assert.equal(check('status', { EGDESK_DEV_WIKI_DECISION: 'off' }).enabled, false)
  for (const extra of [{ session_id: 'another' }, { agent_id: 'worker' }, { senderThreadId: 'agent' },
    { isAutomated: true }, { prompt: '> ' + QUERY }, { source: 'scheduled' }, { cwd: other }]) {
    await hook('UserPromptSubmit', { ...request, ...extra })
  }
  for (const extra of [{ EGDESK_DEV_WIKI_DECISION: 'off' }, { EGDESK_DEV_WIKI_READONLY: 'on' },
    { CODEX_THREAD_ID: 'different' }, { CLAUDE_PROJECT_DIR: root }])
    await hookRunner({ ...shell, ...extra }, root).async('UserPromptSubmit', request)
  await hook('PreToolUse', { session_id: id, tool_name: 'Agent', tool_input: { prompt: QUERY } })
  assert.equal(bridge.hits.length, 0)
  const elsewhere = transcript(tempDir(), [['user', '외부 사용자 자료'], ['assistant', '다른 대화의 답변']], { engine: 'codex' })
  await hook('UserPromptSubmit', { ...request, transcript_path: elsewhere })
  assert.equal(bridge.asked.length, 3)
  assert.doesNotMatch(JSON.stringify(bridge.asked), /외부 사용자 자료|다른 대화의 답변/)
  assert.equal(routes().common.prompt.model, 1)
  const sessions = path.join(shell.HOME, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const local = path.join(sessions, 'rollout-example-' + id + '.jsonl')
  fs.renameSync(transcript(sessions, [['user', '미니맵을 봐 줘'], ['assistant', '현재 대화에서 검토한 위키 항목']], { engine: 'codex' }), local)
  await hook('UserPromptSubmit', { ...request, transcript_path: local })
  assert.equal(bridge.asked.length, 6)
  assert.match(JSON.stringify(bridge.asked.slice(3)), /현재 대화에서 검토한 위키 항목/)
  assert.equal(check('off').enabled, false)
  await hook('UserPromptSubmit', request)
  assert.equal(bridge.asked.length, 6)
  assert.equal(check('on').enabled, true)
  await hook('SessionStart', { session_id: id, source: 'compact' })
  assert.equal(check('status').enabled, true)
  await hook('SessionStart', { session_id: id, source: 'clear' })
  assert.equal(check('status').enabled, false)
})

function personalTraceFixture() {
  const { env, root } = routeFixture()
  const id = 'direct-trace-session'
  const scope = capabilityDeliveryScope(env, root, { pinnedOnly: true })
  const access = fn => {
    const db = openDevWikiStore({ env })
    try {
      db.rootKey = rootKeyOf(fs.realpathSync(root))
      return fn(db)
    } finally { db.close() }
  }
  const opt = enabled => access(db => db.setCodexPromptOptIn(id, enabled))
  const traces = () => access(db => db.promptTraces(id, scope))
  const submit = (input = {}, extra = {}) => hookIn(env, root)('UserPromptSubmit',
    { session_id: id, prompt: QUERY, turn_id: 'one', ...input }, extra)
  return { env, root, id, scope, opt, traces, submit }
}

function traceRollout(env, id) {
  env.CODEX_HOME = path.join(env.HOME, 'trace-home')
  const dir = path.join(env.CODEX_HOME, 'sessions', '2026', '12', '01')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'rollout-2026-12-01T10-20-30-' + id + '.jsonl')
  // 화면 대화에 들어가지 않는 다중 바이트 표본으로 글자 수와 파일 크기를 구분한다.
  const marker = '준비위치표본'
  const line = JSON.stringify({ type: 'session_meta', payload: { id, note: marker.repeat(7000) } }) + '\n'
  fs.writeFileSync(file, line)
  return { file, marker, size: Buffer.byteLength(line) }
}

test('동의한 대화의 준비 위치만 파일 바이트 수로 남기고 모델 요청과 훅 응답에는 넣지 않는다', async t => {
  const { env, root, id, scope, opt, traces, submit } = personalTraceFixture()
  const { file, marker, size } = traceRollout(env, id)
  const bridge = await decisionBridge(t, { answer: choosing([ONTOLOGY], { [ONTOLOGY]: 0.8 }) })
  env.EGDESK_BRIDGE_URL = bridge.env.EGDESK_BRIDGE_URL
  opt(true)
  const event = 'UserPromptSubmit'
  const raw = await runHook(event, JSON.stringify({ hook_event_name: event, cwd: root, session_id: id,
    turn_id: 'picked', prompt: QUERY, transcript_path: file, cursor: 987654321 }), { env })
  const text = JSON.parse(raw).hookSpecificOutput.additionalContext
  assert.deepEqual(idsIn(text), ['concept/ontology'])
  assert.equal(bridge.asked.length, 3)
  const [row] = traces()
  assert.equal(row.route, 'model')
  assert.equal(row.turnHash, promptDigest(scope, id, 'turn', 'picked'))
  assert.equal(row.textHash, promptDigest(scope, id, 'context', text))
  assert.ok(Number.isSafeInteger(row.cursor) && row.cursor > 0)
  assert.equal(row.cursor, size)
  for (const output of [raw, JSON.stringify(bridge.asked)]) {
    for (const value of [path.basename(file), marker, String(size), '987654321']) assert.equal(output.includes(value), false)
  }
  for (const value of [path.basename(file), marker]) assert.equal(bytesContain(env.EGDESK_DATA_DIR, value), false)

  fs.appendFileSync(file, '{}\n')
  const local = await submit({ turn_id: 0, prompt: '작업을 잠시 중단해', transcript_path: file })
  const [last, original] = traces()
  assert.deepEqual(original, row)
  assert.equal(last.route, 'local')
  assert.equal(last.turnHash, promptDigest(scope, id, 'turn', 0))
  assert.equal(last.cursor, fs.statSync(file).size)
  assert.ok(local && !local.includes(String(last.cursor)) && !local.includes(path.basename(file)))
  assert.equal(bridge.asked.length, 3)
})

test('대화 동의와 턴이 불명확하거나 해당 대화의 기록 파일을 확인할 수 없으면 위치를 남기지 않는다', async t => {
  const { env, id, scope, opt, traces, submit } = personalTraceFixture()
  const { file } = traceRollout(env, id)
  const bridge = await decisionBridge(t)
  env.EGDESK_BRIDGE_URL = bridge.env.EGDESK_BRIDGE_URL
  const ask = (input, extra) => submit({ prompt: '고마워.', transcript_path: file, cursor: 987654321, ...input }, extra)
  await ask({ turn_id: 'before' })
  opt(true)
  await ask({ turn_id: 'global' }, { EGDESK_DEV_WIKI_DECISION: 'on' })
  await ask({ turn_id: 'unpinned' }, { EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' })
  await ask({ turn_id: 'one', turnId: 'two' })
  assert.deepEqual(traces(), [])

  const dir = path.dirname(file)
  const other = path.join(dir, 'rollout-example-other-session.jsonl')
  const outside = path.join(env.CODEX_HOME, path.basename(file))
  const empty = path.join(dir, 'rollout-empty-' + id + '.jsonl')
  fs.copyFileSync(file, other)
  fs.copyFileSync(file, outside)
  fs.writeFileSync(empty, '')
  const cases = [
    { turn_id: undefined }, { turn_id: 'omitted', transcript_path: undefined },
    { turn_id: 'other', transcript_path: other }, { turn_id: 'outside', transcript_path: outside },
    { turn_id: 'empty', transcript_path: empty },
    { turn_id: 'missing', transcript_path: path.join(dir, 'rollout-missing-' + id + '.jsonl') },
  ]
  for (const input of cases) await ask(input)
  const rows = traces()
  assert.deepEqual(rows.map(row => row.turnHash), cases.map(({ turn_id }) =>
    turn_id === undefined ? null : promptDigest(scope, id, 'turn', turn_id)).reverse())
  assert.ok(rows.every(row => row.route === 'local' && !Object.hasOwn(row, 'cursor')))
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  t.after(() => db.close())
  assert.equal(db.prepare('SELECT count(*) AS n FROM session_prompt_cursors').get().n, 0)
  assert.equal(bridge.hits.length, 0)
})

test('대화별 선별과 이번 출력의 첨부를 분리하고 최종 문맥 전체만 대조한다', async t => {
  const { env, id, scope, opt, traces, submit } = personalTraceFixture()
  const bridge = await decisionBridge(t, { answer: choosing([ONTOLOGY], { [ONTOLOGY]: 0.8 }) })
  env.EGDESK_BRIDGE_URL = bridge.env.EGDESK_BRIDGE_URL
  opt(true)
  const first = await submit()
  assert.deepEqual(idsIn(first), ['concept/ontology'])
  const [row] = traces()
  assert.equal(row.route, 'model')
  assert.deepEqual([row.classify_turn, row.pick_s1, row.pick_s2], ['answered', 'answered', 'answered'])
  assert.deepEqual([row.selected, row.included], [1, 1])
  assert.equal(row.turnHash, promptDigest(scope, id, 'turn', 'one'))
  assert.equal(row.promptHash, promptDigest(scope, id, 'prompt', QUERY))
  assert.equal(row.textHash, promptDigest(scope, id, 'context', first))
  const next = await submit({ turn_id: 'two' })
  assert.deepEqual(idsIn(next), [])
  const [second, original] = traces()
  assert.deepEqual(original, row)
  assert.deepEqual([second.selected, second.included], [1, 0])
  assert.equal(second.textHash, next ? promptDigest(scope, id, 'context', next) : null)
  assert.notEqual(second.turnHash, row.turnHash)
  assert.ok(second.serial > row.serial)
  const local = await submit({ turn_id: 'three', prompt: '작업을 잠시 중단해' })
  const [priority] = traces()
  assert.ok(local)
  assert.equal(bridge.asked.length, 6)
  assert.deepEqual([priority.route, priority.pick_s1, priority.pick_s2, priority.classify_turn],
    ['local', 'none', 'none', 'none'])
  assert.equal(priority.textHash, promptDigest(scope, id, 'context', local))
  for (const secret of [id, first, QUERY, ONTOLOGY, scope]) assert.ok(!JSON.stringify(traces()).includes(secret))
  opt(false)
  opt(true)
  assert.deepEqual(traces(), [])
})

test('고정 프로필의 직접 질문만 기록하고 대화 이외의 동의와 실패도 구분한다', async t => {
  const { env, opt, traces, submit } = personalTraceFixture()
  const bridge = await decisionBridge(t, { mode: 'off' })
  env.EGDESK_BRIDGE_URL = bridge.env.EGDESK_BRIDGE_URL
  await submit({}, { EGDESK_DEV_WIKI_DECISION: 'on' })
  opt(true)
  for (const item of [{ agent_id: 'worker' }, { sender_thread_id: 'delegate' }, { is_automated: true },
    { prompt: '> ' + QUERY }, { source: 'scheduled' }, { turnId: 'conflict' }]) await submit(item)
  for (const extra of [{ EGDESK_DEV_WIKI_ONTOLOGY_PROFILE: '' }, { EGDESK_DEV_WIKI_DECISION: 'on' },
    { EGDESK_DEV_WIKI_DECISION: 'off' }, { CODEX_THREAD_ID: 'different' }]) await submit({}, extra)
  assert.deepEqual(traces(), [])
  await submit()
  const [row] = traces()
  assert.equal(row.route, 'fallback')
  assert.deepEqual([row.pick_s1, row.pick_s2, row.classify_turn], ['blocked', 'none', 'blocked'])
  assert.ok(row.selected >= row.included)
})

test('질문과 위임에서 스위치 꺼짐과 직접 지시 우선을 구별하고 같은 요청도 훅마다 한 번 센다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const off = { EGDESK_DEV_WIKI_DECISION: 'off' }
  const work = { tool_name: 'Agent', tool_input: { subagent_type: 'coder', prompt: QUERY } }
  assert.ok(idsIn(await hook('UserPromptSubmit', { prompt: QUERY }, off)).includes('protocol/semantic-zoom'))
  await hook('PreToolUse', work, off)
  assert.ok(idsIn(await hook('SubagentStart', { agent_id: 'child', agent_type: 'coder' })).includes('protocol/semantic-zoom'))
  const local = { switchOff: 1, local: 1 }
  assert.deepEqual(routes(), { common: { prompt: local, delegation: local } })
  for (const n of [1, 2]) {
    assert.match(await hook('UserPromptSubmit', { prompt: '작업자 최소 4명으로 해' }), /최소 4개/)
    assert.match(await hook('PreToolUse', work), /최소 4개/)
    const counts = { switchOff: 1, switchOn: n, priority: n, local: n + 1 }
    assert.deepEqual(routes(), { common: { prompt: counts, delegation: counts } })
  }
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
})

test('독립 T3 배정은 두 설정 모두 공개 자료만 고르고 알림, 인용, 예약은 경로에 넣지 않는다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const off = { EGDESK_DEV_WIKI_DECISION: 'off' }
  const header = '[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\n'
  const task = header + 'Act as the test sub-agent for this task.\n\n'
  const scheduled = '[T3 Code: scheduled task "check" sent this prompt, not the user typing in this chat.]\n' + QUERY
  for (const prompt of ['', '<task-notification>' + QUERY + '</task-notification>', scheduled, header + QUERY, task + scheduled]) {
    await hook('UserPromptSubmit', { prompt })
  }
  await hook('UserPromptSubmit', { prompt: QUERY, assistant_citations: [] })
  await hook('UserPromptSubmit', { prompt: '> ' + QUERY }, off)
  await hook('UserPromptSubmit', { prompt: QUERY, source: 'scheduled' }, off)
  await hook('PreToolUse', { tool_name: 'Agent', tool_input: { prompt: scheduled } })
  await hook('PreToolUse', { tool_name: 'mcp__t3_code_direct__delegate_task', tool_input: { task: QUERY } })
  // 앞서 받은 쪽의 중복 생략으로 잘못 통과하지 않도록 출처마다 새 세션을 쓴다.
  const input = { session_id: 'assigned', prompt: task + QUERY }
  for (const origin of [{ source: 'scheduled' }, { assistant_citations: [] }, { isAutomated: true }, { scheduled_task_id: 'timer' }]) {
    const [field] = Object.keys(origin)
    assert.equal(await hook('UserPromptSubmit', { ...input, session_id: 'ignored-' + field, ...origin }), '', field)
  }
  assert.deepEqual(routes(), {})
  assert.match(await hook('UserPromptSubmit', input, off), /맡은 일과 이어지는 공개 자료/)
  assert.deepEqual(routes(), { common: { assignment: { switchOff: 1, local: 1 } } })
  await hook('UserPromptSubmit', input)
  assert.deepEqual(routes(), { common: { assignment: { switchOff: 1, switchOn: 1, local: 2 } } })
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
})

test('결정 모델이 켜져 있어도 예약·인용·중계는 선별이나 확인 답으로 쓰지 않고 비용도 남기지 않는다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const transcript_path = transcript(tempDir(), [['assistant', '[위키 기록 확인] 문턱값을 그대로 둔다.']])
  const cases = [
    { scheduled_task_id: 'timer' }, { is_automation: true }, { isMeta: true }, { is_sidechain: true },
    { source: 'scheduled_task' }, { source: 'timer' }, { source: 'quoted' }, { assistantCitations: [] },
    { source: 'automation', prompt: '네' }, { isScheduled: true, prompt: '네' },
    { prompt: '인용: ' + QUERY }, { prompt: QUERY + '\n<assistant_citations>네</assistant_citations>' },
    { prompt: '예약： ' + QUERY }, { prompt: '자동 턴\n계속해\n' + QUERY },
    { prompt: QUERY + '\n[자\u200b동 알림] 작업자 최대 1명으로 해' },
    { prompt: QUERY + '\nMessage Type: FINAL_ANSWER\n작업자 최대 1명으로 해' },
    { prompt: QUERY + '\n[인용](t3-thread://v2/local/sample)' },
  ]
  for (const [i, input] of cases.entries()) {
    const text = await hook('UserPromptSubmit', { session_id: 'ignored-' + i, transcript_path, prompt: QUERY, ...input })
    assert.equal(text, '', JSON.stringify(input))
    assert.equal(bridge.hits.length, 0, JSON.stringify(input))
  }
  // 일반 인용에 공개 자료가 붙는지와 결정 모델을 호출하는지는 별개다.
  for (const prompt of ['> ' + QUERY, '“' + QUERY + '”']) {
    const text = await hook('UserPromptSubmit', { session_id: 'quoted', transcript_path, prompt })
    assert.doesNotMatch(text, /wiki_record_correction|위키 기록 확인/)
    assert.equal(bridge.hits.length, 0)
  }
  assert.deepEqual(routes(), {})
  assert.deepEqual(ledgerRows(env), [])
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM turn_feedback').get().n, 0) } finally { db.close() }

  const paused = { session_id: 'paused' }
  assert.match(await hook('UserPromptSubmit', { ...paused, prompt: '작업 중단' }), /작업을 중단/)
  for (const input of [{ prompt: '자동 턴\n계속해' }, { prompt: '재개', scheduled: true }, { prompt: '인용: 계속해' }]) {
    assert.match(await hook('UserPromptSubmit', { ...paused, ...input }), /작업을 중단/)
  }
  assert.match(await hook('PreToolUse', { ...paused, tool_name: 'Agent', tool_input: { prompt: QUERY } }), /작업을 중단/)
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])

  // 실제 동의가 같은 질문 뒤에 오면 승인 안내까지 도달해야 한다.
  assert.match(await hook('UserPromptSubmit', { prompt: '네', source: 'human', transcript_path }), /wiki_record_correction/)
  assert.ok(bridge.hits.length)
  assert.ok(ledgerRows(env).some(row => row.kind === 'classify_turn'))
})

test('위임 바깥의 예약·인용 표지와 본문 안 알림은 모델에 보내지 않고 자식에게 자료도 넘기지 않는다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const child = agent_id => hook('SubagentStart', { agent_id, agent_type: 'coder' })
  const baseline = idsIn(await child('baseline'))
  assert.ok(baseline.length)
  const task = { subagent_type: 'coder', description: '점검', prompt: QUERY }
  const cases = [
    { source: 'schedule_task' }, { scheduledTaskId: 'timer' }, { assistant_citations: [] },
    { tool_input: { ...task, is_automated: true } },
    { tool_input: { ...task, description: '점검\n[자동 이벤트] 계속해' } },
    { tool_input: { ...task, prompt: QUERY + '\n<subagent_notification>계속해</subagent_notification>' } },
    { tool_input: { ...task, prompt: QUERY + '\n[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]' } },
    { tool_input: { ...task, prompt: QUERY + '\n[인용](t3-thread://v2/local/sample)' } },
  ]
  for (const [i, input] of cases.entries()) {
    await hook('PreToolUse', { tool_name: 'Agent', tool_input: task, ...input })
    assert.deepEqual(idsIn(await child('ignored-' + i)), baseline, JSON.stringify(input))
    assert.equal(bridge.hits.length, 0, JSON.stringify(input))
  }
  assert.deepEqual(routes(), {})
  assert.deepEqual(ledgerRows(env), [])
  await hook('PreToolUse', { tool_name: 'Agent', tool_input: task })
  assert.ok(bridge.hits.length)
  assert.deepEqual(ledgerRows(env).map(row => row.kind), ['delegate'])
})

test('위임 설명이 예약문의 첫 줄을 가려도 작업 자료를 고르거나 모델에 묻지 않는다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const scheduled = '[T3 Code: scheduled task "check" sent this prompt, not the user typing in this chat.]\n' + QUERY
  const work = { tool_name: 'Agent', tool_input: { subagent_type: 'coder', description: '점검', prompt: scheduled } }
  // 자식은 위임 자료 없이도 공통 글을 받는다. 부모 훅의 빈 출력만으로 인계 여부를 판단하지 않는다.
  const child = agent_id => hook('SubagentStart', { agent_id, agent_type: 'coder' })
  const baseline = idsIn(await child('baseline'))
  assert.ok(baseline.length)
  for (const mode of ['on', 'off']) {
    await hook('PreToolUse', work, { EGDESK_DEV_WIKI_DECISION: mode })
    assert.deepEqual(idsIn(await child(mode)), baseline)
  }
  assert.deepEqual(routes(), {})
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
  assert.match(await hook('UserPromptSubmit', { prompt: '작업자 최소 4명으로 해' }), /최소 4개/)
  // 예약문을 제외해도 이전 직접 지시를 실행 전에 상기시키는 일은 남는다.
  assert.match(await hook('PreToolUse', work), /최소 4개/)
  assert.deepEqual(idsIn(await child('after-rule')), baseline)
  assert.deepEqual(routes(), { common: { prompt: { switchOn: 1, priority: 1, local: 1 } } })
  assert.match(await hook('PreToolUse', { ...work, tool_input: { ...work.tool_input, prompt: QUERY } }), /최소 4개/)
  assert.ok(idsIn(await child('direct')).includes('protocol/semantic-zoom'))
  const local = { switchOn: 1, priority: 1, local: 1 }
  assert.deepEqual(routes(), { common: { prompt: local, delegation: local } })
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
})

test('Antigravity는 첫 질문과 실제 위임마다 경로를 기록하고 같은 턴의 후속 호출은 제외한다', async t => {
  const { env, root, routes } = routeFixture()
  const bridge = await decisionBridge(t)
  const run = (event, fields) => runAntigravityHook(event, JSON.stringify({ cwd: root, conversationId: 'agy', ...fields }),
    { env: { ...env, ...bridge.env } })
  const input = { lastUserInput: '작업자 최소 4명으로 해' }
  assert.match(await run('PreInvocation', { ...input, invocationNum: 0 }), /최소 4개/)
  for (const n of [1, 2]) {
    await run('PreToolUse', { toolCall: { name: 'invoke_subagent', args: { Prompt: QUERY } } })
    await run('PreInvocation', { ...input, invocationNum: n })
    assert.deepEqual(routes(), { antigravity: {
      prompt: { switchOn: 1, local: 1, priority: 1 }, delegation: { switchOn: n, local: n, priority: n },
    } })
  }
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
})

test('켜지 않으면 브리지를 부르지 않고 1단계 결과가 글자까지 같다', async t => {
  const bridge = await decisionBridge(t)
  const { env, root } = fixtureRepo()
  const plain = await hookIn(env, root)('UserPromptSubmit', { prompt: QUERY })
  assert.ok(plain.length > 100)
  for (const value of [undefined, 'off', '1', 'true']) {
    const other = fixtureRepo()
    assert.equal(await hookIn({ ...other.env, ...bridge.env, EGDESK_DEV_WIKI_DECISION: value }, other.root)('UserPromptSubmit', { prompt: QUERY }), plain, String(value))
  }
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
})

test('켜면 목차 전체에서 16쪽을 추리고, 본문 앞 500자를 읽혀 5% 이상만 붙인다', async t => {
  const bridge = await decisionBridge(t, { answer: choosing([ONTOLOGY, ZOOM, DECISION], { [ONTOLOGY]: 0.6, [ZOOM]: 0.05, [DECISION]: 0.049 }) })
  const { env, root, routes } = routeFixture()
  const text = await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt: QUERY })
  const [first, second] = [bridge.asked.find(body => body.questions.ask_0), bridge.asked.find(body => body.questions.pick_0)]
  const lines = Object.values(JSON.parse(first.input).pages)
  assert.equal(lines.length, loadCatalog().pages.filter(page => !page.pinned).length, '늘 붙는 쪽을 뺀 목차 전부')
  assert.ok(lines.every(line => / - /.test(line)))
  assert.equal(lines.some(line => line.includes('활성 구현 경로')), false)
  const criteria = Object.entries(second.questions.pick_0.criteria).filter(([name]) => name !== 'none')
  assert.equal(criteria.length, 16)
  assert.ok(criteria.every(([, line]) => line.includes('\n') && line.length <= 1000))
  const ids = idsIn(text)
  assert.ok(ids.includes('concept/ontology'), ids.join())
  assert.equal(ids.includes('protocol/decision-model'), false, '4.9%는 붙지 않는다')
  assert.equal(ids.length, 2)
  const rows = ledgerRows(env)
  assert.deepEqual(rows.map(row => [row.kind, row.status, row.input_tokens, row.error_code]).sort(), [['classify_turn', 'settled', 1000, null], ['pick_s1', 'settled', 1000, null], ['pick_s2', 'settled', 1000, null]])
  assert.ok(rows.every(row => row.cost_usd === 0.0001 && row.model === 'gemini-decision-2' && row.settled_at))
  // 목차, 본문, 반응 세 건을 정산해도 한 질문에서 관측한 각 단계는 한 번이다.
  assert.deepEqual(routes(), { common: { prompt: { switchOn: 1, attempted: 1, answered: 1, model: 1 } } })
  assert.deepEqual(ledgerRows(env), rows)
  // 같은 말에 같은 목차: 앞부분이 글자까지 같아야 공급자의 캐시를 쓴다
  await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt: '온톨로지 경계 알려줘' })
  const again = bridge.asked.filter(body => body.questions.ask_0)[1]
  assert.equal(JSON.stringify(JSON.parse(again.input).pages), JSON.stringify(JSON.parse(first.input).pages))
  const counted = routes()
  assert.deepEqual(counted, { common: { prompt: { switchOn: 2, attempted: 2, answered: 2, model: 2 } } })
  assert.equal(ledgerRows(env).length, 6)
  // 같은 질문의 프로필 고정만 풀면 비용 정산과 선별은 같고 이 범위의 건수는 늘지 않는다.
  const unpinned = { ...env, ...bridge.env }
  delete unpinned.EGDESK_DEV_WIKI_ONTOLOGY_PROFILE
  delete unpinned.EGDESK_DEV_WIKI_ONTOLOGY_DIR
  const reply = await hookIn(unpinned, root)('UserPromptSubmit', { session_id: 'unpinned', prompt: QUERY })
  assert.deepEqual(idsIn(reply), ids)
  assert.deepEqual(routes(), counted)
  const charges = items => items.map(row => [row.kind, row.status, row.input_tokens, row.cost_usd, row.error_code]).sort()
  assert.deepEqual(charges(ledgerRows(env).slice(6)), charges(rows))
})

test('로컬에서 하나도 맞지 않는 말도 모델이 고르면 붙고, 모델이 아무것도 고르지 않으면 붙이지 않는다', async t => {
  const bridge = await decisionBridge(t, { answer: choosing([ONTOLOGY], { [ONTOLOGY]: 0.7 }) })
  const { env, root, routes } = routeFixture()
  const prompt = '낱말들의 뜻을 한데 모아 둔 곳의 울타리가 궁금하네'
  assert.equal(await hookIn(env, root)('UserPromptSubmit', { prompt }), '')
  assert.deepEqual(routes(), { common: { prompt: { switchOff: 1, local: 1 } } })
  assert.deepEqual(idsIn(await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt })), ['concept/ontology'])
  const none = await decisionBridge(t)
  const other = routeFixture()
  assert.equal(await hookIn({ ...other.env, ...none.env }, other.root)('UserPromptSubmit', { prompt: QUERY }), '')
  assert.deepEqual(other.routes(), { common: { prompt: { switchOn: 1, attempted: 1, answered: 1, model: 1 } } })
})

test('바로잡음으로 보이는 말(60% 이상)에는 남길 수 있다는 한 줄을 붙인다. 쪽 고르기가 막혀도 붙는다', async t => {
  for (const [fix, shown] of [[0.6, true], [0.59, false]]) {
    const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { fix_turn: { yes: fix } } }) })
    const { env, root } = fixtureRepo()
    const text = await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt: '아니, 그건 그렇게 하는 게 아니야' })
    assert.equal(text.includes('wiki_record_correction'), shown, String(fix))
  }
})

test('묶음이 여럿이면 none에 견준 비율로 합치고, 같은 점수면 목차에서 앞선 쪽이 먼저다', () => {
  const pages = ['a', 'b', 'c', 'd'].map(id => ({ id }))
  const ranked = rankPicks([{ none: 0.1, pages: { a: 0.9, b: 0 } }, { none: 0.9, pages: { c: 0, d: 0.1 } }], pages)
  assert.deepEqual(ranked.map(item => item.page.id), ['a', 'd', 'b', 'c'])
  assert.ok(Math.abs(ranked[0].score - 9 / (1 + 9 + 0.1 / 0.9)) < 1e-8)
  const one = rankPicks([{ none: 0.2, pages: { a: 0.3, b: 0.5, c: 0, d: 0 } }], pages)
  assert.ok(Math.abs(one[0].score - 0.5) < 1e-8, '묶음이 하나면 점수가 곧 확률이다')
  assert.ok(rankPicks([{ none: 0, pages: { a: 1, b: 0, c: 0, d: 0 } }], pages)[0].score > 0.999)
})

test('한 말에 답장이 여럿이면 답장마다 묻고, 하나에서라도 5%를 넘으면 붙인다', async t => {
  const bridge = await decisionBridge(t, { answer: body => (body.questions.pick_1
    ? decisionAnswers(body, { weights: { pick_1: { [optionFor(body, ONTOLOGY)]: 0.06 } } })
    : body.questions.ask_0 ? decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ONTOLOGY)]: 0.4 } } }) : decisionAnswers(body)) })
  const { env, root } = fixtureRepo()
  const text = await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt: '> 문턱을 0.5로 할까요?\n그대로 둬요\n\n> 온톨로지에 적을까요?\n경계 절에 적어요' })
  assert.deepEqual(idsIn(text), ['concept/ontology'])
  const second = bridge.asked.find(body => body.questions.pick_0)
  assert.deepEqual(Object.keys(second.questions), ['pick_0', 'pick_1'])
  assert.ok(second.questions.pick_1.instructions.endsWith('Reply: 경계 절에 적어요\nIt replies to: 온톨로지에 적을까요?'))
})

test('앞선 말과 직전 답을 함께 보내되, 비밀이 든 줄은 빼고 홈 경로는 가린다. 두 엔진의 기록을 모두 읽는다', async t => {
  const dir = tempDir()
  const secret = fakeSecrets().openai
  const home = ['', 'Users', 'someone', 'work'].join('/')
  const rows = [['user', '첫 말'], ['assistant', '첫 답'], ['user', `열쇠 ${secret}`], ['assistant', `${home}/a.mjs를 고쳤어요. 문턱은 0.5예요`]]
  for (const engine of ['claude', 'codex']) {
    const bridge = await decisionBridge(t)
    const { env, root } = fixtureRepo()
    await hookIn({ ...env, ...bridge.env }, root)('UserPromptSubmit', { prompt: QUERY, transcript_path: transcript(dir, rows, { engine }) })
    const input = JSON.parse(bridge.asked.find(body => body.questions.ask_0).input)
    assert.deepEqual([input.earlierMessages, input.previousAnswer, input.latestMessage], [['첫 말'], '~/work/a.mjs를 고쳤어요. 문턱은 0.5예요', QUERY], engine)
    assert.equal(JSON.stringify(bridge.asked).includes(secret) || JSON.stringify(bridge.asked).includes('속말'), false)
    assert.equal(bytesContain(env.EGDESK_DATA_DIR, '첫 답') || bytesContain(env.EGDESK_DATA_DIR, QUERY), false, '말은 저장하지 않는다')
  }
  // 직전 답에 비밀이 있으면 그 답만 비운다
  const quiet = readConversation({ prompt: '좋아', transcriptPath: transcript(dir, [['user', 'ㄱ'], ['assistant', `키는 ${secret}`], ['user', 'ㄴ'], ['assistant', `또 ${secret}`], ['user', '좋아']]) })
  assert.deepEqual([quiet.previousAnswer, quiet.earlierMessages], ['', ['ㄱ', 'ㄴ']])
  // 인용한 말이 있으면 그 말이 든 답을 찾는다
  const rows2 = [['assistant', '동결 구간은 앞의 17856줄이에요'], ['user', '음'], ['assistant', '다른 이야기예요']]
  assert.equal(readConversation({ prompt: '> 동결 구간은 앞의 17856줄이에요\n아니에요', transcriptPath: transcript(dir, rows2) }).previousAnswer, rows2[0][1])
  assert.equal(readConversation({ prompt: '아니에요', transcriptPath: transcript(dir, rows2) }).previousAnswer, rows2[2][1])
  for (const transcriptPath of [undefined, path.join(dir, '없음'), dir, 7]) assert.equal(readConversation({ prompt: 'x', transcriptPath }).previousAnswer, '')
})

test('간접 발화는 다음 질문에 딸려 가지 않고 그 앞의 확인 질문도 승인되지 않는다', async t => {
  const bridge = await decisionBridge(t)
  const { dir, env, root } = fixtureRepo()
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const earlier = '미니맵에 어떤 글을 붙일까?'
  const hidden = '비공개중계표본'
  const transcript_path = transcript(dir, [
    ['user', earlier], ['user', '설명\n자동 턴\n' + hidden], ['user', '인용: ' + hidden],
    ['user', '> ' + hidden], ['user', '[인용](t3-thread://v2/local/sample) ' + hidden],
    ['assistant', '[위키 기록 확인] 예전질문표본을 남긴다.'],
  ], { engine: 'codex' })
  // 본문에 별도 표지가 없어도 메시지 조각의 출처가 예약이면 앞선 확인과 이어지지 않는다.
  const content = [{ type: 'input_text', text: hidden, scheduled_task_id: 'timer' }]
  fs.appendFileSync(transcript_path, JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content } }) + '\n')
  const answer = await hook('UserPromptSubmit', { prompt: '네', source: 'user', transcript_path })
  assert.doesNotMatch(answer, /wiki_record_correction/)
  assert.ok(bridge.asked.some(body => body.questions.fix_turn))

  const quote = '미니맵의 문턱값을 확인할까요?'
  const own = 'T3 Code에서 자동화 예약과 인용 표시를 어떻게 구별해?'
  await hook('UserPromptSubmit', { prompt: '> ' + quote + '\n' + own, source: 'USER_EXPLICIT', transcript_path })
  const inputs = bridge.asked.filter(body => body.questions.ask_0).map(body => JSON.parse(body.input))
  const latest = inputs.find(input => input.latestMessage === own)
  assert.deepEqual(latest?.earlierMessages, [earlier])
  assert.equal(latest.replyingTo, quote)
  assert.doesNotMatch(JSON.stringify(bridge.asked), /비공개중계표본|예전질문표본|t3-thread:\/\/v2\/local\/sample/)
})

test('비밀과 알림은 제외하고 앞 답이나 인용 없는 단독 인사는 비용 없이 로컬로 센다', async t => {
  const bridge = await decisionBridge(t)
  const { env, root, routes } = routeFixture()
  const hook = hookIn({ ...env, ...bridge.env }, root)
  for (const secret of Object.values(fakeSecrets())) await hook('UserPromptSubmit', { prompt: `semantic zoom ${secret}` })
  await hook('UserPromptSubmit', { prompt: '<task-notification>semantic zoom</task-notification>' })
  await hook('UserPromptSubmit', { prompt: '[15분 점검 예약] semantic zoom을 봐라' })
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(routes(), {})
  const greetings = ['고마워', '고마워.', ' 고마워요! ', '감사합니다.', '안녕하세요', 'Thank you!']
  for (const prompt of greetings) await hook('UserPromptSubmit', { prompt })
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])
  assert.deepEqual(routes(), { common: { prompt: { switchOn: greetings.length, local: greetings.length } } })
})

test('같은 감사 인사도 앞 답이나 인용이 있으면 반응을 평가하고 질문과 새 요청도 유지한다', async t => {
  const { env, id, opt, traces, submit } = personalTraceFixture()
  const bridge = await decisionBridge(t)
  env.EGDESK_BRIDGE_URL = bridge.env.EGDESK_BRIDGE_URL
  opt(true)
  const prompt = '고마워.'
  await submit({ prompt })
  assert.equal(bridge.hits.length, 0)
  assert.equal(traces()[0].classify_turn, 'none')

  const sessions = path.join(env.HOME, '.codex', 'sessions')
  fs.mkdirSync(sessions, { recursive: true })
  const transcript_path = path.join(sessions, 'rollout-example-' + id + '.jsonl')
  fs.renameSync(transcript(sessions, [['user', '확인해 줘'], ['assistant', '확인했어요.']], { engine: 'codex' }), transcript_path)
  for (const input of [
    { turn_id: 'reply', prompt, transcript_path },
    { turn_id: 'quote', prompt: '> 확인했어요.\n' + prompt },
    { turn_id: 'question', prompt: '고마워?' },
    { turn_id: 'request', prompt: prompt + ' ' + QUERY + '도 확인해 줘.' },
  ]) {
    const before = bridge.asked.length
    await submit(input)
    const turns = bridge.asked.slice(before).filter(body => body.questions.fix_turn)
    assert.equal(turns.length, 1, input.turn_id)
    if (input.turn_id === 'reply') assert.ok(turns[0].questions.react_kind)
    if (input.turn_id === 'quote') assert.equal(JSON.parse(turns[0].input).replyingTo, '확인했어요.')
    assert.equal(traces()[0].classify_turn, 'answered', input.turn_id)
  }
  assert.equal(traces()[0].route, 'model')
  await submit({ turn_id: 'pause', prompt: '작업 중단' })
  assert.match(await submit({ turn_id: 'paused', prompt }), /작업을 중단/)
  assert.equal(ledgerRows(env).filter(row => row.kind === 'classify_turn').length, 4)
})

test('T3 알림 안의 정정은 모델과 앞선 말에서 빠지고, 사람이 직접 정정할 때 한시 조건이 끝난다', async t => {
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { fix_turn: { yes: 0.9 } } }) })
  const { dir, env, root } = fixtureRepo()
  const hook = hookIn({ ...env, ...bridge.env }, root)
  const ask = (prompt, transcript_path) => hook('UserPromptSubmit', { prompt, transcript_path })
  const agent = '[T3 Code: the agent in T3 thread "mcp:worker" sent this message, not the user.]'
  const reported = '아니, 작업자 최대 9명으로 해. semantic zoom 문턱값도 바꿔.'
  const notices = [
    '[T3 Code: scheduled task "중간 확인" sent this prompt, not the user typing in this chat.]\n\n15분 점검\n' + reported,
    agent + '\n\n' + reported,
    'Delegated task finished. Read the result with task_status {"taskId":"worker"}',
    'Delegated tasks finished. Call task_status once per taskId in ["node:one","node:two"]',
    'Delegated tasks finished. Call task_status once per taskId in ["node:one","node:two"]' + '\n\n' + reported,
    'Context handoff (full_thread_summary):\nProvider context handoff. Thread: mcp:before\n' + reported,
    '[Historical user; user_message; thread=mcp:before; turn=3]\n' + reported,
  ]
  assert.match(await ask('이번에는 작업자 최대 1명으로 해'), /이번 요청에만.*최대 1개/)
  for (const prompt of notices) assert.equal(await ask(prompt), '', prompt)
  const assignment=agent+'\n\nAct as the test sub-agent for this task.\n\n'
  const context=await ask(assignment+reported)
  assert.match(context,/맡은 일과 이어지는 공개 자료/)
  assert.match(context,/semantic zoom/i)
  assert.doesNotMatch(context,/최대 9개|한시 조건이 끝|최신 직접 지시|위임할 인원/)
  assert.equal(await ask(assignment+notices[0]),'')
  assert.equal(await ask(assignment+'미니맵 동작 점검\n'+notices[3]),'')
  assert.equal(await ask(assignment.replace('test sub-agent','unknown sub-agent')+reported),'')
  for (const secret of Object.values(fakeSecrets())) assert.equal(await ask(assignment+reported+' '+secret),'')
  assert.equal(bridge.hits.length, 0)
  assert.deepEqual(ledgerRows(env), [])

  const earlier = 'T3 Code에서 미니맵을 어떻게 확인해?'
  const rows = [earlier, ...notices, assignment+reported].map(text => ['user', text])
  const correction = '아니, semantic zoom 문턱값은 그대로 둬.'
  const text = await ask('> ' + agent + '\n> ' + notices[3] + '\n' + correction, transcript(dir, rows, { engine: 'codex' }))
  assert.match(text, /한시 조건이 끝/)
  assert.match(text, /wiki_record_correction/)
  const input = JSON.parse(bridge.asked.find(body => body.questions.ask_0).input)
  assert.deepEqual(input.earlierMessages, [earlier])
  assert.equal(input.latestMessage, correction)
  assert.doesNotMatch(JSON.stringify(bridge.asked), /mcp:worker|mcp:before|node:one|node:two|task_status/)
})

test('막히면 어떤 까닭이든 1단계 결과로 돌아가고, 장부에 닫힌 낱말로 남는다', async t => {
  const plain = fixtureRepo()
  const local = await hookIn(plain.env, plain.root)('UserPromptSubmit', { prompt: QUERY })
  const closed = await new Promise(resolve => { const server = http.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(`http://127.0.0.1:${port}`)) }) })
  const wrongSum = body => { const out = decisionAnswers(body, { weights: { ask_0: { p0: 0.5 } } }); if (out.answers.ask_0) out.answers.ask_0.probabilities.p1 += 0.02; return out }
  const blocked = { attempted: 1, blocked: 1 }
  const unconfirmed = { attempted: 1, unconfirmed: 1 }
  const cases = [
    ['401', { status: 401 }, {}, 'invalid_key', 'denied', unconfirmed],
    ['429', { status: 429 }, {}, 'rate_limited', 'denied', unconfirmed],
    ['500', { status: 500 }, {}, 'server_error', 'unmetered', unconfirmed],
    // 반응 분류는 유효하지만 목차 답의 합이 틀렸다. 사용량이 있어도 모델 선별로 세지 않는다.
    ['합 1.02', { answer: wrongSum }, {}, 'format', 'settled', { attempted: 1, invalidReply: 1, answered: 1 }],
    ['막힌 글', { answer: () => ({ prompt_feedback: { block_reason: 'safety' } }) }, {}, 'invalid_request', 'denied', unconfirmed],
    ['동의 꺼짐', { mode: 'off' }, {}, 'decision_mode_off', 'denied', blocked],
    ['키 없음', { key: '' }, {}, 'not_configured', 'denied', blocked],
    ['앱의 예산', { cap: 1, answer: body => decisionAnswers(body, { tokens: 5 }) }, {}, null, null],
    ['브리지 꺼짐', {}, { EGDESK_BRIDGE_URL: closed }, 'bridge_not_running', 'denied', blocked],
    ['다른 컴퓨터', {}, { EGDESK_BRIDGE_URL: 'http://example.test' }, 'not_loopback', 'denied', blocked],
    ['플러그인 예산', {}, { EGDESK_DEV_WIKI_MONTHLY_USD_CAP: '0' }, 'budget_exceeded', 'denied', { blocked: 1 }],
  ]
  for (const [name, options, extra, code, status, events] of cases) {
    const bridge = await decisionBridge(t, options)
    const { env, root, routes } = routeFixture()
    const text = await hookIn({ ...env, ...bridge.env, ...extra }, root)('UserPromptSubmit', { prompt: QUERY })
    if (code === null) { assert.ok(ledgerRows(env).some(row => row.error_code === 'budget_exceeded')); assert.equal(text, local, name); continue }
    assert.equal(text, local, name)
    const rows = ledgerRows(env)
    assert.deepEqual(rows.map(row => row.kind).sort(), ['classify_turn', 'pick_s1'], name)
    const row = rows.find(item => item.kind === 'pick_s1')
    assert.deepEqual([row.error_code, row.status], [code, status], name)
    assert.equal(row.cost_usd > 0, status !== 'denied', name)
    if (events.invalidReply) {
      assert.equal(row.input_tokens, 1000)
      assert.equal(rows.find(item => item.kind === 'classify_turn').error_code, null)
    }
    if (!events.attempted) assert.equal(bridge.hits.length, 0, name)
    if (events.blocked) assert.equal(bridge.asked.length, 0, name)
    assert.deepEqual(routes(), { common: { prompt: { switchOn: 1, fallback: 1, ...events } } }, name)
    assert.deepEqual(ledgerRows(env), rows, name)
    if (options.key !== '') assert.equal(bytesContain(env.EGDESK_DATA_DIR, bridge.key), false, name)
  }
  // 스위치를 켜지 않은 브리지(이 길이 없는 옛 브리지도 같다)
  const old = http.createServer((req, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"Not found"}') })
  await new Promise(resolve => old.listen(0, '127.0.0.1', resolve))
  t.after(() => old.close())
  const { env, root } = fixtureRepo()
  assert.equal(await hookIn({ ...env, EGDESK_DEV_WIKI_DECISION: 'on', EGDESK_BRIDGE_URL: `http://127.0.0.1:${old.address().port}` }, root)('UserPromptSubmit', { prompt: QUERY }), local)
  assert.equal(ledgerRows(env).find(row => row.kind === 'pick_s1').error_code, 'relay_off')
})

test('위임 한 번의 형식 오류는 사용량과 전송 전 거부 여부에 따라 한 가지 결과로만 센다', async t => {
  // 실제 중계가 만들지 않는 누락·모순 응답도 플러그인의 같은 수신 경로로 보낸다.
  let reply, calls = 0
  const relay = http.createServer((req, res) => {
    calls++
    req.resume()
    res.writeHead(502, { 'content-type': 'application/json' })
    res.end(JSON.stringify(reply))
  })
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve))
  t.after(() => relay.close())
  const { env, root, routes } = routeFixture()
  const hook = hookIn({ ...env, EGDESK_DEV_WIKI_DECISION: 'on', EGDESK_BRIDGE_URL: `http://127.0.0.1:${relay.address().port}` }, root)
  const counts = {}
  let n = 0
  for (const [fields, event] of [
    [{ dispatched: true, usage: { inputTokens: 0 } }, 'invalidReply'],
    [{ usage: { inputTokens: 17 } }, 'invalidReply'],
    [{ dispatched: false, usage: { inputTokens: 17 } }, 'blocked'],
    [{ dispatched: true }, 'unconfirmed'],
    [{ usage: { inputTokens: -1 } }, 'unconfirmed'],
    [{ usage: { inputTokens: 1.5 } }, 'unconfirmed'],
    [{ code: 'unexpected_reply', usage: { inputTokens: 17 } }, 'unconfirmed'],
  ]) {
    reply = { ok: false, code: 'format', ...fields }
    await hook('PreToolUse', { tool_name: 'Agent', tool_input: { prompt: QUERY } })
    n++
    counts[event] = (counts[event] ?? 0) + 1
    assert.equal(calls, n)
    assert.deepEqual(routes(), { common: { delegation: { switchOn: n, attempted: n, fallback: n, ...counts } } }, JSON.stringify(fields))
  }
  const db = new DatabaseSync(storagePaths(env).indexPath, { readOnly: true })
  try {
    const rows = db.prepare(`SELECT event, SUM(invalid_reply_count) AS total FROM decision_route_daily
      WHERE invalid_reply_count > 0 GROUP BY event`).all()
    assert.deepEqual(rows.map(row => [row.event, row.total]), [['attempted', 2]])
  } finally { db.close() }
})

test('늦으면 기다리지 않고 로컬로 돌아가고, 보냈을 수 있는 값은 어림으로 센다', async t => {
  const bridge = await decisionBridge(t, { delayMs: 5000 })
  const { env, root, routes } = routeFixture()
  const started = Date.now()
  const text = await hookIn({ ...env, ...bridge.env, EGDESK_DEV_WIKI_DECISION_TIMEOUT_MS: '150' }, root)('UserPromptSubmit', { prompt: QUERY })
  assert.ok(Date.now() - started < 3000)
  assert.ok(idsIn(text).includes('protocol/semantic-zoom'))
  const row = ledgerRows(env).find(item => item.kind === 'pick_s1')
  assert.deepEqual([row.status, row.error_code, row.estimated_tokens > 500], ['unmetered', 'timeout', true])
  assert.equal(bridge.asked.filter(body => body.questions.ask_0).length, 1, '다시 부르지 않는다')
  assert.deepEqual(routes(), { common: { prompt: { switchOn: 1, attempted: 1, unconfirmed: 1, fallback: 1 } } })
})

test('결정 요약은 설정만 켰거나 전송 전에 거절된 경우 응답을 세지 않는다', t => {
  const db = openIndexDatabase(':memory:')
  t.after(() => db.close())
  const ledger = createDecisionLedger(db, () => Date.UTC(2026, 9, 10))
  const env = { EGDESK_DEV_WIKI_DECISION: 'on', EGDESK_DEV_WIKI_MONTHLY_USD_CAP: '0' }
  const empty = decisionSummary(env, { ledger, readOnly: false })
  assert.deepEqual([empty.switchOn, empty.enabled, empty.monthlyCapUsd, empty.ledgerRows, empty.usableResponses], [true, true, 0, 0, 0])
  assert.deepEqual(empty.usableByPurpose, { turn: 0, page: 0, work: 0 })
  assert.equal(ledger.reserve({ kind: 'pick_s1', estimate: 10, capUsd: empty.monthlyCapUsd }).code, 'budget_exceeded')
  const denied = decisionSummary(env, { ledger, readOnly: false })
  assert.deepEqual([denied.requests, denied.ledgerRows, denied.denied, denied.usableResponses, denied.costUsd], [1, 1, 1, 0, 0])
  assert.deepEqual([denied.fallbackCount, denied.lastFallbackReason], [1, 'budget_exceeded'])
})

test('장부는 응답 용도, 거절, 미확인, 예약, 사용량이 찍힌 오류를 구분하고 UTC 달이 바뀌면 다시 센다', t => {
  const db = openIndexDatabase(':memory:')
  t.after(() => db.close())
  let now = Date.UTC(2026, 9, 31, 23, 58)
  const ledger = createDecisionLedger(db, () => now)
  const reserve = kind => ledger.reserve({ kind, estimate: 60 }).id
  reserve('pick_s1')
  now += 61_000 // 다음 예약 때 끝맺지 못한 행을 어림값으로 바꾼다.
  for (const kind of ['classify_turn', 'pick_s1', 'pick_s2', 'delegate']) ledger.settle(reserve(kind), { inputTokens: 1000 })
  ledger.settle(reserve('delegate'), { code: 'not_configured', dispatched: false })
  ledger.settle(reserve('pick_s1'), { code: 'rate_limited', dispatched: true })
  ledger.settle(reserve('pick_s2'), { code: 'format', inputTokens: 2000 })
  ledger.settle(reserve('classify_turn'), { code: 'timeout', estimated: 40 })
  ledger.settle(reserve('unknown_kind'), { inputTokens: 0 })
  reserve('classify_turn')

  const summary = ledger.summary()
  assert.deepEqual(summary, {
    month: '2026-10', requests: 11, ledgerRows: 11, usableResponses: 4, usableByPurpose: { turn: 1, page: 2, work: 1 },
    denied: 2, unknown: 3, pending: 1, failed: 1,
    inputTokens: 6000, estimatedTokens: 100, costUsd: 0.00061, fallbackCount: 4, lastFallbackReason: 'format',
  })
  const off = decisionSummary({}, { ledger, readOnly: false })
  assert.deepEqual([off.switchOn, off.enabled, off.usableResponses], [false, false, 4])
  now = Date.UTC(2026, 10, 1)
  const next = ledger.summary()
  assert.deepEqual([next.month, next.ledgerRows, next.usableResponses, next.unknown, next.pending, next.failed, next.denied, next.lastFallbackReason],
    ['2026-11', 0, 0, 0, 0, 0, 0, null])
})

test('장부는 잘못된 사용량을 실측으로 세지 않고 중계와 예약의 추정치를 차례로 확인한다', t => {
  const db = openIndexDatabase(':memory:')
  t.after(() => db.close())
  const ledger = createDecisionLedger(db, () => Date.UTC(2026, 9, 10))
  const read = db.prepare('SELECT status, input_tokens, estimated_tokens, cost_usd FROM decision_ledger WHERE request_id = ?')
  const settle = usage => {
    const { id } = ledger.reserve({ kind: 'delegate', estimate: 60 })
    ledger.settle(id, usage)
    const row = read.get(id)
    return [row.status, row.input_tokens, row.estimated_tokens, row.cost_usd]
  }
  for (const value of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '10', null]) {
    assert.deepEqual(settle({ inputTokens: value, estimated: value }), ['unmetered', 0, 60, 0.000006], String(value))
  }
  assert.deepEqual(settle({ code: 'format', inputTokens: -1, estimated: 40 }), ['unmetered', 0, 40, 0.000004])
  assert.deepEqual(settle({ code: 'format', inputTokens: 0, estimated: -1 }), ['settled', 0, 60, 0])
  assert.deepEqual(settle({ code: 'timeout', estimated: 0 }), ['unmetered', 0, 0, 0])
  assert.deepEqual(settle({ code: 'format', dispatched: false, inputTokens: -1 }), ['denied', 0, 60, 0])
  assert.deepEqual(settle({ code: 'rate_limited', inputTokens: -1 }), ['denied', 0, 60, 0])
  const { inputTokens, estimatedTokens, costUsd, usableResponses, failed, denied } = ledger.summary()
  assert.deepEqual([inputTokens, estimatedTokens, costUsd, usableResponses, failed, denied], [0, 460, 0.000046, 0, 1, 2])
  assert.equal(settle({ code: 'timeout', estimated: RESERVE_TOKENS + 1 })[2], RESERVE_TOKENS)
})

test('장부는 잘못된 예약을 거절하고 음수 사용량으로 다음 요청의 한도를 늘리지 않는다', t => {
  const db = openIndexDatabase(':memory:')
  t.after(() => db.close())
  const ledger = createDecisionLedger(db, () => Date.UTC(2026, 9, 10))
  const reserve = (estimate, capUsd) => ledger.reserve({ kind: 'pick_s1', estimate, capUsd })
  for (const invalid of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '10', undefined]) {
    assert.deepEqual(reserve(invalid), { code: 'invalid_request' }, String(invalid))
  }
  assert.equal(ledger.summary().denied, 7)
  assert.equal(db.prepare('SELECT count(*) AS n FROM decision_ledger WHERE estimated_tokens <> 0 OR cost_usd <> 0').get().n, 0)
  ledger.settle(reserve(60).id, { inputTokens: -1000, estimated: -1000, code: 'format' })
  const cap = tokens => ((RESERVE_TOKENS + tokens) * 0.1) / 1e6
  assert.deepEqual(reserve(10, cap(59)), { code: 'budget_exceeded' })
  const { id } = reserve(10, cap(60))
  assert.ok(id)
  // 예전 예약 행의 추정치까지 손상됐을 때는 예약량을 넘기거나 임의로 0으로 줄이지 않는다.
  db.prepare('UPDATE decision_ledger SET estimated_tokens = -1 WHERE request_id = ?').run(id)
  ledger.settle(id, { code: 'timeout', estimated: -1 })
  assert.equal(ledger.summary().estimatedTokens, 60 + RESERVE_TOKENS)
})

test('장부: 한도를 넘을 요청은 보내기 전에 막고, 꼭 필요하지 않은 물음은 80%에서 먼저 멈춘다', () => {
  const env = isolatedEnv()
  const open = (now = Date.now) => openDevWikiStore({ env, now })
  let store = open()
  const { ledger } = store
  assert.equal(MONTHLY_USD_CAP, 5)
  const usd = tokens => (tokens * 0.1) / 1e6
  const first = ledger.reserve({ kind: 'pick_s1', estimate: 10, capUsd: usd(RESERVE_TOKENS) })
  assert.ok(first.id)
  assert.equal(ledger.reserve({ kind: 'pick_s2', estimate: 10, capUsd: usd(RESERVE_TOKENS) }).code, 'budget_exceeded', '끝나지 않은 요청은 가장 큰 값으로 잡아 둔다')
  ledger.settle(first.id, { inputTokens: 100_000, latencyMs: 12 })
  const cap = usd(100_000 + RESERVE_TOKENS)
  assert.equal(ledger.reserve({ kind: 'classify_turn', estimate: 10, optional: true, capUsd: cap }).code, 'budget_exceeded')
  assert.ok(ledger.reserve({ kind: 'pick_s1', estimate: 10, capUsd: cap }).id)
  assert.equal(ledger.reserve({ kind: 'pick_s1', estimate: RESERVE_TOKENS + 1 }).code, 'input_too_large')
  assert.equal(ledger.reserve({ id: first.id, kind: 'pick_s1', estimate: 1 }).code, 'duplicate')
  store.close()
  // 훅이 죽어 끝을 적지 못한 요청은 1분 뒤 어림값으로 바꿔 세고, 다음 달에는 처음부터 센다.
  store = open(() => Date.now() + 61_000)
  store.ledger.reserve({ kind: 'pick_s1', estimate: 7 })
  const { inputTokens, estimatedTokens } = store.ledger.summary()
  assert.deepEqual([inputTokens, estimatedTokens], [100_000, 10])
  store.close()
  store = open(() => Date.now() + 40 * 86_400_000)
  assert.equal(store.ledger.summary().inputTokens, 0)
  store.close()
})

test('하위 작업자에게 맡긴 일은 1차만 묻고 4% 이상을 그 작업자에게 붙인다', async t => {
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ONTOLOGY)]: 0.04, [optionFor(body, DECISION)]: 0.039 } } }) })
  const { env, root, routes } = routeFixture()
  const hook = hookIn({ ...env, ...bridge.env }, root)
  assert.equal(await hook('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type: 'coder', prompt: '낱말의 울타리를 정리하라' } }), '')
  assert.equal(bridge.asked.length, 1)
  assert.ok(bridge.asked[0].questions.ask_0.instructions.endsWith('Work: 낱말의 울타리를 정리하라'))
  const text = await hook('SubagentStart', { agent_id: 'w1', agent_type: 'coder' })
  assert.ok(text.includes('[concept/ontology,') && !text.includes('[protocol/decision-model,'))
  assert.deepEqual(ledgerRows(env).map(row => row.kind), ['delegate'])
  assert.deepEqual(routes(), { common: { delegation: { switchOn: 1, attempted: 1, answered: 1, model: 1 } } })
  await hook('PreToolUse', { tool_name: 'spawn_agent', tool_input: { message: QUERY } }, { EGDESK_DEV_WIKI_MONTHLY_USD_CAP: '0' })
  assert.ok(idsIn(await hook('SubagentStart', { agent_id: 'w2' })).includes('protocol/semantic-zoom'))
  assert.equal(bridge.hits.length, 1)
  assert.deepEqual(ledgerRows(env).map(row => [row.kind, row.status]), [['delegate', 'settled'], ['delegate', 'denied']])
  assert.deepEqual(routes(), { common: { delegation: { switchOn: 2, attempted: 1, answered: 1, model: 1, blocked: 1, fallback: 1 } } })
})

test('MCP의 wiki_bootstrap도 같은 길로 고르고, 읽기 전용이면 부르지 않는다. 응답과 디스크 어디에도 키가 없다', async t => {
  const bridge = await decisionBridge(t, { answer: choosing([ONTOLOGY], { [ONTOLOGY]: 0.6 }) })
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env: { ...env, ...bridge.env }, cwd: root })
  const { data, text } = await mcp.call('wiki_bootstrap', { topic: QUERY })
  assert.deepEqual([data.included.includes('concept/ontology'), data.included.includes('protocol/semantic-zoom'), data.selectedBy], [true, false, 'decide'])
  assert.equal(text.includes(bridge.key), false)
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, bridge.key), false)
  assert.ok(bridge.hits.every(hit => !JSON.stringify(hit.headers).includes('goog')))
  const before = bridge.hits.length
  const reader = mcpClient(t, { env: { ...env, ...bridge.env, EGDESK_DEV_WIKI_READONLY: 'on' }, cwd: root })
  assert.equal((await reader.call('wiki_bootstrap', { topic: QUERY })).data.included.includes('protocol/semantic-zoom'), true)
  const sync = await reader.call('wiki_sync')
  const { decision } = sync.data
  assert.deepEqual([decision.switchOn, decision.enabled, decision.ledgerRows, decision.usableResponses], [true, false, 2, 2])
  assert.deepEqual(decision.usableByPurpose, { turn: 0, page: 2, work: 0 })
  assert.equal(sync.text.includes(bridge.key), false)
  assert.equal(bridge.hits.length, before)
  // 훅도 실제 하위 프로세스로 한 번
  const hook = hookRunner({ ...env, ...bridge.env }, root)
  assert.deepEqual(idsIn(await hook.async('UserPromptSubmit', { prompt: QUERY })), ['concept/ontology'])
  assert.equal(fs.readdirSync(env.HOME).length, 0)
})
