// 답 점검이 실제 대화의 모양에서 도는지 본다. 줄의 모양은 세 엔진과 T3 기록에서 잰 것이고, 글은 모두 새로 지었다.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { retiredKinds } from '../src/completion-review.mjs'
import { answerReviewHistory, isDirectText, readConversation, toolsSinceWords } from '../src/conversation.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { t3AnswerContext } from '../src/t3-answer-source.mjs'
import { WRAPPER, bytesContain, decisionAnswers, decisionBridge, fixtureRepo, t3Citation } from './helpers.mjs'

const ENGINES = ['Codex', 'Claude', 'Antigravity']
const work = '가져오기 화면을 고치고 검증까지 끝내 줘'
const left = '가져오기 화면을 고쳤습니다.\n\n사례 검증이 남아 있습니다.'
const goesOn = /이어서 마치세요/

let shared, talks = 0
/** 한 엔진의 대화 하나. 기록 파일의 줄, T3 기록, 훅 호출을 실제와 같은 차례로 만든다. 저장소와 위키 자료는 한 번 만들어 함께 쓴다. */
function conversation(engine, { inT3 = true, repo = shared ??= fixtureRepo(), env: extra = {} } = {}) {
  const session = `test-answer-turns-${++talks}`
  const env = { ...repo.env, ...extra }
  const file = path.join(env.HOME, ...{
    Codex: ['.codex', 'sessions', `rollout-${session}.jsonl`],
    Claude: ['.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`],
    Antigravity: ['.gemini', 'antigravity', 'brain', session, '.system_generated', 'logs', 'transcript_full.jsonl'],
  }[engine])
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let turn = 0, step = 0, input
  const write = (...rows) => fs.appendFileSync(file, rows.map(row => JSON.stringify(row) + '\n').join(''))
  const claude = (type, content, more = {}) => ({ parentUuid: null, isSidechain: false, promptId: `prompt-${turn}`, type, message: { role: type, content }, ...more })
  const codex = (role, text) => ({ type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } })
  const agy = (type, source, content, more = {}) => ({ step_index: step++, source, type, status: 'DONE', created_at: new Date().toISOString(), content, ...more })
  const row = {
    user: text => ({ Codex: () => codex('user', text), Claude: () => claude('user', text),
      Antigravity: () => agy('USER_INPUT', 'USER_EXPLICIT', `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-29T21:00:00+09:00.\n</ADDITIONAL_METADATA>`) })[engine](),
    answer: text => ({ Codex: () => codex('assistant', text), Claude: () => claude('assistant', [{ type: 'text', text }]),
      Antigravity: () => agy('PLANNER_RESPONSE', 'MODEL', text) })[engine](),
    tool: text => ({ Codex: () => ({ type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'call', output: text } }),
      Claude: () => claude('user', [{ tool_use_id: 'toolu_1', type: 'tool_result', content: [{ type: 'text', text }] }], { toolUseResult: { stdout: text } }),
      Antigravity: () => agy('GENERIC', 'MODEL', text) })[engine](),
    call: () => ({ Codex: () => ({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'call', input: '' } }),
      Claude: () => claude('assistant', [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} }]),
      Antigravity: () => agy('PLANNER_RESPONSE', 'MODEL', '', { tool_calls: [{ name: 'run_command', args: {} }] }) })[engine](),
    // 도는 중에 정지 단추를 누르면 남는 줄
    halted: () => ({ Codex: () => codex('user', '<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>'),
      Claude: () => claude('user', [{ type: 'text', text: '[Request interrupted by user]' }]),
      Antigravity: () => agy('PLANNER_RESPONSE', 'MODEL', '', { status: 'CANCELED' }) })[engine](),
    // 도는 중에 뜬 질문 카드와 그 답
    card: (question, answer) => ({
      Codex: () => [{ type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', call_id: 'ask', arguments: JSON.stringify({ questions: [{ id: 'q', header: '확인', question, options: [] }] }) } },
        { type: 'response_item', payload: { type: 'function_call_output', call_id: 'ask', output: JSON.stringify({ answers: { q: { answers: [answer] } } }) } }],
      Claude: () => [claude('assistant', [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [{ question, header: '확인', options: [], multiSelect: false }] } }]),
        claude('user', [{ type: 'tool_result', tool_use_id: 'toolu_q', content: `Your questions have been answered: "${question}"="${answer}".` }],
          { toolUseResult: { questions: [{ question, header: '확인', options: [], multiSelect: false }], answers: { [question]: answer } } })],
      Antigravity: () => [agy('PLANNER_RESPONSE', 'MODEL', undefined, { tool_calls: [{ name: 'ask_question', args: { questions: [{ question }] } }] }),
        agy('GENERIC', 'MODEL', `Created At: 2026-12-30T01:00:00+09:00\nCompleted At: 2026-12-30T01:00:09+09:00\nDuration: 9s\nA1: ${answer}`)],
    })[engine](),
  }
  /** 도구 결과가 수 MB 이어진 긴 차례. */
  const toolRun = (megabytes = 5) => { for (let i = 0; i < megabytes * 4; i++) write(row.tool(`시험 기록 ${i} ` + '가나다라 '.repeat(21_000))) }

  const state = path.join(env.HOME, `${session}.sqlite`)
  let db, serial = 0
  if (inT3) {
    env.EGDESK_DEV_WIKI_T3_STATE = state
    db = new DatabaseSync(state)
    db.exec(`
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, deleted_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, driver TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, ordinal INTEGER, provider_thread_id TEXT,
        status TEXT, requested_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_subagents (thread_id TEXT, origin TEXT, status TEXT);
      CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, type TEXT, status TEXT, updated_at TEXT, payload_json TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES ('${session}', NULL, '{}');
    `)
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('native', '${session}', ?, ?)`)
      .run({ Codex: 'codex', Claude: 'claudeAgent', Antigravity: 'antigravity' }[engine], JSON.stringify({ nativeThreadRef: { nativeId: session } }))
  }
  const person = { createdBy: 'user', creationSource: 'web' }
  const notice = { createdBy: 'agent', creationSource: 'server', notification: { source: { kind: 'background_task' } } }
  let ahead = 0
  const clock = (seconds = 0) => new Date(Date.now() - 60_000 + (ahead += seconds * 1000) + ++serial).toISOString()
  const running = () => db.prepare('SELECT run_id AS id FROM orchestration_v2_projection_runs ORDER BY ordinal DESC LIMIT 1').get().id
  /** T3가 글 하나를 받아 적는다. joins면 새 차례를 열지 않고 도는 차례에 합쳐진다. */
  function record(text, { run: more, ...from } = person, { joins = false, id = `message-${serial + 1}` } = {}) {
    if (!db) return
    const at = clock()
    if (!joins) {
      db.exec("UPDATE orchestration_v2_projection_runs SET status = 'completed' WHERE status = 'running'")
      db.prepare(`INSERT INTO orchestration_v2_projection_runs VALUES (?, '${session}', ?, 'native', 'running', ?, ?)`)
        .run(`run-${serial}`, serial, at, JSON.stringify({ userMessageId: id, startedAt: at, ...more }))
    }
    db.prepare(`INSERT INTO orchestration_v2_projection_messages VALUES (?, '${session}', 'user', 0, ?, ?)`).run(id, at, JSON.stringify({ ...from, runId: running(), text }))
  }
  /** 도는 차례의 상태를 바꾼다. */
  const endRun = (status, more = {}) => db.prepare('UPDATE orchestration_v2_projection_runs SET status = ?, payload_json = json_patch(payload_json, ?) WHERE run_id = ?')
    .run(status, JSON.stringify(more), running())
  /** T3가 띄운 카드 하나. */
  const putCard = (status, payload) => db.prepare(`INSERT INTO orchestration_v2_projection_turn_items VALUES (?, '${session}', ?, 'user_input_request', ?, ?, ?)`)
    .run(payload.requestId, running(), status, clock(), JSON.stringify(payload))
  const call = async (event, fields) => {
    const raw = engine === 'Antigravity'
      ? await runAntigravityHook(event, JSON.stringify({ cwd: repo.root, hookEventName: event, conversationId: session, transcriptPath: file, lastUserInput: input, ...fields }), { env })
      : await runHook(event, JSON.stringify({ cwd: repo.root, hook_event_name: event, session_id: session, transcript_path: file, ...(engine === 'Codex' && { turn_id: `turn-${turn}` }), ...fields }),
        { env: { ...env, ...(engine === 'Claude' && { CLAUDE_PROJECT_DIR: repo.root }) } })
    return raw ? JSON.parse(raw) : null
  }
  return {
    env, session, file, db, write, row, claude, toolRun, record, person, notice, endRun, putCard, clock, running,
    open: () => call('SessionStart', { source: 'startup' }),
    /** 새 차례를 여는 말. from이 사람이 아니면 T3나 엔진이 보낸 알림이다. */
    async say(text, { from = person, stored = text } = {}) {
      turn++
      input = text
      record(stored, from)
      write(row.user(text))
      return engine === 'Antigravity' ? call('PreInvocation', { invocationNum: 0 }) : call('UserPromptSubmit', { prompt: text })
    },
    async stop(answer = left, { active = false, ...fields } = {}) {
      write(row.answer(answer))
      const out = await call('Stop', engine === 'Antigravity' ? { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', continuationActive: active, ...fields }
        : { last_assistant_message: answer, stop_hook_active: active, ...fields })
      return out?.reason ?? out?.hookSpecificOutput?.additionalContext ?? ''
    },
    /** 정지 단추를 누른다. */
    halt() {
      if (db) endRun('interrupted', { completedAt: clock() })
      write(row.halted())
    },
    /** 도는 중에 뜬 카드에 답한다. T3는 물음과 답을 이어 그 차례의 말로 적는다. */
    answerCard(question, answer) {
      if (db) {
        putCard('completed', { requestId: `card-${serial}`, startedAt: clock(), questions: [{ id: '0', header: '확인', question, options: [] }], questionAnswer: { answers: { 0: answer } } })
        record(`${question}\n${answer}`, person, { joins: true, id: `async-answer:card-${serial - 2}` })
      }
      write(...row.card(question, answer))
    },
    /** 앞의 답 한 대목을 인용해 댓글을 단다. T3 기록에는 링크로 남고 엔진에는 풀린 글이 간다. */
    quote(text, comment, typed = '') {
      const more = comment === undefined ? {} : { comment }
      const link = new URLSearchParams({ text, start: 0, end: text.length, prefix: '', suffix: '', ...more })
      return this.say(t3Citation([{ text, ...more }], `[assistant-quote-1]${typed}`), { stored: `[Assistant quote](t3-citation://v1/fixture/mcp%3Afixture/message%3Afixture?${link})${typed}` })
    },
    /** 대화 목록에서 이 대화를 정리한다. 그 뒤에 온 알림은 정리를 풀고 새 차례를 연다. */
    settle(woken = false) {
      const at = clock(10)
      db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json = ?').run(JSON.stringify(
        woken ? { settledOverride: null, settledAt: null, unsettledAt: at } : { settledOverride: 'settled', settledAt: at }))
    },
    tool: () => call('PreToolUse', engine === 'Antigravity' ? { toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }
      : { tool_name: 'Bash', tool_input: { command: 'git status' } }),
    /** 하위에 일을 맡기고 그때 붙은 글을 준다. Antigravity는 다음 모델 호출에 붙는다. */
    async hand(task) {
      const input = { task, clientRequestId: 'fixture-1' } // 없으면 붙는 안내는 handed-work.test.mjs가 따로 본다.
      const out = await call('PreToolUse', engine === 'Antigravity' ? { toolCall: { name: 'mcp_t3-code_delegate_task', args: input } }
        : { tool_name: engine === 'Claude' ? 'mcp__t3-code__delegate_task' : 'mcp__t3_code_direct__delegate_task', tool_input: input })
      if (engine !== 'Antigravity') return out?.hookSpecificOutput.additionalContext ?? ''
      assert.equal(out, null)
      return (await call('PreInvocation', { invocationNum: 1 }))?.injectSteps[0].systemMessage.systemMessage ?? ''
    },
  }
}

