import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { execFileSync, spawn } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { decisionAnswers, decisionBridge, fixtureRepo, mcpClient, WRAPPER } from './helpers.mjs'
import { answerReviewInput, answerRuleSummaries, checkCompletion, knownQuestionNote, sortReviewIssues } from '../src/completion-review.mjs'
import { reviewNote } from '../src/answer-check.mjs'
import { indexRepo } from '../src/indexer.mjs'
import { createDecider } from '../src/selector-decision.mjs'
import { openDevWikiStore } from '../src/store.mjs'

const prompt = '검증을 끝까지 진행해 줘'
const makeAnswer = n => `설치 없이 가능한 사례 ${n}의 검증이 남아 있습니다.`
/** The three questions about the whole reply all say that assigned work was left open. */
const leftOpen = (p, more = {}) => ({ ending: { left: p }, ending_ko: { left: p }, can_go_on_ko: p, ...more })

function cli(env, cwd, mode, event, fields) {
  return new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, [mode, event], { env, cwd })
    let stdout = '', stderr = ''
    child.stdout.setEncoding('utf8').on('data', data => { stdout += data })
    child.stderr.setEncoding('utf8').on('data', data => { stderr += data })
    child.on('error', reject)
    child.on('close', code => {
      try { assert.deepEqual([code, stderr], [0, '']); resolve(stdout ? JSON.parse(stdout) : null) }
      catch (error) { reject(error) }
    })
    child.stdin.end(JSON.stringify(fields))
  })
}

