import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { answerIssues, reviewEligible, reviewNote, waitingQuestion } from '../src/answer-check.mjs'
import { runHook, runAntigravityHook } from '../src/hooks.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { bytesContain, fakeSecrets, fixtureRepo, mcpClient, t3Envelope, t3Handoff } from './helpers.mjs'

const prompt = '리뷰 결과를 모아서 고쳐 줘'
const wait = '세 건을 맡겼습니다.\n\n결과가 오면 빠진 부분을 고치고 다시 알려드리겠습니다.'
const marker = '원문을저장하지않음7649'
const again = '자동 알림: 답변 점검'
const common = ({ env, root }, extra = {}) => async (event, payload, changes = {}) => {
  const id = payload.session_id ?? 'test-session'
  const claude = extra.CLAUDE_PROJECT_DIR !== undefined
  const transcript = claude ? path.join(env.HOME, '.claude', 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'), id + '.jsonl')
    : path.join(env.HOME, '.codex', 'sessions', 'rollout-' + id + '.jsonl')
  if (event === 'UserPromptSubmit') {
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    const message = { role: 'user', content: payload.prompt }
    const row = claude ? { type: 'user', message } : { type: 'response_item', payload: { type: 'message', ...message } }
    fs.appendFileSync(transcript, JSON.stringify(row) + '\n')
  }
  const raw = await runHook(event, JSON.stringify({ session_id: id, cwd: root, hook_event_name: event, transcript_path: transcript, ...payload }),
    { env: { ...env, ...extra, ...changes } })
  return raw ? JSON.parse(raw) : null
}
const stats = repo => {
  const store = openDevWikiStore({ env: repo.env })
  try { return store.feedback.summary() } finally { store.close() }
}

test('결과를 기다린다는 약속, 사용자에게 떠넘긴 조사, 미룬 일, 독자에게 남은 작업 지시를 문단별로 짚는다', () => {
  assert.deepEqual(answerIssues(wait), [{ kind: 'waiting', paragraph: 2 }])
  assert.deepEqual(answerIssues('검토 결과를 기다리고 있습니다.\n\n결과가 오면 보고하겠습니다.'), [{ kind: 'waiting', paragraph: 1 }])
  assert.deepEqual(answerIssues('사용자님이 직접 테스트를 실행해 주세요.\n\n나머지 검증은 나중에 하겠습니다.'), [
    { kind: 'handoff', paragraph: 1 }, { kind: 'deferred', paragraph: 2 },
  ])
  assert.deepEqual(answerIssues('신청해 주셔서 감사합니다.\n\n[작성 지시: 여기에 예시 문구를 넣으세요]'), [{ kind: 'draft', paragraph: 2 }])
  assert.deepEqual(answerIssues('> 인용한 예시입니다.\n\n사례 검증이 남아 있습니다.'), [{ kind: 'deferred', paragraph: 2 }])
  for (const text of [
    '작업자에게 맡긴 결과가 왔습니다. 수정하고 다시 확인했습니다.', '결과를 기다리다가 실패를 확인했습니다.',
    '승인 결과가 오면 다시 알려드리겠습니다.', '사용자가 직접 로그인해 주세요.', '결제 동의가 필요합니다.',
    '지원사업 심사 결과가 오면 알려드리겠습니다.', '선정 결과를 기다리고 있습니다.',
    '검토자가 응답할 때까지 대기하라는 요청에 따라 검토 결과를 기다리고 있습니다.',
    '“결과가 오면 고치겠습니다.”라는 문장을 검사했습니다.', '> 결과가 오면 고치겠습니다.', '~~~\n결과가 오면 고치겠습니다.\n~~~',
    '이전 예시입니다.\n\n`결과가 오면 고치겠습니다.`', '지금 확인해 보고 있습니다.', '제가 직접 시험을 실행했습니다.',
    fakeSecrets().openai + '\n' + wait, '', null,
  ]) assert.deepEqual(answerIssues(text), [], text)
})

test('돌려주는 글에는 짚은 문장만 가려서 짧게 보이고, 사람의 말도 허락도 아니라고 적는다', () => {
  const [header, about, line, ...rest] = reviewNote([{ kind: 'deferred', paragraph: 2, position: 1,
    detail: ['', 'Users', 'someone', 'work 의\n시험은 '].join('/') + '아주 '.repeat(80) + '다음에 하겠습니다.' }]).split('\n')
  assert.equal(header, again)
  assert.match(about, /사용자의 말도 허락도 아닙니다.*설치, main 병합, 배포, 삭제, 돈이 드는 일은 사용자가 이미 허락한 것만/)
  assert.match(about, /그 답만 읽어도 되게 전부 적고, 앞 답과 달라진 사실이 있으면 첫 줄에.*고칠 것이 없으면.*한 문장으로만/, 'T3는 마지막 답만 펼쳐 보인다')
  assert.match(line, /^2문단 1번째 문장 “[^”]{100,160}…” · .*이어서 마치세요/)
  assert.ok(!line.includes('someone'))
  assert.deepEqual(rest, [])
  assert.equal(reviewNote([]), '')
})

test('실행 요청에 가능한 작업이 남았다는 답을 내면 같은 요청에서 한 번 더 살핀다', async () => {
  const repo = fixtureRepo()
  const run = common(repo)
  const answer = '수정은 반영했고, 새 연결 적용과 실제 대화 검증도 남아 있습니다.'
  const prompt = '테스트가 남았는데 왜 또 멈춰? 계속 해'
  assert.equal(reviewEligible(prompt), true)
  assert.deepEqual(answerIssues(answer), [{ kind: 'deferred', paragraph: 1 }])
  assert.equal(reviewEligible('남은 작업을 오늘 마무리하자'), true)
  for (const text of ['구현만 남았습니다.', '남은 검증은 이어서 하겠습니다.', '기록과 기기 간 연계가 남았습니다.']) {
    assert.equal(answerIssues(text)[0]?.kind, 'deferred', text)
  }
  for (const text of ['검증이 남아 있었습니다. 이제 끝났습니다.', '권한을 받으면 가능한 작업만 남았습니다.', '검증이 남지 않았습니다.', '남은 시간은 2분입니다.', '테스트 결과가 남아 있습니다.']) {
    assert.deepEqual(answerIssues(text), [], text)
  }
  for (const text of ['검토 결과를 아직도 기다리는 거야?', '지금 남은 일은 뭐야?', '작업은 어디까지 됐어?',
    '테스트 계속 돌고 있냐?', 'Did the tests run?']) {
    assert.equal(reviewEligible(text), true, text)
    await run('UserPromptSubmit', { prompt: text })
    // An offline rule cannot decide whether a status question refers to an unfinished assignment.
    assert.equal(await run('Stop', { last_assistant_message: answer }), null, text)
  }
  for (const text of ['잠깐 멈춰', '상태만 알려줘', '진행 상황만 보고해', '여기서 중단']) {
    assert.equal(reviewEligible(text), false, text)
  }
  await run('UserPromptSubmit', { prompt: '계속해' })
  await run('UserPromptSubmit', { prompt })
  const stop = () => run('Stop', { last_assistant_message: answer })
  assert.match((await stop())?.reason ?? '', /이어서 마치세요/)
  assert.equal(await stop(), null)
  assert.equal(stats(repo).answerChecks.byKind.deferred, 1)
})

test('결과를 기다리는지 묻는 말은 실패·누락 확인 안내만 붙이고 위키 결정으로 올리지 않는다', async () => {
  for (const text of ['검토 결과를 아직도 기다리는 거야?', '아직도 결과 기다리는 중이야?', '작업자 답변을 아직 기다리고 있어요?', '결과는 아직 안 왔어?']) {
    assert.ok(waitingQuestion(text), text)
  }
  for (const text of ['승인 결과 기다려', '병원 검사 결과가 아직 안 왔어?', '“검토 결과를 아직도 기다리는 거야?” 번역해 줘', '작업 중단. 검토 결과를 아직도 기다리는 거야?', '다른 팀이 결과를 기다리니?']) {
    assert.ok(!waitingQuestion(text), text)
  }
  const repo = fixtureRepo()
  const run = common(repo)
  const q = '검토 결과를 아직도 기다리는 거야?'
  const ask = async payload => (await run('UserPromptSubmit', payload))?.hookSpecificOutput?.additionalContext ?? ''
  for (const prompt of [q, t3Envelope(q), t3Handoff(q)]) {
    const text = await ask({ prompt })
    assert.match(text, /실패.*누락/)
    assert.doesNotMatch(text, /wiki_record_correction/)
  }
  for (const fields of [{ scheduled: true }, { agent_id: 'worker' }, { senderThreadId: 'another' }]) {
    assert.doesNotMatch(await ask({ prompt: q, ...fields }), /실패.*누락/)
  }
  assert.equal(stats(repo).corrections.said, 0)
  assert.equal(stats(repo).answerChecks.waitingFollowups, 3)
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, q), false)
})

