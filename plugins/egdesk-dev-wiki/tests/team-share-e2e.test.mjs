// 공동 판에 이은 두 컴퓨터에서, 실제 훅과 MCP로 한쪽에서 말로 정한 것이 다른 쪽의 세 엔진에 저절로 닿는지.
// 두 컴퓨터는 자료 폴더, 홈, 저장소가 서로 다른 임시 폴더다. 공동 판을 여는 서버는 이 시험의 프로세스가 맡으므로, 이은 컴퓨터의 명령은 기다리며 멈추지 않게 부른다.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { storagePaths } from '../src/schema.mjs'
import { teamDirectory } from '../src/team-connection.mjs'
import { startTeamService, teamRequest } from '../src/team-service.mjs'
import { provisionTeamDevice } from '../src/team-transport.mjs'
import { WRAPPER, bytesContain, fixtureRepo, hookRunner, mcpClient } from './helpers.mjs'

const exec = promisify(execFile)
async function command({ root, env }, args, input) {
  const job = exec(WRAPPER, args, { cwd: root, env, timeout: 30_000 })
  job.child.stdin.end(input ? JSON.stringify(input) : '')
  const { stdout } = await job
  return stdout.trim() ? JSON.parse(stdout) : null
}
async function eventually(read) {
  for (const until = Date.now() + 25_000; Date.now() < until;) {
    const result = await read()
    if (result) return result
    await delay(100)
  }
  assert.fail('시간 안에 공동 판에 올라가지 않음')
}

/** 열어 둔 대화 하나. start는 대화를 열고 ask는 말을 건다. 둘 다 훅이 붙인 글을 준다. */
const hooks = extra => (repo, id) => {
  const hook = hookRunner({ ...repo.env, ...extra(repo.root) }, repo.root)
  return { start: () => hook.async('SessionStart', { session_id: id, source: 'startup' }), ask: prompt => hook.async('UserPromptSubmit', { session_id: id, prompt }) }
}
function antigravity(repo, id) {
  const send = async (event, fields) => (await command(repo, ['hook-agy', event], { conversationId: id, hookEventName: event, cwd: repo.root, workspacePaths: [repo.root],
    artifactDirectoryPath: repo.dir, transcriptPath: path.join(repo.dir, 'transcript.jsonl'), modelName: 'auto', lastUserInput: '', ...fields }))?.injectSteps[0].systemMessage.systemMessage ?? ''
  return { start: () => send('SessionStart', { source: 'startup' }), ask: prompt => send('PreInvocation', { invocationNum: 0, lastUserInput: prompt }) }
}
const ENGINES = { Claude: hooks(root => ({ CLAUDE_PROJECT_DIR: root })), Codex: hooks(() => ({})), Antigravity: antigravity }

/** 그 컴퓨터의 AI가 사람의 말을 받아 위키 도구로 적는다. */
const recorder = mcp => async (title, note, words, more = {}) => {
  const { data } = await mcp.call('wiki_record_correction', { area: 'desk', kind: 'decision', title, note, readWhen: `${title} 볼 때`, why: '사람이 정했다',
    evidence: { kind: 'said', quote: words }, userMessage: words, separate: true, ...more })
  assert.equal(data.ok, true, JSON.stringify(data))
  return data
}