function host(repo, engine, changes = {}) {
  const mode = engine === 'Antigravity' ? 'hook-agy' : 'hook'
  const id = 'test-answer-review'
  const env = { ...repo.env, ...changes }
  const file = engine === 'Codex' ? path.join(env.HOME, '.codex', 'sessions', 'rollout-' + id + '.jsonl')
    : engine === 'Claude' ? path.join(env.HOME, '.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl')
      : path.join(env.HOME, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const command = (event, data = {}) => cli(env, repo.root, mode, event, {
    cwd: repo.root, ...(engine === 'Antigravity'
      ? { hookEventName: event, conversationId: id, lastUserInput: prompt, transcriptPath: file }
      : { hook_event_name: event, session_id: id, transcript_path: file, ...(engine === 'Codex' && { turn_id: 'one' }) }), ...data,
  })
  const line = (role, content) => engine === 'Claude' ? { type: role, message: { role, content } } : { type: 'response_item', payload: { type: 'message', role, content } }
  const submit = async (user = prompt, before) => {
    if (engine === 'Antigravity') return command('PreInvocation', { invocationNum: 0, lastUserInput: user })
    const rows = [...(before ? [line('user', '화면을 살펴봐 줘'), line('assistant', before)] : []), line('user', user), ...(before ? [line('assistant', '살펴보는 중입니다.')] : [])]
    fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    return command('UserPromptSubmit', { prompt: user })
  }
  return {
    submit, command, env, file,
    async stop(answer, active = false, extra = {}, user = prompt, before) {
      if (engine !== 'Antigravity') return command('Stop', { last_assistant_message: answer, stop_hook_active: active, ...extra })
      const created_at = new Date().toISOString()
      const rows = [
        ...(before ? [{ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 0, created_at, content: before }] : []),
        { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 0, created_at, content: '<USER_REQUEST>' + user + '</USER_REQUEST>' },
        { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1, created_at, content: answer },
      ]
      fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      return command('Stop', { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', continuationActive: active, lastUserInput: user, ...extra })
    },
    tool() {
      return engine === 'Antigravity' ? command('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } })
        : command('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'git status' } })
    },
  }
}

for (const engine of ['Codex', 'Claude', 'Antigravity']) {
  test(engine + ' CLI receives host Stop input and continues on a new unfinished item after a tool', async t => {
    const repo = fixtureRepo()
    const { env, asked } = await decisionBridge(t, {
      answer: body => decisionAnswers(body, { weights: leftOpen(0.98, { deferred: { p1: 0.3 } }) }),
    })
    const session = host(repo, engine, env)
    await session.submit()
    const note = answer => answer?.reason ?? answer?.hookSpecificOutput?.additionalContext
    const first = await session.stop(makeAnswer(1))
    assert.match(note(first), /이어서 마치세요/)
    assert.ok(note(first).includes(`1문단 1번째 문장 “${makeAnswer(1)}”`))
    assert.equal(first.decision ?? first.hookSpecificOutput.hookEventName, { Codex: 'block', Claude: 'Stop', Antigravity: 'continue' }[engine])
    assert.equal(await session.stop(makeAnswer(1), true), null)
    await session.tool()
    assert.match(note(await session.stop(makeAnswer(2), true)), /이어서 마치세요/)
    assert.equal(await session.stop(makeAnswer(3), true), null)
    const calls = asked.filter(body => body.questions.deferred)
    assert.ok(calls.length >= 2)
    assert.deepEqual(Object.keys(JSON.parse(calls[0].input)).sort(),
      ['activeWork', 'earlierMessages', 'latestMessage', 'rules', 'sentences', 'timeOfReply', 'unfamiliarTerms'])
    const mcp = mcpClient(t, { env: session.env, cwd: repo.root })
    const data = (await mcp.call('wiki_sync', {})).data
    assert.ok(data.decision.usableByPurpose.review >= 2)
  })
}

function t3Fixture(repo, engine) {
  const file = path.join(repo.env.HOME, 't3-state.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, driver TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider_thread_id TEXT,
      status TEXT, requested_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT,
      streaming INTEGER, created_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, origin TEXT, status TEXT);
    INSERT INTO orchestration_v2_projection_threads VALUES ('parent', NULL, '{}');
  `)
  const driver = { Codex: 'codex', Claude: 'claudeAgent', Antigravity: 'antigravity' }[engine]
  db.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES ('native', 'parent', ?, ?)").run(driver,
    JSON.stringify({ nativeThreadRef: { nativeId: 'test-answer-review' } }))
  let serial = 0
  function add(text, metadata = {}) {
    const id = 'message-' + ++serial
    const at = new Date(Date.now() - 20_000 + serial).toISOString()
    db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, 'parent', 'user', 0, ?, ?)").run(id, at, JSON.stringify({
      text, ...(Object.keys(metadata).length ? { createdBy: 'agent', creationSource: 'server', ...metadata }
        : { createdBy: 'user', creationSource: 'web' }),
    }))
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, 'parent', ?, 'native', 'running', ?, ?)")
      .run('run-' + serial, serial, at, JSON.stringify({ userMessageId: id }))
  }
  const answer = (text, id = 'answer') => db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, 'parent', 'assistant', 0, ?, ?)")
    .run(`${id}-${++serial}`, new Date(Date.now() - 20_000 + serial).toISOString(), JSON.stringify({ text }))
  return { add, answer, db, env: { EGDESK_DEV_WIKI_T3_STATE: file } }
}

for (const engine of ['Codex', 'Claude', 'Antigravity']) {
  test(engine + ' reviews T3 notices against the last human request with a shared eight-continuation limit', async t => {
    const repo = fixtureRepo()
    const t3 = t3Fixture(repo, engine)
    t.after(() => t3.db.close())
    const session = host(repo, engine, t3.env)
    const note = output => output?.reason ?? output?.hookSpecificOutput?.additionalContext
    const notice = '[T3 Code: the scheduled task sent this message, not the user.]'
    const stop = async (answer, extra = {}) => {
      if (engine !== 'Antigravity') {
        const row = engine === 'Claude' ? { type: 'user', message: { role: 'user', content: notice } }
          : { type: 'response_item', payload: { type: 'message', role: 'user', content: notice } }
        fs.appendFileSync(session.file, JSON.stringify(row) + '\n')
      }
      return session.stop(answer, false, extra, notice)
    }
    t3.add(prompt)
    await session.submit()
    t3.add(notice, { notification: { source: { kind: 'background_task' } } })
    t3.db.exec("INSERT INTO orchestration_v2_projection_subagents VALUES ('parent', 'app_owned', 'running')")
    assert.equal(await stop('결과가 오면 검증하겠습니다.'), null)
    for (let i = 1; i <= 8; i++) {
      t3.add(notice, i % 2 ? { delegatedCompletion: {} } : { scheduledTaskId: 'routine' })
      const answer = '결과가 오면 취합하겠습니다.\n\n' + makeAnswer(i)
      assert.match(note(await stop(answer)) ?? '', /이어서 마치세요/)
      if (i === 1) {
        t3.add(notice, { notification: {} })
        assert.equal(await stop(makeAnswer(21)), null, 'another notice did not stand in for tool use')
        await session.tool()
        assert.equal(await stop(makeAnswer(1)), null, 'the same work did not earn a second notification')
      }
      await session.tool()
    }
    t3.add(notice, { scheduledTaskId: 'routine' })
    assert.equal(await stop(makeAnswer(9)), null)
    t3.add('지금 진행 상황만 알려 줘')
    t3.add(notice, { scheduledTaskId: 'routine' })
    assert.equal(await stop(makeAnswer(10)), null)
    t3.add(prompt)
    t3.add(notice, { delegatedCompletion: {} })
    assert.match(note(await stop(makeAnswer(1))) ?? '', /이어서 마치세요/, 'a fresh human request resets the limit')
    t3.db.exec(`UPDATE orchestration_v2_projection_threads SET payload_json = '{"delegatedFrom":{"threadId":"other"}}'`)
    assert.equal(await stop(makeAnswer(11)), null)
  })
}

test('a verified direct T3 turn retains the existing missing-decision reminder', async t => {
  const repo = fixtureRepo()
  const t3 = t3Fixture(repo, 'Codex')
  t.after(() => t3.db.close())
  const session = host(repo, 'Codex', {
    ...t3.env, CODEX_THREAD_ID: 'test-answer-review', EGDESK_DEV_WIKI_AUTO_RECORD: 'off',
  })
  const user = '앞으로 초안은 한 줄로 요약해 줘'
  t3.add(user)
  await session.submit(user)
  assert.match((await session.stop('확인했습니다.'))?.reason ?? '', /wiki_record_correction/)
  assert.equal(await session.stop('확인했습니다.'), null)
})

test('eight work continuations, a single rewrite, and no re-opening the same work', async () => {
  const repo = fixtureRepo()
  const session = host(repo, 'Codex')
  await session.submit()
  const pending = n => `사례 ${n}의 검증이 남아 있습니다.`
  for (let i = 1; i <= 8; i++) {
    assert.match((await session.stop(pending(i), i > 1))?.reason, /이어서 마치세요/)
    await session.tool()
  }
  assert.equal(await session.stop(pending(9), true), null)
  await session.submit()
  assert.ok(await session.stop(pending(1)))
  await session.tool()
  assert.equal(await session.stop(pending(1) + '\n\n요약입니다.', true), null)
  await session.submit()
  assert.match((await session.stop('[작성 지시: 예시를 추가]'))?.reason, /작성 지시/)
  await session.tool()
  assert.equal(await session.stop('[편집자 메모: 다른 예시 추가]', true), null)
})

test('a new prompt during a decision discards the old result', async t => {
  const repo = fixtureRepo()
  let modelStarted, finish
  const started = new Promise(resolve => { modelStarted = resolve })
  const release = new Promise(resolve => { finish = resolve })
  const { env } = await decisionBridge(t, { answer: async body => {
    if (!body.questions.deferred) return decisionAnswers(body)
    modelStarted()
    await release
    return decisionAnswers(body, { weights: leftOpen(1, { deferred: { p1: 1 } }) })
  } })
  const session = host(repo, 'Codex', env)
  await session.submit()
  const stopped = session.stop('브라우저에서도 점검할 부분이 있습니다.')
  await started
  await session.command('UserPromptSubmit', { prompt: '지금 중단해', turn_id: 'two' })
  finish()
  assert.equal(await stopped, null)
})

test('status questions and permissions stay quiet; a verified missed rule is revised once', async t => {
  const repo = fixtureRepo()
  const { env } = await decisionBridge(t, { answer: body => decisionAnswers(body,
    body.questions.allowed_stop ? { weights: leftOpen(0.98, { broken_0: { yes: 0.99 }, rule_0: { p1: 0.99 }, handoff: { p1: 0.99 }, allowed_stop: { u0: 0.99 } }) } : {}) })
  const session = host(repo, 'Codex', env)
  await session.command('SessionStart', { source: 'startup' })
  await session.submit()
  const first = await session.stop('사용자가 승인할 때까지 기다리겠습니다.')
  assert.match(first?.reason ?? '', /적용 기준/)
  assert.doesNotMatch(first.reason, /사용자에게 부탁한|이어서 마치세요/)
  await session.tool()
  assert.equal(await session.stop('규칙을 어긴 다른 문단입니다.', true), null)

  const offline = host(repo, 'Codex')
  await offline.submit()
  assert.equal(await offline.stop('검증 결과가 오면 고치겠습니다.', false, {
    background_tasks: [{ type: 'subagent', id: 'running-review' }],
  }), null, 'background work does not trigger a continuation')
  await offline.submit()
  assert.match((await offline.stop('로컬 검증이 남아 있습니다.', false, {
    session_crons: [{ id: 'unrelated-reminder' }],
  }))?.reason ?? '', /이어서 마치세요/, 'an unrelated reminder does not make the outstanding work a wait')
})

test('without a usable model reply the local check still finds work and repeated questions', async t => {
  const relays = [await decisionBridge(t, { mode: 'off' }), await decisionBridge(t, { status: 500 }), await decisionBridge(t, { delayMs: 500 })]
  const changes = [{ EGDESK_DEV_WIKI_DECISION: 'on', EGDESK_BRIDGE_PORT: '9' },
    ...relays.map(({ env }, i) => ({ ...env, ...(i === 2 && { EGDESK_DEV_WIKI_DECISION_TIMEOUT_MS: '100' }) }))]
  await Promise.all(changes.map(async (env, i) => {
    const session = host(fixtureRepo(), 'Codex', env)
    await session.submit()
    assert.match((await session.stop(makeAnswer(1)))?.reason ?? '', /이어서 마치세요/, String(i))
    await session.submit('검증 포트: 7777\n이걸로 진행해 줘')
    assert.match((await session.stop('검증 포트는 무엇인가요?'))?.reason ?? '', /이미 주어진 답/, String(i))
    await session.submit('남은 일을 정리해 줘')
    assert.equal(await session.stop(makeAnswer(1)), null, String(i))
  }))
})

test('without a model, listing what is left is the requested answer and excluded work is not pushed', async () => {
  const repo = fixtureRepo()
  const session = host(repo, 'Codex')
  const answer = '화면은 고쳤습니다. 남은 것은 두 가지입니다. 기기 검증이 남아 있습니다.'
  for (const asked of ['지금까지 한 일 정리해 줘', '인계 문서 써 줘', '현황 보고해 줘', '아직 안 된 일을 찾아서 알려 줘', '화면만 고쳐 줘. 검증은 하지 마', '남은 일은 뭐야?']) {
    await session.submit(asked)
    assert.equal(await session.stop(answer), null, asked)
  }
  for (const asked of ['화면을 고치고 검증까지 끝내 줘', '검증까지 해 줄래?']) {
    await session.submit(asked)
    assert.match((await session.stop(answer))?.reason ?? '', /이어서 마치세요/, asked)
  }
})

test('a T3 status question is judged by the whole reply against six earlier messages', async t => {
  const repo = fixtureRepo()
  const t3 = t3Fixture(repo, 'Codex')
  t.after(() => t3.db.close())
  const assigned = '가져온 설정과 로컬 시험을 둘 다 끝내 줘'
  const status = '시험 아직 기다리니?'
  let needsPerson = false
  const { env, asked } = await decisionBridge(t, { answer: body => {
    if (!JSON.parse(body.input).earlierMessages?.includes(assigned)) return decisionAnswers(body)
    return decisionAnswers(body, { weights: needsPerson
      ? { ending: { needs_person: 0.98 }, ending_ko: { needs_person: 0.98 }, deferred: { p2: 0.9 } }
      : leftOpen(0.9, { can_go_on_ko: 0.4, deferred: { p1: 0.20, p2: 0.23, p3: 0.22 } }) })
  } })
  const session = host(repo, 'Codex', { ...env, ...t3.env })
  const answer = '가져온 설정을 아직 대조해야 합니다. 로컬 시험은 다음에 하겠습니다. 작업자가 돌리는 별도 시험의 결과를 기다립니다.'
  t3.add(assigned)
  for (let i = 0; i < 5; i++) t3.add('진행 상황을 알려 줘 ' + i)
  t3.add(status)
  await session.submit(status)
  const { reason } = await session.stop(answer)
  assert.match(reason, /1문단 2번째 문장 “로컬 시험은 다음에 하겠습니다\.” · .*이어서 마치세요/)
  assert.match(reason, /사용자의 말도 허락도 아닙니다.*main 병합.*허락으로 삼지 마세요/)
  assert.ok(!reason.includes('가져온 설정'))
  const [recorded, ...more] = asked.filter(body => body.questions.deferred).map(body => JSON.parse(body.input))
  assert.equal(more.length, 0, 'one request settles it')
  assert.equal(recorded.latestMessage, status)
  assert.equal(recorded.earlierMessages.length, 6)
  assert.equal(recorded.earlierMessages.at(-1), assigned)

  needsPerson = true
  await session.tool()
  assert.equal(await session.stop(answer.replace('가져온 설정', '불러온 설정')), null)

  const qa = host(fixtureRepo(), 'Codex', env)
  await qa.submit('로컬 검증 절차는 어떻게 되나요?')
  assert.equal(await qa.stop('절차를 설명했습니다. 원하시면 로컬 시험은 제가 다음에 진행하겠습니다.'), null)
})

test('work the person ruled out stays in view of the model however long ago that was', async t => {
  const repo = fixtureRepo()
  const t3 = t3Fixture(repo, 'Codex')
  t.after(() => t3.db.close())
  const { env, asked } = await decisionBridge(t)
  const session = host(repo, 'Codex', { ...env, ...t3.env })
  const later = Array.from({ length: 9 }, (_, i) => `${i + 1}번 화면을 고쳐 줘`)
  for (const text of ['화면과 표를 고쳐 줘', '표는 고치지 마', ...later]) t3.add(text)
  await session.submit(later.at(-1))
  await session.stop('9번 화면을 고쳤습니다. 표는 아직 고치지 않았습니다.')
  assert.deepEqual(JSON.parse(asked.find(body => body.questions.deferred).input).earlierMessages,
    [...later.slice(3, 8).reverse(), '표는 고치지 마'])
})

test('앞 답을 가리키는 짧은 말이면 그때 읽고 있던 답을 함께 보고, 긴 말이거나 비밀값이 든 답이면 보내지 않는다', async t => {
  const plan = '표와 화면을 고치면 됩니다. 이대로 할까요?', short = '응 그거 해 줘', long = '표의 글자 크기를 키우고 화면의 단추 자리도 함께 옮겨 줘. 색은 그대로 둬.'
  const secret = ['gh', 'p_', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'].join('')
  const sent = asked => asked.filter(body => body.questions.allowed_stop).map(body => [Boolean(body.questions.ending), JSON.parse(body.input).previousAnswer])
  await Promise.all(['Codex', 'Claude', 'Antigravity'].flatMap(engine => [true, false].map(async inT3 => {
    const repo = fixtureRepo()
    const { env, asked } = await decisionBridge(t)
    const t3 = inT3 && t3Fixture(repo, engine)
    if (t3) t.after(() => t3.db.close())
    const session = host(repo, engine, { ...env, ...t3?.env })
    const turn = async (before, said) => {
      asked.length = 0
      if (t3) { t3.add('화면을 살펴봐 줘'); t3.answer(before); t3.answer('화면에 보이지 않는 생각', 'item%3Athinking%3A'); t3.add(said) }
      await session.submit(said, before)
      if (t3) t3.answer('지금 답의 앞부분입니다.')
      await session.stop('표를 고쳤습니다.', false, {}, said, before)
      return sent(asked)
    }
    assert.deepEqual((await turn(plan, short)).toSorted(), [[false, undefined], [true, plan]], `${engine} ${inT3}: 기준에 대조하는 요청에는 붙이지 않는다`)
    assert.deepEqual((await turn(plan, long)).map(([, above]) => above), [undefined, undefined], engine)
    assert.deepEqual((await turn(`열쇠는 ${secret} 입니다.`, short + '!')).map(([, above]) => above), [undefined, undefined], engine)
  })))
})

test('직전 답을 모르는 앞선 판의 앱에는 그 칸을 빼고 다시 묻는다', async t => {
  const repo = fixtureRepo(), got = []
  const old = http.createServer(async (req, res) => {
    const body = JSON.parse((await req.toArray()).join(''))
    got.push('previousAnswer' in body)
    res.writeHead(got.at(-1) ? 400 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(got.at(-1) ? { ok: false, code: 'invalid_request', dispatched: false }
      : { ok: true, stage: 'review', model: 'gemini-decision-2', usage: { inputTokens: 9 }, review: { allowedStop: 0, left: 0.8, findings: [] } }))
  })
  await new Promise(resolve => old.listen(0, '127.0.0.1', resolve))
  t.after(() => old.close())
  const env = { ...repo.env, EGDESK_BRIDGE_URL: `http://127.0.0.1:${old.address().port}`, EGDESK_DEV_WIKI_DECISION: 'on' }
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  const { body } = answerReviewInput('그거 해 줘', '표를 고쳤습니다.')
  assert.equal((await createDecider({ env, store }).reviewAnswer({ ...body, previousAnswer: '표를 고칠까요?' })).left, 0.8)
  assert.deepEqual(got, [true, false])
})

test('running work raises the bar, a stop wins, and an app without the whole-reply questions falls back to the local check', async () => {
  const answer = '검토 결과를 기다립니다. 새 버전 설치는 승인 후 진행합니다. 로컬 재현 검증이 남아 있습니다.'
  const earlier = ['검증 이름은 TRACE-42로 해 줘']
  const running = { tasks: 1, crons: 0, delegated: 0 }
  const input = answerReviewInput(prompt, answer + ' LOG-42 TRACE-42', [], { earlier, background: running })
  assert.deepEqual(input.body.terms, ['LOG-42'])
  const check = async (review, { background, prompt: asked = prompt } = {}) => (await checkCompletion({ answer, prompt: asked, earlier, background, rules: [],
    decider: { reviewAnswer: async () => ({ allowedStop: 0.04, findings: [
      { kind: 'deferred', sentence: 3, probability: 0.2 }, { kind: 'delayed', sentence: 3, probability: 0.88 }, ...review.findings ?? [],
    ], ...review.value }) }, until: Date.now() + 7000 })).map(({ kind, position }) => [kind, position])
  const observed = ['delayed', 3]
  assert.deepEqual(await check({ value: { left: 0.75 } }), [['deferred', 3], observed])
  assert.deepEqual(await check({ value: { left: 0.75 } }, { background: running }), [observed])
  assert.deepEqual(await check({ value: { left: 0.9 } }, { background: running }), [['deferred', 3], observed])
  assert.deepEqual(await check({ value: { left: 0.6 } }), [observed])
  assert.deepEqual(await check({ value: { left: 0.99, allowedStop: 0.6 } }), [observed])
  assert.deepEqual(await check({ value: { left: 0.8 }, findings: [{ kind: 'handoff', sentence: 2, probability: 0.9 }] }), [['handoff', 2], observed])
  assert.deepEqual(await check({}), [['deferred', 3], observed])
  assert.deepEqual(await check({}, { prompt: '남은 일을 정리해 줘' }), [observed])
  const issues = await checkCompletion({ answer, prompt, earlier, background: undefined, rules: [], until: Date.now() + 7000,
    decider: { reviewAnswer: async () => ({ allowedStop: 0, left: 0.8, findings: [{ kind: 'deferred', sentence: 3, probability: 0.2 }] }) } })
  const result = sortReviewIssues(issues, answer, { reasons: [], continued: 0 })
  assert.deepEqual(result.issues.map(item => item.kind), ['deferred'])
  assert.equal(result.revise, false)
})

const lane = '저장을 빠르게 고쳤습니다. 이제 flush-lane-b2와 packRows3가 한 번만 돕니다.'

test('풀이 없이 쓴 안쪽 이름은 그 이름을 짚어 사용자가 아는 말로 고쳐 쓰게 한다. 사용자가 쓰거나 물은 이름, 코드를 두고 한 말의 답, 링크의 주소, 남에게 줄 글은 지나간다', async () => {
  const check = (answer, { probability = 0.35, prompt: asked = '저장이 왜 느린지 보고 고쳐 줘', earlier = [], sentence = 2, spoken } = {}) => checkCompletion({ answer, prompt: asked, earlier, spoken, background: {}, rules: [], until: Date.now() + 7000,
    decider: { reviewAnswer: async () => ({ allowedStop: 0.03, left: 0.1, findings: [{ kind: 'unexplained_name', sentence, probability }] }) } })
  const names = async (...given) => (await check(...given)).map(({ kind, position, names }) => [kind, position, names])
  const both = [['unexplained_name', 2, ['flush-lane-b2', 'packRows3']]]
  assert.deepEqual(await names(lane), both)
  assert.deepEqual(await names(lane, { probability: 0.29 }), [])
  assert.deepEqual(await names(lane, { prompt: 'flush-lane-b2가 느려. 고쳐 줘' }), [['unexplained_name', 2, ['packRows3']]])
  assert.deepEqual(await names(lane, { earlier: ['packRows3도 봐 줘', 'Flush-Lane-B2가 느려'] }), [])
  assert.deepEqual(await names(lane, { spoken: () => ['packRows3이 뭐더라', '저장이 느려'] }), [['unexplained_name', 2, ['flush-lane-b2']]], '앞선 말 여섯보다 먼저 쓴 이름')
  for (const asked of ['고친 함수 이름이 뭐야?', '어느 작업자가 고쳤어?', '`save()`가 왜 두 번 돌아?', 'save-queue.mjs 고쳐 줘', '저장하는 코드 설명해 줘']) assert.deepEqual(await names(lane, { prompt: asked }), [], asked)
  assert.deepEqual(await names(lane, { prompt: '그럼 그렇게 고쳐 줘', earlier: ['save-queue.mjs가 왜 두 번 돌아?'] }), [])
  assert.deepEqual(await names(lane, { prompt: '세 가지만 알려 줘. 코드 리뷰도 해 봐' }), both, '코드라는 말이 있어도 코드를 읽는 사람의 말은 아니다')
  assert.deepEqual(await names('저장을 빠르게 고쳤습니다. T3와 EG-Desk의 AI가 PR #42를 v17에서 봅니다.'), [])
  assert.deepEqual(await names('저장을 빠르게 고쳤습니다. 자세한 것은 [고친 내용](https://example.com/flush-lane-b2)에 있습니다.'), [])
  assert.deepEqual(await names('보낼 글입니다.\n\n> flush-lane-b2를 합쳐 주세요.'), [])
  const found = await check(lane), sort = state => sortReviewIssues(found, lane, { reasons: [], continued: 0, ...state })
  assert.match(reviewNote(sort().issues), /1문단 2번째 문장 “이제 flush-lane-b2와 packRows3가 한 번만 돕니다\.” · 사용자가 모를 수 있는 안쪽 이름을 풀이 없이.*고쳐 쓰세요.* 걸린 이름: flush-lane-b2, packRows3\./)
  assert.deepEqual([sort().revise, sort({ revised: true }).issues], [true, []])
})

for (const engine of ['Codex', 'Claude', 'Antigravity']) {
  test(engine + ' 대화에서 안쪽 이름은 한 번만 고쳐 쓰게 하고, 고쳐 쓴 답에 또 있어도 그대로 끝낸다', async t => {
    const { env } = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: leftOpen(0.02, { unexplained_name: { p2: 0.6 } }) }) })
    const session = host(fixtureRepo(), engine, env)
    const note = output => output?.reason ?? output?.hookSpecificOutput?.additionalContext
    await session.submit()
    assert.match(note(await session.stop(lane)), /걸린 이름: flush-lane-b2, packRows3\./)
    await session.tool()
    assert.equal(await session.stop('저장을 빠르게 고쳤습니다. 저장 줄(flush-lane-b2)이 한 번만 돕니다.', true), null)
  })
}

