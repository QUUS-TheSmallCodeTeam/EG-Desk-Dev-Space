import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runAntigravityHook } from '../src/hooks.mjs'
import { fixtureRepo, hookRunner, splitBranches } from './helpers.mjs'

const notes = {
  'supabase db push': /운영 DB와 시험 DB의 이행 장부/,
  'vercel deploy --prod': /운영에 올라간 판과 시험 환경의 판을 대조하고/,
}

test('Claude와 Codex에서 DB 변경과 배포 명령이 성공하면 두 환경을 대조하라고 알린다', async () => {
  const repo = fixtureRepo()
  const run = hookRunner(repo.env, repo.root).async
  const output = { stdout: '끝', stderr: '', interrupted: false, isImage: false, noOutputExpected: false }
  const codex = code => `Chunk ID: a1\nWall time: 1.0 seconds\nProcess exited with code ${code}\nOutput:\n끝`
  const after = (engine, command, tool_response, tool_input = {}) => run('PostToolUse', {
    session_id: engine + '-1', tool_use_id: 'call-1', tool_name: 'Bash', tool_input: { command, ...tool_input }, tool_response })

  for (const engine of ['claude', 'codex']) await run('SessionStart', { session_id: engine + '-1', source: 'startup' })
  const command = 'supabase db push'
  // 아직 돌거나, 사람이 멈췄거나, 실패한 명령에는 붙지 않는다.
  assert.equal(await after('claude', command, { ...output, stdout: '', backgroundTaskId: 'b1' }), '')
  assert.equal(await after('claude', command, { ...output, interrupted: true }), '')
  assert.equal(await after('claude', command, output, { run_in_background: true }), '')
  assert.equal(await after('codex', command, codex(1)), '')
  assert.equal(await after('codex', command, undefined), '')
  assert.equal(await after('claude', 'git status', output), '')
  for (const [command, note] of Object.entries(notes)) {
    assert.match(await after('claude', command, output), note)
    assert.match(await after('codex', command, codex(0)), note)
  }
  // 하루에 여러 번 배포해도 한 대화에는 한 번만 붙는다. 대화를 요약하면 앞의 글이 사라지므로 다시 붙는다.
  const next = 'vercel deploy --prod'
  assert.equal(await after('claude', next, output) + await after('codex', next, codex(0)), '')
  await run('SessionStart', { session_id: 'claude-1', source: 'compact' })
  assert.match(await after('claude', next, output), notes[next])
  // 견줄 다른 가지가 없는 저장소에서는 병합 뒤에 할 말이 없다.
  assert.equal(await after('claude', 'gh pr merge 12 --squash', output), '')
})

const done = { stdout: '', stderr: '', interrupted: false, isImage: false, noOutputExpected: false }
// 받은 때는 시험을 돌린 시각이라 견주기 전에 글자를 맞춘다.
const timeless = text => text.replace(/\d\d:\d\d에 받은/gu, '오늘 받은')
const BASIS = '오늘 받은 origin/main 기준'

test('git merge가 끝나면 원격 main과 지금 가지에서 서로 빠진 병합의 수와 제목이 붙고, 그 뒤에는 새로 빠진 것만 온다', async () => {
  const repo = fixtureRepo()
  const { merge, land, run: git } = splitBranches(repo, { landed: ['결제 갈래를 합친다', '색인 갈래를 합친다'], here: ['검색 갈래를 합친다'] })
  const hook = hookRunner(repo.env, repo.root).async
  const after = (command, session = 'claude-1', tool_response = done) => hook('PostToolUse', { session_id: session, tool_use_id: 'c', tool_name: 'Bash', tool_input: { command }, tool_response }).then(timeless)
  for (const session of ['claude-1', 'claude-2']) await hook('SessionStart', { session_id: session, source: 'startup' })

  assert.equal(await after('git status'), '')
  merge('화면 갈래를 합친다')
  const first = await after('git merge --no-ff -m "화면 갈래를 합친다" lane-4')
  assert.equal(first, `int에는 origin/main의 병합 2개가 아직 없습니다(${BASIS}). 최근 것: “색인 갈래를 합친다”, “결제 갈래를 합친다”\n` +
    'origin/main에는 int의 병합 1개가 아직 없습니다(방금 합친 것 제외). 최근 것: “검색 갈래를 합친다”')
  // 이어서 합쳐도 이미 알린 것과 스스로 합친 것은 되풀이하지 않는다. 병합이 아닌 커밋 뒤에도 조용하다.
  merge('표 갈래를 합친다')
  assert.equal(await after('git merge --no-ff lane-5'), '')
  git('commit', '-q', '--allow-empty', '-m', '글 고침')
  assert.equal(await after('git commit --allow-empty -m "글 고침"', 'claude-2'), '')
  // 그 사이 다른 대화가 원격 main에 합친 것은 다음 병합 뒤에 온다.
  land('알림 갈래를 합친다')
  merge('메모 갈래를 합친다')
  assert.equal(await after('git merge --no-ff lane-7'), `int에는 origin/main의 병합 1개가 새로 빠져 있습니다(${BASIS}). 최근 것: “알림 갈래를 합친다”`)
  // 원격 main을 모두 받았으면 이 가지에 빠진 것은 없다. 충돌을 풀고 커밋으로 끝낸 병합도 병합이다. 다른 폴더에서 돌려도 같다.
  git('merge', '-q', '--no-commit', '--no-ff', 'origin/main')
  git('commit', '-q', '-m', '원격 main을 받는다')
  const caught = await after(`cd / && git -C "${repo.root}" commit -m "원격 main을 받는다"`, 'claude-2')
  assert.equal(caught, `origin/main에는 int의 병합 4개가 아직 없습니다(${BASIS}). 최근 것: “메모 갈래를 합친다”, “표 갈래를 합친다”, “화면 갈래를 합친다”`)
  git('push', '-q', 'origin', 'int:main')
  assert.equal(await after('git push origin int:main', 'claude-2'), '', '모두 올렸으면 빠진 것이 없다')
})