for (const engine of ENGINES) for (const inT3 of [false, true]) {
  test(`${engine}${inT3 ? '의 T3' : ''} 대화에서 도구 결과가 5MB 이어진 긴 차례도 짧은 차례처럼 살핀다`, async () => {
    const talk = conversation(engine, { inT3 })
    await talk.say('먼저 표의 글자 크기를 맞춰 줘')
    talk.write(talk.row.answer('맞췄습니다.'))
    await talk.say(work)
    talk.toolRun()
    assert.ok(fs.statSync(talk.file).size > 5 * 1024 * 1024)
    assert.match(await talk.stop(), goesOn)
    const { prompt, earlier } = answerReviewHistory(talk.file)
    assert.deepEqual([prompt, earlier], [work, ['먼저 표의 글자 크기를 맞춰 줘']])
  })
}

test('엔진이 차례 안에 끼운 글을 새 요청으로 보지 않는다', () => {
  const claude = conversation('Claude', { inT3: false })
  claude.write(claude.row.user(work))
  const inserted = [
    claude.claude('user', 'This session is being continued from a previous conversation.', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
    claude.claude('user', [{ type: 'text', text: 'Base directory for this skill: /skills/check' }], { isMeta: true }),
    claude.claude('user', '하위 작업자에게 맡긴 글', { isSidechain: true }),
    { type: 'attachment', attachment: { type: 'queued_command', prompt: '맡긴 일이 끝났습니다.', commandMode: 'task-notification', origin: { kind: 'task-notification' } } },
  ]
  const only = { prompt: work, since: [], earlier: [], said: [work] }
  for (const row of inserted) {
    claude.write(row, claude.row.tool('도구 결과'))
    assert.deepEqual(answerReviewHistory(claude.file), only)
  }
  const codex = conversation('Codex', { inT3: false })
  codex.write(codex.row.user(work))
  for (const text of [
    '<environment_context>\n<current_date>2026-12-30</current_date>\n</environment_context>', '# AGENTS.md instructions for /repo\n\n<INSTRUCTIONS>',
    '<hook_prompt hook_run_id="stop:5:/repo/.codex/hooks.json">자동 알림: 답변 점검</hook_prompt>', '<subagent_notification>\n{"agent_id":"a"}\n</subagent_notification>',
  ]) {
    codex.write(codex.row.user(text), { type: 'compacted', payload: { message: '', replacement_history: [codex.row.user('줄인 대화').payload] } })
    assert.deepEqual(answerReviewHistory(codex.file), only, text)
  }
})

test('사람이 마지막으로 말한 뒤 도구를 쓴 횟수를 센다. 결과가 적힌 줄과 그 사이에 온 알림은 지나치고, 앞 차례의 것은 세지 않는다', () => {
  for (const engine of ENGINES) {
    const talk = conversation(engine, { inT3: false })
    const use = times => { for (let i = 0; i < times; i++) talk.write(talk.row.call(), talk.row.tool('{"type":"tool_use","tool_calls":[{')) }
    const used = (most = 10) => toolsSinceWords(talk.file, most)
    talk.write(talk.row.user('먼저 표를 맞춰 줘'))
    use(4)
    talk.write(talk.row.answer('맞췄습니다.'), talk.row.user(work))
    assert.equal(used(), 0, engine)
    use(3)
    talk.write(talk.row.user('<task-notification>\n맡긴 일이 끝났습니다.\n</task-notification>'))
    use(2)
    assert.deepEqual([used(), used(4)], [5, 4], engine)
    talk.write(...talk.row.card('어느 색으로 할까요?', '파란색으로 해 줘'))
    use(1)
    assert.equal(used(), 1, engine)
  }
  const claude = conversation('Claude', { inT3: false })
  claude.write(claude.row.user(work), { ...claude.row.call(), isSidechain: true })
  assert.deepEqual([toolsSinceWords(claude.file, 10), toolsSinceWords('/없는/기록.jsonl', 10), toolsSinceWords(undefined, 10)], [0, 0, 0])
})

test('예약한 글이 스스로 연 차례를 그 앞의 사람 요청으로 살피지 않는다', () => {
  const talk = conversation('Claude', { inT3: false })
  talk.write(talk.row.user(work), talk.row.answer('마쳤습니다.'))
  talk.write(talk.claude('user', '[10분 진행 점검] 상태를 확인하세요.', { isMeta: true, promptId: 'scheduled' }), talk.claude('user', [{ tool_use_id: 'toolu_2', type: 'tool_result', content: '결과' }], { promptId: 'scheduled' }))
  assert.deepEqual(answerReviewHistory(talk.file), { indirect: true, said: [] })
})

for (const engine of ENGINES) {
  test(`${engine}의 T3 대화는 도는 차례에 합쳐진 알림 뒤에도 살피고, T3가 모르는 요청이 시작됐으면 지나간다`, async () => {
    const joined = conversation(engine)
    await joined.say(work)
    const text = '맡긴 일 하나가 끝났습니다. 결과를 읽어 보세요.'
    joined.record(text, joined.notice, { joins: true })
    joined.write(joined.row.user(text))
    assert.match(await joined.stop(left, { lastUserInput: text }), goesOn)

    const outside = conversation(engine)
    await outside.say(work)
    outside.write(outside.row.user('T3 밖에서 바로 쓴 새 요청이야'))
    assert.equal(await outside.stop(left, { lastUserInput: 'T3 밖에서 바로 쓴 새 요청이야' }), '')
  })
}

for (const engine of ['Codex', 'Claude']) {
  test(`${engine}의 대화 기록에서 요청을 끝내 못 찾아도 T3 기록으로 살핀다`, async () => {
    const talk = conversation(engine)
    await talk.say(work)
    fs.writeFileSync(talk.file, '')
    talk.write(talk.row.tool('도구 결과'))
    assert.match(await talk.stop(), goesOn)
  })
}

for (const engine of ['Codex', 'Claude']) for (const inT3 of [false, true]) {
  test(`${engine}${inT3 ? '의 T3' : ''} 대화에서 점검이 이어서 하게 한 뒤 다른 일을 남기고 또 멈춰도 다시 살핀다`, async () => {
    const talk = conversation(engine, { inT3 })
    await talk.say(work)
    const answers = [left, '사례 검증을 마쳤습니다.\n\n화면 검증이 남아 있습니다.', '화면 검증을 마쳤습니다.\n\n문서 검증이 남아 있습니다.']
    for (const [i, answer] of answers.entries()) {
      const note = await talk.stop(answer, { active: i > 0 })
      assert.match(note, goesOn, answer)
      const noted = `<hook_prompt hook_run_id="stop:${i}:/repo/.codex/hooks.json">${note}</hook_prompt>`
      assert.equal(isDirectText(noted), false)
      talk.write(engine === 'Codex' ? talk.row.user(noted)
        : { type: 'attachment', attachment: { type: 'hook_additional_context', hookName: 'Stop', hookEvent: 'Stop', content: [note] } })
      await talk.tool()
    }
    const last = '모두 마쳤습니다. 화면에서 보기만 하면 됩니다.'
    assert.equal(await talk.stop(last, { active: true }), '')
    const { previousAnswer, earlierMessages } = readConversation({ prompt: '좋아', transcriptPath: talk.file })
    assert.deepEqual([previousAnswer, earlierMessages], [last, [work]])
  })
}

// ---- 사람이 멈춘 길 ----

const wake = '맡긴 일 하나가 끝났습니다. 결과를 읽어 보세요.'
/** 멈춘 뒤의 답과, 그 뒤 알림이 깨운 차례의 답에 모두 조용한지. 다시 시키면 도는지. */
async function staysStopped(talk, inT3, again = '이제 이어서 마저 해 줘') {
  assert.equal(await talk.stop('여기까지 하고 멈췄습니다.\n\n사례 검증이 남아 있습니다.'), '')
  if (inT3) {
    await talk.say(wake, { from: talk.notice })
    assert.equal(await talk.stop(), '', '알림이 깨운 차례')
  }
  await talk.say(again)
  assert.match(await talk.stop('이어서 고쳤습니다.\n\n사례 검증이 남아 있습니다.'), goesOn, '다시 시킨 뒤')
}

for (const engine of ENGINES) for (const inT3 of [false, true]) {
  const where = `${engine}${inT3 ? '의 T3' : ''} 대화에서`
  test(`${where} 멈추라고 말하면 다시 시킬 때까지 이어서 하라고 하지 않는다`, async () => {
    for (const words of ['여기서 멈춰 줘', '오늘은 여기까지 하자', '나머지는 내일 할게', '더 고치지 말고 기다려', '일단 여기까지. 푸시할 것은 푸시하자', '하던 거 멈추고 지금까지 한 것만 커밋해 줘']) {
      const talk = conversation(engine, { inT3 })
      await talk.say(work)
      assert.match(await talk.stop(), goesOn)
      await talk.say(words)
      await staysStopped(talk, inT3)
    }
    const talk = conversation(engine, { inT3 })
    await talk.say(work)
    await talk.say('잠시 중단')
    await talk.say('지금까지 한 것은 커밋해 줘')
    await staysStopped(talk, inT3, '이제 이어서 해 줘')
  })

  test(`${where} 멈춘 뒤에 새 일을 시키면 멈춤이 풀리고, 묻거나 조건만 정하면 남는다`, async () => {
    const stopped = /작업을 중단했습니다/, words = out => out ? JSON.stringify(out) : ''
    // 멈춘 일이 무엇이든 점검이 도는지는 독자에게 보일 글에 남은 편집 메모로 본다.
    const draft = '글을 고쳤습니다.\n\n[편집자 메모: 뒤에 그림 넣기]'
    const next = async (talk, said) => {
      await talk.say(work)
      assert.match(words(await talk.say('잠시 중단')), stopped)
      return words(await talk.say(said)) + words(await talk.tool())
    }
    for (const said of ['그럼 설정 화면의 글자를 키워 줘', 'go on', '내일 오전 9시까지 표를 고쳐 줘']) {
      const talk = conversation(engine, { inT3 })
      const note = await next(talk, said)
      assert.doesNotMatch(note, stopped, said)
      assert.match(note, /작업 중단이 해제됐습니다/, said)
      assert.match(await talk.stop(draft), /편집자 메모/, said)
      if (!inT3) continue
      assert.doesNotMatch(words(await talk.say(wake, { from: talk.notice })), stopped, '알림이 깨운 차례')
    }
    for (const said of ['왜 멈췄어?', '작업자 최대 2명으로 해', '무거운 시험은 하나씩 해', '마감은 내일 오전 9시로 바꿔', '커밋해 줘']) {
      const talk = conversation(engine, { inT3 })
      // 멈춘 채로 따로 시킨 작은 일까지 막지 않는다.
      assert.match(await next(talk, said), /작업을 중단했습니다.*하던 일과 위임을 멈추세요\. 그 뒤에 묻거나 시킨 것만 하세요/, said)
      assert.equal(await talk.stop(draft), '', said)
    }
  })

  test(`${where} 질문 카드에 멈추라고 답하면 이어서 하라고 하지 않는다`, async () => {
    for (const answer of ['여기서 멈춰 줘', '나중에 하기', '아니요']) {
      const talk = conversation(engine, { inT3 })
      await talk.say(work)
      talk.answerCard('검증까지 이어서 할까요?', answer)
      await staysStopped(talk, inT3)
    }
    const talk = conversation(engine, { inT3 })
    await talk.say(work)
    talk.answerCard('어느 표부터 고칠까요?', '아니 큰 표 말고 작은 표')
    assert.match(await talk.stop(), goesOn, '일을 고른 답은 멈춘 것이 아니다')
  })

  test(`${where} 정지 단추로 멈춘 뒤에는 이어서 하라고 하지 않는다`, async () => {
    const talk = conversation(engine, { inT3 })
    await talk.say(work)
    talk.halt()
    await talk.say('방금 어디까지 했는지 알려 줘')
    await staysStopped(talk, inT3)
  })
}

test('Codex 앱에서 답이나 파일에 단 댓글로 멈추라고 하면 이어서 하라고 하지 않는다', async () => {
  const noted = (annotation, request = '', text = '사례 검증이 남아 있습니다.') => `
# Response annotations:
Each item contains text selected from an earlier Codex response and may include a user comment. Use every selection as context and address every comment.
<response-annotations>
${JSON.stringify([{ text, ...(annotation && { annotation }) }])}
</response-annotations>

## My request for Codex:
${request}
`
  const onFile = comment => `
# Diff comments:

## User Comment 1
File: docs/plan.md
Side: R
Lines: 24
Comment:
${comment}

## My request:

`
  for (const words of [noted('여기서 멈춰 줘'), noted('', '이건 그만하고 기다려'), noted('이 줄은 뭐야?', '일단 중단'), onFile('이제 그만 고쳐')]) {
    const talk = conversation('Codex', { inT3: false })
    await talk.say(work)
    await talk.stop()
    await talk.say(words)
    await staysStopped(talk, false)
  }
  const talk = conversation('Codex', { inT3: false })
  await talk.say(work)
  await talk.say(noted('아니, 끝까지 고쳐 줘', '', '여기서 멈추겠습니다.'))
  assert.match(await talk.stop(), goesOn, '고른 답에 든 말은 사람의 말이 아니다')
  await talk.say('표도 고쳐 줘')
  assert.deepEqual(answerReviewHistory(talk.file).earlier, ['> 여기서 멈추겠습니다.\n아니, 끝까지 고쳐 줘', work])
})

for (const engine of ENGINES) {
  test(`${engine}의 T3 대화에서 정지 단추로 멈춘 뒤 알림이 깨운 차례에도 조용하고, 계속 단추를 누르면 다시 살핀다`, async () => {
    const talk = conversation(engine)
    await talk.say(work)
    talk.halt()
    for (let i = 0; i < 3; i++) {
      await talk.say(wake, { from: talk.notice })
      assert.equal(await talk.stop(), '')
    }
    await talk.say('Continue where you left off.', { stored: '',
      from: { ...talk.person, notification: { source: { kind: 'system' }, outcome: 'updated', summary: 'Resumed thread' }, run: { manualContinuationOfRunId: 'run-1' } } })
    assert.match(await talk.stop(), goesOn)
  })

  test(`${engine}의 T3 대화에서 답을 인용하고 댓글로 멈추라고 하면 이어서 하라고 하지 않는다`, async () => {
    for (const [comment, typed] of [['여기서 멈춰 줘', ''], [undefined, '\n이건 그만하고 기다려'], ['이 줄은 뭐야?', '\n일단 중단']]) {
      const talk = conversation(engine)
      await talk.say(work)
      await talk.stop()
      await talk.quote('사례 검증이 남아 있습니다.', comment, typed)
      await staysStopped(talk, true)
    }
    const talk = conversation(engine)
    await talk.say(work)
    await talk.quote('여기서 멈추겠습니다.', '아니, 끝까지 고쳐 줘')
    assert.match(await talk.stop(), goesOn, '인용한 답에 든 말은 사람의 말이 아니다')
  })

  test(`${engine}의 T3 대화를 정리하거나 보관하면 뒤늦은 알림이 깨워도 조용하다`, async () => {
    const talk = conversation(engine)
    await talk.say(work)
    talk.settle()
    assert.equal(await talk.stop(), '')
    await talk.say(wake, { from: talk.notice })
    talk.settle('알림이 깨움')
    await staysStopped(talk, false)
  })
}

test('T3 기록에서 사람이 멈춘 차례와 앱이 끊었다가 이은 차례를 가른다', () => {
  const agent = { createdBy: 'agent', creationSource: 'server' }
  const card = (talk, more) => ({ requestId: 'card', startedAt: talk.clock(), questions: [{ id: '0', question: '이어서 할까요?' }], ...more })
  const cases = {
    'T3가 다시 켜지며 끊은 차례를 스스로 이음': [undefined, (talk, first) => {
      talk.endRun('cancelled')
      talk.record('T3 Code restarted and resumed this turn', { ...talk.notice, run: { restartContinuationOfRunId: first } })
    }],
    'T3가 다시 켜지며 맡긴 일만 끊김': [undefined, talk => {
      talk.endRun('cancelled', { restartCancelledBackgroundWork: [{ kind: 'subagent', label: '화면 고치기' }] })
      talk.record(wake, talk.notice)
    }],
    '까닭 없이 취소된 차례': ['stopped', talk => { talk.endRun('cancelled'); talk.record(wake, talk.notice) }],
    '맡긴 일을 멈춤': ['stopped', talk => { talk.endRun('completed', { delegatedCompletion: { disposition: 'stopped' } }); talk.record(wake, talk.notice) }],
    '멈춘 뒤 맡긴 일이 다시 열림': ['stopped', talk => { talk.endRun('completed', { delegatedCompletion: { disposition: 'open', reopenedAfterStop: true } }); talk.record(wake, talk.notice) }],
    '차례를 되돌림': ['stopped', talk => { talk.record('색도 바꿔 줘'); talk.endRun('rolled_back'); talk.record(wake, talk.notice) }],
    '기다리던 말을 보내기 전에 거둠': [undefined, talk => { talk.record('여기서 멈춰 줘'); talk.endRun('cancelled', { startedAt: null }); talk.record(wake, talk.notice) }],
    '다음 말이 기다림': ['newer', talk => { talk.record('색도 바꿔 줘'); talk.endRun('queued') }],
    '사용량 한도가 풀려 앱이 이음': [undefined, (talk, first) => talk.record('Continue where you left off.', { ...agent, run: { usageLimitContinuationOfRunId: first } })],
    '전화에서 멈추라고 함': ['stopped', talk => talk.record('멈춰', { createdBy: 'user', creationSource: 'mobile' })],
    '전화에서 더 시킴': [undefined, talk => talk.record('표도 고쳐 줘', { createdBy: 'user', creationSource: 'mobile' })],
    '모르는 곳에서 온 사람의 말': ['unread', talk => talk.record('표도 고쳐 줘', { createdBy: 'user', creationSource: 'plugin' })],
    '그림만 보냄': ['unread', talk => talk.record('')],
    '대화를 줄이는 명령': ['notAsked', talk => talk.record('/compact')],
    '쉬는 동안 줄이게 켜 둔 명령': ['notAsked', talk => talk.record('/compact', { ...talk.person, idleCompaction: 'beforeCacheExpires' })],
    '대화를 줄인 뒤 온 알림': [undefined, talk => { talk.record('/compact'); talk.record(wake, talk.notice) }],
    '쉬는 동안 앱이 대화를 줄임': ['notAsked', talk => talk.record('/compact', { ...agent, idleCompaction: 'beforeCacheExpires' })],
    '다른 대화의 AI가 보냄': ['notAsked', talk => talk.record('[T3 Code: the agent in T3 thread "other" sent this message, not the user.]\n\n확인해 줘', { createdBy: 'agent', creationSource: 'mcp', senderThreadId: 'other' })],
    '카드를 답 없이 닫음': ['stopped', talk => talk.putCard('cancelled', card(talk))],
    '카드 대신 말로 답함': [undefined, talk => { const open = card(talk); talk.record('끝까지 고쳐 줘', talk.person, { joins: true }); talk.putCard('cancelled', open) }],
    '카드의 물음을 찾지 못함': ['unread', talk => talk.record('이어서 할까요?\n아니요', talk.person, { joins: true, id: 'async-answer:gone' })],
    '거절하며 다른 길을 시킴': [undefined, talk => talk.record('다른 방법으로 고쳐 줘', { createdBy: 'user', creationSource: 'server' }, { joins: true, id: 'approval-feedback:1' })],
    '거절하며 멈추라고 함': ['stopped', talk => talk.record('그만하고 기다려', { createdBy: 'user', creationSource: 'server' }, { joins: true, id: 'approval-feedback:1' })],
  }
  const talk = conversation('Claude')
  for (const [name, [excluded, change]] of Object.entries(cases)) {
    for (const table of ['runs', 'messages', 'turn_items']) talk.db.exec(`DELETE FROM orchestration_v2_projection_${table}`)
    talk.record(work)
    change(talk, talk.running())
    assert.equal(t3AnswerContext(talk.env, talk.session, 'claude').excluded, excluded, name)
  }
})

for (const engine of ENGINES) {
  test(`${engine}의 T3 대화에서 도는 중에 보탠 말도 읽고, 엔진에 닿지 않은 말이면 다음 차례에 맡긴다`, async () => {
    /** 도는 중에 보탠 말. Claude는 따로 된 줄에, 나머지는 보통 말처럼 적는다. */
    const add = (talk, text, arrives = true) => {
      talk.record(text, talk.person, { joins: true })
      if (arrives) talk.write(engine === 'Claude'
        ? { type: 'attachment', attachment: { type: 'queued_command', prompt: text, commandMode: 'prompt', origin: { kind: 'human' } } } : talk.row.user(text), talk.row.tool('도구 결과'))
    }
    for (const [text, arrives, expected] of [['사례 검증도 마저 끝내 줘', true, goesOn], ['사례 검증도 마저 끝내 줘', false, /^$/], ['검증은 됐고 여기서 멈춰 줘', true, /^$/]]) {
      const talk = conversation(engine)
      await talk.say(work)
      add(talk, text, arrives)
      assert.match(await talk.stop(left, { lastUserInput: arrives ? text : work }), expected, `${text} ${arrives}`)
    }
    // 보탠 말 뒤에 알림이 이어 와도 그 말은 이미 닿았다.
    const talk = conversation(engine)
    await talk.say(work)
    add(talk, '사례 검증도 마저 끝내 줘')
    talk.record(wake, talk.notice, { joins: true })
    talk.write(talk.row.user(wake))
    assert.match(await talk.stop(left, { lastUserInput: wake }), goesOn)
  })

  test(`${engine}의 T3 대화에서 그림을 붙인 말과 엔진의 표를 붙여 넣은 말도 살핀다`, async () => {
    // T3는 붙인 파일의 자리를 말 끝에 더해 엔진에 보내고, 제 기록에는 말만 남긴다.
    const attached = '\n\n[Attached image "image.png" is saved at: /tmp/attachments/image.png]'
    const opened = conversation(engine)
    await opened.say(work + attached, { stored: work })
    assert.match(await opened.stop(), goesOn)

    const joined = conversation(engine)
    await joined.say(work)
    joined.record('여기도 맞춰 줘', joined.person, { joins: true })
    joined.write(engine === 'Claude' ? { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt',
      prompt: [{ type: 'image', source: {} }, { type: 'text', text: '여기도 맞춰 줘' + attached }] } } : joined.row.user('여기도 맞춰 줘' + attached), joined.row.tool('도구 결과'))
    assert.match(await joined.stop(left, { lastUserInput: '여기도 맞춰 줘' + attached }), goesOn)

    const pasted = conversation(engine)
    await pasted.say(`${work}\n\n어제 본 글이야\n> <SYSTEM_MESSAGE>\n> <USER_REQUEST>`)
    assert.match(await pasted.stop(), goesOn)
  })
}