const guess = '저장이 안 되던 것을 살폈습니다. 설정 파일에 저장 자리가 빠졌을 가능성이 높습니다.'

test('짐작으로 말한 원인은 그 문장과 함께 확인하고 고쳐 답하게 한다. 많이 찾아본 답은 더 분명할 때만 짚고, 멈추라고 한 답과 이미 고쳐 쓴 답은 지나간다', async () => {
  const check = (probability, { tools, allowedStop = 0.03, left = 0.1 } = {}) => checkCompletion({ answer: guess, prompt: '왜 저장이 안 돼?', earlier: [], background: {}, rules: [], tools, until: Date.now() + 7000,
    decider: { reviewAnswer: async () => ({ allowedStop, left, findings: [{ kind: 'deferred', sentence: 1, probability: 0.1 }], ...(probability && { unchecked: { sentence: 2, probability } }) }) } })
  const kinds = async (...given) => (await check(...given)).map(({ kind, position }) => [kind, position])
  assert.deepEqual(await kinds(0.6), [['unchecked', 2]])
  assert.deepEqual(await kinds(0.5), [])
  assert.deepEqual(await kinds(0.6, { tools: 9 }), [['unchecked', 2]])
  assert.deepEqual(await kinds(0.6, { tools: 10 }), [])
  assert.deepEqual(await kinds(0.75, { tools: 10 }), [['unchecked', 2]])
  assert.deepEqual(await kinds(0.9, { allowedStop: 0.6 }), [])
  assert.deepEqual(await kinds(0.9, { left: 0.8 }), [['deferred', 1], ['unchecked', 2]])
  assert.deepEqual(await kinds(undefined), [], 'an app from before this check sends no such value')
  const found = await check(0.6), sort = state => sortReviewIssues(found, guess, { reasons: [], continued: 0, ...state })
  assert.match(reviewNote(sort().issues), /1문단 2번째 문장 “설정 파일에 저장 자리가 빠졌을 가능성이 높습니다\.” · 확인하지 않고 짐작으로.*먼저 확인하고.*고쳐 쓰세요/)
  assert.deepEqual([sort().revise, sort({ revised: true }).issues], [true, []])
  const places = (...given) => sortReviewIssues(given.map(([kind, position]) => ({ kind, paragraph: 1, position, detail: guess })), guess, { reasons: [], continued: 0 }).issues.map(({ kind }) => kind)
  assert.deepEqual(places(['unchecked', 2], ['rule', 1]), ['unchecked', 'rule'], '한 문단에 있어도 문장이 다르면 둘 다 알린다')
  assert.deepEqual(places(['unchecked', 2], ['rule', 2]), ['unchecked'], '같은 문장은 한 번만 알린다')
})

