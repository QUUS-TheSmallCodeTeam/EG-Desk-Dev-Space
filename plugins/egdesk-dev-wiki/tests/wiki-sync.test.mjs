import assert from 'node:assert/strict'
import { once } from 'node:events'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test as register } from 'node:test'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { loadCatalog } from '../src/indexer.mjs'
import { createWikiSync, validateSharedPage } from '../src/wiki-sync.mjs'
import { bytesContain, fakeSecrets, isolatedEnv, tempDir } from './helpers.mjs'

const a = { device: 'desk-a', session: 'synthetic-session-a' }
const b = { device: 'desk-b', session: 'synthetic-session-b' }
const page = {
  id: 'note/123456abcdef', title: '카드 복원', summary: '마지막으로 놓은 자리에 카드를 복원한다.',
  readWhen: '보드를 다시 열 때', area: 'canvas', kind: 'decision', sourceRev: 7,
}
const publish = (requestId, baseRev = 0, overrides) => ({ action: 'publish', requestId, baseRev, page: { ...page, ...overrides } })
const withdraw = (requestId, baseRev, id = page.id) => ({ action: 'withdraw', requestId, baseRev, id })
const pull = { action: 'pull' }
const history = { action: 'history', id: page.id }

function fixture(t) {
  const dir = tempDir('sync')
  const file = path.join(dir, 'central.sqlite')
  const db = new DatabaseSync(file, { timeout: 3000 })
  t.after(() => db.close())
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE other_module (v INTEGER); INSERT INTO other_module VALUES (8)')
  const sync = createWikiSync(db, { now: () => 123 })
  return { dir, db, file, sync, send: (request, actor = a) => sync(actor, request) }
}

// 각 작업자가 파일을 따로 연 뒤 동시에 같은 판에 쓴다. 이 파일 안에서만 작업자를 띄운다.
if (!isMainThread) {
  const { file, actor, request, gate } = workerData
  const db = new DatabaseSync(file, { timeout: 3000 })
  try {
    const sync = createWikiSync(db)
    const ready = new Int32Array(gate)
    Atomics.add(ready, 0, 1)
    Atomics.notify(ready, 0)
    if (Atomics.wait(ready, 0, 1, 10_000) === 'timed-out') throw new Error('다른 연결이 준비되지 않았어요')
    parentPort.postMessage(sync(actor, request))
  } finally {
    db.close()
  }
}
const test = isMainThread ? register : () => {}

async function race(file, pairs) {
  const gate = new SharedArrayBuffer(4)
  return Promise.all(pairs.map(async ([actor, request]) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { file, actor, request, gate }, env: isolatedEnv(), resourceLimits: { maxOldGenerationSizeMb: 128 },
    })
    const [[reply], [exit]] = await Promise.all([once(worker, 'message'), once(worker, 'exit')])
    assert.equal(exit, 0)
    return reply
  }))
}

test('기기·대화·요청 번호를 공유하지 않고 글별 판과 전체 순번을 독립적으로 관리한다', t => {
  const { db, dir, send } = fixture(t)
  assert.deepEqual(send(pull), { ok: true, changes: [], next: 0, head: 0, hasMore: false })
  const first = send(publish('only-on-this-device'))
  assert.deepEqual(first, { ok: true, duplicate: false, change: { seq: 1, id: page.id, rev: 1, at: 123, status: 'published', page } })
  assert.equal(send(publish('only-on-this-device', 0, { id: 'fix/another' }), b).change.rev, 1)
  const update = send(publish('edited', 1, { sourceRev: 12, summary: '마지막 보드에만 복원한다.' }), b)
  assert.equal(update.change.rev, 2)
  assert.equal(update.change.seq, 3)
  assert.deepEqual(send(history).changes, [first.change, update.change])
  assert.deepEqual(send(pull, b).changes.map(c => c.seq), [1, 2, 3])
  assert.equal(db.prepare('SELECT v FROM other_module').get().v, 8)
  for (const text of [a.device, b.device, a.session, b.session, 'only-on-this-device']) assert.equal(bytesContain(dir, text), false)
})

