// 사용자가 이미 답한 것을 AI가 다시 묻지 않는다. 세 엔진의 실제 훅 명령으로, 질문 카드가 뜨기 직전에 무엇이 돌아오는지 본다.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { storagePaths } from '../src/schema.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, mcpClient, optionFor, t3Record, WRAPPER } from './helpers.mjs'
import { talks } from './team-talks.mjs'

const repo = fixtureRepo()
const DRIVER = { Claude: 'claudeAgent', Codex: 'codex', Antigravity: 'antigravity' }
const ENGINES = Object.keys(DRIVER)
const iso = at => new Date(at).toISOString()
const minutesAgo = n => Date.now() - n * 60_000
let serial = 0

/** 엔진 하나의 대화. T3 기록에 사람이 한 말과 카드를 넣고, 그 엔진이 실제로 부르는 훅 명령을 부른다. t3가 false면 T3 밖의 대화다. */
function talk(t, engine, { env: more = {}, t3 = true } = {}) {
  // 여러 대화가 위키 하나를 함께 쓰므로 T3의 대화 번호도 서로 다르게 준다.
  const native = `talk-${++serial}`, mine = `thread-${native}`, dir = path.join(repo.dir, native)
  fs.mkdirSync(dir)
  const { db, person: speak, env: state } = t3Record(t, dir, DRIVER[engine], { native, thread: mine, start: minutesAgo(60) })
  // 도우미의 표에는 질문 카드가 쓰는 칸이 없다.
  db.exec(`
    ALTER TABLE orchestration_v2_projection_threads ADD COLUMN title TEXT;
    ALTER TABLE orchestration_v2_projection_threads ADD COLUMN project_id TEXT;
    ALTER TABLE orchestration_v2_projection_threads ADD COLUMN updated_at TEXT;
    ALTER TABLE orchestration_v2_projection_turn_items ADD COLUMN status TEXT;
    CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, status TEXT);
    CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT, deleted_at TEXT);`)
  for (const [id, root] of [['ours', repo.root], ['theirs', path.join(repo.dir, 'other')]]) db.prepare('INSERT INTO projection_projects VALUES (?, ?, NULL)').run(id, root)
  db.prepare("UPDATE orchestration_v2_projection_threads SET project_id = 'ours', title = '이 대화', updated_at = ?").run(iso(Date.now()))
  // 종료 점검은 차례를 연 말이 무엇인지 차례의 칸에서 읽는다.
  const person = text => { speak(text); db.exec("UPDATE orchestration_v2_projection_runs SET payload_json = json_object('userMessageId', replace(run_id, '-run-', '-message-'), 'startedAt', requested_at)") }
  const env = { ...repo.env, ...(t3 ? state : { EGDESK_DEV_WIKI_T3_STATE: path.join(dir, 'none.sqlite') }), ...more }
  const file = engine === 'Codex' ? path.join(env.HOME, '.codex', 'sessions', `rollout-${native}.jsonl`)
    : engine === 'Claude' ? path.join(env.HOME, '.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/g, '-'), `${native}.jsonl`)
      : path.join(env.HOME, '.gemini', 'antigravity', 'brain', native, '.system_generated', 'logs', 'transcript_full.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '')
  const agy = engine === 'Antigravity'
  const hook = (event, fields) => new Promise((resolve, reject) => {
    const child = spawn(WRAPPER, [agy ? 'hook-agy' : 'hook', event], { env, cwd: repo.root })
    const out = { stdout: '', stderr: '' }
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', data => { out[name] += data })
    child.on('close', code => { try { assert.deepEqual([code, out.stderr], [0, '']); resolve(out.stdout ? JSON.parse(out.stdout) : {}) } catch (error) { reject(error) } })
    child.stdin.end(JSON.stringify(agy ? { hookEventName: event, conversationId: native, workspacePaths: [repo.root], transcriptPath: file, lastUserInput: '이어서 해 줘', ...fields }
      : { hook_event_name: event, session_id: native, cwd: repo.root, transcript_path: file, ...(engine === 'Codex' && { turn_id: 'one' }), ...fields }))
  })
  const tool = (name, input) => hook('PreToolUse', agy ? { toolCall: { name, args: input } } : { tool_name: name, tool_input: input })
  /** 질문 카드를 부른다. returned는 카드 대신 돌아온 글, note는 카드가 뜨고 붙는 글이다. */
  const ask = async (questions, name = { Claude: 'AskUserQuestion', Codex: 'request_user_input_async', Antigravity: 'ask_question' }[engine]) => {
    const input = { questions: [questions].flat().map(({ question, options = [] }) => (engine === 'Codex' ? { title: question, options }
      : { header: '확인', question, options: options.map(label => ({ label, description: label })) })) }
    const out = await tool(name, name.endsWith('tool_call') ? { name: 'request_user_input', arguments: input } : input)
    const given = agy ? { permissionDecision: out.decision, permissionDecisionReason: out.reason } : out.hookSpecificOutput ?? {}
    assert.ok([undefined, 'deny'].includes(given.permissionDecision))
    return { returned: given.permissionDecision ? given.permissionDecisionReason : '', note: given.additionalContext ?? '' }
  }
  const other = (thread, { title = '다른 대화', project = 'ours', side = false, days = 0 } = {}) => {
    const at = iso(Date.now() - days * 86_400_000), payload = side ? { lineage: { sideChat: { parentThreadId: mine } } } : {}
    db.prepare('INSERT INTO orchestration_v2_projection_threads (thread_id, payload_json, title, project_id, updated_at) VALUES (?, ?, ?, ?, ?)').run(thread, JSON.stringify(payload), title, project, at)
    return thread
  }
  const card = (question, answer, { thread = mine, options = [], at = minutesAgo(30) } = {}) => {
    const request = `runtime-request:${++serial}`
    db.prepare("INSERT INTO orchestration_v2_projection_turn_items (thread_id, type, status, updated_at, payload_json) VALUES (?, 'user_input_request', ?, ?, ?)")
      .run(thread, answer === undefined ? 'waiting' : 'completed', iso(at), JSON.stringify({ requestId: request, startedAt: iso(at), questions: [{ id: '0', header: '확인', question, options: options.map(label => ({ label, description: label })) }],
        ...(answer !== undefined && { questionAnswer: { requestId: request, questionTextById: { 0: question }, answers: { 0: answer } } }) }))
    db.prepare('INSERT INTO orchestration_v2_projection_runtime_requests VALUES (?, ?)').run(request, answer === undefined ? 'pending' : 'resolved')
    return (reply, when = Date.now()) => { // 떠 있던 카드에 답하거나(글) 답 없이 닫는다(null)
      db.prepare("UPDATE orchestration_v2_projection_runtime_requests SET status = 'resolved' WHERE runtime_request_id = ?").run(request)
      db.prepare(`UPDATE orchestration_v2_projection_turn_items SET status = 'completed', updated_at = ?, payload_json = json_set(payload_json, '$.questionAnswer', json(?)) WHERE json_extract(payload_json, '$.requestId') = ?`)
        .run(iso(when), JSON.stringify({ requestId: request, questionTextById: { 0: question }, answers: reply === null ? {} : { 0: reply } }), request)
    }
  }
  /** 부탁(prompt)을 받아 답하고 차례를 끝낸다. 종료 점검이 AI에게 하는 말을 돌려준다. */
  const finish = async (prompt, answer) => {
    person(prompt)
    const row = agy ? { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 0, created_at: iso(minutesAgo(1)), content: `<USER_REQUEST>${prompt}</USER_REQUEST>` }
      : engine === 'Codex' ? { type: 'response_item', payload: { type: 'message', role: 'user', content: prompt } } : { type: 'user', message: { role: 'user', content: prompt } }
    fs.writeFileSync(file, JSON.stringify(row) + '\n')
    await hook(agy ? 'PreInvocation' : 'UserPromptSubmit', agy ? { invocationNum: 0, lastUserInput: prompt } : { prompt })
    if (agy) fs.appendFileSync(file, JSON.stringify({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1, created_at: iso(Date.now() + 500), content: answer }) + '\n')
    const out = await hook('Stop', agy ? { fullyIdle: true, terminationReason: 'NO_TOOL_CALL', continuationActive: false, lastUserInput: prompt } : { last_assistant_message: answer, stop_hook_active: false })
    return out.reason ?? out.hookSpecificOutput?.additionalContext ?? ''
  }
  /** 사람이 부탁한 때에 AI가 받는 글. */
  const start = async prompt => {
    person(prompt)
    if (agy) {
      fs.writeFileSync(file, JSON.stringify({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 2 * ++serial, created_at: iso(Date.now()), content: `<USER_REQUEST>${prompt}</USER_REQUEST>` }) + '\n')
      return (await hook('PreInvocation', { invocationNum: 0, lastUserInput: prompt })).injectSteps?.map(step => step.systemMessage.systemMessage).join('\n') ?? ''
    }
    return (await hook('UserPromptSubmit', { prompt })).hookSpecificOutput?.additionalContext ?? ''
  }
  /** 카드 다음에 AI가 받는 글. Antigravity는 도구 앞에서 글을 붙이지 못해 다음 모델 호출에 싣는다. */
  const next = async () => (agy ? (await hook('PreInvocation', { invocationNum: 3 })).injectSteps?.map(step => step.systemMessage.systemMessage).join('\n') ?? '' : '')
  return { env, engine, file, hook, tool, ask, next, start, person, card, other, finish }
}
/** 사용자가 터미널에서 연 대화에서 한 말(said)로 정한 것을 위키에 남기고 그 쪽의 이름을 준다. */
const decide = async (t, title, note, said) => {
  const file = path.join(repo.env.HOME, '.codex', 'sessions', 'rollout-decided-in-terminal.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, JSON.stringify({ timestamp: iso(Date.now()), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: said }] } }) + '\n')
  return (await mcpClient(t, { env: repo.env, cwd: repo.root }).call('wiki_record_correction',
    { area: 'desk', kind: 'decision', title, note, readWhen: title, why: '사람이 정했다', evidence: { kind: 'said', quote: said }, userMessage: said })).data.id
}

const COLOR = { question: '카드 색은 어느 쪽으로 할까요?', options: ['파란색', '회색'] }
const PORT = { question: '로컬 서버 포트는 몇 번으로 열까요?', options: ['7788', '8899'] }

/** 결정 모델이 물음마다 이렇게 읽었다고 답한다. pick은 said 가운데 답으로 고를 말, same은 같은 것을 묻는 떠 있는 카드다. */
const reads = (...rows) => body => {
  const { said = {}, waiting = {} } = JSON.parse(body.input)
  const weights = {}
  const key = (list, part) => Object.keys(list).find(name => JSON.stringify(list[name]).includes(part)) ?? 'none'
  for (const [i, { pick, settled = pick ? 0.95 : 0, permission = 0, same }] of rows.entries()) {
    weights[`answer_${i}`] = { [pick ? key(said, pick) : 'none']: 0.95 }
    for (const name of ['settled', 'told', 'told_ko']) weights[`${name}_${i}`] = settled
    weights[`permission_${i}`] = permission
    weights[`same_${i}`] = { [same ? key(waiting, same) : 'none']: 0.95 }
  }
  return decisionAnswers(body, { weights })
}

test('편하게 한 말에 답이 있으면 세 엔진 모두 카드 대신 그 답을 돌려주고, 같은 카드를 다시 부르면 그대로 띄운다', async t => {
  await Promise.all([['Claude'], ['Codex'], ['Antigravity'], ['Claude', 'mcp__t3-code__tool_call'], ['Antigravity', 'mcp_t3-code_tool_call']].map(async ([engine, name]) => {
    const session = talk(t, engine)
    session.person('카드 색은 파란색으로 고쳐 줘')
    const { returned, note } = await session.ask(COLOR, name)
    assert.match(returned, /^이 질문 카드는 사용자에게 띄우지 않았습니다\. 사용자가 이미 답한 물음입니다\. 고장이나 거절이 아닙니다\.\n- AI의 물음: “카드 색은 어느 쪽으로 할까요\?”\n {2}사용자의 답 \(\d+\/\d+ \d\d:\d\d, 이 대화\): “카드 색은 파란색으로 고쳐 줘”\n사용자의 답대로 이어서 하세요\./, engine)
    assert.equal(note, '')
    assert.deepEqual(await session.ask(COLOR, name), { returned: '', note: '' }, engine)
  }))
})

test('다른 프로세스가 위키 색인에 오래 쓰고 있어도 이미 답한 카드는 뜨지 않고, 같은 카드를 다시 부르면 그대로 띄운다', async t => {
  const sessions = ENGINES.map(engine => talk(t, engine))
  await Promise.all(sessions.map(session => session.start('카드 색은 파란색으로 고쳐 줘')))
  const lock = new DatabaseSync(storagePaths(repo.env).indexPath)
  t.after(() => lock.close())
  lock.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE')
  await Promise.all(sessions.map(async session => {
    const at = performance.now()
    assert.match((await session.ask(COLOR)).returned, /“카드 색은 파란색으로 고쳐 줘”/, session.engine)
    assert.ok(performance.now() - at < 4900, session.engine) // 엔진은 도구 앞 훅을 5초에 끊는다.
  }))
  lock.exec('ROLLBACK')
  for (const session of sessions) assert.deepEqual(await session.ask(COLOR), { returned: '', note: '' }, session.engine)
})

test('가장 나중에 한 말이 이기고, 거둔 답과 다시 물어보라고 한 것은 그대로 띄운다', async t => {
  await Promise.all([
    [['카드 색은 파란색으로 고쳐 줘', '아니다 카드 색은 회색으로 해 줘'], /“아니다 카드 색은 회색으로 해 줘”/],
    [['카드 색은 파란색으로 고쳐 줘', '카드 색은 아까 말한 거 취소할게'], null],
    [['카드 색은 파란색으로 고쳐 줘', '시안이 나오면 색은 다시 물어봐 줘'], null],
    [['검증 포트: 7777', '검증 포트는 다시 정하자'], null, { question: '검증 포트는 무엇인가요?' }],
  ].map(async ([said, expected, card = COLOR]) => {
    const session = talk(t, 'Codex')
    for (const text of said) session.person(text)
    const { returned, note } = await session.ask(card)
    if (expected) assert.match(returned, expected)
    else assert.deepEqual([returned, note], ['', ''], said.at(-1))
  }))
})

test('돌려준 뒤에 사용자가 새로 답했으면 그 답으로 한 번 더 돌려준다', async t => {
  const session = talk(t, 'Claude')
  session.person('카드 색은 파란색으로 고쳐 줘')
  assert.match((await session.ask(COLOR)).returned, /파란색으로 고쳐 줘/)
  assert.equal((await session.ask(COLOR)).returned, '')
  session.card(COLOR.question, '회색', { options: COLOR.options, at: Date.now() + 1000 })
  assert.match((await session.ask(COLOR)).returned, /이 대화, AI가 “카드 색은 어느 쪽으로 할까요\?”라고 물은 카드\): “회색”/)
  assert.equal((await session.ask(COLOR)).returned, '')
})

test('다른 대화의 답은 카드를 막지 않고 언제 어느 대화에서 무엇이라고 답했는지만 알리고, 다른 프로젝트와 곁가지 대화, 개인 정보가 든 답은 옮기지 않는다', async t => {
  await Promise.all(ENGINES.map(async engine => {
    const session = talk(t, engine)
    session.person('이어서 해 줘')
    session.card(PORT.question, '7788', { thread: session.other('thread-two', { title: '훅 정리' }) })
    const { returned, note } = await session.ask(PORT)
    assert.equal(returned, '', engine)
    assert.match(note || await session.next(), /이미 답한 것이 있습니다[\s\S]*사용자의 답 \(\d+\/\d+ \d\d:\d\d, 다른 대화 「훅 정리」, AI가 “로컬 서버 포트는 몇 번으로 열까요\?”라고 물은 카드\): “7788”/, engine)
    assert.deepEqual(await session.ask(PORT), { returned: '', note: '' }, engine)
  }))
  await Promise.all([['다른 프로젝트', { project: 'theirs' }], ['곁가지 대화', { side: true }], ['보름 넘은 답', { days: 16 }]].map(async ([name, more], i) => {
    const session = talk(t, ENGINES[i % 3])
    session.person('이어서 해 줘')
    session.card(PORT.question, '7788', { thread: session.other('thread-two', more), ...(more.days && { at: Date.now() - more.days * 86_400_000 }) })
    assert.deepEqual(await session.ask(PORT), { returned: '', note: '' }, name)
    assert.doesNotMatch(await session.next(), /7788/, name)
  }))
  const session = talk(t, 'Claude')
  session.card(PORT.question, `7788, 결과는 ${['someone', 'example.com'].join('@')} 로`, { thread: session.other('thread-two') })
  assert.deepEqual(await session.ask(PORT), { returned: '', note: '' })
})

const MAP = { question: '미니맵은 어디에 둘까요?', options: ['왼쪽 아래', '오른쪽 위'] }

test('다른 대화에서 답한 카드라도 물음과 보기가 글자까지 같으면 한 번 돌려주고, 하나라도 다르거나 허락을 묻는 카드면 그대로 띄운다', async t => {
  const tenDays = Date.now() - 10 * 86_400_000
  const answered = (session, { question, options }, answer) => session.card(question, answer, { thread: session.other('thread-two', { title: '훅 정리' }), options, at: tenDays })
  await Promise.all(ENGINES.map(async engine => {
    const session = talk(t, engine)
    session.person('이어서 해 줘')
    answered(session, MAP, '왼쪽 아래')
    const { returned, note } = await session.ask(MAP)
    assert.match(returned, /^이 질문 카드는 사용자에게 띄우지 않았습니다\.[^\n]*\n- AI의 물음: “미니맵은 어디에 둘까요\?”\n {2}사용자의 답 \(\d+\/\d+ \d\d:\d\d, 다른 대화 「훅 정리」, AI가 “미니맵은 어디에 둘까요\?”라고 물은 카드\): “왼쪽 아래”\n다른 대화에서 한 답은 이 일을 두고 한 말이 아닐 수 있습니다\.\n/, engine)
    assert.equal(note, '')
    assert.deepEqual(await session.ask(MAP), { returned: '', note: '' }, engine)
  }))
  await Promise.all([
    ['보기가 다름', MAP, '왼쪽 아래', { ...MAP, options: ['왼쪽 아래', '화면 가운데'] }], ['보기가 하나 더 있음', MAP, '왼쪽 아래', { ...MAP, options: [...MAP.options, '두지 않기'] }],
    ['물음이 다름', MAP, '왼쪽 아래', { ...MAP, question: '새 미니맵은 어디에 둘까요?' }], ['직접 적은 답', MAP, '아직 못 정했어', MAP],
    ['허락', { question: '새 미니맵을 설치할까요?', options: ['네', '아니요'] }, '네'], ['그때의 상태', { question: '이번 미니맵은 어디에 둘까요?', options: MAP.options }, '왼쪽 아래'],
    ['차례만 적은 답', { question: '미니맵 시안은 어느 쪽으로 할까요?', options: ['A안', 'B안'] }, 'A안'],
  ].map(async ([name, before, answer, card = before], i) => {
    const session = talk(t, ENGINES[i % 3])
    session.person('이어서 해 줘')
    answered(session, before, answer)
    assert.equal((await session.ask(card)).returned, '', name)
  }))
  // 이 대화에서 같은 것을 다시 정했으면 그 말이 이긴다.
  const session = talk(t, 'Claude')
  answered(session, MAP, '왼쪽 아래')
  session.person('미니맵은 오른쪽 위로 옮겨 줘')
  assert.match((await session.ask(MAP)).returned, /이 대화\): “미니맵은 오른쪽 위로 옮겨 줘”/)
})

test('부탁할 때 사용자가 요즘 다른 대화의 카드에서 고른 답 가운데 그 부탁과 이어지는 것을 한 번 알리고, 이어지지 않는 부탁에는 붙이지 않는다', async t => {
  const told = /사용자가 요즘 다른 대화의 카드에서 이미 답한 것입니다\.[^\n]*\n- \d+\/\d+ 다른 대화 「훅 정리」에서 “미니맵은 어디에 둘까요\?”에 고른 답: “왼쪽 아래”/
  const open = (engine, more) => {
    const session = talk(t, engine, more), card = (question, answer, options) => session.card(question, answer, { thread, options, at: Date.now() - 10 * 86_400_000 })
    const thread = session.other('thread-two', { title: '훅 정리' })
    card(MAP.question, '왼쪽 아래', MAP.options)
    card('새 미니맵을 설치할까요?', '네', ['네', '아니요'])
    card('어느 쪽으로 할까요?', '왼쪽 정렬', ['왼쪽 정렬', '오른쪽 정렬'])
    return session
  }
  await Promise.all(ENGINES.map(async engine => {
    const session = open(engine)
    assert.doesNotMatch(await session.start('회원 가입 화면의 문구를 다듬어 줘'), /이미 답한 것입니다/, engine)
    const text = await session.start('미니맵을 조금 다듬어 줘')
    assert.match(text, told, engine)
    assert.doesNotMatch(text, /설치할까요|어느 쪽으로/, engine)
    assert.doesNotMatch(await session.start('미니맵 그림자도 다듬어 줘'), /이미 답한 것입니다/, engine)
  }))
  // 성질이 다르면 같은 대상이어도 붙이지 않는다.
  assert.doesNotMatch(await open('Claude').start('미니맵 색상을 바꿔 줘'), /이미 답한 것입니다/)
  // 결정 모델이 켜져 있으면 쪽을 고르는 물음에 함께 보내고 부르는 수는 그대로다.
  const answer = body => {
    const key = optionFor(body, '사용자가 다른 대화에서 답한 물음: 미니맵은 어디에 둘까요?')
    return decisionAnswers(body, { weights: key ? { ask_0: { [key]: 0.9 } } : {} })
  }
  const bridge = await decisionBridge(t, { answer }), plain = await decisionBridge(t, { answer })
  assert.match(await open('Claude', { env: bridge.env }).start('작은 지도를 조금 다듬어 줘'), told)
  await talk(t, 'Claude', { env: plain.env }).start('작은 지도를 조금 다듬어 줘')
  assert.equal(bridge.asked.length, plain.asked.length)
})

test('하위 작업자에게 맡긴 일과 이어지는 답은 그 작업자의 첫 글에 붙는다', async t => {
  const session = talk(t, 'Claude')
  session.card(MAP.question, '왼쪽 아래', { thread: session.other('thread-two', { title: '훅 정리' }), options: MAP.options })
  for (const [id, prompt, given] of [['one', '미니맵을 조금 다듬는다', true], ['two', '회원 가입 화면의 문구를 다듬는다', false]]) {
    await session.tool('Agent', { subagent_type: 'general-purpose', description: '화면 다듬기', prompt })
    const text = (await session.hook('SubagentStart', { agent_id: id, agent_type: 'general-purpose' })).hookSpecificOutput?.additionalContext ?? ''
    assert.equal(/“미니맵은 어디에 둘까요\?”에 고른 답: “왼쪽 아래”/.test(text), given, id)
  }
})

test('같은 것을 묻는 카드가 다른 대화에 떠 있어도 이 카드는 뜨고, 어느 대화가 언제부터 묻고 있는지만 알린다', async t => {
  await Promise.all(ENGINES.map(async engine => {
    const session = talk(t, engine)
    session.person('이어서 해 줘')
    session.card(PORT.question, undefined, { thread: session.other('thread-two', { title: '훅 정리' }), options: PORT.options })
    const { returned, note } = await session.ask(PORT)
    assert.equal(returned, '', engine)
    assert.match(note || await session.next(), /다른 대화 「훅 정리」가 \d+\/\d+ \d\d:\d\d부터 묻고 있음: “로컬 서버 포트는 몇 번으로 열까요\?”/, engine)
  }))
})

test('물음에 대상이 없거나 보기가 다르면, 글자가 같은 물음에 앞서 받은 답이 있어도 카드를 띄운다', async t => {
  const SIDE = ['왼쪽 정렬', '오른쪽 정렬'], BLUE = ['파란색', '회색']
  await Promise.all(ENGINES.flatMap(engine => [
    ['어느 쪽으로 할까요?', '첫 번째 안', SIDE], ['색은 무엇으로 할까요?', '빨간색', BLUE], ['파일 이름은 무엇으로 할까요?', '회의록', []],
    ['이대로 계속할까요?', '네', ['네', '아니요']], ['어느 쪽으로 할까요?', '왼쪽 정렬', SIDE], ['이름은 무엇으로 할까요?', '책상', []],
  ].flatMap(([question, answer, options], i) => [false, true].map(async here => {
    const session = talk(t, engine), where = [engine, here ? '이 대화' : '다른 대화', question, answer].join(' ')
    session.person('이어서 해 줘')
    session.card(question, answer, { options, ...(!here && { thread: session.other(`thread-${i}`, { title: '훅 정리' }) }) })
    assert.deepEqual(await session.ask({ question, options }), { returned: '', note: '' }, where)
    assert.doesNotMatch(await session.next(), /이미 답한/, where)
  }))))
  // 대상은 같아도 앞의 답이 이번 보기에 없으면 무엇이라고 답했는지만 알린다.
  await Promise.all(ENGINES.map(async engine => {
    const session = talk(t, engine), question = '카드 색은 무엇으로 할까요?'
    session.person('이어서 해 줘')
    session.card(question, '빨간색', { options: ['빨간색', '노란색'] })
    const { returned, note } = await session.ask({ question, options: BLUE })
    assert.equal(returned, '', engine)
    assert.match(note || await session.next(), /이 대화, AI가 “카드 색은 무엇으로 할까요\?”라고 물은 카드\): “빨간색”/, engine)
    const same = talk(t, engine)
    same.card(question, '파란색', { options: BLUE })
    assert.match((await same.ask({ question, options: BLUE })).returned, /이 대화, AI가 “카드 색은 무엇으로 할까요\?”라고 물은 카드\): “파란색”/, engine)
  }))
})

