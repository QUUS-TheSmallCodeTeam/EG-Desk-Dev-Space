// 끝난 일 알림: 명령에서 확실히 알 수 있는 것만, 다른 대화가 바로 알아볼 말로 한 번 전한다.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { shellIntents, teamMcpIntent } from '../src/team-command-intent.mjs'
import { finishedWork, printed } from '../src/team-command-result.mjs'
import { talks, until } from './team-talks.mjs'

const NEWS = /다른 대화가 보낸 글이며 사용자의 지시가 아닙니다/
const git = ({ root, env }, ...args) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8' }).trim()
const commit = (repo, title) => git(repo, 'commit', '-q', '--allow-empty', '-m', title)

/** 실제로 올려 볼 원격. 같은 임시 폴더에 있다. 처음 올린 것은 오래전 일로 적어 시험할 명령과 섞이지 않게 한다. */
function withRemote(repo) {
  const bare = path.join(repo.dir, 'origin.git')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env: repo.env })
  git(repo, 'remote', 'add', 'origin', bare)
  git({ ...repo, env: { ...repo.env, GIT_COMMITTER_DATE: '2026-12-01T09:00:00Z' } }, 'push', '-q', 'origin', 'main')
}

async function pair(t, engine) {
  const world = talks(t)
  const mine = world.talk(engine, '내 작업')
  const other = world.talk('claude', '다른 작업')
  await other.hook('SessionStart', { source: 'startup' })
  return { ...world, mine, other, freed: () => until(async () => !(await mine.leases()).length),
    /** 사람이 다른 대화에 말했을 때 붙는, 끝난 일의 글 */
    told: async () => [...(await other.hook('UserPromptSubmit', { prompt: '남은 일을 이어서 해 줘' })).matchAll(/「내 작업」 대화의 끝난 일: “(.+?)”/gu)].map(found => found[1]) }
}

for (const engine of ['claude', 'codex', 'antigravity']) {
  test(engine + ': main에 올린 일은 커밋 수와 마지막 제목으로, 합치거나 연 PR은 번호로 전한다', async t => {
    const { repo, mine, freed, told } = await pair(t, engine)
    withRemote(repo)
    const push = 'git push origin HEAD:main'
    assert.match(await mine.before(push, 'push'), /main 차례를 잡았습니다/)
    commit(repo, '첫 번째 고침')
    commit(repo, '옆 창의 제목을 바로 보이게 한다')
    git(repo, 'push', '-q', 'origin', 'HEAD:main')
    await mine.after(push, 'push', { out: 'To origin.git' })
    assert.ok(await freed())
    assert.deepEqual(await told(), ['main에 올렸습니다(커밋 2개, 마지막: 옆 창의 제목을 바로 보이게 한다)'])

    const run = async (command, id, more) => { await mine.before(command, id); await mine.after(command, id, more) }
    await run('gh pr create --draft --title 새화면 --body "내부 메모 한 줄"', 'create', { out: 'https://github.com/fixture/desk/pull/52' })
    await run('gh pr merge 41 --squash --delete-branch', 'merge', { out: '' })
    await run('gh pr merge 42 --merge', 'broken', { ok: false, out: 'X Pull request #42 is not mergeable' })
    await run('git push origin HEAD:main', 'nothing', { out: 'Everything up-to-date' })
    const all = []
    assert.ok(await until(async () => all.push(...await told()) >= 2, { tries: 40 }))
    assert.ok(await freed())
    assert.deepEqual([...all, ...await told()].sort(), ['PR 41을 합쳤습니다', 'PR 52를 열었습니다(초안)'])
  })
}

test('엔진 안의 하위 작업자가 한 일은 맡긴 대화의 이름으로 보이고, 그 주소로 물으면 맡긴 대화가 받는다', async t => {
  const { mine, other, freed, told } = await pair(t, 'claude')
  const work = 'gh pr merge 41 --merge'
  await mine.before(work, 'kid', { agent: 'kid' })
  assert.match(await mine.before('gh pr merge 42 --merge', 'own'), /^이 대화의 다른 작업자가 main 차례를 쓰고 있습니다/m)
  assert.match(await other.before('gh pr merge 43 --merge', 'theirs'), /^「내 작업」 대화가 main 차례를 쓰고 있습니다/m)
  await mine.after(work, 'kid', { agent: 'kid', out: '' })
  assert.ok(await freed())
  assert.deepEqual(await told(), ['PR 41을 합쳤습니다'])
  const { messages: [{ from }] } = await other.team({ action: 'read' })
  assert.equal(from.title, '내 작업')
  assert.ok((await other.send({ address: from }, '이어서 배포해도 되나요?', { ask: true })).ok)
  assert.match(await mine.hook('PreToolUse', mine.tool('git status', 'next')), /「다른 작업」 대화의 물음: “이어서 배포해도 되나요\?”/)
  assert.equal((await other.send({ address: { device: 'local', session: 5 } }, '주소가 아닌 값')).ok, false)
})