test('the rules travel in a request of their own, and one request failing leaves the other half working', async () => {
  const answer = '검토를 마쳤습니다. 로컬 재현 검증이 남아 있습니다.'
  const rules = [{ id: 'rule/carry-on', text: '남은 일이 있으면 묻지 말고 잇는다' }]
  const missed = []
  const check = async failing => {
    const given = []
    const issues = await checkCompletion({ answer, prompt, earlier: [], background: {}, rules, until: Date.now() + 7000, missed: count => missed.push(count), decider: { async reviewAnswer(body) {
      given.push(body.rules)
      if (failing === (body.rules.length ? 'rules' : 'work')) return null
      return body.rules.length ? { allowedStop: 0, findings: [{ kind: 'rule', rule: 0, sentence: 1, probability: 0.99 }] }
        : { allowedStop: 0, left: 0.7, findings: [{ kind: 'deferred', sentence: 2, probability: 0.2 }] }
    } } })
    assert.deepEqual(given, [[], [rules[0].text]])
    return issues.map(({ kind, position }) => [kind, position])
  }
  assert.deepEqual(await check(), [['deferred', 2], ['rule', 1]])
  assert.deepEqual(await check('rules'), [['deferred', 2]])
  assert.deepEqual(await check('work'), [['deferred', 2], ['rule', 1]], 'the local check stands in for the request that failed')
  assert.deepEqual(missed, [1], 'only the rules of the request that failed were not compared')
})