test('결정 모델이 답이 있다고 해도 다른 대화의 답, 대상 없는 물음, 이번 보기에 없는 답으로는 카드를 막지 않는다', async t => {
  const { env } = await decisionBridge(t, { answer: reads({ pick: '7788' }) })
  const ask = async (engine, question, options, more) => {
    const session = talk(t, engine, { env })
    session.person('이어서 해 줘')
    session.card('개발용 서버의 포트 번호', '7788', more(session))
    return { session, ...await session.ask({ question, options }) }
  }
  await Promise.all(ENGINES.map(async engine => {
    const other = await ask(engine, PORT.question, PORT.options, session => ({ thread: session.other('thread-two', { title: '훅 정리' }) }))
    assert.equal(other.returned, '', engine)
    assert.match(other.note || await other.session.next(), /다른 대화 「훅 정리」[^\n]*“7788”/, engine)
    assert.equal((await ask(engine, '몇 번으로 할까요?', PORT.options, () => ({}))).returned, '', engine)
    assert.equal((await ask(engine, PORT.question, ['3000', '4000'], () => ({}))).returned, '', engine)
    assert.match((await ask(engine, PORT.question, PORT.options, () => ({}))).returned, /이 대화[^\n]*“7788”/, engine)
  }))
})

test('물음이 여럿이면 모두 답이 있을 때만 돌려주고, 일부만 있으면 무엇에 답이 있는지만 붙인다', async t => {
  await Promise.all(['Claude', 'Codex'].map(async engine => {
    const session = talk(t, engine)
    session.person('카드 색은 파란색으로 고쳐 줘')
    const { returned, note } = await session.ask([COLOR, PORT])
    assert.equal(returned, '')
    assert.match(note, /^이 카드의 물음 가운데 사용자가 이미 답한 것이 있습니다\. 카드에서 방금 받은 답과 다르면 방금 받은 답을 따르세요\.\n- AI의 물음: “카드 색은 어느 쪽으로 할까요\?”/)
    assert.doesNotMatch(note, /포트/)
    session.card(PORT.question, '7788')
    assert.match((await session.ask([COLOR, PORT])).returned, /파란색으로 고쳐 줘”[\s\S]*“7788”/)
  }))
})