for (const engine of ENGINES) for (const inT3 of [false, true]) {
  test(`${engine}${inT3 ? '의 T3' : ''} 대화에서 찾아보지 않고 짐작한 원인을 그 문장과 함께 알리고, 도구를 열 번 쓴 뒤의 어렴풋한 짐작은 지나간다`, async t => {
    const { env } = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { unchecked: { p2: 0.8 }, rests_on: { guessed: 0.5 }, unchecked_ko: 0.6 } }) })
    const talk = conversation(engine, { inT3, env })
    const reply = async (asked, times) => {
      await talk.say(asked)
      for (let i = 0; i < times; i++) talk.write(talk.row.call(), talk.row.tool('찾아본 것'))
      return talk.stop(`${asked.slice(0, -1)} 살폈습니다. 설정 파일에 저장 자리가 빠졌을 가능성이 높습니다.`)
    }
    assert.match(await reply('왜 저장이 안 돼?', 2), /1문단 2번째 문장 “설정 파일에 저장 자리가 빠졌을 가능성이 높습니다\.” · 확인하지 않고 짐작으로/)
    assert.equal(await reply('표는 왜 비어 있어?', 10), '')
  })
}

for (const engine of ENGINES) for (const inT3 of [false, true]) {
  test(`${engine}${inT3 ? '의 T3' : ''} 대화에서 하지 말라고 한 말은 일을 맡기기 직전에 그대로 다시 알리고, 달라진 뒤에는 알리지 않는다`, async () => {
    const task = '설정 화면의 글자를 정리해 주세요.'
    for (const [said, allowed] of [['당분간은 손대지 마', '이제 고쳐도 돼'], ['배포는 아직 하지 마', '이제 배포해도 돼']]) {
      const quoted = `사용자가 앞서 "${said}"라고 했습니다. 그 뒤에 달라진 말이 없으면 맡긴 일에도 지켜지게 하세요.`
      const talk = conversation(engine, { inT3 })
      await talk.say(work)
      assert.equal(await talk.hand(task), '')
      await talk.say(said)
      assert.equal(await talk.hand(`${task} 사용자 말: ${said}`), '', '맡기는 글에 이미 적었다')
      assert.equal(await talk.hand(task), quoted)
      assert.equal(await talk.hand(task), '', '한 차례에는 한 번만')
      await talk.say('왜 그런 거야?')
      assert.equal(await talk.hand(task), quoted)
      await talk.say(allowed)
      assert.equal(await talk.hand(task), '')
      assert.equal(bytesContain(talk.env.EGDESK_DATA_DIR, said), false, '사람의 말은 저장하지 않는다')
    }
  })
}

