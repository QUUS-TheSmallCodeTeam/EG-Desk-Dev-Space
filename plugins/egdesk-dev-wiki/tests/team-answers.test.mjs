// 공동 판으로 물은 쪽이 답이 언제 올지, 온 답이 어느 판을 보고 쓴 것인지 아는지. 실제 MCP 서버와 훅, 지어낸 T3 기록으로 본다.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { lockTeamWake } from '../src/team-wake.mjs'
import { watchTeam } from '../src/team-watch.mjs'
import { bytesContain, git, mcpClient } from './helpers.mjs'
import { talks, until } from './team-talks.mjs'

const RESTING = /^받는 대화는 지금 쉬고 있어 다음에 사람이 말을 걸 때에야 이 글을 봐요\. /

test('쉬는 대화에 물으면 보낸 결과에 바로 깨우는 길이 붙고, 일하는 중이거나 깨어날 대화에는 붙지 않는다', async t => {
  const { talk, repo } = talks(t)
  const mine = talk('claude', '묻는 대화')
  const mcp = mcpClient(t, { env: mine.own, cwd: repo.root })
  const send = async (to, more = {}) => (await mcp.call('wiki_team', { action: 'send', to: to.address, body: '지금 올려도 되나요?', ask: true, requestId: randomUUID(), ...more })).data
  for (const engine of ['codex', 'antigravity', 'claude']) {
    const other = talk(engine, engine + ' 대화')
    assert.equal('resting' in await send(other), false, engine + ': 일하는 중이면 다음 도구에서 본다')
    other.runIs('completed')
    const { id, resting } = await send(other)
    assert.match(resting, RESTING, engine)
    assert.ok(resting.endsWith(`바로 깨우려면 t3_thread_send에 threadId “${other.thread}”, clientRequestId “wiki-team-${id}”, message “공동 판 알림 ${id}번을 읽고 답해 주세요”를 넣어 부르세요.`), resting)
    // 답을 바라지 않는 글은 늦게 보아도 된다.
    assert.equal('resting' in await send(other, { ask: false, wake: false }), false, engine)
    assert.match((await send(other, { ask: false, wake: true })).resting, /번을 읽어 주세요”를 넣어 부르세요\.$/)
  }
  // Claude의 깨우기 훅이 기다리는 대화는 저절로 깨어난다.
  const waiting = talk('claude', '깨우기를 기다리는 대화')
  waiting.runIs('completed')
  const unlock = lockTeamWake(waiting.settings, 'claude')
  try { assert.equal('resting' in await send(waiting), false) } finally { unlock() }
  assert.match((await send(waiting)).resting, RESTING, '기다리던 프로세스가 끝났으면 깨어나지 않는다')
})

test('team watch를 켜 둔 대화에는 깨우는 길을 되풀이하지 않고, 답할 때도 받는 쪽이 쉬면 알린다', async t => {
  const { talk } = talks(t)
  const mine = talk('claude', '묻는 대화')
  const other = talk('codex', '답하는 대화')
  other.runIs('completed')
  const stop = new AbortController()
  t.after(() => stop.abort())
  const watch = watchTeam(other.own, stop.signal, { deliver: async () => 'accepted' })
  assert.ok(await until(() => { const free = lockTeamWake(other.settings, 'watch'); free?.(); return !free }))
  assert.equal('resting' in await mine.send(other, '지금 올려도 되나요?', { ask: true }), false)
  stop.abort()
  await watch
  const asked = await mine.send(other, '지금 올려도 되나요?', { ask: true })
  assert.match(asked.resting, RESTING)
})

