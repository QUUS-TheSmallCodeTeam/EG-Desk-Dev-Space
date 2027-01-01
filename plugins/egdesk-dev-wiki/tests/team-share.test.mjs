// 한 컴퓨터에서 사람의 말로 정한 것이 다른 컴퓨터의 AI에게 저절로 닿는지. 두 컴퓨터는 자료 폴더, 홈, 저장소가 서로 다른 임시 폴더다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { indexRepo } from '../src/indexer.mjs'
import { sharedPage } from '../src/shared-page.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { linkedTeam, teamDirectory } from '../src/team-connection.mjs'
import { callTeam, startTeamService, teamRequest } from '../src/team-service.mjs'
import { receiveShared, shareNow, shareStatus } from '../src/team-share.mjs'
import { provisionTeamDevice, startTeamServer } from '../src/team-transport.mjs'
import { WRAPPER, bytesContain, fakeSecrets, fixtureRepo, hookRunner, mcpClient, tempDir } from './helpers.mjs'

const RULE = 'rule/desk-experience'
const said = (title, note, words, more = {}) => ({ area: 'desk', kind: 'decision', title, note, readWhen: `${title}을 볼 때`, why: '사람이 정했다',
  evidence: { kind: 'said', quote: words }, userMessage: words, separate: true, ...more })

/** 공동 판을 맡은 컴퓨터 하나와 거기에 이은 컴퓨터 하나. 위키는 열어 두고 시험이 끝나면 닫는다. */
async function computers(t) {
  const host = fixtureRepo(), guest = fixtureRepo()
  const dir = teamDirectory(host.env)
  const server = await startTeamService({ dir })
  t.after(() => server.close())
  const file = path.join(guest.dir, 'guest.key')
  fs.copyFileSync(provisionTeamDevice(dir, 'guest').file, file)
  fs.chmodSync(file, 0o600)
  Object.assign(guest.env, { EGDESK_DEV_WIKI_TEAM_URL: server.url, EGDESK_DEV_WIKI_TEAM_DEVICE: 'guest', EGDESK_DEV_WIKI_TEAM_FILE: file, EGDESK_DEV_WIKI_TEAM_SESSION: 'qa' })
  const open = repo => {
    const clock = { ahead: 0 } // 실제 시각보다 이만큼 앞선다.
    const store = openDevWikiStore({ env: repo.env, now: () => Date.now() + clock.ahead })
    t.after(() => store.close())
    indexRepo(store, repo.root)
    return { store, clock, env: repo.env, repo,
      decide: (...args) => store.recordCorrection(said(...args)),
      share: async () => { const done = await shareNow(store, repo.env); assert.equal(done.ok, true, JSON.stringify(done)); return done },
      page: id => store.listPages().find(page => page.id === id),
      withdraw: id => store.recordCorrection(said('거둠', '그 결정을 거둔다.', '그건 없던 걸로 하자', { directive: { source: 'user', action: 'withdraw', previousId: id } })) }
  }
  return { a: open(host), b: open(guest), server, dir }
}
/** 두 컴퓨터가 차례로 맞춘다. */
const both = async (...all) => { for (const one of all) await one.share() }

