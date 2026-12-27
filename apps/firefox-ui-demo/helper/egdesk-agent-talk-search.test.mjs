// Step 4 of the talk with an Agent (flag EGDESK_AGENT_MULTI_SEARCH, provisional name; design 4.5): the search through everything said with one Agent, also what the screen never loaded,
// and what it must never show: another Agent's rooms, Boards, deleted and one-time conversations, projects taken back, and the secrets EG-Desk covers.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createChatHttpHandler } from './codex-bridge-http.mjs'
import { talkMatcher, talkSnippet, TALK_SEARCH_LIMITS } from './egdesk-agent-talk-search.mjs'
import { multiRig, NO_MEMORY } from './egdesk-agent-multi.support.mjs'

const refused = (promise, code, httpStatus) => assert.rejects(promise, error => { assert.equal(error.code, code); assert.equal(error.httpStatus, httpStatus); return true })
const texts = page => page.results.map(row => row.text)
const hit = (text, query) => { const found = talkMatcher(query)(text); return found && found.text.slice(found.start, found.end) }

test('a part of a word is enough: Korean and Latin letters, any case, any spacing, and a last letter that is still being typed', () => {
  for (const [text, query, part] of [
    ['제어반 견적은 삼백만 원입니다', '견적', '견적'], ['제어반 견적은 삼백만 원입니다', '어반 견', '어반 견'], ['부품 재고를 봐 줘', '부품재고', '부품 재고'], ['부품재고를 봐 줘', '부품 재고', '부품재고'],
    ['Cable SPEC is ready', 'spec', 'SPEC'], ['Cable SPEC is ready', 'cablespec', 'Cable SPEC'], ['ＡＢ 100-A', '100-a', '100-A'], ['두 줄\n  로 쓴 말', '줄로', '줄\n  로'],
    ['전화로 알려 줘', '전ㅎ', '전화'], ['전화로 알려 줘', '전호', '전화'], ['전화로 알려 줘', '전활', '전화'], ['값은 (3+4)*2 입니다', '(3+4)*2', '(3+4)*2'], ['👍🏽 좋습니다', '좋', '좋'],
    ['제어반'.normalize('NFD'), '제어', '제어'], ['제어반', '제어'.normalize('NFD'), '제어'],
  ]) assert.equal(hit(text, query), part, `${query} in ${text}`)
  for (const [text, query] of [['전화로 알려 줘', '전하'], ['전화로 알려 줘', '화전'], ['전', '전ㅎ'], ['cable', 'cables'], ['cable', 'cabl3'], ['', '견적'], ['견적', '견적서']]) assert.equal(hit(text, query), null, `${query} in ${text}`)
  for (const query of ['', '  ', '\n']) assert.equal(talkMatcher(query), null)
})

test('a covered secret can neither be read nor guessed at through the search', () => {
  const text = '서버에 넣을 비밀번호: Zephyr-7719 이고 납기는 30일입니다. sk-abcdefghijklmnop1234'
  for (const query of ['Zephyr', '7719', 'zephyr-7', 'abcdefgh', 'klmnop1234']) assert.equal(talkMatcher(query)(text), null, query)
  const found = talkMatcher('납기')(text)
  assert.doesNotMatch(found.text, /Zephyr|7719|abcdefgh/)
  assert.doesNotMatch(talkSnippet(found).snippet, /Zephyr|7719|abcdefgh/)
})

test('what the usual cover leaves open is covered here too, and ordinary words with the same letters are not', () => {
  const made = (head, length) => head + 'aB3dE6gH9j'.repeat(5).slice(0, length) // made up, and put together here so that no whole token stands in this file
  for (const secret of ['bearer: Marlin-4402', 'API Key: Marlin-4402', 'api key = Marlin-4402', 'passphrase: Marlin-4402', 'pass phrase: Marlin-4402', 'pwd=Marlin-4402', made('glpat' + '-', 20), made('sk' + '_live_', 24), made('rk' + '_test_', 24), made('xoxe' + '-1-', 30), made('npm' + '_', 36), made('hf' + '_', 34)]) {
    const text = `서버에 ${secret} 넣고 납기는 30일`, found = talkMatcher('납기')(text)
    assert.doesNotMatch(found.text, /Marlin|4402|aB3dE6/, secret.slice(0, 12)); assert.match(found.text, /넣고 납기는 30일/, secret.slice(0, 12))
    for (const query of ['Marlin', '4402', 'aB3dE6gH']) assert.equal(talkMatcher(query)(text), null, secret.slice(0, 12))
  }
  for (const text of ['API key 발급 납기', 'pwd 명령 납기', 'npm_config_registry 납기', 'hf_hub 납기', '납기 passphrase 는 나중에']) assert.equal(talkMatcher('납기')(text).text, text)
})