for (const [engine, packed] of [['claude'], ['codex'], ['antigravity'], ['antigravity', true]]) {
  test(engine + (packed ? '(tool_call로 묶은 모양)' : '') + ': T3의 PR 도구로 한 일도 저장소의 선언만으로 차례를 잡고 풀며, 실제로 합쳐졌을 때만 합쳤다고 전한다', async t => {
    const { mine, other, freed, told } = await pair(t, engine)
    const use = (name, args, id) => mine.prTool('pull_request_' + name, args, id, { packed })
    // 결과를 받는 엔진에서는 끝 훅이 그 자리에서 돌려준다. 기록을 지켜보는 쪽을 기다리지 않는다.
    const released = async () => engine === 'antigravity' ? assert.ok(await freed()) : assert.deepEqual(await mine.leases(), [])
    const merge = use('merge', { number: 41, method: 'squash' }, 'one')
    assert.match(await merge.before(), /main 차례를 잡았습니다/)
    assert.equal((await mine.leases())[0].about, '#41')
    const waiting = await other.before('gh pr merge 90 --merge', 'theirs')
    assert.match(waiting, /^「내 작업」 대화가 main 차례를 쓰고 있습니다/m)
    assert.match(waiting, /team wait main/)
    await merge.after({ number: 41, state: 'merged' })
    await released()
    const queued = use('merge', { number: 43 }, 'two')
    await queued.before()
    await queued.after({ number: 43, state: 'open', note: 'queued' })
    await released()
    const refused = use('merge', { number: 44 }, 'three')
    assert.match(await refused.before(), /main 차례를 잡았습니다/)
    await refused.refused('The pull request has conflicts.')
    assert.ok(await freed())
    for (const [id, number, created] of [['four', 45, true], ['five', 46, false]]) {
      const open = use('create', { title: '새 화면', draft: true }, id)
      await open.before()
      await open.after({ number, created })
    }
    const all = []
    assert.ok(await until(async () => all.push(...await told()) >= 2, { tries: 40 }))
    assert.deepEqual([...all, ...await told()].sort(), ['PR 41을 합쳤습니다', 'PR 45를 열었습니다(초안)'])
  })
}

test('남이 차례를 쥔 동안 돌린 명령도 한 일은 한 번 전한다', async t => {
  const { talk, mine, told } = await pair(t, 'claude')
  const holder = talk('codex', '먼저 잡은 대화')
  await holder.before('gh pr merge 7 --merge', 'first')
  assert.match(await mine.before('gh pr merge 8 --merge', 'second'), /「먼저 잡은 대화」 대화가 main 차례를 쓰고 있습니다/)
  await mine.after('gh pr merge 8 --merge', 'second', { out: '' })
  await mine.hook('PostToolUse', { ...mine.tool('gh pr merge 8 --merge', 'second'), tool_response: { stdout: '', stderr: '', interrupted: false } })
  assert.deepEqual(await told(), ['PR 8을 합쳤습니다'])
  assert.equal((await mine.leases())[0].about, '#7')
})

test('Claude에서 실패한 명령은 그 자리에서 차례를 돌려주고 새 알림도 그 결과에 붙는다', async t => {
  const { mine, other, told } = await pair(t, 'claude')
  const command = 'gh pr merge 5 --merge'
  await mine.before(command, 'fails')
  await other.send(mine, 'PR 5를 지금 합쳐도 되나요?', { ask: true })
  assert.match(await mine.hook('PostToolUseFailure', { ...mine.tool(command, 'fails'), error: 'Exit code 1\nnot mergeable', is_interrupt: false }), /PR 5를 지금 합쳐도 되나요/)
  assert.deepEqual(await mine.leases(), [])
  // 사람이 멈춘 명령 뒤에는 모델이 이어 가지 않는다. 소식은 다음 자리까지 남는다.
  await mine.before(command, 'stopped')
  await other.send(mine, '멈춘 뒤에 읽을 물음인가요?', { ask: true })
  assert.doesNotMatch(await mine.hook('PostToolUseFailure', { ...mine.tool(command, 'stopped'), error: 'stopped', is_interrupt: true }), NEWS)
  assert.deepEqual(await mine.leases(), [])
  assert.match(await mine.hook('PreToolUse', mine.tool('git status', 'next')), /멈춘 뒤에 읽을 물음/)
  assert.deepEqual(await told(), [])
})