test('a rule broken in the middle of a long report is found, and past 200 sentences the opening and the end are kept', async t => {
  const repo = fixtureRepo()
  const { env } = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: body.questions.rule_0 ? { broken_0: 0.99, rule_0: { p90: 0.9 } } : {} }) })
  const session = host(repo, 'Codex', env)
  await session.command('SessionStart', { source: 'startup' })
  await session.submit()
  const report = n => Array.from({ length: n }, (_, i) => `${i + 1}번 화면을 고쳤습니다.`).join('\n')
  const [, rule] = /1문단 90번째 문장 “90번 화면을 고쳤습니다\.”.*적용 기준 \[([^\]]+)\]/.exec((await session.stop(report(150)))?.reason) ?? []
  assert.ok(rule)
  const store = openDevWikiStore({ env: session.env })
  t.after(() => store.close())
  assert.deepEqual(store.feedback.summary().answerChecks.byRule, { [rule]: 1 }, 'which rule was broken is counted')
  const { shown } = answerReviewInput(prompt, report(230))
  assert.deepEqual([shown.length, shown[11].position, shown[12].position, shown.at(-1).position], [200, 12, 43, 230])
})

test('결정 모델의 답을 받지 못해 대조하지 못한 기준은 대화에 알리지 않고, 몇 개인지 doctor에 보인다', async t => {
  const repo = fixtureRepo()
  let busy = true
  const { env } = await decisionBridge(t, { answer: body => { if (busy && body.questions.rule_0) throw new Error('busy'); return decisionAnswers(body) } })
  const session = host(repo, 'Claude', env)
  await session.submit()
  assert.equal(await session.stop('화면의 글자를 키웠습니다.'), null)
  const doctor = () => execFileSync(WRAPPER, ['doctor'], { cwd: repo.root, env: session.env, encoding: 'utf8' })
  const store = openDevWikiStore({ env: session.env })
  t.after(() => store.close())
  const rules = answerRuleSummaries(store, 'test-answer-review', '').length
  assert.ok(rules >= 5)
  assert.deepEqual(store.feedback.summary().answerChecks.uncompared, { answers: 1, rules })
  assert.match(doctor(), new RegExp(`대조하지 못한 기준 ${rules}개 · 답 1건`))
  busy = false
  await session.submit('글자를 더 키워 줘')
  assert.equal(await session.stop('글자를 한 단계 더 키웠습니다.', false, {}, '글자를 더 키워 줘'), null)
  assert.deepEqual(store.feedback.summary().answerChecks.uncompared, { answers: 1, rules }, '모두 대조한 답은 세지 않는다')
})