for (const engine of ['Codex', 'Claude']) {
  test(engine + ' 종료 때 결과 대기를 알아보고 한 번만 되돌려 준다. 점검 결과는 모델 통계와 분리한다', async t => {
    const repo = fixtureRepo()
    const run = common(repo, engine === 'Claude' ? { CLAUDE_PROJECT_DIR: repo.root } : { CODEX_THREAD_ID: 'test-session' })
    const submit = turn_id => run('UserPromptSubmit', { prompt, turn_id })
    const stop = (turn_id, extra) => run('Stop', { last_assistant_message: marker + '\n\n' + wait, turn_id, ...extra })
    assert.equal(await stop('none'), null)
    await submit('before')
    await submit('after')
    assert.equal(await stop('before'), null)
    assert.equal(await stop('after', { agent_id: 'child' }), null)
    const out = await stop('after')
    const reason = engine === 'Claude' ? out.hookSpecificOutput.additionalContext : out.reason
    if (engine === 'Claude') assert.equal(out.hookSpecificOutput.hookEventName, 'Stop')
    else assert.equal(out.decision, 'block')
    assert.ok(reason.startsWith(again))
    assert.match(reason, /3문단.*실패/)
    assert.ok(!reason.includes(marker))
    assert.equal(await stop('after'), null)
    assert.equal(await run('UserPromptSubmit', { prompt: reason, turn_id: 'again' }), null)
    assert.equal(await stop('again'), null)
    await submit('next')
    assert.equal(await run('Stop', { last_assistant_message: '실패한 작업을 확인하고 고쳤습니다.', turn_id: 'next' }), null)
    const { answerChecks, measuredTurns, corrections } = stats(repo)
    assert.deepEqual([answerChecks.checked, answerChecks.flagged, answerChecks.byKind.waiting, measuredTurns, corrections.said], [2, 1, 1, 0, 0])
    const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
    assert.deepEqual((await mcp.call('wiki_sync', {})).data.feedback.answerChecks, answerChecks)
    assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, marker), false)
    assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, wait), false)
  })
}