test('묻고 차례를 끝낸 대화에 답하면, 답한 쪽이 그 대화를 깨우는 길을 받는다', async t => {
  const { talk, repo } = talks(t)
  for (const [asking, answering] of [['codex', 'claude'], ['antigravity', 'codex'], ['claude', 'antigravity']]) {
    const [asked, asker] = [talk(answering, '답하는 대화'), talk(asking, '묻는 대화')]
    const mcp = mcpClient(t, { env: asked.own, cwd: repo.root })
    const reply = async question => (await mcp.call('wiki_team', { action: 'send', replyTo: question.id, body: '올려도 돼요.', requestId: randomUUID() })).data
    assert.equal('resting' in await reply(await asker.send(asked, '지금 올려도 되나요?', { ask: true })), false, asking + ': 아직 일하는 중이면 도구를 쓸 때 답이 붙는다')
    const question = await asker.send(asked, '그럼 배포도 하나요?', { ask: true })
    asker.runIs('completed')
    const { id, resting } = await reply(question)
    assert.match(resting, RESTING, asking)
    assert.ok(resting.endsWith(`t3_thread_send에 threadId “${asker.thread}”, clientRequestId “wiki-team-${id}”, message “공동 판 알림 ${id}번을 읽어 주세요”를 넣어 부르세요.`), resting)
    await mcp.close()
  }
})

test('물을 대화를 고를 때 이 대화를 맡긴 대화가 맨 앞에, 이 대화가 맡긴 대화가 그다음에 이름표와 함께 온다', async t => {
  const { talk, db, dir, repo } = talks(t)
  const [main, side, gone] = [talk('claude', '전체 일'), talk('antigravity', '문서 고치기'), talk('claude', '지운 대화')]
  const hand = (from, to) => db.prepare("INSERT INTO orchestration_v2_projection_subagents(subagent_id,thread_id,child_thread_id,status) VALUES (?,?,?,'running')").run(randomUUID(), from.thread, to.thread)
  const peers = async who => {
    const mcp = mcpClient(t, { env: who.own, cwd: repo.root })
    const { data } = await mcp.call('wiki_team', { action: 'check' })
    await mcp.close()
    return data.peers
  }
  const seen = async who => (await peers(who)).map(({ title, relation }) => [title, relation])
  hand(main, side)
  for (const engine of ['claude', 'codex', 'antigravity']) {
    const [mine, child] = [talk(engine, engine + '가 할 일'), talk('codex', engine + '가 나눈 일')]
    hand(main, mine); hand(mine, child)
    // 맡긴 대화가 최근 대화에 없어도 물을 주소가 온다.
    const [first] = await peers(mine)
    assert.deepEqual(first, { ...(engine === 'claude' ? {} : { at: first.at }), ...main.address, relation: '이 대화를 맡긴 대화', title: '전체 일' })
    await main.team({ action: 'check' }); await child.team({ action: 'check' }); await side.team({ action: 'check' })
    assert.deepEqual((await seen(mine)).slice(0, 4), [['전체 일', '이 대화를 맡긴 대화'], [engine + '가 나눈 일', '이 대화가 맡긴 대화'], [engine + '가 할 일', undefined], ['문서 고치기', undefined]])
    assert.equal((await mine.team({ action: 'send', to: main.address, body: '이대로 할까요?', ask: true, requestId: randomUUID() })).ok, true)
  }
  assert.deepEqual((await seen(main)).slice(0, 4).map(([, relation]) => relation), Array(4).fill('이 대화가 맡긴 대화'))
  assert.equal(bytesContain(dir, '맡긴 대화'), false, '공동 판에는 남기지 않는다')
  // 맡긴 대화를 지웠거나 맡긴 기록을 읽지 못하면 전과 같다.
  const orphan = talk('codex', '남은 일')
  hand(gone, orphan)
  db.prepare("UPDATE orchestration_v2_projection_threads SET deleted_at='2026-12-30T00:00:00Z' WHERE thread_id=?").run(gone.thread)
  assert.deepEqual((await seen(orphan))[0], ['남은 일', undefined])
  db.exec('DROP TABLE orchestration_v2_projection_subagents')
  assert.ok((await seen(side)).every(([, relation]) => relation === undefined))
})