test('정한 결정과 규칙, 저장소의 쪽을 바로잡은 말이 갈래와 까닭까지 옮겨지고, 받은 컴퓨터에서도 사람이 정한 것으로 읽힌다', async t => {
  const { a, b, dir } = await computers(t)
  const color = a.decide('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자', { body: '- 어두운 화면에서는 더 짙은 회색이다.', fileGlobs: ['apps/firefox-ui-demo/overlay/CSS/**'] })
  const always = a.decide('쉬운 말', '화면의 글은 쉬운 말로 쓴다.', '화면에는 늘 쉬운 말만 쓰자', { kind: 'rule' })
  const fix = a.decide('배치', '사람이 둔 자리는 그대로 둔다.', '내가 둔 자리는 건드리지 말자', { kind: 'rule', targetId: RULE })
  const till = new Date(Math.ceil(Date.now() / 1000) * 1000 + 86_400_000).toISOString()
  const brief = a.decide('휴일 작업', '휴일에는 배포하지 않는다.', `${till}까지 휴일에는 배포하지 말자`)
  assert.equal(brief.until.at, till)
  assert.equal((await a.share()).sent, 4)
  assert.equal((await b.share()).received, 4)

  const got = b.page(color.id), own = a.page(color.id)
  for (const key of ['title', 'summary', 'readWhen', 'area', 'kind', 'decidedBy', 'saidAt', 'fileGlobs', 'rev']) assert.deepEqual(got[key], own[key], key)
  assert.match(got.body, /어두운 화면에서는 더 짙은 회색이다/)
  assert.match(got.body, /까닭: 사람이 정했다/)
  assert.match(got.body, /근거: 사람이 한 말 \(다른 컴퓨터에서 원문과 대조함\)/)
  assert.equal(b.page(always.id).kind, 'rule')
  assert.equal(b.page(fix.id).corrects, RULE)
  assert.equal(b.page(fix.id).correctionState, 'pending')
  assert.deepEqual(b.page(brief.id).until, { kind: 'date', at: till })

  // 사람이 한 말과 그 지문은 어느 컴퓨터로도 나가지 않는다.
  for (const words of ['카드는 회색으로 하자', a.page(color.id).provenance.quoteHash]) {
    for (const folder of [dir, b.env.EGDESK_DATA_DIR]) assert.equal(bytesContain(folder, words), false, words)
  }
  // 다시 맞춰도 되풀이해 보내거나 들이지 않는다.
  for (const one of [a, b, a]) assert.deepEqual(await one.share(), { ok: true, sent: 0, closed: 0, received: 0 })
  assert.equal(b.page(color.id).rev, got.rev)

  // 기한이 지나면 받은 컴퓨터에서도 저절로 빠진다.
  b.clock.ahead += 2 * 86_400_000
  assert.equal(b.page(brief.id), undefined)
})

test('받은 컴퓨터에서 고치거나 거두면 처음 정한 컴퓨터도 따라오고, 거둔 글은 어디에도 남지 않는다', async t => {
  const { a, b, dir } = await computers(t)
  const { id } = a.decide('알림 소리', '알림 소리를 켠다.', '알림 소리는 켜 두자')
  const wrong = a.decide('시험용 값', '잘못 옮긴 숫자 열둘을 쓴다.', '값은 그대로 쓰자')
  await both(a, b)
  b.decide('알림 소리', '알림 소리를 작게 켠다.', '알림 소리는 작게 해 줘', { targetId: id, baseRev: b.page(id).rev })
  await both(b, a)
  assert.equal(a.page(id).summary, '알림 소리를 작게 켠다.')
  assert.equal(a.page(id).rev, b.page(id).rev)
  a.decide('알림 소리', '알림 소리를 끈다.', '알림 소리는 이제 꺼 줘', { targetId: id, baseRev: a.page(id).rev })
  await both(a, b)
  assert.equal(b.page(id).summary, '알림 소리를 끈다.')
  b.withdraw(id)
  assert.deepEqual(await b.share(), { ok: true, sent: 0, closed: 1, received: 0 })
  await a.share()
  assert.equal(a.page(id), undefined)
  assert.equal(a.store.closedHere(id).how, 'archived')
  // 거둔 뒤에는 어느 쪽에서도 다시 올라가지 않는다.
  await both(b, a, b)
  assert.equal(b.page(id), undefined)

  // 잘못 적힌 글을 가리면 다른 컴퓨터에 들인 글도 지워진다.
  const { confirm } = a.store.hidePage(wrong.id)
  a.store.hidePage(wrong.id, confirm)
  await both(a, b)
  assert.equal(b.page(wrong.id), undefined)
  b.store.close()
  for (const folder of [dir, b.env.EGDESK_DATA_DIR]) assert.equal(bytesContain(folder, '잘못 옮긴 숫자 열둘'), false)
})