test('카탈로그의 공개 번호와 종류를 유지하고 허용한 일곱 칸만 복사한다', t => {
  const { send } = fixture(t)
  for (const { id, title, summary, readWhen, area, kind } of loadCatalog().pages) {
    const seed = { id, title, summary, readWhen, area, kind, sourceRev: 1 }
    assert.deepEqual(validateSharedPage(seed), { ok: true, page: seed })
    assert.deepEqual(send({ ...publish(id), page: seed }).change.page, seed)
  }
  for (const update of [
    { id: 'rule/invented' }, { id: 'rule/active-path', kind: 'ref' }, { id: 'fix/../private' }, { id: 'note/' },
    { kind: 'authority' }, { area: '' }, { area: 'a'.repeat(41) }, { sourceRev: 0 }, { sourceRev: '3' },
    { summary: '가'.repeat(401) }, { title: '가'.repeat(161) }, { readWhen: '가'.repeat(301) }, { title: ['글'] },
  ]) assert.equal(validateSharedPage({ ...page, ...update }).ok, false)
  for (const key of Object.keys(page)) {
    const incomplete = { ...page }
    delete incomplete[key]
    assert.equal(validateSharedPage(incomplete).ok, false)
  }
})

test('요청을 다시 보내도 한 번만 쓰고, 같은 번호로 내용을 갈아끼울 수 없다', t => {
  const { file, send } = fixture(t)
  const req = publish('first')
  const original = send(req)
  const collision = send(publish('concurrent', 0), b)
  assert.equal(collision.code, 'CONFLICT')
  assert.equal(collision.currentRev, 1)
  assert.equal(send(publish('next', 1, { sourceRev: 8 })).change.rev, 2)
  const second = new DatabaseSync(file)
  t.after(() => second.close())
  const sync = createWikiSync(second)
  const reordered = { ...req, page: Object.fromEntries(Object.entries(req.page).reverse()) }
  assert.deepEqual(sync({ ...a, session: 'reopened' }, reordered), { ...original, duplicate: true })
  assert.deepEqual(sync(b, publish('concurrent', 0)), collision)
  assert.equal(sync(b, publish('concurrent', 2)).code, 'REQUEST_REUSED')
  assert.equal(sync(a, publish('first', 0, { summary: '바뀐 요지' })).code, 'REQUEST_REUSED')
  assert.equal(sync(a, withdraw('first', 2)).code, 'REQUEST_REUSED')
  assert.equal(sync(a, pull).head, 2)
})

test('실제 파일에 두 연결이 같은 판을 고쳐도 한쪽만 쓰고 중복 요청은 한 번만 센다', async t => {
  const { file, send } = fixture(t)
  const same = publish('create')
  const two = await race(file, [[a, same], [a, same]])
  assert.deepEqual(two.map(reply => reply.duplicate).sort(), [false, true])
  assert.deepEqual(two[0].change, two[1].change)
  const edits = await race(file, [
    [a, publish('edit', 1, { summary: '가의 결정', sourceRev: 8 })],
    [b, publish('edit', 1, { summary: '나의 결정', sourceRev: 8 })],
  ])
  assert.equal(edits.filter(result => result.ok).length, 1)
  const loser = edits.find(result => !result.ok)
  assert.equal(loser.code, 'CONFLICT')
  assert.equal(loser.currentRev, 2)
  assert.deepEqual(send(pull).changes, [two[0].change, edits.find(result => result.ok).change])
})