test('자동 기록을 끄고 놓친 결정을 회수해 근거와 함께 MCP로 남기면 다른 두 엔진의 새 대화에 이어진다', async t => {
  const repo = fixtureRepo()
  const run = common(repo, { CODEX_THREAD_ID: 'test-session', EGDESK_DEV_WIKI_AUTO_RECORD: 'off' })
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const prompt = '앞으로 초안은 한 줄로 요약해 줘'
  const stop = () => run('Stop', { last_assistant_message: '확인했습니다.' })
  await run('UserPromptSubmit', { prompt })
  const missed = await stop()
  assert.match(missed.reason, /wiki_record_correction/)
  assert.ok(!missed.reason.includes(prompt))
  assert.equal(await stop(), null)
  assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, prompt), false)
  const record = async quote => (await mcp.call('wiki_record_correction', { area: 'design', kind: 'decision', title: '초안 요약 길이',
    readWhen: '초안을 요약할 때', note: '초안 요약은 한 행으로 제한한다.', why: '사용자가 초안의 길이를 정했다.',
    userMessage: prompt, evidence: { kind: 'said', quote } })).data
  assert.equal((await record('두 줄로 요약해 줘')).code, 'QUOTE_NOT_IN_OWN')
  assert.equal(stats(repo).corrections.kept, 0)
  const page = await record('한 줄로 요약해 줘')
  assert.equal(page.status, 'saved')
  assert.equal((await record('한 줄로 요약해 줘')).id, page.id)
  const claude = await common(repo, { CLAUDE_PROJECT_DIR: repo.root })('SessionStart', { session_id: 'next', source: 'startup' })
  const agy = await runAntigravityHook('SessionStart', JSON.stringify({ conversationId: 'next-agy', workspacePaths: [repo.root],
    cwd: repo.root, hookEventName: 'SessionStart' }), { env: repo.env })
  for (const text of [claude.hookSpecificOutput.additionalContext, JSON.parse(agy).injectSteps[0].systemMessage.systemMessage]) {
    assert.match(text, /사람이 정한 것/)
    assert.ok(text.includes(page.id) && text.includes('초안 요약 길이'))
    assert.ok(!text.includes(prompt))
  }
  const { answerChecks, corrections } = stats(repo)
  assert.deepEqual([answerChecks.byKind.unrecorded, corrections.said, corrections.kept], [1, 1, 1])
  await run('UserPromptSubmit', { prompt })
  assert.equal((await record('한 줄로 요약해 줘')).id, page.id)
  assert.equal(await stop(), null)
})