test('다른 가지를 git pull로 합쳐도 빠진 병합이 붙고, 앞으로 감기만 했거나 받을 것이 없으면 조용하다', async () => {
  const repo = fixtureRepo()
  const { land, run: git } = splitBranches(repo, { landed: ['결제 갈래를 합친다'], here: ['검색 갈래를 합친다'] })
  const hook = hookRunner(repo.env, repo.root).async
  const after = (command, session = 'claude-1') => hook('PostToolUse', { session_id: session, tool_use_id: 'c', tool_name: 'Bash', tool_input: { command }, tool_response: done }).then(timeless)
  for (const session of ['claude-1', 'claude-2']) await hook('SessionStart', { session_id: session, source: 'startup' })
  // from에서 갈라진 갈래 하나를 원격에만 만든다.
  const grow = (lane, from) => {
    git('switch', '-q', '-c', lane, from)
    git('commit', '-q', '--allow-empty', '-m', lane)
    git('push', '-q', 'origin', lane)
    git('switch', '-q', 'int')
    git('branch', '-q', '-D', lane)
  }
  git('push', '-q', '-u', 'origin', 'int')
  grow('ahead', 'int')
  git('push', '-q', 'origin', 'origin/ahead:int')
  git('pull', '-q', '--ff-only')
  assert.equal(await after('git pull --ff-only'), '', '자기 가지를 앞으로 감은 것은 병합이 아니다')

  grow('far', 'origin/main~1')
  git('pull', '-q', '--no-rebase', '--no-edit', 'origin', 'far')
  const both = `int에는 origin/main의 병합 1개가 아직 없습니다(${BASIS}). 최근 것: “결제 갈래를 합친다”`
  assert.equal(await after('git pull --no-rebase --no-edit origin far'), both +
    '\norigin/main에는 int의 병합 1개가 아직 없습니다(방금 합친 것 제외). 최근 것: “검색 갈래를 합친다”')
  // 커밋이 새로 생기지 않아도 다른 가지의 것이 들어왔으면 병합이다.
  land('알림 갈래를 합친다')
  grow('next', 'int')
  git('pull', '-q', '--ff-only', 'origin', 'next')
  assert.equal(await after('git pull --ff-only origin next'), `int에는 origin/main의 병합 1개가 새로 빠져 있습니다(${BASIS}). 최근 것: “알림 갈래를 합친다”`)
  // 어제 끝난 병합 뒤에 받을 것이 없던 pull은 지금 합친 것이 아니다.
  git('pull', '-q', '--no-rebase', '--no-edit', 'origin', 'far')
  const log = path.join(repo.root, '.git', 'logs', 'HEAD')
  fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replaceAll(/> \d+ /gu, '> ' + (Math.floor(Date.now() / 1000) - 86_400) + ' '))
  assert.equal(await after('git pull --no-rebase --no-edit origin far', 'claude-2'), '')
})