test('words far down in a very long answer are found, also when the stored answer itself is cut', async t => {
  assert.equal(hit(`${'가'.repeat(21_000)} 특수견적단어 끝`, '특수견적단어'), '특수견적단어')
  const r = await multiRig(t), room = r.plainRoom('plain')
  await r.say(room, '길게 써 줘', `${'가'.repeat(21_000)} 특수견적단어 끝`)
  assert.equal(r.said(room)[1].length, 20_000)
  const { results: [found] } = await r.find('특수견적단어')
  assert.match(found.snippet, /^…가+ 특수견적단어 끝$/); assert.equal(found.snippet.slice(found.match.start, found.match.end), '특수견적단어')
})

test('while a message that may ask to forget is not decided yet, nothing found can be put on a message', async t => {
  const r = await multiRig(t), room = r.plainRoom('plain'); r.write(room, 'w', 'user', '견적은 백만 원')
  const mark = async () => { const [row] = (await r.find('견적')).results; return [row.attachable, row.heldBack] }
  r.chat.talkHolds = new Set([{}])
  assert.deepEqual(await mark(), [false, 'unknown'])
  r.chat.talkHolds.clear()
  assert.deepEqual(await mark(), [true, null])
})

test('why words cannot be put on a message, and whose they were', async t => {
  const r = await multiRig(t), room = r.plainRoom('shared', { agentId: r.seoyeon })
  await r.say(room, '견적을 서연에게', '견적 서연의 답', {}, r.seoyeon)
  r.write(room, 'orphan', 'assistant', '견적 주인 모름')
  const old = r.plainRoom('old'); r.write(old, 'o', 'user', '견적은 백만 원'); r.store.recordTalkLeftBehind({ clientThreadId: old, reason: 'words', ts: r.now() })
  await r.say(room, '견적을 지안에게', '견적 지안의 답')
  const rows = async () => Object.fromEntries((await r.find('견적')).results.map(row => [row.text, [row.attachable, row.heldBack, row.agentId]]))
  assert.deepEqual(await rows(), {
    '견적 지안의 답': [true, null, r.jian], '견적을 지안에게': [true, null, r.jian], '견적은 백만 원': [false, 'forgotten', null],
    '견적 주인 모름': [false, 'otherAgent', null], '견적 서연의 답': [false, 'otherAgent', r.seoyeon], '견적을 서연에게': [false, 'otherAgent', r.seoyeon],
  })
  r.chat.readMemoryGraph = () => { throw new Error('unreadable') }
  const unread = await rows()
  assert.deepEqual([unread['견적 지안의 답'], unread['견적 서연의 답']], [[false, 'unknown', r.jian], [false, 'otherAgent', r.seoyeon]])
})

test('the piece around the words: one line, cut on both sides, the words marked, no letter cut in half', () => {
  const found = talkMatcher('견적')(`${'가'.repeat(60)}\n\n  표  \n견적을 봐 주세요 ${'나'.repeat(200)}`)
  const { snippet, match } = talkSnippet(found)
  assert.equal(snippet.slice(match.start, match.end), '견적')
  assert.match(snippet, /^…가+ 표 견적을 봐 주세요 나+…$/)
  assert.ok(snippet.length < 160)
  const whole = talkSnippet(talkMatcher('견적')('견적입니다'))
  assert.deepEqual(whole, { snippet: '견적입니다', match: { start: 0, end: 2 } })
  for (let pad = 30; pad < 50; pad++) for (const side of ['😀'.repeat(60) + 'a'.repeat(pad), 'a'.repeat(pad) + '😀'.repeat(60)]) assert.ok(talkSnippet(talkMatcher('견적')(`${side}견적${side}`)).snippet.isWellFormed())
})