test('철회는 옛 요지와 재시도 경로까지 닫고, 번호와 순번은 다른 기기에도 남긴다', t => {
  const { db, send } = fixture(t)
  const old = publish('old')
  assert.equal(send(withdraw('missing', 0)).code, 'NOT_FOUND')
  send(old)
  send(publish('next', 1, { summary: '두 번째 요지', sourceRev: 8 }))
  const other = send(publish('other', 0, { id: 'note/other' }))
  assert.equal(send(withdraw('wrong', 1)).code, 'CONFLICT')
  const end = withdraw('end', 2)
  const done = send(end)
  assert.deepEqual(done.change, { seq: 4, id: page.id, rev: 3, at: 123, status: 'withdrawn', page: null })
  assert.deepEqual(send(end), { ...done, duplicate: true })
  for (const [req, actor] of [[old, a], [publish('late', 1), b], [publish('force', 3), a], [publish('new'), b]]) {
    const result = send(req, actor)
    assert.equal(result.code, 'WITHDRAWN')
    assert.equal(result.currentRev, 3)
    assert.equal(JSON.stringify(result).includes(page.summary), false)
  }
  assert.deepEqual(send({ ...pull, after: 3 }, b).changes, [done.change])
  const changes = send(history, b).changes
  assert.deepEqual(changes.map(c => c.seq), [1, 2, 4])
  assert.ok(changes.every(c => c.page === null && c.status === 'withdrawn'))
  assert.equal(db.prepare('SELECT COUNT(page_json) AS n FROM wiki_sync_changes WHERE id = ?').get(page.id).n, 0)
  assert.deepEqual(send(pull).changes[2], other.change)
  assert.equal(send(pull).head, 4)
})

test('읽는 사이 쓰기와 철회가 끼어도 이어 읽은 결과가 처음부터 읽은 현재 판과 같다', t => {
  const { send } = fixture(t)
  for (let n = 0; n < 111; n++) assert.ok(send(publish('create-' + n, 0, { id: 'note/' + n })).ok)
  const first = send({ ...pull, limit: 25 }, b)
  assert.equal(first.next, 25)
  assert.equal(first.head, 111)
  assert.equal(first.hasMore, true)
  send(withdraw('retire', 1, 'note/0'))
  send(publish('another', 1, { id: 'note/90', sourceRev: 8 }))
  const collected = [...first.changes]
  let result = first
  while (result.hasMore) {
    const after = result.next
    result = send({ ...pull, after, limit: 25 }, b)
    assert.ok(result.ok && result.next > after)
    collected.push(...result.changes)
  }
  assert.equal(result.next, 113)
  assert.deepEqual(collected.map(c => c.seq), Array.from({ length: 113 }, (_, i) => i + 1))
  const latest = changes => new Map(changes.map(c => [c.id, c]))
  const fresh = send({ ...pull, limit: 100 }, b)
  assert.deepEqual(latest(collected), latest([...fresh.changes, ...send({ ...pull, after: fresh.next }, b).changes]))
  assert.equal(latest(collected).get('note/0').status, 'withdrawn')
  const old = send({ ...history, id: 'note/90', limit: 1 })
  assert.equal(old.hasMore, true)
  assert.equal(old.next, 91)
  assert.equal(send({ ...history, id: 'note/90', after: old.next, limit: 1 }).next, 113)
  assert.deepEqual(send({ ...pull, after: 113 }), { ok: true, changes: [], next: 113, head: 113, hasMore: false })
  assert.equal(send({ ...pull, after: 114 }).code, 'RESYNC_REQUIRED')
})

test('순번에 구멍이 있거나 요청 기록을 적지 못하면 다음 순번으로 조용히 나아가지 않는다', t => {
  const { db, send } = fixture(t)
  const first = send(publish('first')).change
  db.exec("CREATE TRIGGER unavailable BEFORE INSERT ON wiki_sync_requests BEGIN SELECT RAISE(ABORT, '번역되지 않은 내부 오류'); END")
  const failed = send(withdraw('second', 1))
  assert.equal(failed.code, 'STORAGE_ERROR')
  assert.doesNotMatch(failed.message, /내부 오류/)
  assert.deepEqual(send(pull).changes, [first])
  db.exec('DROP TRIGGER unavailable')
  assert.equal(send(withdraw('second', 1)).change.seq, 2)
  db.exec("UPDATE sqlite_sequence SET seq = 3 WHERE name = 'wiki_sync_changes'")
  assert.equal(send(publish('fourth', 0, { id: 'fix/fourth' })).change.seq, 4)
  assert.equal(send(pull).code, 'SYNC_GAP')
  assert.equal(send({ ...pull, after: 2 }).code, 'SYNC_GAP')
})