// 세 엔진이 같은 저장소에서 명령을 끝낸 뒤 받는 글. Antigravity는 다음 모델 호출에 온다.
function engines(repo) {
  const hook = hookRunner(repo.env, repo.root).async
  const agy = (event, fields = {}) => runAntigravityHook(event, JSON.stringify({ conversationId: 'agy-1', hookEventName: event, cwd: repo.root, workspacePaths: [repo.root],
    artifactDirectoryPath: repo.dir, lastUserInput: '', ...fields }), { env: repo.env })
  const post = (session_id, command, tool_response) => hook('PostToolUse', { session_id, tool_use_id: 'c', tool_name: 'Bash', tool_input: { command }, tool_response })
  let turn = 0
  return {
    start: async () => {
      for (const session_id of ['claude-1', 'codex-1']) await hook('SessionStart', { session_id, source: 'startup' })
      await agy('SessionStart')
      await agy('PreInvocation', { invocationNum: ++turn })
    },
    after: async command => {
      const claude = await post('claude-1', command, done)
      const codex = await post('codex-1', command, 'Chunk ID: a1\nWall time: 1.0 seconds\nProcess exited with code 0\nOutput:\n끝')
      await agy('PostToolUse', { stepIdx: turn, toolCall: { id: 'call-' + turn, name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 5000 } } })
      const later = JSON.parse(await agy('PreInvocation', { invocationNum: ++turn }) || '{}')
      return [claude, codex, JSON.stringify(later).replaceAll('\\n', '\n')].map(timeless)
    },
  }
}

test('배포가 끝나면 배포한 가지와 원격 main에서 서로 빠진 병합의 수와 제목이 세 엔진에 붙고, 없으면 한마디로 줄인다', async () => {
  const repo = fixtureRepo()
  const { land, run: git } = splitBranches(repo, { landed: ['결제 갈래를 합친다', '색인 갈래를 합친다'], here: ['검색 갈래를 합친다'] })
  const { start, after } = engines(repo)
  await start()
  const MISSING = `배포한 int에는 origin/main의 병합 2개가 아직 없습니다(${BASIS}). 최근 것: “색인 갈래를 합친다”, “결제 갈래를 합친다”\n` +
    'origin/main에는 int의 병합 1개가 아직 없습니다. 최근 것: “검색 갈래를 합친다”'
  const all = (texts, expected, message) => texts.forEach((text, i) => assert.ok(text.includes(expected), `${message ?? ''} ${['Claude', 'Codex', 'Antigravity'][i]}: ${text}`))
  const none = (texts, message) => texts.forEach(text => assert.doesNotMatch(text, /병합/u, message))
  all(await after('./deploy.sh --prod 2>&1 | tail -20'), MISSING)
  none(await after('vercel deploy --prod'), '이미 알린 것은 되풀이하지 않는다')
  land('알림 갈래를 합친다')
  all(await after(`cd / && bash "${repo.root}/scripts/deploy.sh" --prod && cd "${repo.root}" && scripts/deploy.sh --prod`), `배포한 int에는 origin/main의 병합 1개가 새로 빠져 있습니다(${BASIS}). 최근 것: “알림 갈래를 합친다”`)
  none(await after('./deploy.sh --prod --dry-run'))
  // 명령에 배포할 가지가 적혀 있으면 지금 가지가 아니라 그 가지를 견준다.
  git('branch', '-q', 'release', 'origin/main~1')
  all(await after('./deploy.sh --prod --branch release'), `배포한 release에는 origin/main의 병합 1개가 아직 없습니다(${BASIS}). 최근 것: “알림 갈래를 합친다”`)
  all(await after('./deploy.sh --prod --branch=main'), `배포한 main에도 origin/main에도 빠진 병합 없음(${BASIS})`)
  none(await after('./deploy.sh --prod --branch=main'))
})