test('everything said with one Agent is searched, in its plain and its project rooms, newest first, also what no screen loaded', async t => {
  const r = await multiRig(t)
  const plain = r.plainRoom('plain')
  const { room, projectId } = await r.projectRoom('panel', '하늘테크 제어반')
  r.write(plain, 'old-1', 'user', '맨 처음에 말한 견적 이야기')
  for (let i = 0; i < 600; i++) r.write(plain, `fill-${i}`, i % 2 ? 'assistant' : 'user', `그 밖의 말 ${i}`)
  r.write(room, 'p-1', 'assistant', '제어반 견적은 삼백만 원입니다.')
  const page = await r.find('견적')
  assert.deepEqual(page.results.map(({ clientThreadId, localMessageId, role, text, project }) => ({ clientThreadId, localMessageId, role, text, project })), [
    { clientThreadId: room, localMessageId: 'p-1', role: 'assistant', text: '제어반 견적은 삼백만 원입니다.', project: { projectId, title: '하늘테크 제어반' } },
    { clientThreadId: plain, localMessageId: 'old-1', role: 'user', text: '맨 처음에 말한 견적 이야기', project: null },
  ])
  assert.deepEqual([page.hasMore, page.nextCursor], [false, null])
  assert.ok(page.results[0].ts > page.results[1].ts)
  assert.deepEqual(page.results.map(row => row.snippet.slice(row.match.start, row.match.end)), ['견적', '견적'])
  assert.ok(page.results.every(row => row.attachable === true))
  assert.deepEqual((await r.chat.getLocalHistory({ clientThreadId: plain })).messages.some(message => message.localMessageId === 'old-1'), false, 'the page a screen loads does not reach it')
})

test('a turn that really ran is found with its question and its answer', async t => {
  const r = await multiRig(t)
  const { room } = await r.projectRoom('panel', '하늘테크 제어반')
  await r.say(room, '제어반 견적을 봐 줘', '견적은 삼백만 원입니다.')
  assert.deepEqual((await r.find('견적')).results.map(row => [row.role, row.text]), [['assistant', '견적은 삼백만 원입니다.'], ['user', '제어반 견적을 봐 줘']])
})

test('never shown: another Agent, talk without an Agent, Boards, deleted, one-time and branched conversations, projects taken back or unknown', async t => {
  const r = await multiRig(t)
  const word = '비밀견적', say = room => r.write(room, `m-${room}`, 'user', `${word} ${room}`)
  say(r.plainRoom('mine'))
  say(r.plainRoom('other-agent', { agentId: r.seoyeon }))
  say((await r.projectRoom('other', '서연의 일', r.seoyeon)).room)
  say(r.plainRoom('no-agent', { agentId: null }))
  say(r.boardRoom('board-members')); say(r.boardRoom('board-empty', { empty: true })); say(r.plainRoom('board-member:one'))
  say(r.boundRoom('one-time', { stateless: true })); say(r.boundRoom('branch', { forkedFrom: { conversationId: 'conv-0', clientThreadId: 'mine' } }))
  say(r.plainRoom('deleted')); say(r.plainRoom('being-deleted'))
  assert.equal((await r.chat.forgetConversation('deleted')).history.deleted, true)
  r.chat.deletedConversations.add('being-deleted')
  const taken = await r.projectRoom('wiring', '바다산업 배선')
  r.write(taken.room, 'm-taken', 'user', `${word} 거둔 프로젝트`)
  r.plainRoom('unknown-project'); r.store.setRoomProject({ clientThreadId: 'unknown-project', projectId: 'proj-gone', title: '없는 프로젝트', ts: r.now() }); say('unknown-project')
  assert.deepEqual(texts(await r.find(word)), [`${word} 거둔 프로젝트`, `${word} mine`])
  await r.withdraw(r.jian, taken.projectId)
  assert.deepEqual(texts(await r.find(word)), [`${word} mine`])
  assert.deepEqual(texts(await r.find(word, { projectId: taken.projectId })), [])
  await r.entrust(r.jian, 'wiring', '바다산업 배선')
  assert.equal((await r.find(word)).results.length, 2, 'given again: found again')
  assert.deepEqual(texts(await r.find(word, { agentId: r.seoyeon })).length, 2)
  assert.deepEqual(texts(await r.find(word, { agentId: 'direct:' })), [`${word} no-agent`])
  assert.deepEqual(texts(await r.find(word, { agentId: 'nobody' })), [])
})