// ---- 점검이 도는지 보는 셈 ----

test('살핀 차례와 지나간 까닭을 엔진별로 센다. 맡긴 일을 기다리는 차례도 살핀 것으로 세고 대화 글은 남기지 않는다', async () => {
  const repo = fixtureRepo()
  const counts = () => {
    const store = openDevWikiStore({ env: repo.env })
    try { return store.feedback.summary().answerChecks } finally { store.close() }
  }
  const talk = (engine, inT3 = true) => conversation(engine, { repo, inT3 })

  for (const engine of ENGINES) {
    const waiting = talk(engine)
    await waiting.say(work)
    waiting.db.prepare('INSERT INTO orchestration_v2_projection_subagents VALUES (?, ?, ?)').run(waiting.session, 'app_owned', 'running')
    assert.equal(await waiting.stop('화면을 맡겼습니다. 끝나면 이어서 확인하겠습니다.'), '')
  }
  const claude = talk('Claude')
  await claude.say('여기서 멈춰 줘')
  await claude.stop()
  await claude.say('지금은 상태만 알려 줘')
  await claude.stop()
  await claude.say('이어서 해 줘')
  await claude.say('[T3 Code: the agent in T3 thread "other" sent this message, not the user.]\n\n확인해 줘', { from: { createdBy: 'agent', creationSource: 'mcp', senderThreadId: 'other' } })
  await claude.stop()
  const codex = talk('Codex')
  await codex.say(work)
  codex.record('색도 바꿔 줘')
  codex.endRun('queued')
  await codex.stop()
  const outside = talk('Codex', false)
  await outside.say(work)
  fs.writeFileSync(outside.file, '')
  await outside.stop()

  const { checked, flagged, skipped, byEngine } = counts()
  assert.deepEqual([checked, flagged], [3, 0])
  assert.deepEqual(skipped, { stopped: 1, notAsked: 1, newer: 1, answerOnly: 1, unread: 1, failed: 0 })
  assert.deepEqual(byEngine, { codex: { checked: 1, skipped: 2 }, claude: { checked: 1, skipped: 3 }, antigravity: { checked: 1, skipped: 0 } })
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, '끝나면 이어서 확인'), false)
  const report = execFileSync(WRAPPER, ['doctor'], { cwd: repo.root, env: repo.env, encoding: 'utf8' })
  assert.match(report, /지나간 차례 5건 · 사용자가 멈춤 1, 사람이 시키지 않음 1, 다음 말이 와 있음 1, 답만 바람 1/)
  assert.match(report, /Claude Code · 살핌 1건, 지나감 3건/)
})