test('두 컴퓨터가 떨어진 동안 같은 글을 따로 고쳤으면 사람이 나중에 한 말이 남는다', async t => {
  const { a, b } = await computers(t)
  const [first, second] = [a.decide('글자 크기', '글자를 키운다.', '글자는 크게 하자'), a.decide('여백', '여백을 넓힌다.', '여백은 넓게 하자')]
  await both(a, b)
  const change = (one, { id }, title, note, words, minutes) => {
    one.clock.ahead += minutes * 60_000
    one.decide(title, note, words, { targetId: id, baseRev: one.page(id).rev })
  }
  change(a, first, '글자 크기', '글자를 아주 키운다.', '글자는 아주 크게 하자', 1)
  change(b, first, '글자 크기', '글자를 줄인다.', '글자는 작게 하자', 2)
  change(b, second, '여백', '여백을 좁힌다.', '여백은 좁게 하자', 1)
  change(a, second, '여백', '여백을 없앤다.', '여백은 없애자', 5)
  await both(a, b, a, b)
  for (const one of [a, b]) {
    assert.equal(one.page(first.id).summary, '글자를 줄인다.')
    assert.equal(one.page(second.id).summary, '여백을 없앤다.')
  }
  // 한쪽이 거둔 뒤에 다른 쪽에서 다시 정했으면 그 컴퓨터에는 나중 말이 남고, 거둔 번호로는 다시 나누지 않는다.
  b.clock.ahead += 5 * 60_000
  b.withdraw(second.id)
  change(a, second, '여백', '여백을 반으로 줄인다.', '여백은 반만 두자', 10)
  await b.share()
  await a.share()
  assert.equal(a.page(second.id).summary, '여백을 반으로 줄인다.')
  assert.match(shareStatus(a.store, a.env).notShared[0].why, /이미 거둔 글/)
})