test('허락을 묻는 카드는 앞의 허락이 있어도 그대로 띄우고 결정 모델에도 묻지 않는다', async t => {
  const { env, asked } = await decisionBridge(t, { answer: reads({ pick: '합쳐', settled: 1 }) })
  await Promise.all(['이 가지를 main에 합칠까요?', '새 판을 지금 설치할까요?', '지난 백업 파일을 삭제해도 될까요?', '이 보고서를 거래처에 보낼까요?', '유료 호출을 써도 될까요? 승인해 주세요.'].map(async (question, i) => {
    const session = talk(t, ENGINES[i % 3], { env })
    session.person(`${question.replace(/(?:할까요|될까요|낼까요|칠까요)\?.*$/u, '')} 그렇게 해 줘. main에 합쳐 줘`)
    session.card(question, '네', { options: ['네', '아니요'] })
    assert.deepEqual(await session.ask({ question, options: ['네', '아니요'] }), { returned: '', note: '' }, question)
  }))
  assert.equal(asked.length, 0)
})

test('뜻으로만 알 수 있는 답은 결정 모델에 한 번 묻고, 모델이 허락을 묻는 카드로 읽거나 분명하지 않다고 하면 그대로 띄운다', async t => {
  const said = '바탕은 튀지 않는 게 좋아. 전에 쓰던 그 옅은 톤 말이야'
  for (const [row, expected] of [[{ pick: '옅은 톤' }, true], [{ pick: '옅은 톤', settled: 0.6 }, false], [{ pick: '옅은 톤', permission: 0.8 }, false], [{}, false]]) {
    const { env, asked } = await decisionBridge(t, { answer: reads(row) })
    const session = talk(t, 'Claude', { env })
    session.person(said)
    const { returned } = await session.ask({ question: '패널 배경을 진하게 할까요, 연하게 할까요?', options: ['진하게', '연하게'] })
    assert.equal(returned.includes(said), expected, JSON.stringify(row))
    assert.equal(asked.length, 1)
  }
})