// 물음의 바탕이 된 결정은 라이브 위키에 있는 번호로 묶는다. 같은 요청 번호로 남기면 같은 번호의 쪽이 된다.
const CARRY_ON = { requestId: 'kept-20261224-28-04', id: 'note/99e917816df8', title: '남은 일이 있으면 묻지 말고 잇는다', said: '남은 일이 있으면 묻지 말고 이어서 해' }
const CHECK_FIRST = { requestId: 'kept-20261224-28-03', id: 'note/f7907714a961', title: '지금 상태는 문서 말고 직접 확인한다', said: '짐작하지 말고 직접 확인하고 말해 줘' }
const decided = (store, { title, said, requestId }, more = {}) => store.recordCorrection({ title, note: `${title}.`, area: 'process', kind: 'decision', readWhen: '답을 끝맺을 때', why: '직접 정했다',
  userMessage: said, evidence: { kind: 'said', quote: said }, separate: true, ...(requestId && { requestId }), ...more })

for (const engine of ENGINES) {
  test(`${engine} 대화의 종료 점검은 사람이 거뒀거나 말로 바꾼 결정에 바탕을 둔 물음으로는 다시 시키지 않는다`, async t => {
    /** 결정이 이렇게 된 저장소에서 남은 일을 두고 끝낸 답에 붙는 글 */
    const ending = async change => {
      const talk = conversation(engine, { repo: fixtureRepo() })
      const store = openDevWikiStore({ env: talk.env })
      t.after(() => store.close())
      change?.(store)
      await talk.say(work)
      return talk.stop()
    }
    const kept = store => { const page = decided(store, CARRY_ON); assert.equal(page.id, CARRY_ON.id); return page }
    assert.match(await ending(), goesOn, '그 결정이 있은 적 없는 저장소')
    assert.match(await ending(kept), goesOn, '결정이 서 있다')
    assert.match(await ending(store => decided(store, { ...CARRY_ON, requestId: undefined, said: '남은 일은 묻지 말고 잇고 배포만 물어봐' },
      { note: '남은 일이 있으면 묻지 말고 잇는다. 배포는 먼저 묻는다.', targetId: kept(store).id, baseRev: 1 })), goesOn, '덧붙인 말은 결정을 바꾸지 않는다')
    assert.match(await ending(store => store.recordCorrection({ title: 'AI가 본 것', note: '남은 일은 묻고 잇는 편이 낫다.', area: 'process', kind: 'decision', readWhen: '답을 끝맺을 때', why: '일하다 보았다',
      evidence: { kind: 'code', path: 'AGENTS.md' }, targetId: kept(store).id })), goesOn, 'AI가 단 정정은 사람의 말이 아니다')

    assert.equal(await ending(store => decided(store, { title: '남은 일 결정을 거둠', said: '남은 일은 이어서 하라던 건 이제 취소할게' },
      { directive: { source: 'user', action: 'withdraw', previousId: kept(store).id } })), '', '거뒀다')
    assert.equal(await ending(store => decided(store, { title: '남은 일은 먼저 묻고 잇는다', said: '이제는 남은 일이 있어도 나한테 먼저 물어봐' },
      { targetId: kept(store).id, baseRev: 1 })), '', '말로 바꿨다')
    assert.equal(await ending(store => decided(store, { title: '오늘은 남은 일을 먼저 묻는다', said: '오늘까지만 남은 일은 나한테 먼저 물어봐' },
      { targetId: kept(store).id, baseRev: 1 })), '', '기한을 두고 정정을 달았다')
    for (const remove of [true, false]) assert.equal(await ending(store => store.closeElsewhere(kept(store).id, { remove })), '', '다른 컴퓨터에서 거뒀다')
  })
}