test('a conversation deleted while the search looks on is not in the answer', async t => {
  const r = await multiRig(t)
  for (const room of ['kept', 'deleted']) r.write(r.plainRoom(room), `m-${room}`, 'user', `견적 ${room}`)
  const read = r.store.talkWords
  r.store.talkWords = places => { const words = read.call(r.store, places); r.chat.deletedConversations.add('deleted'); return words } // the first thing deleting does; the rows go later
  assert.deepEqual(texts(await r.find('견적')), ['견적 kept'])
})

test('a project whose standing cannot be read is left out', async t => {
  const r = await multiRig(t)
  const { room } = await r.projectRoom('panel', '하늘테크 제어반')
  r.write(room, 'm-1', 'user', '견적'); r.write(r.plainRoom('plain'), 'm-2', 'user', '견적')
  r.chat.agentProjects.inspect = async () => { throw new Error('unreadable') }
  assert.deepEqual((await r.find('견적')).results.map(row => row.clientThreadId), ['plain'])
})

test('only what was said: no notes, notices, unfinished, failed or refused words', async t => {
  const r = await multiRig(t), room = r.plainRoom('plain')
  r.write(room, 'said', 'user', '견적 하나')
  for (const [id, more] of Object.entries({ notice: { presentation: 'notice' }, note: { kind: 'workNote' }, commentary: { phase: 'commentary' }, streaming: { status: 'streaming' }, failed: { status: 'failed' }, stopped: { status: 'interrupted' } })) r.write(room, id, 'assistant', `견적 ${id}`, more)
  r.store.acceptRequest({ clientThreadId: room, requestId: 'refused', fingerprint: 'f', ts: r.now(), localMessageId: 'refused', message: { role: 'user', text: '견적 refused', status: 'accepted' } })
  r.store.recordRequestOutcome({ clientThreadId: room, requestId: 'refused', ts: r.now(), outcome: { accepted: false, dispatchStatus: 'rejected' } })
  assert.deepEqual(texts(await r.find('견적')), ['견적 하나'])
})

test('page by page: nothing twice, nothing missing, also with equal times and with new words in between', async t => {
  const r = await multiRig(t), rooms = [r.plainRoom('a'), r.plainRoom('b')], want = []
  const ts = r.now()
  for (let i = 0; i < 25; i++) {
    const room = rooms[i % 2]
    r.store.appendMessage({ clientThreadId: room, eventKey: `e-${i}`, ts: ts + Math.floor(i / 5), localMessageId: `m-${i}`, message: { role: 'user', text: `견적 ${i}`, status: 'accepted' } })
    want.push(`견적 ${i}`)
  }
  const seen = []
  let cursor = null, pages = 0
  do {
    const page = await r.find('견적', { limit: 6, ...(cursor ? { cursor } : {}) })
    assert.ok(page.results.length <= 6)
    assert.equal(page.hasMore, page.nextCursor !== null)
    seen.push(...texts(page)); cursor = page.nextCursor
    r.write(rooms[0], `late-${pages}`, 'user', `견적 나중 ${pages++}`)
  } while (cursor)
  assert.deepEqual([...seen].sort(), [...want].sort())
  assert.equal(pages, 5)
  const exact = await r.find('견적 나중', { limit: 5 })
  assert.deepEqual([exact.results.length, exact.hasMore], [5, false], 'no empty page after the last one')
})

test('one call looks through a bounded number of messages and says where to go on', async t => {
  const r = await multiRig(t), room = r.plainRoom('plain')
  r.write(room, 'old', 'user', '견적')
  for (let i = 0; i < 50; i++) r.write(room, `m-${i}`, 'user', `다른 말 ${i}`)
  const first = await r.find('견적', {}, { page: 10, scan: 20 })
  assert.deepEqual([first.results.length, first.hasMore], [0, true])
  let page = first, calls = 1
  while (page.hasMore && !page.results.length) { page = await r.find('견적', { cursor: page.nextCursor }, { page: 10, scan: 20 }); calls++ }
  assert.deepEqual([texts(page), calls], [['견적'], 3])
  assert.ok(TALK_SEARCH_LIMITS.scan >= 10_000)
})

