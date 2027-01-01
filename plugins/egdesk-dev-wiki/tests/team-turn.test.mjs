import assert from 'node:assert/strict'
import test from 'node:test'
import { git } from './helpers.mjs'
import { minutesIn, talks, until } from './team-talks.mjs'

const free = talk => until(async () => !(await talk.leases()).length)

for (const engine of ['claude', 'codex', 'antigravity']) {
  test(engine + ' 대화에서 차례가 잡히고 끝나면 풀리며 남이 쥔 차례가 보인다', async t => {
    const { talk } = talks(t)
    const mine = talk(engine, '내 병합', { hookEnv: { TZ: 'America/New_York' } })
    const other = talk('claude', '배포 확인')
    assert.match(await mine.before('gh pr merge 91 --squash', 'a'), /main 차례를 잡았습니다/)
    const [lease] = await mine.leases()
    assert.equal(lease.session, mine.address.session)
    assert.equal(lease.about, '#91')
    await mine.after('gh pr merge 91 --squash', 'a')
    assert.ok(await free(mine), '끝난 뒤에도 차례가 남음')
    // 다른 대화가 쥐고 있으면 누가 무엇을 하는지 이 엔진에서도 보인다.
    assert.match(await other.before('gh pr merge 92', 'b'), /main 차례를 잡았습니다/)
    const busy = await mine.before('git push origin main', 'c')
    assert.match(busy, /「배포 확인」 대화가 main 차례를 쓰고 있습니다\(PR 92 병합, 늦어도 (?:\d+\/\d+ )?\d\d:\d\d까지\)/)
    const [held] = await mine.leases()
    assert.equal(held.session, other.address.session)
    assert.ok(minutesIn('America/New_York', held.until).some(time => busy.includes(time + '까지')), '이 기기의 시각이 아님: ' + busy)
  })
}

test('Codex 훅의 환경변수에 없거나 남의 것인 대화 번호를 T3 기록에서 바로잡는다', async t => {
  const { talk } = talks(t)
  const first = talk('claude', '먼저 연 대화')
  // T3는 모든 Codex 대화를 한 프로세스로 돌려, 그 프로세스를 띄운 대화의 번호가 남아 있을 수 있다.
  const codex = talk('codex', '코덱스 대화', { hookEnv: { T3CODE_THREAD_ID: first.thread } })
  assert.match(await codex.before('supabase db push', 'a'), /db 차례를 잡았습니다/)
  assert.equal((await codex.leases())[0].session, codex.address.session)
  await codex.after('supabase db push', 'a')
  assert.ok(await free(codex))
  // 아직 기록에 적히지 않은 새 대화의 일을 남의 이름으로 잡지 않는다. 적힌 뒤에는 자기 이름으로 잡는다.
  const fresh = talk('codex', '갓 연 대화', { known: false, hookEnv: { T3CODE_THREAD_ID: first.thread } })
  await fresh.before('supabase db push', 'b')
  assert.equal((await first.leases()).some(lease => lease.session === first.address.session), false)
  await fresh.board({ action: 'check' })
  for (const lease of await fresh.leases()) assert.notEqual(lease.session, first.address.session)
})

test('대화 안에서 따로 띄운 실행과 하위 작업자의 차례는 부모 대화의 것과 섞이지 않는다', async t => {
  const { talk } = talks(t)
  const parent = talk('claude', '부모 대화')
  const nested = { session_id: 'nested-run', transcript_path: parent.file.replace(parent.native, 'nested-run') }
  const merge = (id, fields) => parent.hook('PreToolUse', { ...parent.tool('gh pr merge 7', id), ...fields })
  assert.match(await merge('nested', nested), /main 차례를 잡았습니다/)
  const [lease] = await parent.leases()
  assert.match(lease.session, /^work:/)
  assert.match(await parent.before('gh pr merge 8', 'own'), /main 차례/)
  assert.equal((await parent.leases())[0].fence, lease.fence)
  await parent.hook('PostToolUse', { ...parent.tool('gh pr merge 7', 'nested'), ...nested, tool_response: { stdout: 'merged', stderr: '', interrupted: false } })
  assert.deepEqual(await parent.leases(), [])
  assert.match(await parent.hook('PreToolUse', parent.tool('supabase db push', 'sub', { agent: 'agent-1' })), /db 차례를 잡았습니다/)
  assert.match((await parent.leases())[0].session, /^work:/)
})

test('기록만 남기는 검토와 위키가 할 말이 없는 폴더에서도 차례는 실제로 도는 명령만 센다', async t => {
  const { talk, repo } = talks(t)
  const codex = talk('codex', '코덱스 대화')
  const merge = codex.tool('gh pr merge 5', 'review')
  assert.doesNotMatch(await codex.hook('PreToolUse', { ...merge, review_only: true }), /차례/)
  assert.deepEqual(await codex.leases(), [])
  // 다른 폴더에 서 있어도 명령이 이 저장소로 향하면 센다.
  const outside = { cwd: repo.dir }
  assert.match(await codex.hook('PreToolUse', { ...codex.tool("cd '" + repo.root + "' && git push origin main", 'far') }, outside), /main 차례를 잡았습니다/)
  codex.finish("cd '" + repo.root + "' && git push origin main", 'far')
  assert.ok(await free(codex))
  assert.doesNotMatch(await codex.hook('PreToolUse', codex.tool('git push origin main', 'elsewhere'), outside), /차례/)
  assert.deepEqual(await codex.leases(), [])
})

test('T3 도구로 하는 병합도 우리 저장소의 것만 센다', async t => {
  const { talk, repo } = talks(t)
  git(repo.root, repo.env, 'remote', 'add', 'origin', 'https://github.com/example/desk.git')
  const mine = talk('claude', '병합 담당')
  const merge = (id, args) => mine.hook('PreToolUse', { tool_name: 'mcp__t3-code__tool_call', tool_use_id: id,
    tool_input: { name: 'pull_request_merge', arguments: { expectedHeadSha: 'a'.repeat(40), ...args } } })
  assert.doesNotMatch(await merge('toolu_a', { number: 3, repository: 'example/other' }), /차례/)
  assert.deepEqual(await mine.leases(), [])
  assert.match(await merge('toolu_b', { number: 41, repository: 'example/desk' }), /main 차례를 잡았습니다/)
  assert.equal((await mine.leases())[0].about, '#41')
})