test('DB 변경이 끝나면 지금 가지와 원격 main에서 어긋난 마이그레이션 파일의 수와 이름이 세 엔진에 붙는다', async () => {
  const repo = fixtureRepo()
  const { run: git } = splitBranches(repo)
  const folder = path.join(repo.root, 'supabase', 'migrations')
  const write = (name, text = '-- ' + name) => { fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, name), text) }
  const commit = name => { git('add', '-A', 'supabase'); git('commit', '-q', '-m', name) }
  const { start, after } = engines(repo)
  await start()
  // 마이그레이션 폴더가 없으면 지금 문장만 온다.
  for (const text of await after('supabase db push')) { assert.match(text, notes['supabase db push']); assert.doesNotMatch(text, /마이그레이션/u) }

  git('switch', '-q', 'main')
  write('20261201_base.sql'); write('20261202_user.sql'); commit('base')
  git('switch', '-q', 'int'); git('merge', '-q', '--ff-only', 'main')
  git('switch', '-q', 'main'); write('20261228_pay.sql'); commit('pay')
  git('push', '-q', 'origin', 'main'); git('switch', '-q', 'int')
  write('20261229_index.sql'); commit('index')
  write('20261230_memo.sql') // 막 만들어 아직 커밋하지 않은 것도 DB에는 올라갔다.
  write('20261202_user.sql', '-- 고침')
  write('README.md')
  const GAP = `마이그레이션 파일이 서로 다릅니다(${BASIS}). int에만 2개: 20261230_memo.sql, 20261229_index.sql / origin/main에만 1개: 20261228_pay.sql / 내용이 다른 것 1개: 20261202_user.sql`
  for (const text of await after('supabase db push')) assert.ok(text.includes(GAP), text)
  for (const text of await after('supabase db push')) assert.doesNotMatch(text, /마이그레이션/u, '그대로면 되풀이하지 않는다')
  write('20261202_user.sql'); fs.rmSync(path.join(folder, '20261229_index.sql')); fs.rmSync(path.join(folder, '20261230_memo.sql')); write('20261228_pay.sql')
  for (const text of await after('supabase db push')) assert.ok(text.includes(`마이그레이션 파일은 int에도 origin/main에도 똑같이 있습니다(${BASIS})`), text)
})

test('git이 늦으면 기다리지 않고, 빠진 병합을 볼 명령을 한 번만 준다', async () => {
  const repo = fixtureRepo()
  splitBranches(repo, { landed: ['결제 갈래를 합친다'] })
  const bin = path.join(repo.dir, 'slow')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *--left-right*) exec sleep 5;; esac\nPATH="${repo.env.PATH}" exec git "$@"\n`, { mode: 0o755 })
  const hook = hookRunner({ ...repo.env, PATH: bin + path.delimiter + repo.env.PATH }, repo.root).async
  await hook('SessionStart', { session_id: 'claude-1', source: 'startup' })
  const after = () => hook('PostToolUse', { session_id: 'claude-1', tool_use_id: 'c', tool_name: 'Bash', tool_input: { command: 'gh pr merge 12 --merge' }, tool_response: done })
  assert.equal(await after(), 'origin/main과 int에서 서로 빠진 병합을 제때 읽지 못했습니다. git log --merges --first-parent int..origin/main 으로 볼 수 있습니다.')
  assert.equal(await after(), '')
})

test('gh나 T3의 도구로 PR을 합치면 지금 가지에 빠진 원격 main의 병합이 세 엔진에 붙고, 방금 합친 PR은 세지 않는다', async () => {
  const repo = fixtureRepo()
  const { land } = splitBranches(repo, { landed: ['Merge pull request #11 from owner/pay'], here: ['검색 갈래를 합친다'] })
  const hook = hookRunner(repo.env, repo.root).async
  const LINE = `int에는 origin/main의 병합 1개가 아직 없습니다(방금 합친 것 제외, ${BASIS}). 최근 것: “Merge pull request #11 from owner/pay”`
  // 합친 PR이 아직 받아 둔 main에 없으면 언제의 main으로 견줬는지 말한다.
  const OLDER = `int에는 origin/main의 병합 2개가 아직 없습니다(${BASIS}). 최근 것: “Merge pull request #12 from owner/index”, “Merge pull request #11 from owner/pay”`
  const merged = state => JSON.stringify({ host: 'github.com', repository: 'owner/shop', state })
  const tools = {
    claude: [['mcp__t3-code__pull_request_merge', { number: 12, method: 'merge' }, state => [{ type: 'text', text: merged(state) }]],
      ['Bash', { command: 'gh pr merge 12 --merge' }, state => state === 'merged' ? done : { ...done, interrupted: true }]],
    codex: [['mcp__t3_code__pull_request_merge', { number: 13, method: 'merge' }, state => ({ content: [{ type: 'text', text: merged(state) }], isError: false })]],
  }
  land('Merge pull request #12 from owner/index')
  for (const [engine, calls] of Object.entries(tools)) for (const [i, [tool_name, tool_input, response]] of calls.entries()) {
    const session_id = engine + '-' + i
    await hook('SessionStart', { session_id, source: 'startup' })
    const after = state => hook('PostToolUse', { session_id, tool_use_id: 'c', tool_name, tool_input, tool_response: response(state) }).then(timeless)
    assert.equal(await after('open'), '', tool_name + ': 아직 합쳐지지 않았다')
    assert.equal(await after('merged'), engine === 'codex' ? OLDER : LINE, tool_name)
    assert.equal(await after('merged'), '', tool_name + ': 같은 말을 되풀이하지 않는다')
  }
  // Antigravity는 도구 뒤에 글을 붙일 수 없어 다음 모델 호출에 온다.
  let turn = 0
  const agy = (event, fields = {}) => runAntigravityHook(event, JSON.stringify({ conversationId: 'agy-1', hookEventName: event, cwd: repo.root, workspacePaths: [repo.root],
    artifactDirectoryPath: repo.dir, lastUserInput: '', ...fields }), { env: repo.env })
  await agy('SessionStart')
  await agy('PreInvocation', { invocationNum: ++turn })
  const finish = async (name, args, fields) => {
    await agy('PostToolUse', { stepIdx: turn, toolCall: { id: 'call-' + turn, name, args }, ...fields })
    return agy('PreInvocation', { invocationNum: ++turn })
  }
  const call = ['mcp_t3-code_tool_call', { name: 'pull_request_merge', arguments: { number: 12, method: 'merge' } }]
  assert.doesNotMatch(await finish(...call, { error: 'not mergeable' }), /origin\/main/)
  assert.ok(timeless(await finish(...call)).includes(LINE))
  assert.doesNotMatch(await finish('run_command', { CommandLine: 'gh pr merge 13 --merge', WaitMsBeforeAsync: 5000 }), /origin\/main/)
})