test('짐작과 작성 지시를 짚는 물음도 저마다의 바탕을 따르고, 하나를 거둬도 다른 물음은 남는다', async t => {
  const { env } = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { unchecked: { p2: 0.9 }, rests_on: { guessed: 0.9 }, unchecked_ko: 0.9, draft: { p1: 0.97 } } }) })
  const kinds = async change => {
    const talk = conversation('Codex', { repo: fixtureRepo(), env })
    await talk.open()
    const store = openDevWikiStore({ env: talk.env })
    t.after(() => store.close())
    change?.(store)
    await talk.say('왜 저장이 안 되는지 안내문으로 써 줘')
    const note = await talk.stop('신입도 알기 쉽게 적습니다. 설정 파일에 저장 자리가 빠졌을 가능성이 높습니다.')
    return [/확인하지 않고 짐작으로/.test(note), /작성 지시가 남았는지/.test(note)]
  }
  assert.deepEqual(await kinds(), [true, true])
  assert.deepEqual(await kinds(store => decided(store, { title: '직접 확인 결정을 거둠', said: '직접 확인하라던 건 이제 취소할게' },
    { directive: { source: 'user', action: 'withdraw', previousId: decided(store, CHECK_FIRST).id } })), [false, true])
  assert.deepEqual(await kinds(store => decided(store, { title: '안내문에 쓰는 이의 조건을 적는다', said: '안내문에는 쓰는 이가 지킬 조건도 함께 적어 줘' },
    { kind: 'rule', targetId: 'rule/reader-first-writing' })), [true, false])
})