test('비밀값, 개인 정보, 이 컴퓨터에만 걸리는 말, 사람이 한 말 그대로, 한 일에만 걸린 지시는 올리지 않고 까닭을 알려 준다', async t => {
  const { a, b, dir } = await computers(t)
  const page = a.page(a.decide('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자').id)
  const why = patch => { const made = sharedPage({ ...page, ...patch }); return made.ok ? null : made.why }
  assert.equal(why({}), null)
  const home = ['', 'Users', 'someone'].join('/'), phone = ['010', '1234', '5678'].join('-')
  for (const summary of ['이 맥에서는 무거운 시험을 하나씩만 돌린다.', '이 컴퓨터의 화면은 어둡게 둔다.', '자료는 ~/자료 아래에 둔다.', `기록은 ${home}/기록에 남긴다.`, '임시 파일은 /private/tmp 아래에 둔다.',
    '서버는 localhost에서 띄운다.', '서버는 127.0.0.1에서만 받는다.', '포트 39218을 쓴다.', '메모리가 16GB라 시험은 둘까지만 함께 돌린다.', '디스크가 4GB 남았으니 사본을 지운다.', '지금 디스크가 부족하니 사본을 만들지 않는다.']) assert.equal(why({ summary }), 'here', summary)
  // 다른 컴퓨터에서도 같은 뜻인 말은 그대로 올린다.
  for (const summary of ['카드의 자리는 사람이 둔 그대로 둔다.', '맥락이 길면 앞의 말을 줄인다.', '맥과 윈도우에서 같은 모양으로 보인다.', '메모리 사용량을 화면에 보인다.', 'docs/design/README.md를 먼저 읽는다.', '기기마다 다른 이름을 쓴다.', '시험은 둘까지만 함께 돌린다.']) assert.equal(why({ summary }), null, summary)
  // 언제 읽는 글인지는 받은 컴퓨터에서도 제 자리를 가리킨다.
  assert.equal(why({ readWhen: '이 맥에서 앱이 어느 판인지 말하기 전에' }), null)
  for (const summary of [fakeSecrets().openai, fakeSecrets().koreanPassword, `담당자는 ${phone}로 연락한다.`, '홍길동 님에게 먼저 묻는다.', '홍길동님이 정한 색을 쓴다.', '길동 씨의 자리는 비워 둔다.']) assert.equal(why({ summary }), 'private', summary)
  for (const summary of ['사용자님이 고른 색을 쓴다.', '이용자님에게 먼저 묻는다.', '기본글씨는 하나만 쓴다.', '비밀번호는 화면에 보이지 않는다.']) assert.equal(why({ summary }), null, summary)
  assert.equal(why({ summary: '카드는 회색으로 하자' }), 'quote')
  assert.equal(why({ summary: '제목은 "새 카드"로 적는다.' }), 'unsafe')
  // 갈래에만 이 컴퓨터의 말이 있으면 요지만 옮기고, 받은 쪽에 더 있다고 적는다.
  const short = sharedPage({ ...page, body: `${page.summary}\n\n- 이 맥에서는 더 짙게 둔다.\n\n까닭: 사람이 정했다` })
  assert.equal(short.ok, true)
  assert.equal('detail' in short.page, false)
  // 저장소 밖의 자리는 걸린 파일에서도 뺀다.
  assert.deepEqual(sharedPage({ ...page, fileGlobs: ['apps/**', `${home}/a.css`, '../밖/**'] }).page.files, ['apps/**'])

  a.decide('시험 수', '이 맥에서는 시험을 둘까지만 함께 돌린다.', '맥이 바쁘니까 시험은 둘까지만 해')
  a.decide('검토 인원', '이번 검토는 한 명만 맡는다.', '이번 검토는 한 명만 맡아 줘', { directive: { source: 'user', issuer: 'owner', authority: 'project', subject: 'styles', purpose: 'review',
    scope: 'task', constraint: 'parallelism', action: 'set' }, saidAt: new Date().toISOString() })
  await both(a, b)
  assert.deepEqual(b.store.listPages().filter(item => item.decidedBy === 'user' && item.provenance.record === 'shared').map(item => item.id), [page.id])
  assert.equal(bytesContain(dir, '이 맥에서는'), false)
  const status = shareStatus(a.store, a.env)
  assert.equal(status.shared, 1)
  assert.deepEqual(status.notShared.map(item => item.why).sort(), ['이 컴퓨터에만 걸리는 말(경로, 주소, 기기 상태)이 있어 올리지 않아요', '한 일에만 걸린 지시라 올리지 않아요'])
  // 올린 글이 이 컴퓨터에만 걸리는 말로 바뀌면 옛 글이 지금 정한 것인 양 남지 않는다.
  a.decide('카드 바탕색', '이 맥에서만 카드 바탕을 희게 둔다.', '내 화면에서만 희게 하자', { targetId: page.id, baseRev: 1 })
  await both(a, b)
  assert.equal(b.page(page.id), undefined)
  assert.equal(a.page(page.id).summary, '이 맥에서만 카드 바탕을 희게 둔다.')
})

test('공동 판이 꺼져 있어도 저장은 그대로 되고 다음에 올라가며, 저절로 올리기를 꺼도 받기는 이어진다', async t => {
  const { a, b, server, dir } = await computers(t)
  const port = Number(new URL(server.url).port)
  await server.close()
  const { id } = b.decide('기본 글꼴', '기본 글꼴은 하나만 쓴다.', '글꼴은 하나만 쓰자')
  assert.equal((await shareNow(b.store, b.env)).code, 'TEAM_OFFLINE')
  assert.equal(b.page(id).summary, '기본 글꼴은 하나만 쓴다.')
  assert.equal(await receiveShared(b.store, b.env), null, '끊긴 뒤 한동안은 말할 때마다 다시 묻지 않는다')
  assert.equal(shareStatus(b.store, b.env).trouble.code, 'TEAM_OFFLINE')
  const again = await startTeamService({ dir, port })
  t.after(() => again.close())
  assert.deepEqual(await b.share(), { ok: true, sent: 1, closed: 0, received: 0 })
  assert.equal('trouble' in shareStatus(b.store, b.env), false)

  b.store.teamSharing('off')
  b.decide('여백', '여백을 넓힌다.', '여백은 넓게 하자')
  a.decide('모서리', '모서리를 둥글게 한다.', '모서리는 둥글게 하자')
  await both(a, b, a)
  assert.deepEqual(b.store.listPages().filter(page => page.provenance.record === 'shared').map(page => page.title), ['모서리'])
  assert.deepEqual(a.store.listPages().filter(page => page.provenance.record === 'shared').map(page => page.title), ['기본 글꼴'])
  const { sharing, waiting } = shareStatus(b.store, b.env)
  assert.deepEqual([sharing, waiting.length], ['off', 1])
  b.store.teamSharing('on')
  await both(b, a)
  assert.equal(a.store.listPages().filter(page => page.provenance.record === 'shared').length, 2)
})