test('관찰 모드에서는 횟수만 세고 이어 가라는 응답을 보내지 않는다', async () => {
  const repo = fixtureRepo()
  const run = common(repo, { EGDESK_DEV_WIKI_ANSWER_CHECK: 'observe' })
  await run('UserPromptSubmit', { prompt })
  assert.equal(await run('Stop', { last_assistant_message: wait }), null)
  assert.equal(await run('Stop', { last_assistant_message: wait }, { EGDESK_DEV_WIKI_ANSWER_CHECK: 'on' }), null)
  assert.equal(stats(repo).answerChecks.byKind.waiting, 1)
})

test('사용자가 중단하거나 확인만 시킨 경우, 새 요청, 비밀값, 끈 설정과 재호출은 작업을 이어 가지 않는다', async () => {
  const repo = fixtureRepo()
  const run = common(repo)
  for (const [i, [text, fields = {}, env = {}]] of [
    ['작업을 잠시 중단해'], ['지금은 읽기만 해'], ['상태만 알려줘'], ['완료까지 기다려 줘'], ['상태만'], ['stop here'],
    [prompt, { stop_hook_active: true }], [prompt, { scheduled: true }], [prompt, { last_assistant_message: wait + fakeSecrets().openai }],
    [prompt, {}, { EGDESK_DEV_WIKI_ANSWER_CHECK: 'off' }], [prompt, {}, { EGDESK_DEV_WIKI_READONLY: 'on' }],
  ].entries()) {
    const session_id = 'quiet-' + i
    await run('UserPromptSubmit', { prompt: text, session_id }, env)
    assert.equal(await run('Stop', { session_id, last_assistant_message: wait, ...fields }, env), null, text)
  }
  assert.equal(stats(repo).answerChecks.flagged, 0)
})

test('종료 때 이미 알린 말은 다음 요청에 다시 붙이지 않고, 재개 전의 무번호 답은 버린다', async () => {
  const repo = fixtureRepo()
  const run = common(repo)
  const submit = prompt => run('UserPromptSubmit', { prompt })
  await submit('앞으로 표 제목은 굵게 써 줘')
  assert.match((await run('Stop', { last_assistant_message: '확인했습니다.' })).reason, /wiki_record_correction/)
  const next = await submit('표의 여백은 몇 칸이야?')
  assert.doesNotMatch(next?.hookSpecificOutput?.additionalContext ?? '', /앞서 바로잡아/)
  await run('SessionStart', { source: 'resume' })
  assert.equal(await run('Stop', { last_assistant_message: wait }), null)
  assert.deepEqual([stats(repo).answerChecks.checked, stats(repo).corrections.kept], [1, 0])
})