test('물음에 답하면 본 커밋을 적지 않아도 읽을 때 그 뒤로 몇 커밋 지났는지 안다', async t => {
  const { talk, repo } = talks(t)
  const [mine, other] = [talk('claude', '묻는 대화'), talk('codex', '답하는 대화')]
  const commit = (cwd, note) => { git(cwd, repo.env, 'commit', '-q', '--allow-empty', '-m', note); return git(cwd, repo.env, 'rev-parse', '--short=12', 'HEAD') }
  const side = repo.addWorktree('답하는 쪽 사본')
  const tool = (who, cwd) => { const mcp = mcpClient(t, { env: who.own, cwd }); return async args => (await mcp.call('wiki_team', { requestId: randomUUID(), ...args })).data }
  const [here, there] = [tool(mine, repo.root), tool(other, side)]
  const seen = commit(side, '답하는 쪽이 본 판')
  git(repo.root, repo.env, 'merge', '-q', '--ff-only', seen)
  const answer = async (body, more) => {
    const { id } = await there({ action: 'send', to: mine.address, body, ...more })
    return (await here({ action: 'read', messageId: id, requestId: undefined })).messages[0]
  }

  // 같은 커밋을 보고 있으면 달라진 것이 없다. 글에는 본 커밋이 남는다.
  const same = await answer('모서리는 이미 둥글어요.', { commit: 'HEAD' })
  assert.equal(same.body, `모서리는 이미 둥글어요.\n\n[본 커밋 ${seen}]`)
  assert.equal('sinceSeen' in same, false)
  commit(repo.root, '하나'); commit(repo.root, '둘')
  assert.equal((await answer('모서리는 이미 둥글어요.', { commit: seen })).sinceSeen, `글쓴이가 본 커밋 ${seen} 뒤로 이 폴더에 커밋 2개가 더 들어왔어요. 그 사이 바뀐 것인지 보세요.`)
  // 답한 쪽이 앞서 있거나 갈라져 있어도 어느 쪽에 무엇이 더 있는지 안다.
  const ahead = commit(side, '답하는 쪽에만 있는 것')
  assert.equal((await answer('그 줄은 지웠어요.', { commit: 'HEAD' })).sinceSeen, `글쓴이가 본 커밋 ${ahead}에는 이 폴더에 없는 커밋 1개가 있고, 이 폴더에는 그쪽이 못 본 커밋 2개가 있어요.`)
  git(repo.root, repo.env, 'reset', '-q', '--hard', seen)
  assert.equal((await answer('그 줄은 지웠어요.', { commit: 'HEAD' })).sinceSeen, `글쓴이가 본 커밋 ${ahead}에는 이 폴더에 없는 커밋 1개가 있어요.`)
  // 물음에 답하는 글에는 적지 않아도 답할 때 그 폴더의 커밋이 들어간다. 묻거나 알리는 글은 그대로다.
  const plain = await answer('그냥 알림이에요.')
  assert.deepEqual([plain.body, 'sinceSeen' in plain], ['그냥 알림이에요.', false])
  const { id: replyTo } = await here({ action: 'send', to: other.address, body: '모서리를 둥글게 했나요?', ask: true })
  const requestId = randomUUID()
  const reply = await answer('네, 됐어요.', { replyTo, requestId })
  assert.equal(reply.body, `네, 됐어요.\n\n[본 커밋 ${ahead}]`)
  assert.equal(reply.sinceSeen, `글쓴이가 본 커밋 ${ahead}에는 이 폴더에 없는 커밋 1개가 있어요.`)
  // 답이 끊겨 같은 번호로 다시 보내면, 그 사이 커밋이 늘었어도 처음 보낸 글 하나로 남는다.
  commit(side, '답한 뒤에 한 것')
  assert.equal((await answer('네, 됐어요.', { replyTo, requestId })).id, reply.id)
  // 적을 자리가 없으면 답만 그대로 보낸다.
  const again = await here({ action: 'send', to: other.address, body: '모서리가 둥근가요?', ask: true })
  const long = '가'.repeat(1490)
  assert.equal((await answer(long, { replyTo: again.id })).body, long)
  // 이 저장소에 없는 커밋은 보내기 전에 알린다.
  const missing = await there({ action: 'send', to: mine.address, body: '답', commit: 'abcdef1' })
  assert.deepEqual([missing.ok, missing.code], [false, 'TEAM_COMMIT'])
  assert.match((await there({ action: 'send', to: mine.address, body: '가'.repeat(1490), commit: 'HEAD' })).message, /1,470자 안쪽/)
  // 묻는 글을 받은 대화는 답하는 법도 그 자리에서 안다.
  await here({ action: 'send', to: other.address, body: '그림자도 넣었나요?', ask: true })
  assert.match(await other.before('git status', 'look'), /답은 wiki_team의 send, replyTo \d+\)/)
})