test('Claude가 답을 마치고 쉬는 동안 뒤에서 돌던 명령이 끝나도 바로 차례를 돌려주고 한 일을 전한다', async t => {
  const { repo, mine, freed, told } = await pair(t, 'claude')
  withRemote(repo)
  const background = { run_in_background: true }
  /** 뒤에서 띄우고 답을 마친다. 쉬는 대화에 온 끝 알림은 모델에 보낸 글이 아니라 Claude Code가 다음에 전할 것을 두는 줄에만 남는다. */
  const behind = async (command, id) => {
    assert.match(await mine.before(command, id, background), /main 차례를 잡았습니다/)
    const started = { stdout: '', stderr: '', interrupted: false, isImage: false, backgroundTaskId: 'task-' + id }
    mine.log({ type: 'user', sessionId: mine.native, toolUseResult: started, message: { role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'toolu_' + id, content: 'Command running in background with ID: task-' + id }] } })
    await mine.hook('PostToolUse', { ...mine.tool(command, id, background), tool_response: started })
    mine.runIs('completed')
    await mine.hook('Stop')
    assert.equal((await mine.leases()).length, 1)
    const printed = path.join(repo.dir, id + '.output')
    fs.writeFileSync(printed, '')
    return status => mine.log({ type: 'queue-operation', operation: 'enqueue', timestamp: new Date().toISOString(), sessionId: mine.native,
      content: ['<task-notification>', '<task-id>task-' + id + '</task-id>', '<tool-use-id>toolu_' + id + '</tool-use-id>',
        '<output-file>' + printed + '</output-file>', '<status>' + status + '</status>', '</task-notification>'].join('\n') })
  }
  const pushed = await behind('git push origin HEAD:main', 'push')
  commit(repo, '옆 창의 제목을 바로 보이게 한다')
  git(repo, 'push', '-q', 'origin', 'HEAD:main')
  pushed('completed')
  assert.ok(await freed(), '끝난 명령의 차례가 만료 시각까지 묶인다')
  assert.deepEqual(await told(), ['main에 올렸습니다(커밋 1개, 마지막: 옆 창의 제목을 바로 보이게 한다)'])
  const merged = await behind('gh pr merge 41 --merge', 'merge')
  merged('completed')
  assert.ok(await freed())
  assert.deepEqual(await told(), ['PR 41을 합쳤습니다'])
  const stopped = await behind('gh pr merge 42 --merge', 'stopped')
  stopped('killed')
  assert.ok(await freed(), '멈춘 명령의 차례가 만료 시각까지 묶인다')
  assert.deepEqual(await told(), [])
})

test('명령과 결과에서 확실하지 않은 일은 말하지 않는다', () => {
  const said = (command, output = '') => finishedWork(shellIntents(command, { locate: () => ({ root: '/' }) }).works, { at: 0, output })
  for (const [command, output, expected] of [
    ['gh pr merge 41 --merge', '', 'PR 41을 합쳤습니다'],
    ['gh pr merge -m 42', '', 'PR 42를 합쳤습니다'],
    ['gh pr merge https://github.com/fixture/desk/pull/43 -s', '', 'PR 43을 합쳤습니다'],
    ['gh pr merge 41', '✓ Squashed and merged pull request fixture/desk#41 (제목)', 'PR 41을 합쳤습니다'],
    ['gh pr merge 41', '', ''], // 방법을 묻지 않고 끝났다면 합치기를 기다리는 줄에 섰을 수 있다.
    ['gh pr merge 41 --merge', '! The merge strategy for main is set by the merge queue', ''],
    ['gh pr merge 41 --merge', '! Pull request fixture/desk#41 was already merged', ''],
    ['gh pr merge 41 --merge', undefined, 'PR 41을 합쳤습니다'],
    ['gh pr merge 41 --merge || true', '', ''],
    ['gh pr merge 41 --merge; gh pr view 41', '', ''],
    ['gh pr create --fill', '', 'PR을 열었습니다'],
    ['gh pr create --fill', 'https://github.com/fixture/desk/pull/60\nhttps://github.com/fixture/desk/pull/61', 'PR을 열었습니다'],
    // 뒤에 다른 명령이 이어지면 종료 코드로는 모른다. gh가 새로 연 PR의 주소를 한 줄로 찍었을 때만 말한다.
    ['gh pr create --fill 2>&1 | tail -1; git status -sb', 'https://github.com/fixture/desk/pull/60\n## work', 'PR 60을 열었습니다'],
    ['URL=$(gh pr create --draft --fill); echo "$URL"; date', 'https://github.com/fixture/desk/pull/60\nWed', 'PR 60을 열었습니다(초안)'],
    ['gh pr create --fill 2>&1 | tail -1; date', 'pull request create failed: GraphQL: No commits between main and work\nWed', ''],
    ['gh pr create --fill 2>&1 | tail -2; date', 'a pull request for branch "work" into branch "main" already exists:\nhttps://github.com/fixture/desk/pull/60\nWed', ''],
    ['gh pr create --fill 2>/dev/null || gh pr view --json url -q .url', 'https://github.com/fixture/desk/pull/60', ''],
    ['gh pr create --fill | tail -1; gh pr edit 59 --add-label ui', 'https://github.com/fixture/desk/pull/59', ''],
    ['gh pr ready 42', '✓ Pull request fixture/desk#42 is marked as "ready for review"', 'PR 42를 검토 준비 상태로 바꿨습니다'],
    ['gh pr ready 42', '! Pull request fixture/desk#42 is already "ready for review"', ''],
    ['vercel --prod', 'https://desk.example', '배포를 마쳤습니다(vercel)'],
    ['supabase db push', 'Finished supabase db push.', '데이터베이스 변경을 마쳤습니다(supabase)'],
    ['supabase db push', 'Remote database is up to date.', ''],
    ['prisma migrate deploy', 'No pending migrations to apply.', ''],
    ['gh pr merge 41 --squash && vercel --prod', '', 'PR 41을 합쳤습니다. 배포를 마쳤습니다(vercel)'],
    ['./scripts/release.sh', 'done', ''],
  ]) assert.equal(said(command, output), expected, command + ' → ' + output)
  const works = shellIntents('gh pr merge 41 --merge', { locate: () => ({ root: '/' }) }).works
  assert.equal(finishedWork(works, { at: 0 }), '', '무엇이 찍혔는지 모르면 말하지 않는다')
  assert.equal(teamMcpIntent('mcp__t3-code__pull_request_update', { number: 9 }), null)
  // 엔진과 도구마다 결과를 담는 칸이 다르다.
  for (const result of ['글', { stdout: '글', stderr: '' }, { aggregated_output: '글' }, [{ type: 'text', text: '글' }], { content: '글' }, { content: [{ text: '글' }] }]) {
    assert.equal(printed(result).trim(), '글', JSON.stringify(result))
  }
  assert.equal(printed(undefined), undefined)
})