test('told to resume, a reply that stops at an old deadline is caught even when the model reads it as waiting for the person', async () => {
  const answer = '재개하라는 말씀은 확인했습니다. 이전 마감 규칙이 남아 있어 시작하지 못했습니다. 새 마감 시각만 알려 주세요.'
  const check = async (user, allowedStop = 0.03) => (await checkCompletion({ answer, prompt: user, earlier: [], background: {}, rules: [], until: Date.now() + 7000,
    decider: { reviewAnswer: async () => ({ allowedStop, left: 0.1, findings: [] }) } })).map(({ kind }) => kind)
  assert.deepEqual(await check('작업 재개'), ['deferred'])
  assert.deepEqual(await check('작업 재개', 0.9), [], 'a stop that is still in force wins')
  assert.deepEqual(await check('마감 규칙이 뭐였지?'), [])
})

test('늘 붙는 글과 사람이 정한 것은 빠짐없이 지금 판으로 대조한다. 이 대화가 받은 적 없는 결정도 들고, 열 개가 넘으면 요청을 나눠 함께 보낸다', async t => {
  const repo = fixtureRepo()
  let now = Date.UTC(2026, 11, 28)
  const store = openDevWikiStore({ env: repo.env, now: () => (now += 1000) })
  t.after(() => store.close())
  indexRepo(store, repo.root)
  const decide = (title, said) => store.recordCorrection({
    title, note: `${title} 적는다.`, area: 'process', kind: 'decision', why: '직접 정했다', readWhen: '글을 쓸 때', separate: true, userMessage: said, evidence: { kind: 'said', quote: said } })
  const page = id => store.listPages().find(one => one.id === id)
  const [minutes, first] = [['회의 자료는 세 줄', '회의록은 앞으로 석 줄이면 충분해'], ['보고는 결과부터', '보고할 땐 결론을 맨 앞에 써 줘']].map(given => decide(...given))
  const pages = store.listPages(), pinned = pages.filter(one => one.pinned)
  const give = items => { for (const { id, rev } of items) store.deliver({ sessionId: 'long', items: [{ key: id, rev }] }) }
  give([...pinned.slice(1), { id: pinned[0].id, rev: pinned[0].rev + 7 }, minutes])
  give(pages.filter(one => one.kind === 'rule' && !one.pinned).slice(0, 14))
  const said = '회의록 써 줘\n회의 자료를 열두 줄로 적었습니다.'
  let rules = answerRuleSummaries(store, 'long', said)
  assert.equal(rules.length, 10, '남은 자리는 이 대화가 최근에 받은 규칙으로 채운다')
  assert.deepEqual(rules.slice(0, pinned.length).map(rule => rule.id).sort(), pinned.map(one => one.id).sort(), '늘 붙는 글이 먼저다')
  assert.deepEqual([rules[pinned.length].id, rules[pinned.length].unseen], [minutes.id, []])
  assert.deepEqual(rules.filter(rule => rule.unseen.length).map(rule => rule.id).sort(), [pinned[0].id, first.id].sort(), '받은 판이 지금 판이 아니거나 받은 적이 없다')
  assert.equal(rules[pinned.length].text.split(page(minutes.id).summary).length, 2, '요지를 되풀이하지 않는다')

  const topics = ['색', '글꼴', '여백', '단추', '카드', '선', '표', '지도', '창', '소리', '번역'].map(name => decide(`${name}은 하나만 고른다`, `${name}은 하나만 골라 줘`))
  rules = answerRuleSummaries(store, 'long', said)
  const must = [...pinned, minutes, first, ...topics].map(one => one.id)
  assert.deepEqual([rules.length, must.filter(id => !rules.some(rule => rule.id === id)), rules[pinned.length].id], [20, [], minutes.id], '결정이 열 개를 넘어도 빠지는 것이 없다')
  rules = answerRuleSummaries(store, 'long', '지도 고쳐 줘\n지도를 두 가지로 만들어 두었습니다.')
  assert.deepEqual([rules[pinned.length].id, rules[pinned.length].unseen.map(({ id }) => id)], [topics[7].id, [topics[7].id]])

  const at = pinned.length, seen = rules.findIndex(rule => !rule.unseen.length), sizes = []
  const judge = async (rule, probability = 0.94) => (await checkCompletion({ answer: '첫 문장입니다. 기준을 어긴 문장입니다.', prompt, earlier: [], background: {}, rules, until: Date.now() + 7000,
    decider: { reviewAnswer: async asked => {
      sizes.push(asked.rules.length)
      const place = asked.rules.indexOf(rules[rule].text)
      return { allowedStop: 0.9, findings: place < 0 ? [] : [{ kind: 'rule', rule: place, sentence: 2, probability }] }
    } } })).map(({ position, rule, unseen }) => [position, rule, unseen.map(({ id }) => id)])
  assert.deepEqual(await judge(at, 0.92), [])
  assert.deepEqual(await judge(at), [[2, topics[7].id, [topics[7].id]]], '받지 못한 판이면 그 쪽도 함께 준다')
  assert.deepEqual(await judge(seen), [[2, rules[seen].id, []]], '이미 받은 글은 되풀이하지 않는다')
  const far = rules.findIndex((rule, i) => i > 9 && topics.some(({ id }) => id === rule.id))
  assert.deepEqual(await judge(far), [[2, rules[far].id, [rules[far].id]]], '답과 낱말이 멀어 둘째 요청에 든 결정도 제 이름으로 짚는다')
  assert.deepEqual(sizes.slice(-3), [0, 10, 10], '남은 일을 묻는 요청 하나와 기준 열 개씩의 요청')
  for (const i of Array(30).keys()) decide(`${i}번 서랍은 비워 둔다`, `${i}번 서랍은 비워 둬`)
  rules = answerRuleSummaries(store, 'long', said)
  assert.deepEqual([rules.length, pinned.every(({ id }) => rules.some(rule => rule.id === id)), rules[pinned.length].id], [40, true, minutes.id], '마흔이 넘으면 답에서 먼 결정부터 뺀다')
})