test('the project of a result: none for words from before the room had one, its present name, and only its own words when one project is asked for', async t => {
  const r = await multiRig(t)
  const { projectId, room } = await r.projectRoom('panel', '하늘테크 제어반')
  const old = r.plainRoom('was-plain')
  r.write(old, 'before', 'user', '견적 전에'); r.store.setRoomProject({ clientThreadId: old, projectId, title: '하늘테크 제어반', ts: r.now() }); r.write(old, 'after', 'user', '견적 뒤에')
  r.write(room, 'in-room', 'user', '견적 방에서'); r.write(r.plainRoom('plain'), 'plain', 'user', '견적 일반')
  await r.files.dispatch({ method: 'POST', pathname: '/v1/files/projects/rename', ownerScope: 'owner', body: { projectId, title: '하늘테크 2호기' } })
  assert.deepEqual((await r.find('견적')).results.map(row => [row.text, row.project?.title ?? null]), [['견적 일반', null], ['견적 방에서', '하늘테크 2호기'], ['견적 뒤에', '하늘테크 2호기'], ['견적 전에', null]])
  assert.deepEqual(texts(await r.find('견적', { projectId })), ['견적 방에서', '견적 뒤에'])
})

test('what was asked to be forgotten is still the person\'s own talk, but it cannot be put on a message', async t => {
  let memory = () => NO_MEMORY
  const r = await multiRig(t, { readMemoryGraph: () => memory() }), room = r.plainRoom('plain')
  r.write(room, 'before', 'user', '견적 앞에'); r.store.recordTalkLeftBehind({ clientThreadId: room, reason: 'words', ts: r.now() }); r.write(room, 'after', 'user', '견적 뒤에')
  const marks = async () => (await r.find('견적')).results.map(row => [row.text, row.attachable])
  assert.deepEqual(await marks(), [['견적 뒤에', true], ['견적 앞에', false]])
  memory = () => ({ ...NO_MEMORY, prohibitions: [{ factId: 'fact-1', at: new Date(r.now()).toISOString() }] })
  assert.deepEqual(await marks(), [['견적 뒤에', false], ['견적 앞에', false]])
  memory = () => { throw new Error('unreadable') }
  assert.deepEqual(await marks(), [['견적 뒤에', false], ['견적 앞에', false]], 'nobody knows what must stay behind')
})

test('the memory is not read when nothing was found', async t => {
  let reads = 0
  const r = await multiRig(t, { readMemoryGraph: () => { reads++; return NO_MEMORY } })
  r.write(r.plainRoom('plain'), 'm', 'user', '견적'); r.write('plain', 'm2', 'user', '견적 둘')
  await r.find('없는 말'); assert.equal(reads, 0)
  await r.find('견적'); assert.equal(reads, 1)
})

test('words said to another Agent in a room this one has now are shown there, as on the screen, and cannot be put on a message', async t => {
  const r = await multiRig(t), room = 'shared-room'
  await r.say(room, '견적을 그냥', '견적 그냥 답', {}, null)
  await r.say(room, '견적을 지안에게', '견적 지안의 답')
  await r.say(room, '견적을 서연에게', '견적 서연의 답', {}, r.seoyeon)
  assert.deepEqual(texts(await r.find('견적')), [])
  assert.deepEqual((await r.find('견적', { agentId: r.seoyeon })).results.map(row => [row.text, row.attachable]), [['견적 서연의 답', true], ['견적을 서연에게', true], ['견적 지안의 답', false], ['견적을 지안에게', false], ['견적 그냥 답', true], ['견적을 그냥', true]])
})

test('long words come back cut; the piece still holds what was found', async t => {
  const r = await multiRig(t)
  r.write(r.plainRoom('plain'), 'm', 'assistant', `${'가'.repeat(5000)}견적${'나'.repeat(5000)}`)
  const [row] = (await r.find('견적')).results
  assert.equal(row.text.length, TALK_SEARCH_LIMITS.text)
  assert.equal(row.snippet.slice(row.match.start, row.match.end), '견적')
})