test('한 컴퓨터에서 말로 정한 것이 저절로 올라가 다른 컴퓨터의 세 엔진에 붙고, 고치거나 거두면 열어 둔 대화에 알린다', async t => {
  const [host, guest] = ['host', 'guest'].map(name => { const repo = fixtureRepo(); return { ...repo, env: { ...repo.env, T3CODE_THREAD_ID: `mcp:${name}` } } })
  const dir = teamDirectory(host.env)
  const server = await startTeamService({ dir })
  t.after(() => server.close())
  const board = async id => (await teamRequest({ dir, device: 'local', session: 'qa' }, { action: 'current', limit: 100 })).changes.find(change => change.id === id)
  const arrives = (id, rev) => eventually(async () => (await board(id))?.rev === rev)

  // 잇기 전에 정한 것도 이은 뒤에 간다.
  const hostMcp = mcpClient(t, { env: host.env, cwd: host.root })
  const onHost = recorder(hostMcp)
  const color = await onHost('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자')
  await delay(300)
  assert.equal(await board(color.id), undefined)
  const { ok, device, message } = await command(guest, ['team', 'join', server.url, provisionTeamDevice(dir, 'guest').file])
  assert.deepEqual([ok, device], [true, 'guest'])
  assert.match(message, /저절로 오가요/)
  const here = ENGINES.Claude(host, 'host-talk')
  assert.ok((await here.start()).includes(color.id))
  await arrives(color.id, 1)

  // 엔진마다 그 직전에 정한 규칙이 대화를 열 때 바로 붙는다.
  const open = {}, known = [color.id]
  for (const [index, [engine, connect]] of Object.entries(ENGINES).entries()) {
    const rule = await onHost(`${engine} 화면의 말투`, `${engine} 화면의 글은 ${'일이삼'[index]}번 말투로 쓴다.`, `${engine} 화면은 ${'일이삼'[index]}번 말투로 가자`, { kind: 'rule' })
    await arrives(rule.id, 1)
    known.push(rule.id)
    open[engine] = connect(guest, `guest-${engine}`)
    const start = await open[engine].start()
    assert.ok(start.includes(rule.id) && start.includes(`${engine} 화면의 글은 ${'일이삼'[index]}번 말투로 쓴다.`), `${engine}: 규칙이 붙음`)
    assert.ok(start.includes(color.id) && start.includes('사람이 정한 것'), `${engine}: 결정이 사람이 정한 것으로 붙음`)
  }

  // 훅이 바로 적은 말도 저절로 간다. 받은 컴퓨터에서는 다음 말에 이어 붙는다.
  const heard = await here.ask('앞으로 회의록은 세 줄로 요약해 줘')
  const minutes = heard.match(/note\/[0-9a-f]{12}/g)?.find(id => !known.includes(id))
  assert.ok(minutes, heard)
  await arrives(minutes, 1)
  assert.match(await open.Claude.ask('회의록은 어떤 모양으로 적으면 돼?'), /회의록[^\n]*(?:3줄|세 줄)/)

  // 받은 컴퓨터에서 고치면 처음 정한 컴퓨터의 열린 대화가 알고, 거두면 다시 처음 컴퓨터가 안다.
  const guestMcp = mcpClient(t, { env: guest.env, cwd: guest.root })
  const onGuest = recorder(guestMcp)
  await onGuest('카드 바탕색', '카드 바탕은 파란색으로 둔다.', '카드는 파란색으로 바꾸자', { targetId: color.id, baseRev: 1, separate: undefined })
  await arrives(color.id, 2)
  const changed = await here.ask('그 부분은 이어서 해 줘')
  assert.match(changed, /앞서 받은 「카드 바탕색」 글은 그 뒤에 바뀌었어요/)
  assert.match(changed, /카드 바탕은 파란색으로 둔다/)
  await onGuest('카드 바탕색을 거둠', '카드 바탕색 결정을 거둔다.', '카드 바탕색 얘기는 없던 걸로 하자', { directive: { source: 'user', action: 'withdraw', previousId: color.id }, separate: undefined })
  await eventually(async () => !await board(color.id))
  const gone = await here.ask('이어서 해 줘')
  assert.ok(gone.includes(`앞서 받은 [${color.id}] 글은 다른 컴퓨터에서 거뒀거나`), gone.slice(0, 400))
  assert.doesNotMatch(await here.ask('이어서 해 줘'), /다른 컴퓨터에서 거뒀거나/)

  // 이 컴퓨터에만 걸리는 말은 적히기만 하고 나가지 않는다. 올리지 않은 까닭은 명령으로 본다.
  const local = await onHost('시험 수', '이 맥에서는 시험을 하나씩만 돌린다.', '맥이 바쁘니까 시험은 하나씩만 해')
  const status = await eventually(async () => { const now = await command(host, ['team', 'share', 'status']); return now.waiting.length === 0 && now })
  assert.deepEqual(status.notShared.map(item => item.id), [local.id])
  assert.match(status.notShared[0].why, /이 컴퓨터에만 걸리는 말/)
  assert.equal(bytesContain(dir, '이 맥에서는'), false)
  for (const words of ['카드는 회색으로 하자', '회의록은 세 줄로 요약해 줘']) assert.equal(bytesContain(dir, words), false, words)
  const { shared } = (await guestMcp.call('wiki_sync')).data
  assert.deepEqual([shared.linked, shared.sharing, shared.received, shared.trouble], [true, 'on', 4, undefined])
})

test('이어지지 않은 컴퓨터에서는 훅과 도구를 모두 써도 나눈 흔적이 없다', async t => {
  const repo = fixtureRepo()
  const env = { ...repo.env, T3CODE_THREAD_ID: 'mcp:alone' }
  const mcp = mcpClient(t, { env, cwd: repo.root })
  await recorder(mcp)('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자')
  for (const [engine, connect] of Object.entries(ENGINES)) {
    const talk = connect({ ...repo, env }, engine)
    await talk.start()
    await talk.ask('카드 바탕색이 뭐였지?')
  }
  assert.equal('shared' in (await mcp.call('wiki_sync')).data, false)
  assert.equal((await command({ ...repo, env }, ['team', 'share'])).linked, false)
  const { mainPath } = storagePaths(env)
  const db = new DatabaseSync(mainPath, { readOnly: true })
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM agent_wiki_meta WHERE key = 'dev-wiki:team-shared'").get().n, 0) } finally { db.close() }
  assert.deepEqual(fs.readdirSync(teamDirectory(env)).filter(name => /^(?:connection\.json|device-)/.test(name)), [])
})