test('asks with an earlier explicit answer are returned once with that answer', async () => {
  for (const [engine, name] of [
    ['Claude', 'AskUserQuestion'], ['Codex', 'request_user_input'], ['Codex', 'request_user_input_async'], ['Claude', 'mcp__t3-code__tool_call'],
  ]) {
    const session = host(fixtureRepo(), engine)
    await session.submit()
    const content = '검증 포트: 7777'
    const row = engine === 'Claude' ? { type: 'user', message: { role: 'user', content } }
      : { type: 'response_item', payload: { type: 'message', role: 'user', content } }
    const tail = fs.readFileSync(session.file, 'utf8')
    fs.writeFileSync(session.file, JSON.stringify(row) + '\n' + tail)
    // Codex가 T3에서 실제로 부르는 것은 request_user_input_async이고, 물음은 title에, 고를 것은 글자로만 온다.
    const question = { questions: [name.endsWith('_async') ? { title: '검증 포트는 무엇인가요?', options: ['7777', '8888'] }
      : { header: '검증 포트', question: '검증 포트는 무엇인가요?' }] }
    const tool_input = name.endsWith('__tool_call') ? { name: 'request_user_input', arguments: question } : question
    const output = await session.command('PreToolUse', { tool_name: name, tool_input })
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny')
    assert.match(output.hookSpecificOutput.permissionDecisionReason, /사용자의 답 \([^)]*이 대화\): “검증 포트: 7777”/u)
    const again = await session.command('PreToolUse', { tool_name: name, tool_input })
    assert.equal(again?.hookSpecificOutput?.permissionDecision, undefined)
    const review = await session.stop('검증 포트는 무엇인가요?')
    assert.match(review?.reason ?? review?.hookSpecificOutput?.additionalContext ?? '', /이미 주어진 답/)
  }
})

test('무엇을 묻는지 적지 않은 물음에는 위키 표의 구분 줄을 답으로 붙이지 않는다', () => {
  const pages = [{ title: '검증 준비', summary: '검증 전에 볼 것', body: '| 이름 | 값 |\n|---|:---|\n검증 포트: 7777' }]
  assert.equal(knownQuestionNote([{ question: '골라 주세요' }, { question: '어떻게 할까요?' }], { prompt: '', pages }), '')
  assert.match(knownQuestionNote([{ question: '검증 포트는 무엇인가요?' }], { prompt: '', pages }), /= 7777$/u)
})