test('the search writes nothing and needs no new table, index or version of the store', async t => {
  const r = await multiRig(t)
  r.write(r.plainRoom('plain'), 'm', 'user', '견적')
  const dir = path.join(r.base, 'chat'), file = path.join(dir, (await fs.readdir(dir, { recursive: true })).find(name => name.endsWith('.sqlite')))
  const db = new DatabaseSync(file, { readOnly: true }); t.after(() => db.close())
  const state = () => JSON.stringify([db.prepare('PRAGMA user_version').get(), db.prepare('SELECT type, name FROM sqlite_master ORDER BY name').all(), db.prepare('PRAGMA data_version').get(), db.prepare('SELECT COUNT(*) AS n FROM events').get()])
  const before = state()
  await r.find('견적')
  assert.equal(state(), before)
  assert.match(before, /"user_version":5/)
})

const get = async (chat, search) => {
  const res = { headers: {}, writeHead(status, headers) { this.status = status; this.headers = headers }, end(body) { this.body = JSON.parse(body) } }
  const handled = await createChatHttpHandler(chat, async () => { throw new Error('no account is needed to read what is on this computer') })({ method: 'GET', headers: {} }, res, new URL(`http://localhost/chat/history/search${search}`))
  return { handled, status: res.status, body: res.body }
}
const query = more => `?${new URLSearchParams({ agentId: 'jian', q: '견적', ...more })}`

test('GET /chat/history/search answers with the results of one Agent', async t => {
  const r = await multiRig(t)
  for (let i = 0; i < 3; i++) r.write(i ? 'plain' : r.plainRoom('plain'), `m-${i}`, 'user', `견적 ${i}`)
  const first = await get(r.chat, query({ agentId: r.jian, limit: '2' }))
  assert.deepEqual([first.handled, first.status, texts(first.body), first.body.hasMore], [true, 200, ['견적 2', '견적 1'], true])
  assert.deepEqual(Object.keys(first.body.results[0]).sort(), ['agentId', 'attachable', 'clientThreadId', 'heldBack', 'localMessageId', 'match', 'project', 'role', 'snippet', 'text', 'ts'])
  const next = await get(r.chat, query({ agentId: r.jian, limit: '2', cursor: first.body.nextCursor }))
  assert.deepEqual([next.status, texts(next.body), next.body.hasMore, next.body.nextCursor], [200, ['견적 0'], false, null])
  assert.equal((await get(r.chat, query({ agentId: 'direct:' }))).status, 200)
})

test('a search that is not one is refused in words, and nothing unknown is taken along', async t => {
  const r = await multiRig(t)
  for (const search of ['', '?q=견적', '?agentId=jian', query({ q: ' ' }), query({ q: 'x'.repeat(201) }), query({ q: 'a\0b' }), query({ agentId: '' }), query({ agentId: '../x' }), query({ agentId: 'direct:x' }), query({ limit: '0' }), query({ limit: '51' }), query({ limit: 'x' }),
    query({ projectId: '' }), query({ projectId: 'x'.repeat(301) }), query({ cursor: 'x' }), query({ cursor: Buffer.from('[1,2,3]').toString('base64url') }), query({ cursor: 'x'.repeat(600) }), query({ includeDeleted: '1' }), `${query()}&q=둘`, `${query()}&agentId=other`]) {
    const answer = await get(r.chat, search)
    assert.deepEqual([answer.handled, answer.status, answer.body.code], [true, 400, 'INVALID_TALK_SEARCH'], search)
  }
})

test('switch off: the route is not there, as today, and the runtime has no such search', async t => {
  for (const options of [{ multi: false }, { projects: false }]) {
    const r = await multiRig(t, options)
    r.store.talkPlaces = () => { throw new Error('must not be read while the switch is off') }
    assert.deepEqual(await get(r.chat, query({ agentId: r.jian })), { handled: false, status: undefined, body: undefined })
    await refused(r.find('견적'), 'NOT_FOUND', 404)
  }
})