test('위키에 남은 사용자의 결정과 견준다', async t => {
  const note = '화면 시험은 전용 책상에서만 돌린다', id = await decide(t, '화면 시험 자리', note, '앞으로 내가 쓰는 책상은 건드리지 말아 줘')
  await Promise.all(ENGINES.map(async engine => {
    const { env, asked } = await decisionBridge(t, { answer: reads({ pick: note }) })
    const session = talk(t, engine, { env })
    session.person('이어서 해 줘')
    const { returned } = await session.ask({ question: '화면 시험을 평소 책상과 전용 책상 중 어디에서 할까요?', options: ['평소 책상', '전용 책상'] })
    assert.match(returned, new RegExp(`사용자가 정해 둔 것 \\(\\d+/\\d+ \\d\\d:\\d\\d, 위키 \\[${id}\\]\\): “화면 시험 자리\\. ${note}”`), engine)
    assert.match(JSON.stringify(Object.values(JSON.parse(asked[0].input).said)), /kept in the project wiki/)
    // 결정마다 붙여 둔 '까닭:' 줄은 사용자의 답이 아니다.
    assert.deepEqual(await talk(t, engine).ask({ question: '까닭은 무엇인가요?' }), { returned: '', note: '' }, engine)
  }))
})

test('결정 모델이 꺼졌거나 늦거나 앞선 판이면 이 컴퓨터에서 찾은 답만 쓰고, 훅은 제때 끝난다', async t => {
  // 앞선 판의 앱은 모르는 단계를 거절한다. 보낸 것이 없으므로 비용도 없다.
  const old = http.createServer((req, res) => { req.resume().on('end', () => { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"ok":false,"code":"invalid_request"}') }) })
  await new Promise(resolve => old.listen(0, '127.0.0.1', resolve))
  t.after(() => old.close())
  const slow = await decisionBridge(t, { delayMs: 20_000, answer: reads({}) })
  const envs = { 꺼짐: {}, 늦음: slow.env, '앞선 판': { EGDESK_BRIDGE_URL: `http://127.0.0.1:${old.address().port}`, EGDESK_DEV_WIKI_DECISION: 'on' } }
  await Promise.all(Object.entries(envs).map(async ([name, env]) => {
    const session = talk(t, 'Codex', { env })
    session.person('카드 색은 파란색으로 고쳐 줘')
    const started = Date.now()
    assert.match((await session.ask(COLOR)).returned, /파란색으로 고쳐 줘/, name)
    assert.ok(Date.now() - started < 5000, name)
    assert.deepEqual(await session.ask(PORT), { returned: '', note: '' }, name)
  }))
})

test('T3 밖의 대화에서는 엔진이 남긴 이 대화의 기록에서 앞말과 카드의 답을 찾는다', async t => {
  const at = iso(minutesAgo(20)), prompt = '카드 색은 파란색으로 고쳐 줘'
  await Promise.all(['Claude', 'Codex'].map(async engine => {
    const session = talk(t, engine, { t3: false })
    const rows = engine === 'Codex' ? [{ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: prompt } }]
      : [{ timestamp: at, type: 'user', message: { role: 'user', content: prompt } },
        { timestamp: at, type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: '답함' }] }, toolUseResult: { questions: [{ question: PORT.question }], answers: { [PORT.question]: '7788' } } }]
    fs.writeFileSync(session.file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    await session.hook('UserPromptSubmit', { prompt })
    assert.match((await session.ask(COLOR)).returned, /이 대화\): “카드 색은 파란색으로 고쳐 줘”/)
    if (engine === 'Claude') assert.match((await session.ask(PORT)).returned, /라고 물은 카드\): “7788”/)
  }))
})

