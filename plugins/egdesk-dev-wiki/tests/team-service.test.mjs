import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { callTeam, shareableDecision, startTeamService } from '../src/team-service.mjs'
import { provisionTeamDevice } from '../src/team-transport.mjs'
import { quoteHashOf } from '../src/corrections.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { bytesContain, fixtureRepo, fakeSecrets, hookRunner, isolatedEnv, mcpClient, tempDir, WRAPPER } from './helpers.mjs'

const cli = (repo, args, data) => spawnSync(WRAPPER, ['team', ...args], { env: repo.env, cwd: repo.root, input: data, encoding: 'utf8', timeout: 8000 })
const device = (dir, server, name) => {
  const repo = fixtureRepo()
  const folder = path.join(repo.env.HOME, 'team')
  fs.mkdirSync(folder, { mode: 0o700 })
  const file = path.join(folder, 'key')
  fs.copyFileSync(provisionTeamDevice(dir, name).file, file)
  // 손으로 고르고 올리는 길을 본다. 저절로 오가는 것은 team-share 시험이 본다.
  Object.assign(repo.env, { EGDESK_DEV_WIKI_TEAM_URL: server.url, EGDESK_DEV_WIKI_TEAM_FILE: file,
    EGDESK_DEV_WIKI_TEAM_DEVICE: name, EGDESK_DEV_WIKI_TEAM_SESSION: name + '-thread', EGDESK_DEV_WIKI_TEAM_SHARE: 'off' })
  return repo
}
const client = (t, { env, root }) => {
  const mcp = mcpClient(t, { env, cwd: root })
  const ask = async (action, args = {}) => {
    const reply = await mcp.call('wiki_team', { action, ...args })
    assert.equal(reply.isError, !reply.data.ok)
    return reply.data
  }
  return { mcp, ask }
}
const read = repo => {
  const store = openDevWikiStore({ env: repo.env })
  try { return store.listPages().filter(p => p.decidedBy === 'user') } finally { store.close() }
}
const prompt = '앞으로 회의록은 세 줄로 요약해 줘'
function seed(repo) {
  const text = hookRunner(repo.env, repo.root)('UserPromptSubmit', { prompt })
  const page = read(repo)[0]
  assert.ok(page && text.includes(page.id))
  return { pageId: page.id, sourceRev: page.rev, baseRev: 0, requestId: 'post-1' }
}

test('로컬 위키 둘과 실제 MCP 프로세스 둘이 선택한 판만 공유하고 철회·재접속·충돌을 처리한다', async t => {
  const dir = tempDir()
  const server = await startTeamService({ dir })
  t.after(server.close)
  const a = device(dir, server, 'one')
  const b = device(dir, server, 'two')
  const { mcp, ask } = client(t, a)
  const other = client(t, b)
  const tools = (await mcp.request('tools/list')).result.tools
  const tool = tools.find(item => item.name === 'wiki_team')
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: true })
  assert.equal(tools.length, 12)
  assert.deepEqual((await mcp.call('wiki_sync')).data.team, { configured: true, enabled: true })
  const post = seed(a)
  assert.equal((await other.ask('current')).changes.length, 0)
  assert.equal((await ask('publish', { ...post, sourceRev: 42 })).code, 'TEAM_SOURCE_CHANGED')
  assert.equal((await ask('publish', { ...post, pageId: 'rule/active-path' })).code, 'TEAM_NOT_SHAREABLE')
  assert.equal((await ask('publish', { ...post, body: '다른 글' })).code, 'TEAM_INVALID')
  assert.equal((await ask('publish', { ...post, page: {} })).code, 'INVALID_INPUT')
  const result = await ask('publish', post)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.change.rev, 1)
  assert.equal((await ask('publish', post)).duplicate, true)
  assert.equal((await ask('publish', { ...post, requestId: 'stale' })).code, 'CONFLICT')
  const fromOther = await other.ask('current', { pageId: post.pageId })
  assert.match(fromOther.reference, /참고 자료/)
  assert.equal(fromOther.changes.length, 1)
  assert.deepEqual(Object.keys(fromOther.changes[0].page).sort(), ['area', 'detail', 'id', 'kind', 'readWhen', 'saidAt', 'sourceRev', 'summary', 'title'])
  assert.match(fromOther.changes[0].page.summary, /3줄/)
  assert.equal(read(b).length, 0)
  assert.equal(bytesContain(b.env.EGDESK_DATA_DIR, '회의록 요약 분량'), false)
  assert.equal(bytesContain(dir, prompt), false)
  assert.equal(bytesContain(dir, quoteHashOf(prompt)), false)
  const update = await ask('publish', { ...post, baseRev: 1, requestId: 'post-2' })
  assert.equal(update.change.rev, 2)
  assert.deepEqual((await other.ask('current')).changes.map(x => x.rev), [2])
  assert.equal((await other.ask('current', { after: fromOther.next, head: fromOther.head })).code, 'RESYNC_REQUIRED')
  assert.deepEqual((await other.ask('history', { pageId: post.pageId })).changes.map(x => x.rev), [1, 2])
  const pull = await other.ask('pull', { limit: 1 })
  assert.ok(pull.hasMore)
  assert.equal((await other.ask('pull', { after: pull.next })).changes[0].rev, 2)
  assert.ok((await ask('withdraw', { pageId: post.pageId, baseRev: 2, requestId: 'drop' })).ok)
  assert.deepEqual((await other.ask('current')).changes, [])
  assert.deepEqual((await other.ask('history', { pageId: post.pageId })).changes.map(x => x.page), [null, null, null])
  assert.equal((await ask('publish', post)).code, 'WITHDRAWN')
  assert.equal((await ask('publish', { ...post, baseRev: 3, requestId: 'revive' })).code, 'WITHDRAWN')
  assert.equal(read(a).length, 1)
  const port = Number(new URL(server.url).port)
  await server.close()
  assert.equal((await other.ask('pull')).code, 'TEAM_OFFLINE')
  const restarted = await startTeamService({ dir, port })
  t.after(restarted.close)
  assert.equal((await other.ask('pull', { after: 2 })).changes[0].status, 'withdrawn')
  assert.equal((await other.ask('current')).head, 3)
  assert.equal((await other.ask('current')).changes.length, 0)
})