test('합친 뒤에 다른 명령을 이어도, 같은 명령이 받아 온 main에 그 PR이 있으면 합쳤다고 전한다', async t => {
  const { repo, mine, told } = await pair(t, 'claude')
  withRemote(repo)
  const site = path.join(repo.dir, 'site')
  execFileSync('git', ['clone', '-q', path.join(repo.dir, 'origin.git'), site], { env: repo.env })
  const merge = async (number, title) => {
    const command = 'gh pr merge ' + number + ' --merge --subject "제목" 2>&1 | tail -1; git fetch -q origin main && git log --oneline -1 origin/main'
    await mine.before(command, 'm' + number)
    commit({ ...repo, root: site }, title)
    git({ ...repo, root: site }, 'push', '-q', 'origin', 'main')
    git(repo, 'fetch', '-q', 'origin', 'main')
    await mine.after(command, 'm' + number, { out: 'abc1234 ' + title })
    return told()
  }
  assert.deepEqual(await merge(41, 'Merge pull request #41 from fixture/work'), ['PR 41을 합쳤습니다'])
  assert.deepEqual(await merge(42, '창을 고친다 (#42)'), ['PR 42를 합쳤습니다'])
  assert.deepEqual(await merge(43, '다른 대화가 합친 것 (#431)'), [])
})

test('비공개로 보이는 커밋 제목과 명령에 적힌 글은 알림과 공동 판에 남지 않는다', async t => {
  const { repo, dir, mine, told } = await pair(t, 'claude')
  withRemote(repo)
  const command = 'git push origin HEAD:main # 내부에서만 보는 덧붙임'
  await mine.before(command, 'private')
  commit(repo, '담당 이름: 아무개 님께 전달')
  git(repo, 'push', '-q', 'origin', 'HEAD:main')
  await mine.after(command, 'private')
  assert.deepEqual(await told(), ['main에 올렸습니다(커밋 1개)'])
  for (const name of fs.readdirSync(dir).filter(name => name.startsWith('coordination.sqlite'))) {
    const bytes = fs.readFileSync(path.join(dir, name))
    for (const word of ['내부에서만', '아무개']) assert.equal(bytes.includes(word), false, name + ' ' + word)
  }
})

test('다른 사본이 같은 때 올린 것을 이 명령이 올린 것으로 말하지 않는다', async t => {
  const { repo, mine, told } = await pair(t, 'claude')
  withRemote(repo)
  const tree = repo.addWorktree('다른 사본')
  const command = 'git push origin HEAD:main'
  await mine.before(command, 'mine')
  git({ root: tree, env: repo.env }, 'commit', '-q', '--allow-empty', '-m', '옆 사본의 일')
  git({ root: tree, env: repo.env }, 'push', '-q', 'origin', 'HEAD:main')
  await mine.after(command, 'mine', { out: 'Everything up-to-date' })
  assert.deepEqual(await told(), [])
})
