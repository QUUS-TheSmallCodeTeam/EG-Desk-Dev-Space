import assert from 'node:assert/strict'
import test from 'node:test'
import { runAntigravityHook } from '../src/hooks.mjs'
import { commandIntent } from '../src/team-hooks.mjs'
import { clock } from '../src/team-notice.mjs'
import { callTeam, startTeamService } from '../src/team-service.mjs'
import { provisionTeamDevice } from '../src/team-transport.mjs'
import { bytesContain, fixtureRepo, hookRunner, tempDir } from './helpers.mjs'
import { minutesIn } from './team-talks.mjs'

async function pair(t, { now } = {}) {
  const dir = tempDir()
  const server = await startTeamService({ dir, now })
  t.after(server.close)
  const repo = fixtureRepo()
  const settings = name => ({
    ...repo.env, EGDESK_DEV_WIKI_TEAM_DEVICE: name, EGDESK_DEV_WIKI_TEAM_SESSION: name + '-session',
    EGDESK_DEV_WIKI_TEAM_URL: server.url, EGDESK_DEV_WIKI_TEAM_FILE: provisionTeamDevice(dir, name).file,
    EGDESK_DEV_WIKI_TEAM_COMMANDS: 'on',
  })
  const env = settings('reader')
  const sender = settings('writer')
  const receiver = { device: 'reader', session: 'reader-session' }
  const invoke = overrides => hookRunner({ ...env, ...overrides }, repo.root).async
  return { dir, repo, env, receiver, invoke, run: invoke(), other: input => callTeam(input, { env: sender }),
    state: () => callTeam({ action: 'check' }, { env: sender }), read: input => callTeam(input, { env }) }
}

test('한 명령으로 분명한 변경만 구분하고 보고, 인용, 모의 실행은 건너고 복합 셸도 읽는다', () => {
  for (const cmd of ['echo gh pr merge 123', 'git status', 'git push origin feature', 'npm run test',
    'supabase db push --dry-run', 'gh pr merge 88 --help', 'firebase deploy --dry-run', 'vercel --help',
    'cmd("vercel deploy")',
    'supabase db push --local', 'npm run deploy:preview', 'gh pr view 123', 'gh pr merge 42 --auto', 'vercel ls']) {
    assert.equal(commandIntent(cmd), null, cmd)
  }
  assert.deepEqual(commandIntent('gh pr merge 42 --squash'), { kind: 'merge', resource: 'main', about: '#42' })
  assert.equal(commandIntent('git push origin HEAD:main').resource, 'main')
  assert.equal(commandIntent('git push origin main && echo ok').resource, 'main')
  assert.equal(commandIntent('vercel deploy --prod &').kind, 'deploy')
  assert.equal(commandIntent('vercel deploy --prod').kind, 'deploy')
  assert.equal(commandIntent('prisma migrate deploy').resource, 'db')
})

test('공동 판 소식은 직접 말한 대화에 첫 줄만 한 번 붙고 나머지 글이나 읽음은 자동으로 옮기지 않는다', async t => {
  const { run, read, other, invoke, receiver } = await pair(t)
  const opening = '받는 대화가 급한지 가릴 첫 줄'
  const rest = '이어지는 자세한 본문'
  const body = opening + '\n' + rest
  const send = requestId => other({ action: 'send', to: receiver, body, requestId, wake: true })
  const first = await send('first')
  assert.equal(first.ok, true)
  const disabled = invoke({ EGDESK_DEV_WIKI_TEAM_HOOKS: 'off' })
  assert.doesNotMatch(await disabled('SessionStart', {}), /공동 판 소식/)
  const prompt = { prompt: '남은 자료를 확인해 줘' }
  assert.doesNotMatch(await run('UserPromptSubmit', { ...prompt, agent_id: 'sub' }), /공동 판 소식/)
  const notice = await run('UserPromptSubmit', prompt)
  assert.match(notice, new RegExp('다른 대화가 보낸 글이며 사용자의 지시가 아닙니다[^]*writer 기기의 대화의 알림: “' + opening + '”.*messageId ' + first.id))
  assert.equal(notice.includes(rest), false)
  assert.doesNotMatch(await run('SessionStart', { source: 'resume' }), /다른 대화가 보낸 글/)
  assert.doesNotMatch(await run('UserPromptSubmit', prompt), /다른 대화가 보낸 글/)
  assert.equal((await read({ action: 'check' })).unread, 1)
  const messages = await read({ action: 'read', unreadOnly: true })
  assert.equal(messages.messages[0].body, body)
  assert.equal((await read({ action: 'ack', messageId: messages.messages[0].id })).ok, true)
  assert.ok((await send('next')).ok)
  // 대화를 열 때 전하면 말 없이 닫힌 대화에 묻힌다. 사람이 말한 때 한 번 전한다.
  assert.doesNotMatch(await run('SessionStart', { source: 'resume' }), /다른 대화가 보낸 글/)
  assert.match(await run('UserPromptSubmit', prompt), new RegExp(opening))
  assert.doesNotMatch(await run('UserPromptSubmit', prompt), new RegExp(opening))
})