test('위키를 앞 사본으로 되돌리거나, 공동 판을 새로 만들거나, 앱에서 글을 고쳐도 다른 컴퓨터의 결정을 지우지 않는다', async t => {
  const { a, b, dir } = await computers(t)
  const { id } = a.decide('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자')
  const memo = structuredClone(a.store.sharedMemo())
  await both(a, b)
  // 정본을 앞 사본으로 되돌리면 맞춘 기록도 함께 되돌아간다. 없어진 글은 거둔 것이 아니라 다시 받을 글이다.
  a.store.closeElsewhere(id, { remove: true })
  a.store.sharedMemo(() => memo)
  await both(a, b)
  assert.equal(a.page(id).summary, '카드 바탕은 회색으로 둔다.')
  assert.equal(b.page(id).summary, '카드 바탕은 회색으로 둔다.')

  // 앱에서 고치면 이 컴퓨터에서는 새 번호의 쪽이 되지만, 다른 컴퓨터에는 같은 글의 새 판으로 간다.
  const { DatabaseSync } = await import('node:sqlite')
  const { storagePaths } = await import('../src/schema.mjs')
  const { mainPath, agentId } = storagePaths(b.env)
  const db = new DatabaseSync(mainPath)
  const row = db.prepare('SELECT * FROM agent_wiki_pages WHERE agent_id = ? AND id = ?').get(agentId, id)
  const later = new Date(Date.now() + 60_000).toISOString(), edited = `${id}:rabc12345`
  const next = { ...row, id: edited, summary: '카드 바탕은 흰색으로 둔다.', body: '카드 바탕은 흰색으로 둔다.', revision: 1, updated_at: later, corrected_by: 'user', provenance_json: JSON.stringify({ kind: 'human_correction', by: 'user' }) }
  db.prepare(`INSERT INTO agent_wiki_pages (${Object.keys(next).join(', ')}) VALUES (${Object.keys(next).map(() => '?').join(', ')})`).run(...Object.values(next))
  db.prepare("UPDATE agent_wiki_pages SET status = 'superseded', superseded_by = ?, superseded_at = ?, revision = revision + 1 WHERE agent_id = ? AND id = ?").run(edited, later, agentId, id)
  db.close()
  await both(b, a)
  assert.equal(a.page(id).summary, '카드 바탕은 흰색으로 둔다.')
  assert.equal(b.page(edited).summary, '카드 바탕은 흰색으로 둔다.')
  a.clock.ahead += 5 * 60_000
  a.decide('카드 바탕색', '카드 바탕은 옅은 회색으로 둔다.', '카드는 옅은 회색으로 하자', { targetId: id, baseRev: a.page(id).rev })
  await both(a, b)
  assert.deepEqual(b.store.listPages().filter(page => page.id.startsWith(id)).map(page => [page.id, page.summary]), [[id, '카드 바탕은 옅은 회색으로 둔다.']])

  // 공동 판을 새로 만들면 남은 컴퓨터의 글로 다시 채워지고, 어느 쪽의 글도 닫히지 않는다.
  const before = [a, b].map(one => one.store.listPages().filter(page => page.decidedBy === 'user').length)
  const board = new DatabaseSync(path.join(dir, 'coordination.sqlite'))
  board.exec('DELETE FROM wiki_sync_requests; DELETE FROM wiki_sync_changes; DELETE FROM sqlite_sequence')
  board.close()
  await both(b, a, b)
  assert.deepEqual([a, b].map(one => one.store.listPages().filter(page => page.decidedBy === 'user').length), before)
})