test('Codex가 출력 글자만 줄 때는 앱의 대화 기록에 성공이라고 적힌 명령에만 알린다', async () => {
  const repo = fixtureRepo()
  const run = hookRunner(repo.env, repo.root).async
  const session = 'codex-log'
  const log = path.join(repo.env.HOME, '.codex', 'sessions', '2026', '12', '30', `rollout-2026-12-30T00-00-00-${session}.jsonl`)
  fs.mkdirSync(path.dirname(log), { recursive: true })
  const row = (id, exit_code, thread_id = session) => JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', thread_id, item: { type: 'CommandExecution', id, exit_code } } }) + '\n'
  const after = (command, id, transcript_path = log) => run('PostToolUse', { session_id: session, transcript_path, tool_use_id: id, tool_name: 'Bash', tool_input: { command }, tool_response: '끝\n' })

  await run('SessionStart', { session_id: session, source: 'startup' })
  fs.writeFileSync(log, row('done', 0) + row('failed', 1) + row('other', 0, 'codex-else'))
  const command = 'vercel deploy --prod'
  assert.equal(await after(command, 'failed'), '')
  assert.equal(await after(command, 'not-yet'), '', '기록에 없으면 됐다고 여기지 않는다')
  assert.equal(await after(command, 'other'), '', '다른 대화의 명령은 보지 않는다')
  assert.equal(await after(command, 'done', path.join(repo.dir, 'none.jsonl')), '')
  assert.equal(await after('git status', 'done'), '')
  for (const [command, note] of Object.entries(notes)) assert.match(await after(command, 'done'), note)
})

test('Antigravity에서는 성공한 명령의 대조 안내가 다음 모델 호출에 한 번 붙는다', async () => {
  const repo = fixtureRepo()
  let turn = 0
  const run = (event, fields = {}) => runAntigravityHook(event, JSON.stringify({
    conversationId: 'agy-1', hookEventName: event, cwd: repo.root, workspacePaths: [repo.root],
    artifactDirectoryPath: repo.dir, lastUserInput: '', ...fields }), { env: repo.env })
  await run('SessionStart')
  await run('PreInvocation', { invocationNum: ++turn })
  // 공식 입력에는 명령의 결과가 없고, 실패하면 error가 온다.
  const finish = async (command, fields) => {
    await run('PostToolUse', { stepIdx: turn, toolCall: { id: 'call-' + turn, name: 'run_command', args: { CommandLine: command, WaitMsBeforeAsync: 5000 } }, ...fields })
    return run('PreInvocation', { invocationNum: ++turn })
  }
  assert.doesNotMatch(await finish('supabase db push', { error: 'exit status 1' }), /이행 장부/)
  assert.match(await finish('supabase db push'), notes['supabase db push'])
  assert.doesNotMatch(await run('PreInvocation', { invocationNum: ++turn }), /이행 장부/)
  assert.match(await finish('vercel deploy --prod'), notes['vercel deploy --prod'])
  assert.doesNotMatch(await finish('vercel deploy --prod'), notes['vercel deploy --prod'])
})