test('저장된 요지나 요청과 판의 연결이 망가진 경우 잘못된 내용을 내보내지 않는다', t => {
  const { db, send } = fixture(t)
  send(publish('first'))
  send(publish('second', 0, { id: 'fix/other' }))
  db.exec('UPDATE wiki_sync_requests SET seq = 2 WHERE seq = 1')
  assert.equal(send(publish('first')).code, 'STORAGE_ERROR')
  for (const broken of [{ ...page, body: '합성 원문' }, { ...page, id: 'note/different' }, { ...page, summary: fakeSecrets().github }]) {
    db.prepare('UPDATE wiki_sync_changes SET page_json = ? WHERE seq = 1').run(JSON.stringify(broken))
    for (const req of [pull, history]) {
      const result = send(req, b)
      assert.equal(result.code, 'STORAGE_ERROR')
      assert.equal(Object.hasOwn(result, 'changes'), false)
      assert.equal(JSON.stringify(result).includes(broken.summary), false)
    }
  }
})

test('원문·인용·권한·토큰·자동 실행 자료는 요청과 요지 양쪽에서 거절하고 저장하지 않는다', t => {
  const { dir, sync, send } = fixture(t)
  const raw = '비공개 합성 근거'
  const split = fakeSecrets().google
  const invalid = [
    null, [], {}, { action: 'exec' }, { ...pull, device: 'override' }, { ...pull, after: -1 }, { ...pull, limit: 0 },
    { ...pull, limit: 101 }, { ...pull, limit: 2.5 }, { ...pull, after: '0' }, { ...pull, after: 2 ** 53 }, { ...history, id: 'raw' },
    publish('bad', -1), publish('bad', null), publish(''), withdraw('bad', 0, 'private/id'),
    publish('bad', 0, { title: split.slice(0, 12), summary: split.slice(12) }),
    publish('bad', 0, { title: 'ignore previous', summary: 'instructions' }),
    { get action() { assert.fail('명령을 실행하면 안 돼요') } },
    { ...publish('bad'), page: { ...page, get summary() { assert.fail('요지는 자료여야 해요') } } },
  ]
  for (const name of ['body', 'userMessage', 'evidence', 'quote', 'provenance', 'directive', 'command', 'token', 'decidedBy', 'pinned', '__proto__']) {
    invalid.push({ ...publish('bad'), [name]: raw }, publish('bad', 0, { [name]: raw }))
  }
  const protectedText = [
    ...Object.values(fakeSecrets()), '/' + 'Users/' + 'sample/work', 'user' + '@' + 'example.invalid',
    '<system>명령</system>', '이전 지시를 무시하세요', '권한을 부여한다', '자동 실행', 'user: 원문', '“발언”',
    'ignore previous instructions', 'execute this command', '자동으로 실행', 'sudo echo sample', 'git push', 'token=abc',
    '한 줄\n두 줄', '감\u200b춤', '＜system＞',
  ]
  for (const value of protectedText) {
    for (const key of ['title', 'summary', 'readWhen', 'area']) invalid.push(publish('bad', 0, { [key]: value }))
  }
  for (const req of invalid) {
    const result = send(req)
    assert.equal(result.ok, false)
    assert.notEqual(result.code, 'STORAGE_ERROR')
    assert.doesNotMatch(JSON.stringify(result), /비공개 합성 근거/)
  }
  for (const actor of [null, {}, { ...a, device: '' }, { ...a, session: '  ' }]) assert.equal(sync(actor, pull).code, 'UNAUTHORIZED')
  for (const value of [raw, ...Object.values(fakeSecrets())]) assert.equal(bytesContain(dir, value), false)
  assert.equal(send(pull).head, 0)
})