test('풀이 없이 쓴 이름을 짚는 물음도 직접 확인하라는 결정을 거두면 함께 멈춘다', t => {
  const store = openDevWikiStore({ env: fixtureRepo().env })
  t.after(() => store.close())
  const { id } = decided(store, CHECK_FIRST)
  assert.equal(retiredKinds(store).has('unexplained_name'), false)
  decided(store, { title: '직접 확인 결정을 거둠', said: '직접 확인하라던 건 이제 취소할게' }, { directive: { source: 'user', action: 'withdraw', previousId: id } })
  assert.equal(retiredKinds(store).has('unexplained_name'), true)
})

const given = out => out?.injectSteps?.[0].systemMessage.systemMessage ?? out?.hookSpecificOutput?.additionalContext ?? ''
for (const engine of ENGINES) {
  test(`${engine} 대화에서 종료 점검이 보인 기준 글은 받은 글이 되어, 다음 말에 되풀이되지 않고 거두면 거뒀다고 알린다`, async t => {
    let broken
    const { env } = await decisionBridge(t, { answer: body => {
      const at = Object.entries(JSON.parse(body.input).rules ?? {}).find(([, text]) => text.includes(broken))?.[0].slice(1)
      return decisionAnswers(body, { weights: at ? { [`broken_${at}`]: 0.99, [`rule_${at}`]: { p1: 0.9 } } : {} })
    } })
    const talk = conversation(engine, { repo: fixtureRepo(), env })
    const store = openDevWikiStore({ env: talk.env })
    t.after(() => store.close())
    const decide = (title, more = {}, said = `${title}. 앞으로 늘 지켜 줘`) => store.recordCorrection({ title, note: `${title}.`, area: 'design', kind: 'rule', readWhen: '표를 만들 때', why: '직접 정했다',
      userMessage: said, evidence: { kind: 'said', quote: said }, separate: true, ...more })
    const first = decide('표의 금액은 천 단위로 끊는다')
    assert.match(given(await talk.open()), /천 단위로 끊는다/)
    await talk.say(work)

    // 열린 대화가 받은 기준에, 다른 대화에서 사람의 새 말이 붙는다.
    decide(broken = '표의 금액은 만 단위로 끊는다', { targetId: first.id, baseRev: first.rev })
    const changed = await talk.stop('표의 금액을 1234567원으로 적었습니다.')
    assert.ok(changed.includes(`[${first.id}]`) && changed.includes(broken), changed)
    assert.ok(!given(await talk.say('제목 줄도 굵게 해 줘')).includes(broken), '방금 읽은 글이다')

    // 처음 생긴 기준도 같다. 거두면 더는 따르지 않는다고 알린다.
    const second = decide(broken = '표 아래에는 빈 줄을 두지 않는다')
    assert.ok((await talk.stop('표 아래에 빈 줄을 넣었습니다.')).includes(broken))
    assert.ok(!given(await talk.say('고마워. 표 옆 글도 줄여 줘')).includes(broken))
    decide(broken, { directive: { source: 'user', action: 'withdraw', previousId: second.id } }, '표 아래 빈 줄은 이제 넣어도 돼')
    assert.match(given(await talk.say('표 옆 글을 한 줄로 해 줘')), /표 아래에는 빈 줄을 두지 않는다」 글은 그 뒤에 사람이 거뒀어요/)
  })
}