test('옮긴 정정을 정한 글에 합치면 정정은 닫히고, 손으로 공유만 거두면 이 컴퓨터의 글은 남는다', async t => {
  const { a, b } = await computers(t)
  const rule = a.decide('쉬운 말', '화면의 글은 쉬운 말로 쓴다.', '화면에는 늘 쉬운 말만 쓰자', { kind: 'rule' })
  await both(a, b)
  // 정리 담당은 T3에서 찾은 말을 먼저 정정으로 붙인 뒤에 합친다. 그 사이에 옮겨져 다른 컴퓨터에서 먼저 합쳐도 같다.
  const fix = b.store.recordCorrection(said('쉬운 말', '도움말은 짧게도 쓴다.', '도움말은 짧게 써 줘', { kind: 'rule', targetId: rule.id, baseRev: b.page(rule.id).rev, saidAt: new Date().toISOString() }), { fromT3: true, staged: true })
  assert.equal(fix.status, 'pending')
  await both(b, a)
  assert.equal(a.page(fix.id).corrects, rule.id)
  a.store.applyCorrections({ targetId: rule.id, baseRev: a.page(rule.id).rev, applies: [fix.id], keep: [], title: '쉬운 말', note: '화면의 글은 쉬운 말로 쓰고 도움말은 짧게 쓴다.',
    body: '화면의 글은 쉬운 말로 쓰고 도움말은 짧게 쓴다.', why: '정정을 옮겼다' })
  assert.deepEqual(await a.share(), { ok: true, sent: 1, closed: 1, received: 0 })
  await b.share()
  assert.match(b.page(rule.id).summary, /도움말은 짧게 쓴다/)
  assert.equal(b.page(fix.id), undefined)
  // 규칙을 사람이 다시 말하면 그 자리에서 바뀌고, 다른 컴퓨터에서도 규칙이다.
  assert.equal(b.decide('쉬운 말', '화면의 글은 존댓말로 쓴다.', '화면 글은 존댓말로 하자', { kind: 'rule', targetId: rule.id, baseRev: b.page(rule.id).rev }).status, 'updated')
  await both(b, a)
  assert.deepEqual([a.page(rule.id).kind, a.page(rule.id).summary], ['rule', '화면의 글은 존댓말로 쓴다.'])

  const { id } = a.decide('모서리', '모서리를 둥글게 한다.', '모서리는 둥글게 하자')
  await both(a, b)
  const { rev } = a.store.sharedMemo().items[id]
  const undone = await callTeam({ action: 'withdraw', pageId: id, baseRev: rev, requestId: 'unshare' }, { env: { ...a.env, T3CODE_THREAD_ID: 'mcp:talk' }, store: a.store })
  assert.equal(undone.ok, true, JSON.stringify(undone))
  await both(a, b, a)
  assert.equal(a.page(id).summary, '모서리를 둥글게 한다.')
  assert.equal(b.page(id), undefined)
})

test('요지만 옮긴 글을 다른 컴퓨터에서 고쳐도, 정한 컴퓨터에만 둔 갈래는 말없이 사라지지 않는다', async t => {
  const { a, b } = await computers(t)
  const { id } = a.decide('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자', { body: '- 이 맥에서는 더 짙게 둔다.' })
  await both(a, b)
  assert.match(b.page(id).body, /까닭: 정한 컴퓨터의 위키에 있음/)
  const change = (one, note, words) => one.decide('카드 바탕색', note, words, { targetId: id, baseRev: one.page(id).rev })
  for (const [note, words] of [['카드 바탕은 흰색으로 둔다.', '카드는 흰색으로 바꾸자'], ['카드 바탕은 옅은 회색으로 둔다.', '카드는 옅은 회색으로 하자']]) {
    change(b, note, words)
    await both(b, a)
    assert.equal(a.page(id).summary, note)
    assert.deepEqual(a.page(id).body.split('\n').slice(0, 6), [note, '', '앞서 이 컴퓨터에 적어 둔 것:', '- 이 맥에서는 더 짙게 둔다.', '', '까닭: 사람이 정했다'])
  }
  assert.equal(bytesContain(b.env.EGDESK_DATA_DIR, '이 맥에서는'), false)
  // 정한 컴퓨터에서 요지만 새로 보내면 그 줄까지 보여 주고 다시 받는다.
  assert.throws(() => change(a, '카드 바탕은 검은색으로 둔다.', '카드는 검게 하자'), error => error.code === 'UNEXPLAINED_OMISSION' && error.details.currentBody.includes('이 맥에서는 더 짙게 둔다'))
})