test('긴 작업은 요청 번호가 일치해야만 세션 정리 후에도 한 번 점검한다', () => {
  const { env } = fixtureRepo()
  let now = Date.parse('2026-01-02T00:00:00Z')
  const store = openDevWikiStore({ env, now: () => now })
  try {
    store.rootKey = 'test'
    const prepare = (session, turn) => {
      const serial = store.beginPrompt(session, 'common')
      store.prepareAnswerCheck(session, 'common', turn, serial)
    }
    const take = (session, turn) => store.takeAnswerCheck(session, 'common', turn)
    prepare('long', 'current')
    prepare('unknown', null)
    prepare('expired', 'past')
    prepare('replaced', 'old')
    now += 12 * 60 * 60_000
    store.pruneSessions()
    prepare('replaced', 'new')
    assert.equal(take('replaced', 'old'), null)
    assert.equal(take('unknown', null), null)
    assert.equal(take('long', null), null)
    assert.equal(take('long', 'another'), null)
    assert.deepEqual(take('long', 'current'), { unrecorded: false })
    assert.equal(take('long', 'current'), null)
    now += 14 * 86_400_000
    assert.equal(take('expired', 'past'), null)
    store.pruneSessions()
    assert.equal(take('expired', 'past'), null)
  } finally { store.close() }
})

test('Antigravity는 같은 대화의 정상 종료에서 마지막 답만 한 번 점검한다', async () => {
  const repo = fixtureRepo()
  const id = 'test-agy'
  const file = path.join(repo.env.HOME, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const call = (event, extra) => runAntigravityHook(event, JSON.stringify({ conversationId: id, workspacePaths: [repo.root], cwd: repo.root,
    lastUserInput: prompt, transcriptPath: file, hookEventName: event, ...extra }), { env: repo.env })
  const submit = () => call('PreInvocation', { invocationNum: 0 })
  const stop = extra => call('Stop', { terminationReason: 'NO_TOOL_CALL', fullyIdle: true, ...extra })
  const full = path.join(path.dirname(file), 'transcript_full.jsonl')
  const write = (extra = {}, user = {}) => {
    const created_at = new Date().toISOString()
    fs.writeFileSync(full, [
      { type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', step_index: 0, created_at,
        content: '<USER_REQUEST>' + prompt + '</USER_REQUEST>\n<ADDITIONAL_METADATA>환경</ADDITIONAL_METADATA>', ...user },
      { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', step_index: 1, created_at, content: wait, ...extra },
    ].map(r => JSON.stringify(r)).join('\n') + '\n')
  }
  fs.writeFileSync(file, '')
  await submit()
  write()
  for (const extra of [{ fullyIdle: false }, { continuationActive: true }, { terminationReason: 'USER_CANCELED' },
    { executionNum: 1 }, { error: 'error' }, { lastUserInput: '다른 요청' }]) assert.equal(await stop(extra), '')
  const result = JSON.parse(await stop({ lastUserInput: undefined }))
  assert.equal(result.decision, 'continue')
  assert.match(result.reason, /실패/)
  assert.equal(await stop(), '')
  for (const extra of [{ tool_calls: [{ name: 'read_file' }] }, { source: 'OTHER' }, { status: 'RUNNING' },
    { truncated_fields: ['content'] }, { conversationId: 'another' }, { step_index: 0 }, { turnId: 'later' }]) {
    await submit()
    write(extra)
    assert.equal(await stop(), '')
  }
  await submit()
  write()
  assert.equal(await stop({ transcriptPath: path.join(repo.root, 'transcript.jsonl') }), '')
  fs.appendFileSync(full, '{"type":')
  assert.equal(await stop(), '')
  write({}, { content: '<USER_REQUEST>다른 요청</USER_REQUEST>' })
  assert.equal(await stop({ lastUserInput: undefined }), '')
  write({}, { source: 'MODEL' })
  assert.equal(await stop(), '')
  assert.equal(stats(repo).answerChecks.checked, 1)
})
