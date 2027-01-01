import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { shellIntents } from '../src/team-command-intent.mjs'
import { commandRepo, currentBranch } from '../src/team-command-repo.mjs'
import { shellCommands } from '../src/team-shell.mjs'
import { callTeam } from '../src/team-service.mjs'
import { fixtureRepo, git, hookRunner, WRAPPER } from './helpers.mjs'

const programs = (source, options = { dir: '/w', home: '/home/me' }) => shellCommands(source, options)
  .map(({ words, dir, sure }) => [words.join(' ').replaceAll('\0', '?'), dir, sure])

test('셸 글에서 실행될 명령과 그때의 폴더, 종료 코드가 말해 주는 성공만 읽는다', () => {
  for (const [source, expected] of [
    ['cd /a && git push', [['git push', '/a', true]]],
    ['cd ../b; (cd /c && x) | y; z', [['x', '/c', false], ['y', '/b', false], ['z', '/b', true]]],
    ['cd ~/p && a; cd "$X" && b; W=/k; cd $W/l && c', [['a', '/home/me/p', false], ['b', null, false], ['c', '/k/l', true]]],
    ['a 2>&1 | tail -3', [['a', '/w', false], ['tail -3', '/w', true]]],
    ['set -eo pipefail\na | tee log\nb', [['a', '/w', true], ['tee log', '/w', true], ['b', '/w', true]]],
    ['set -e; if a; then b; fi; c', [['a', '/w', false], ['b', '/w', false], ['c', '/w', true]]],
    ['a || b', [['a', '/w', false], ['b', '/w', false]]],
    ['a || exit 1', [['a', '/w', true], ['exit 1', '/w', true]]],
    ['! a', [['a', '/w', false]]],
    ['git commit -m "$(cat <<\'EOF\'\n제목 `x` "y\nEOF\n)" && b', [['cat', '/w', false], ['git commit -m ?', '/w', true], ['b', '/w', true]]],
    ['bash <<EOF\ncd /a\nx\nEOF', [['x', '/a', true]]],
    ["bash -lc 'cd a && x' && y", [['x', '/w/a', true], ['y', '/w', true]]],
    ['env -C /e A=1 timeout 60 nohup x >log 2>&1', [['x', '/e', true]]],
    ['echo "gh pr merge 1" # x\n', [['echo gh pr merge 1', '/w', true]]],
    ['cd /a && time (cd b && x 2>&1 | tail -3)', [['x', '/a/b', false], ['tail -3', '/a/b', true]]],
    ['a && b ()', [['a', '/w', true]]],
    ['for t in 1 2; do ( cd /c && x ) & done; y', [['x', '/c', false], ['y', '/w', true]]],
    ['set -e; if ! ( a ); then ( b ); else (c); fi; d', [['a', '/w', false], ['b', '/w', false], ['c', '/w', false], ['d', '/w', true]]],
    ['echo "짝이 맞지 않음', []], ['command -v git', []],
  ]) assert.deepEqual(programs(source), expected, source)
})

function fixture() {
  const repo = fixtureRepo()
  git(repo.root, repo.env, 'remote', 'add', 'origin', 'https://github.com/our-org/our-desk.git')
  const other = path.join(repo.dir, 'other')
  fs.mkdirSync(path.join(other, 'sub'), { recursive: true })
  git(other, repo.env, 'init', '-q', '-b', 'main')
  const tree = repo.addWorktree('linked')
  return { ...repo, other, tree }
}