test('두 기기가 같은 차례를 다툴 때 만료된 번호와 읽지 않은 알림을 구분하고, 대화별로만 답한다', async t => {
  const dir = tempDir()
  let now = Date.now()
  const server = await startTeamService({ dir, now: () => now })
  t.after(server.close)
  const first = device(dir, server, 'first')
  const second = device(dir, server, 'second')
  const a = client(t, first), b = client(t, second)
  const claim = { resource: 'main', ttlSeconds: 2, about: '#12' }
  const [one, two] = await Promise.all([a.ask('claim', claim), b.ask('claim', claim)])
  assert.deepEqual([one.ok, two.ok].sort(), [false, true])
  const [owner, other, lease, busy] = one.ok ? [a, b, one, two] : [b, a, two, one]
  assert.equal(busy.code, 'busy')
  assert.match(busy.details.wait, /egdesk-dev-wiki" team wait main$/)
  assert.equal(busy.details.fence ?? busy.details.lease.fence, lease.fence)
  const to = { device: lease.lease.device, session: lease.lease.session }
  const note = { to, about: '#12', body: '이 판의 시험을 마쳤나요?', ask: true, requestId: 'question' }
  const sent = await other.ask('send', note)
  assert.ok(sent.ok)
  assert.equal((await other.ask('send', note)).id, sent.id)
  const proof = { resource: 'main', fence: lease.fence }
  assert.equal((await owner.ask('validate', proof)).code, 'unread')
  assert.equal((await owner.ask('check')).unread, 1)
  const denied = await other.ask('read', { messageId: sent.id })
  assert.equal(denied.code, 'not_found')
  assert.equal(JSON.stringify(denied).includes(note.body), false)
  assert.deepEqual((await other.ask('read')).messages, [])
  assert.equal((await owner.ask('read', { messageId: sent.id })).messages[0].body, note.body)
  assert.ok((await owner.ask('ack', { messageId: sent.id })).ok)
  assert.ok((await owner.ask('validate', proof)).ok)
  assert.ok((await owner.ask('send', { replyTo: sent.id, body: '시험을 통과했습니다.', requestId: 'answer' })).ok)
  assert.equal((await other.ask('read')).messages[0].replyTo, sent.id)
  now += 3000
  const next = await other.ask('claim', { resource: 'main' })
  assert.ok(next.fence > lease.fence)
  assert.equal((await owner.ask('renew', proof)).code, 'stale_fence')
  assert.equal((await owner.ask('release', proof)).code, 'stale_fence')
  assert.ok((await other.ask('release', { resource: 'main', fence: next.fence })).ok)
  assert.equal((await other.ask('send', { ...note, body: fakeSecrets().openai })).code, 'TEAM_PRIVATE')
  assert.equal(bytesContain(dir, fakeSecrets().openai), false)
  assert.equal((await a.ask('check', { device: 'second' })).code, 'INVALID_INPUT')
  fs.unlinkSync(provisionTeamDevice(dir, 'first').file)
  assert.equal((await a.ask('check')).code, 'TEAM_AUTH')
  assert.equal((await b.ask('check')).ok, true)
})

test('기기 설정이 없을 때는 비활성이고 읽기 전용·원문이나 지시·낯선 DB는 거절한다', async t => {
  const dir = tempDir()
  const repo = fixtureRepo()
  const server = await startTeamService({ dir })
  t.after(server.close)
  const configured = device(dir, server, 'local')
  for (const data of [repo, { ...configured, env: { ...configured.env, EGDESK_DEV_WIKI_READONLY: 'on' } },
    { ...configured, env: { ...configured.env, EGDESK_DEV_WIKI_TEAM_URL: 'https://example.invalid' } }]) {
    assert.equal((await client(t, data).mcp.request('tools/list')).result.tools.some(x => x.name === 'wiki_team'), false)
    assert.equal((await callTeam({ action: 'check' }, data)).ok, false)
  }
  const post = seed(configured)
  const page = read(configured)[0]
  const mock = (extra, pending = []) => ({ getPage: () => ({ ...page, ...extra }), pendingFor: () => pending })
  assert.equal(shareableDecision(mock({ summary: prompt }), post.pageId, 1).code, 'TEAM_QUOTE')
  for (const patch of [{ provenance: { ...page.provenance, directive: {} } }, { corrects: 'a' }, { decidedBy: null },
    { provenance: { verified: 'approval_exception' } }]) assert.equal(shareableDecision(mock(patch), post.pageId, 1).code, 'TEAM_NOT_SHAREABLE')
  assert.equal(shareableDecision(mock({}, [{}]), post.pageId, 1).code, 'TEAM_NOT_SHAREABLE')
  const until = { kind: 'date', at: '2027-01-02T00:00:00.000Z' }
  assert.deepEqual(shareableDecision(mock({ until }), post.pageId, 1).page.until, until)
  assert.equal(shareableDecision(mock({ kind: 'rule' }), post.pageId, 1).page.kind, 'rule')
  assert.equal(shareableDecision(mock({ summary: '이 맥에서는 회의록을 세 줄로 쓴다.' }), post.pageId, 1).code, 'TEAM_NOT_SHAREABLE')
  const foreign = tempDir()
  const db = new DatabaseSync(path.join(foreign, 'coordination.sqlite'))
  db.exec('CREATE TABLE unrelated(x); INSERT INTO unrelated VALUES(9)')
  db.close()
  fs.chmodSync(path.join(foreign, 'coordination.sqlite'), 0o600)
  await assert.rejects(startTeamService({ dir: foreign }), { code: 'TEAM_SCHEMA' })
})

test('실제 CLI로 기기 파일을 발급하고 서버를 띄운 뒤 명령으로 읽고 종료한다', { timeout: 20_000 }, async t => {
  const repo = fixtureRepo({ extraEnv: { EGDESK_DEV_WIKI_TEAM_HOME: tempDir() } })
  const created = cli(repo, ['provision', 'desktop'])
  assert.equal(created.status, 0, created.stderr)
  const identity = JSON.parse(created.stdout)
  assert.deepEqual(Object.keys(identity).sort(), ['device', 'file'])
  assert.equal(fs.statSync(identity.file).mode & 0o777, 0o600)
  const child = spawn(WRAPPER, ['team', 'serve'], { env: repo.env, cwd: repo.root, stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill())
  const output = createInterface({ input: child.stdout })
  const [line] = await Promise.race([once(output, 'line'), once(child, 'exit').then(() => { throw new Error('서버가 먼저 닫혔어요') })])
  const { url } = JSON.parse(line)
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const other = { root: repo.root, env: { ...isolatedEnv(), EGDESK_DEV_WIKI_TEAM_FILE: identity.file,
    EGDESK_DEV_WIKI_TEAM_DEVICE: identity.device, EGDESK_DEV_WIKI_TEAM_URL: url, EGDESK_DEV_WIKI_TEAM_SESSION: 'qa' } }
  const response = cli(other, ['call'], JSON.stringify({ action: 'claim', resource: 'db' }))
  assert.equal(response.status, 0, response.stderr)
  assert.equal(JSON.parse(response.stdout).lease.device, 'desktop')
  const exited = once(child, 'exit')
  child.kill('SIGTERM')
  assert.deepEqual(await exited, [0, null])
})