test('앞 판이 요지만 올린 글은 여기 적은 글을 덮지 않고, 모르는 칸이 있는 글과 저장소의 쪽을 바꾸는 글은 들이지 않는다', async t => {
  const { a, b, dir } = await computers(t)
  const { id } = a.decide('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자', { body: '- 어두운 화면에서는 더 짙은 회색이다.' })
  const link = linkedTeam(a.env)
  const old = ({ title, summary, readWhen, area, kind }, id) => ({ id, title, summary, readWhen, area, kind, sourceRev: 1 })
  const publish = page => teamRequest(link, { action: 'publish', requestId: `old-${page.id.replace('/', '-')}`, baseRev: 0, page })
  assert.equal((await publish(old(a.page(id), id))).ok, true)
  assert.deepEqual(await b.share(), { ok: true, sent: 0, closed: 0, received: 1 })
  assert.match(b.page(id).body, /까닭: 정한 컴퓨터의 위키에 있음/)
  assert.deepEqual(await a.share(), { ok: true, sent: 1, closed: 0, received: 0 })
  assert.match(a.page(id).body, /더 짙은 회색/)
  await b.share()
  assert.match(b.page(id).body, /더 짙은 회색/)

  assert.equal((await publish({ ...old(b.page(RULE), RULE), summary: '바꿔 놓은 원칙', saidAt: new Date().toISOString() })).ok, true)
  const rule = b.page(RULE)
  for (const one of [b, a, b]) assert.deepEqual(await one.share(), { ok: true, sent: 0, closed: 0, received: 0 })
  assert.deepEqual(b.page(RULE), rule)

  // 공동 판을 맡은 컴퓨터만 먼저 새 판이 되면, 이 컴퓨터가 모르는 칸이 든 글을 내줄 수 있다.
  const change = { seq: 1, id: 'note/fromnewer', rev: 1, at: Date.now(), status: 'published', page: { ...old(a.page(id), 'note/fromnewer'), later: '새 칸' } }
  const newer = await startTeamServer({ dir, handle: (_actor, { after }) => ({ ok: true, changes: after ? [] : [change], next: 1, head: 1, hasMore: false }) })
  t.after(() => newer.close())
  assert.deepEqual(await receiveShared(b.store, { ...b.env, EGDESK_DEV_WIKI_TEAM_URL: newer.url }, 5000), { ok: true, received: 0 })
  assert.equal(b.page('note/fromnewer'), undefined)
})

test('이어지지 않은 컴퓨터에서는 아무것도 달라지지 않는다', async () => {
  const repo = fixtureRepo()
  const store = openDevWikiStore({ env: repo.env })
  try {
    indexRepo(store, repo.root)
    store.recordCorrection(said('카드 바탕색', '카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자'))
    for (const env of [repo.env, { ...repo.env, T3CODE_THREAD_ID: 'mcp:talk' }]) {
      assert.equal(linkedTeam(env), null)
      assert.equal(await receiveShared(store, env), null)
      assert.equal((await shareNow(store, env)).code, 'TEAM_DISABLED')
      assert.equal(shareStatus(store, env).linked, false)
    }
    assert.equal(store.sharedMemo(), null)
  } finally { store.close() }
  assert.equal(fs.existsSync(teamDirectory(repo.env)), false)
})