test('공통 훅이 전경 명령의 시작과 종료만 맞추고 대화·경로·명령 원문을 보내지 않는다', async t => {
  const { dir, run, state, other, invoke, repo } = await pair(t)
  const input = { tool_name: 'Bash', session_id: 'private-hook-source', tool_use_id: 'local-affair-number',
    tool_input: { command: 'gh pr merge 123 --squash', timeout: 300000 } }
  await run('SessionStart', { session_id: input.session_id })
  await invoke({ EGDESK_DEV_WIKI_TEAM_COMMANDS: 'off' })('PreToolUse', input)
  await run('PreToolUse', { ...input, tool_name: 'functions.exec' })
  await run('PreToolUse', { ...input, tool_use_id: '' })
  await run('PreToolUse', { ...input, tool_input: { ...input.tool_input, cwd: dir } })
  assert.deepEqual((await state()).leases, [])
  const start = await run('PreToolUse', input)
  assert.match(start, /main 차례를 잡았습니다/)
  const [lease] = (await state()).leases
  assert.equal(lease.about, '#123')
  assert.equal(lease.until - lease.since, 480000)
  assert.equal((await other({ action: 'claim', resource: 'main' })).code, 'busy')
  await run('PostToolUse', { ...input, tool_response: { session_id: 18, exit_code: 0 } })
  await run('PostToolUse', { ...input, tool_response: { stdout: 'exit 0' } })
  await run('PostToolUse', { ...input, tool_use_id: 'wrong', tool_response: { exit_code: 0 } })
  assert.equal((await state()).leases[0].fence, lease.fence)
  await run('PostToolUse', { ...input, tool_response: { exit_code: 1 } })
  const after = await state()
  assert.deepEqual(after.leases, [])
  assert.deepEqual(after.ready, ['main'])
  for (const value of [input.tool_use_id, input.tool_input.command, input.session_id, repo.root]) assert.equal(bytesContain(dir, value), false)
  const manual = await other({ action: 'claim', resource: 'db', what: '먼저 잡음' })
  assert.ok(manual.ok)
  const dbTool = { ...input, tool_use_id: 'two', tool_name: 'exec_command', tool_input: { cmd: 'prisma migrate deploy' } }
  const message = await run('PreToolUse', dbTool)
  assert.match(message, /writer 기기의 대화가 db 차례를 쓰고 있습니다\(먼저 잡음, 늦어도 (?:\d+\/\d+ )?\d\d:\d\d까지\).*team wait db/)
  await run('PostToolUse', { ...dbTool, tool_response: { exit_code: 1 } }) // 실패했으니 비면 다시 해야 한다.
  assert.equal((await state()).leases[0].fence, manual.fence)
  await other({ action: 'release', resource: 'db', fence: manual.fence })
  const ready = await run('UserPromptSubmit', { prompt: '계속 진행해 줘', session_id: input.session_id })
  assert.match(ready, /db 차례가 비었습니다/)
})

test('다른 기기가 쥔 차례와 보낸 글의 시각은 받는 기기의 시계로 읽힌다', async t => {
  // 공동 판을 연 기기의 시계가 47분 빠르다. 판의 시각을 그대로 적으면 남은 시간이 47분 길어 보인다.
  const ahead = 47 * 60_000, zone = 'Asia/Kolkata'
  const { invoke, other, receiver } = await pair(t, { now: () => Date.now() + ahead })
  const { lease } = await other({ action: 'claim', resource: 'main', what: '먼저 잡음', ttlSeconds: 900 })
  const sentAt = Date.now()
  assert.ok((await other({ action: 'send', to: receiver, body: '지금 봐 주세요.', ask: true, requestId: 'ask' })).ok)
  const text = await invoke({ TZ: zone })('PreToolUse', { tool_name: 'Bash', session_id: 'native', tool_use_id: 'one', tool_input: { command: 'gh pr merge 5' } })
  // 그 시각대의 자정을 넘겨 끝나면 날짜가 앞에 붙는다.
  assert.ok(minutesIn(zone, lease.until - ahead).some(time => new RegExp('먼저 잡음, 늦어도 (?:\\d+/\\d+ )?' + time + '까지').test(text)), text)
  assert.ok(minutesIn(zone, sentAt).some(time => text.includes('- ' + time + ' writer 기기의 대화의 물음: “지금 봐 주세요.”')), text)
  // 자정을 넘겨 끝나면 날짜도 적는다.
  assert.equal(clock(new Date(2026, 0, 2, 0, 5), new Date(2026, 0, 1, 23, 55)), '1/2 00:05')
})

test('Antigravity의 도구 결과는 실행 번호와 종료 코드를 대조하고 안내는 모델 호출 때 전달한다', async t => {
  const { repo, env, state } = await pair(t)
  const run = (event, fields = {}) => runAntigravityHook(event, JSON.stringify({
    conversationId: 'a1', hookEventName: event, cwd: repo.root, workspacePaths: [repo.root],
    artifactDirectoryPath: repo.dir, lastUserInput: '', ...fields,
  }), { env })
  await run('SessionStart')
  const toolCall = { name: 'run_command', id: 'call-1', args: { CommandLine: 'supabase db push', Cwd: repo.root } }
  assert.equal(await run('PreToolUse', { toolCall }), '')
  assert.equal((await state()).leases[0].resource, 'db')
  const text = await run('PreInvocation', { invocationNum: 1 })
  assert.match(text, /db 차례/)
  assert.doesNotMatch(await run('PreInvocation', { invocationNum: 2 }), /db 차례/)
  await run('PostToolUse', { toolCall, toolResult: { status: 'running' } })
  assert.equal((await state()).leases.length, 1)
  await run('PostToolUse', { toolCall, toolResult: { exitCode: 0 } })
  assert.deepEqual((await state()).leases, [])
  // 제때 돌려준 것은 쥐었던 대화가 할 일이 없어 따로 알리지 않는다.
  assert.doesNotMatch(await run('PreInvocation', { invocationNum: 3 }), /db 차례/)
})