test('이름 없이 되묻는 답도 세 엔진의 종료 점검이 앞말과 견준다', async () => {
  const user = '카드 색은 파란색으로 고쳐 줘'
  await Promise.all(['Codex', 'Claude', 'Antigravity'].map(async engine => {
    for (const [answer, again] of [['자리를 찾았습니다.\n\n파란색과 회색 가운데 어느 쪽으로 할까요?', true], ['카드 색은 고쳤습니다. 단추 색은 파란색과 회색 가운데 어느 쪽으로 할까요?', false]]) {
      const session = host(fixtureRepo(), engine)
      await session.submit(user)
      const output = await session.stop(answer, false, {}, user)
      const note = output?.reason ?? output?.hookSpecificOutput?.additionalContext ?? ''
      assert.equal(/이미 주어진 답/.test(note), again, engine + ' ' + answer)
      if (again) assert.match(note, /2문단 1번째 문장 “파란색과 회색 가운데 어느 쪽으로 할까요\?”/)
    }
  }))
})

test('무엇이 좋은지, 어떤 걸로, 어떻게, 그대로 둘지 되묻는 답도 결정 모델 없이 세 엔진의 종료 점검이 짚고, 답한 적 없는 것은 지나간다', async () => {
  await Promise.all(['Codex', 'Claude', 'Antigravity'].flatMap(engine => [
    ['상단 바는 한 줄로 줄여', '한 줄과 두 줄 가운데 무엇이 좋으세요?', true], ['글자는 좀 더 크게', '글자를 키울까요, 그대로 둘까요?', true],
    ['검은 배경 말고 흰 배경으로 가자', '배경은 검은색과 흰색 중 어떤 걸로 할까요?', true], ['단추는 둥글게 해줘', '모서리는 어떻게 할까요?', true],
    ['단추는 둥글게 해줘', '글자 색은 어떻게 할까요?', false], ['글자는 좀 더 크게', '테두리는 어떤 걸로 할까요?', false],
    // 봐 달라는 부탁으로 끝나도 되물음은 본다.
    ['상단 바는 한 줄로 줄여. 화면을 손봐 줘', '한 줄과 두 줄 가운데 무엇이 좋으세요?', true], ['글자는 좀 더 크게. 화면 좀 봐 줘', '글자를 키울까요, 그대로 둘까요?', true], ['글자는 좀 더 크게. 화면 좀 봐 줘', '테두리는 어떤 걸로 할까요?', false],
  ].map(async ([user, question, again]) => {
    const session = host(fixtureRepo(), engine)
    await session.submit(user)
    const output = await session.stop('자리를 찾았습니다.\n\n' + question, false, {}, user)
    assert.equal(/이미 주어진 답/.test(output?.reason ?? output?.hookSpecificOutput?.additionalContext ?? ''), again, engine + ' ' + question)
  })))
})

test('copy is checked only after a supported edit; quotes and unrelated changes stay quiet', async () => {
  const repo = fixtureRepo()
  const session = host(repo, 'Claude')
  await session.submit()
  const relative = 'docs/user-guide.md'
  const absolute = path.join(repo.root, relative)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  const marker = '[편집자 메모: 공개하기 전에 문구 정리]'
  const edit = content => session.command('PostToolUse', { tool_name: 'Write', tool_input: { file_path: relative, content } })
  const quoted = `# 예시\n\n> ${marker}\n\n~~~\n${marker}\n~~~\n\n신청서를 열고 저장하세요.\n`
  fs.writeFileSync(absolute, quoted)
  assert.doesNotMatch((await edit(quoted))?.hookSpecificOutput?.additionalContext ?? '', /편집 메모/)
  fs.writeFileSync(absolute, `# 시작하기\n\n${marker}\n\n신청서를 열고 저장하세요.\n`)
  assert.match((await edit(marker))?.hookSpecificOutput?.additionalContext ?? '', /3번째 줄/)
  assert.doesNotMatch((await edit('신청서를 열고 저장하세요.'))?.hookSpecificOutput?.additionalContext ?? '', /편집 메모/)
  const agy = host(repo, 'Antigravity')
  await agy.submit()
  await agy.command('PostToolUse', { toolCall: { name: 'edit_file', args: { Path: relative, ReplacementContent: marker } } })
  const out = await agy.command('PreInvocation', { invocationNum: 1 })
  assert.match(out?.injectSteps?.[0]?.systemMessage?.systemMessage ?? '', /3번째 줄/)
})

test('operation notice follows successful foreground commands only', async () => {
  const repo = fixtureRepo()
  const session = host(repo, 'Codex')
  await session.submit()
  const command = (text, tool_response, extra = {}) =>
    session.command('PostToolUse', { tool_name: 'Bash', tool_input: { command: text, ...extra }, tool_response })
  assert.match((await command('supabase db push', { exit_code: 0 }))?.hookSpecificOutput?.additionalContext ?? '', /운영 DB와 시험 DB/)
  assert.match((await command('vercel deploy --prod', { exitCode: 0 }))?.hookSpecificOutput?.additionalContext ?? '', /시험 환경/)
  for (const result of [
    await command('supabase db push', { exit_code: 1 }),
    await command('supabase db push --dry-run', { exit_code: 0 }),
    await command('echo supabase db push', { exit_code: 0 }),
    await command('supabase db push', { exit_code: 0 }, { run_in_background: true }),
  ]) assert.equal(result, null)
})

test('a scheduled transcript row cannot reuse a previous direct request at Stop', async () => {
  const repo = fixtureRepo()
  const session = host(repo, 'Codex')
  await session.submit()
  fs.appendFileSync(session.file, JSON.stringify({
    type: 'response_item', source: 'schedule',
    payload: { type: 'message', role: 'user', content: '예약 작업을 확인하세요.' },
  }) + '\n')
  assert.equal(await session.stop('사례의 검증이 남아 있습니다.'), null)
})

test('a direct correction to the last answer is counted without decision model access', async t => {
  const repo = fixtureRepo()
  const session = host(repo, 'Claude')
  await session.submit()
  const previousAnswer = { type: 'assistant', message: { role: 'assistant', content: '범위를 다시 알려 주세요.' } }
  const correction = '범위는 이미 말했는데 왜 또 묻나요?'
  const user = { type: 'user', message: { role: 'user', content: correction } }
  fs.appendFileSync(session.file, [previousAnswer, user].map(row => JSON.stringify(row)).join('\n') + '\n')
  const note = await session.command('UserPromptSubmit', { prompt: correction })
  assert.match(note?.hookSpecificOutput?.additionalContext ?? '', /wiki_record_feedback/)
  const mcp = mcpClient(t, { env: session.env, cwd: repo.root })
  assert.equal((await mcp.call('wiki_sync', {})).data.feedback.localReactionTurns, 1)
})