test('이지데스크 저장소와 그 worktree로 향하는 명령만 차례로 세고, 어느 폴더인지 모르면 센다', () => {
  const { root, other, tree, dir, env } = fixture()
  const found = (command, cwd = root) => shellIntents(command, { cwd, home: env.HOME,
    locate: place => commandRepo(place, cwd), branch: repo => currentBranch(repo.root) }).intents.map(row => row.kind + (row.about ?? ''))
  for (const command of [
    'git push origin main', 'git push -u origin HEAD:main', `cd "${tree}" && git push origin HEAD:main`, `git -C "${tree}" push origin main`,
    'cd "$WORK" && git push origin main', 'git -C "$(pwd)" push origin main', `cd "${dir}/not-yet" && git push origin main`,
    'cd apps && git push origin main', 'git push', 'git push origin HEAD', 'git push https://github.com/Our-Org/our-desk main',
    'git push git@github.com:our-org/our-desk.git HEAD:main', 'x=$(git push origin main 2>&1); echo "$x"',
    'git commit -m "$(cat <<\'EOF\'\n제목\n\n본문 (한 줄)\nEOF\n)" && git push origin main 2>&1 | tail -3',
    `cd "${tree}" && time (git push origin HEAD:main 2>&1 | tail -3)`,
  ]) assert.deepEqual(found(command), ['merge'], command)
  for (const command of [
    `cd "${other}" && git push origin main`, `git -C "${other}" push origin main`, `git -C "${other}" -C sub push origin main`,
    `git --git-dir="${other}/.git" push origin main`, `cd "${other}/sub"; git push origin main`, `W="${other}"; cd "$W" && git push origin main`,
    `cd "${dir}" && git push origin main`, `cd "${other}" && npm run deploy`, `npm --prefix "${other}" run deploy`, `cd "${other}" && ./release.sh`,
    'git push --dry-run origin main', 'git push -n origin main', 'git push -nu origin main', 'git push https://github.com/someone/else.git main',
    `git push "${other}" main`, 'git push --tags', 'git push origin feature', 'git push origin main:feature',
    'gh pr merge 3 -R someone/else --squash', 'gh pr merge https://github.com/someone/else/pull/3', 'GH_REPO=someone/else gh pr merge 3',
    'gh pr merge 3 --disable-auto', 'gh pr ready 3 --undo', 'gh pr create --web', 'vercel build --prod', 'vercel pull --prod', 'fly deploy --build-only',
  ]) assert.deepEqual(found(command), [], command)
  assert.deepEqual(found('git push', tree), [])
  assert.deepEqual(found('git push origin main', other), [])
  assert.deepEqual(found(`cd "${root}" && git push origin main`, other), ['merge'])
  assert.deepEqual(found('gh pr merge --squash --body "정리 41" 42'), ['merge#42'])
  assert.deepEqual(found('gh pr merge https://github.com/our-org/our-desk/pull/43 -s'), ['merge#43'])
  assert.deepEqual(found('gh pr merge 44 -R our-org/our-desk', other), [])
  assert.deepEqual(found('gh pr merge 45 --repo Our-Org/Our-Desk'), ['merge#45'])
  assert.deepEqual(shellIntents(`cd "${other}" && ./deploy.sh`, { cwd: root, locate: place => commandRepo(place, root) }).candidates, [])
})

const engines = {
  claude: (env, cwd) => (id, command, at = cwd) => hookRunner({ ...env, CLAUDECODE: '1', CLAUDE_PROJECT_DIR: cwd }, cwd)
    .async('PreToolUse', { cwd: at, tool_name: 'Bash', tool_use_id: id, tool_input: { command } }),
  codex: (env, cwd) => (id, command, at = cwd) => hookRunner({ ...env, CODEX_THREAD_ID: 'native' }, cwd)
    .async('PreToolUse', { cwd: at, tool_name: 'Bash', tool_use_id: id, tool_input: { command } }),
  antigravity: (env, cwd) => async (id, command, at = cwd) => {
    const child = spawn(WRAPPER, ['hook-agy', 'PreToolUse'], { cwd, env, stdio: ['pipe', 'ignore', 'inherit'] })
    child.stdin.end(JSON.stringify({ cwd, conversationId: 'native', hookEventName: 'PreToolUse', toolCall: { name: 'run_command', id, args: { CommandLine: command, Cwd: at } } }))
    await once(child, 'close')
  },
}
for (const [name, start] of Object.entries(engines)) {
  test(name + ' 대화에서 다른 저장소에 올리는 명령은 main 차례를 잡지 않는다', async () => {
    const { root, env, other, tree } = fixture()
    const mine = { ...env, T3CODE_THREAD_ID: 'mcp:' + name }
    const run = start(mine, root)
    const leases = async () => (await callTeam({ action: 'check' }, { env: mine })).leases.length
    await hookRunner(mine, root).async('SessionStart')
    await run('a', 'git push origin main', other)
    await run('b', `cd "${other}" && git push origin main`)
    await run('c', `git -C "${other}" push origin main`)
    await run('d', 'git push -n origin main')
    assert.equal(await leases(), 0)
    await run('e', `cd "${tree}" && git push origin HEAD:main`)
    assert.equal(await leases(), 1)
  })
}