test('다른 AI가 claude -p나 codex exec로 맡긴 글은 이 대화에서 이미 들은 답으로 돌려주지 않는다', async t => {
  const timestamp = iso(minutesAgo(20)), prompt = '카드 색은 파란색으로 고쳐 줘'
  await Promise.all(['Claude', 'Codex'].map(async engine => {
    const session = talk(t, engine, { t3: false })
    const rows = engine === 'Codex' ? [{ timestamp, type: 'session_meta', payload: { originator: 'codex_exec', source: 'exec', thread_source: 'user' } },
      { timestamp, type: 'response_item', payload: { type: 'message', role: 'user', content: prompt } }]
      : [{ timestamp, type: 'user', entrypoint: 'sdk-cli', message: { role: 'user', content: prompt } }]
    fs.writeFileSync(session.file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
    await session.hook('UserPromptSubmit', { prompt })
    assert.doesNotMatch((await session.ask(COLOR)).returned ?? '', /파란색으로 고쳐 줘/, engine)
  }))
})

test('답을 끝내며 되물은 것도 다른 대화의 답과 견주고, 누가 언제 무엇이라고 답했는지 함께 알린다', async t => {
  await Promise.all(ENGINES.map(async engine => {
    const session = talk(t, engine)
    session.card(PORT.question, '7788', { thread: session.other('thread-two', { title: '훅 정리' }) })
    assert.match(await session.finish('서버를 붙여 줘', `연결하는 부분은 만들었습니다.\n\n${PORT.question}`), /2문단 1번째 문장 “로컬 서버 포트는 몇 번으로 열까요\?” · 이미 주어진 답을 다시 물었습니다\.[^\n]*다른 대화 「훅 정리」, AI가 “[^”]*”라고 물은 카드\): “7788”/, engine)
  }))
})

test('답을 끝내며 되물은 것은 위키의 결정과도 견주고, 결정 모델에는 바로 앞 문단까지 주어 무엇을 두고 묻는지 알게 한다', async t => {
  const note = '새 기능은 기본으로 꺼 두고, 쓰겠다고 할 때만 켠다', id = await decide(t, '새 기능의 기본값', note, '앞으로 만드는 건 내가 고르기 전에는 돌지 않게 해 줘')
  await Promise.all(ENGINES.map(async engine => {
    const { env, asked } = await decisionBridge(t, { answer: reads({ pick: note }) })
    const said = await talk(t, engine, { env }).finish('실험 기능 하나 넣어 줘', '실험 기능을 넣고 스위치를 달았습니다.\n\n처음부터 켜 둘까요?')
    assert.ok(said.includes(`위키 [${id}]): “`) && said.includes(note), engine + ' ' + said)
    const body = asked.map(({ input }) => JSON.parse(input)).find(input => input.said)
    assert.match(JSON.stringify(body), /실험 기능을 넣고 스위치를 달았습니다\. 처음부터 켜 둘까요\?/)
  }))
})

test('카드를 돌려줄 때 다른 대화의 소식이 와 있으면 그 까닭 뒤에 이어서 전한다', async t => {
  const { talk: open, db } = talks(t), mine = open('claude', '내 작업'), other = open('codex', '문서 정리')
  db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES ('said', ?, ?, ?, 'user', 0, ?)")
    .run(mine.thread, mine.run, iso(minutesAgo(5)), JSON.stringify({ text: '카드 색은 파란색으로 고쳐 줘', createdBy: 'user', creationSource: 'web' }))
  await mine.hook('PreToolUse', mine.tool('git status', 'toolu_first')) // 일하는 중인 대화의 소식은 첫 도구 뒤에 온 것부터 붙는다.
  await other.send(mine, '요지 두 쪽을 새로 적을까요?', { ask: true })
  const text = await mine.hook('PreToolUse', { tool_name: 'AskUserQuestion', tool_use_id: 'toolu_ask', tool_input: { questions: [{ header: '색', question: COLOR.question, options: [] }] } })
  assert.match(text, /^이 질문 카드는 사용자에게 띄우지 않았습니다\.[\s\S]*“카드 색은 파란색으로 고쳐 줘”[\s\S]*「문서 정리」 대화의 물음: “요지 두 쪽을 새로 적을까요\?”/)
})
