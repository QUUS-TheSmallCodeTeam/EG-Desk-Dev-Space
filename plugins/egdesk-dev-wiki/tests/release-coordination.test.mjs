import { strict as assert } from 'node:assert'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createReleaseCoordination } from '../src/release-coordination.mjs'
import { bytesContain, fakeSecrets, isolatedEnv, tempDir } from './helpers.mjs'

const a = { device: 'desk-a', session: 'thread:1' }
const sibling = { ...a, session: 'thread:2' }
const b = { device: 'desk-b', session: a.session }
const claim = { action: 'claim', resource: 'main' }
const check = { action: 'check' }
const read = { action: 'read' }
const ask = { action: 'send', to: b, body: '어느 쪽에서 검토하나요?', ask: true, about: '#123', requestId: 'q' }
const HOUR = 3_600_000
const DAY = 24 * HOUR

function setup(t, path = ':memory:') {
  const db = new DatabaseSync(path)
  t.after(() => db.close())
  let at = 0
  const call = createReleaseCoordination(db, { now: () => at })
  return { call, db, advance(ms) { at += ms } }
}

const run = (n, kind = 'merge') => ({ action: 'begin_command', resource: kind === 'database' ? 'db' : 'main',
  kind, commandId: 'job:abcdef012345:' + String(n).padStart(12, '0') })
const finish = ({ commandId, resource }) => ({ action: 'end_command', commandId, resource })

test('훅의 종료는 실행 ID와 주인, 차례가 모두 맞아야 하고 동시에 진행 중인 명령을 앞질러 풀지 않는다', t => {
  const { call, advance } = setup(t)
  const one = run(1), two = run(2)
  const held = call(a, one)
  assert.equal(held.managed, true)
  assert.equal(held.until, 300000)
  assert.equal(call(a, one).duplicate, true)
  assert.equal(call(b, one).code, 'busy')
  assert.equal(call(b, finish(one)).code, 'stale_fence')
  assert.equal(call(sibling, finish(one)).code, 'stale_fence')
  advance(4000)
  assert.equal(call(a, two).until, 304000)
  assert.equal(call(a, finish(one)).released, false)
  assert.equal(call(a, finish(one)).duplicate, true)
  assert.equal(call(a, one).code, 'stale_fence')
  assert.equal(call(a, finish(two)).released, true)
  assert.deepEqual(call(b, check).ready, ['main'])
  const third = run(3)
  assert.equal(call(a, third).fence, held.fence + 1)
  advance(300001)
  const fourth = call(a, run(4))
  assert.equal(call(a, finish(third)).code, 'stale_fence')
  assert.equal(call(b, claim).lease.fence, fourth.fence)
})

test('사람이 직접 잡거나 연장한 차례는 나중에 도착한 종료 신호로 풀리지 않는다', t => {
  const { call } = setup(t)
  const manual = call(a, claim)
  assert.equal(call(a, run(1)).managed, false)
  assert.equal(call(a, finish(run(1))).released, false)
  assert.equal(call(b, claim).code, 'busy')
  call(a, { action: 'release', resource: 'main', fence: manual.fence })
  const owner = call(a, run(2))
  assert.equal(call(a, { action: 'renew', resource: 'main', fence: owner.fence }).ok, true)
  assert.equal(call(a, finish(run(2))).released, false)
  assert.equal(call(b, claim).code, 'busy')
})

test('배포의 여유 시간은 마지막 배포가 끝난 때부터이고 DB와 독립적이다', t => {
  const { call, advance } = setup(t)
  const deploy = run(1, 'deploy'), db = run(2, 'database')
  assert.equal(call(a, deploy).until, 900000)
  assert.equal(call(a, db).until, 900000)
  assert.equal(call(a, run(3)).managed, true)
  assert.equal(call(a, finish(deploy)).released, false)
  advance(13000)
  assert.equal(call(a, finish(run(3))).until, 120000)
  assert.equal(call(a, finish(db)).released, true)
  assert.deepEqual(call(b, check).available, ['db'])
  advance(107000)
  assert.deepEqual(call(b, check).available, ['main', 'db'])
  for (const patch of [{ commandId: true }, { commandId: 'raw' }, { resource: 'db' }, { kind: 'custom' }, { requestId: 'other' }]) {
    assert.equal(call(a, { ...run(4), ...patch }).code, 'invalid_request')
  }
})

test('배포에 이어 PR을 합치면 다른 대화에는 앞 일이 아니라 지금 하는 일이 보인다', t => {
  const { call } = setup(t)
  const seen = () => { const { what, about } = call(b, claim).lease; return [what, about] }
  const deploy = run(1, 'deploy'), merge = { ...run(2), about: '#62' }, next = { ...run(3), about: '#63' }
  call(a, deploy)
  assert.deepEqual(seen(), ['배포', null])
  call(a, finish(deploy)) // 배포를 마친 뒤에도 120초는 같은 차례를 이어 쥔다.
  call(a, merge)
  assert.deepEqual(seen(), ['병합', '#62'])
  call(a, finish(merge))
  assert.equal(call(a, next).fence, 1)
  assert.deepEqual(seen(), ['병합', '#63'])

  const other = setup(t)
  other.call(a, { ...claim, what: '묶음 배포', about: '#50' })
  other.call(a, merge)
  const { what, about } = other.call(b, claim).lease
  assert.deepEqual([what, about], ['묶음 배포', '#50'], '직접 잡으며 적은 이름은 그대로다')
})

test('기기와 대화가 모두 맞아야 차례를 늘리거나 풀 수 있고, 만료된 번호는 되살리지 않는다', t => {
  const { call, advance } = setup(t)
  const first = { ...claim, what: '병합', requestId: 'one' }
  const held = call(a, first)
  assert.equal(held.fence, 1)
  assert.equal(held.until, 300_000)
  assert.equal(call(b, { ...claim, resource: 'db' }).until, 900_000)
  advance(1)
  assert.deepEqual(call(a, first), held)
  assert.equal(call(a, { ...first, ttlSeconds: 900 }).code, 'request_conflict')
  for (const other of [b, sibling]) {
    const busy = call(other, claim)
    assert.equal(busy.code, 'busy')
    assert.deepEqual(busy.lease, held.lease)
    for (const action of ['renew', 'release', 'validate']) {
      assert.equal(call(other, { action, resource: 'main', fence: 1 }).code, 'stale_fence')
    }
  }
  const renew = { action: 'renew', resource: 'main', fence: 1, requestId: 'two' }
  assert.equal(call(a, renew).until, 300_001)
  advance(1)
  assert.equal(call(a, renew).until, 300_001)
  advance(299_999)
  assert.equal(call(a, renew).code, 'stale_fence')
  assert.equal(call(a, first).code, 'stale_fence')
  assert.deepEqual(call(sibling, check).ready, ['main'])
  assert.deepEqual(call(sibling, check).ready, [])
  const next = call(a, { ...claim, requestId: 'three' })
  assert.equal(next.fence, 2)
  for (const action of ['validate', 'renew', 'release']) {
    assert.equal(call(a, { action, resource: 'main', fence: 1 }).code, 'stale_fence')
  }
  assert.equal(call(a, { action: 'validate', resource: 'main', fence: 2 }).ok, true)
})

test('예약 해제는 남은 시간을 늘리지 않고 기다린 대화에만 빈 차례를 한 번 알린다', t => {
  const { call, advance } = setup(t)
  call(a, claim)
  const release = { action: 'release', resource: 'main', fence: 1, delaySeconds: 120, requestId: 'release' }
  assert.equal(call(a, release).until, 120_000)
  advance(119_999)
  assert.equal(call(a, release).until, 120_000)
  assert.equal(call(b, claim).code, 'busy')
  assert.deepEqual(call(b, check).ready, [])
  advance(1)
  assert.deepEqual(call(sibling, check).ready, [])
  assert.deepEqual(call(b, check).ready, ['main'])
  const held = call(b, { ...claim, ttlSeconds: 2 })
  assert.equal(held.fence, 2)
  assert.equal(call(a, release).until, 120_000)
  assert.equal(call(b, { ...release, fence: 2 }).until, 122_000)
  assert.equal(call(sibling, claim).code, 'busy')
  advance(2 * HOUR + 2000)
  assert.deepEqual(call(sibling, check).ready, [])
  assert.deepEqual(call(sibling, check).available, ['main', 'db'])
  const later = call(a, claim)
  call(a, { action: 'release', resource: 'main', fence: later.fence })
  assert.deepEqual(call(sibling, check).ready, [])
})

test('대화별 새 신호는 한 번만 세고 여섯 번 뒤 한 시간 제한을 두며 사용자가 말하면 초기화한다', t => {
  const { call, advance } = setup(t)
  const notice = { ...check, notify: true }
  const active = { ...check, active: true }
  call(b, active)
  for (let n = 1; n <= 6; n++) {
    call(a, { ...ask, requestId: String(n) })
    assert.equal(call(b, check).unread, n)
    assert.deepEqual(call(b, notice).notice, { count: 1, stop: n === 6, nextAt: n === 6 ? HOUR : null })
    assert.equal(call(b, notice).notice.count, 0)
  }
  call(a, { ...ask, requestId: 'later' })
  assert.deepEqual(call(b, notice).notice, { count: 0, stop: true, nextAt: HOUR })
  call(sibling, active)
  call(a, { ...ask, to: sibling, requestId: 'other' })
  assert.equal(call(sibling, notice).notice.count, 1)
  advance(HOUR)
  assert.deepEqual(call(b, notice).notice, { count: 1, stop: true, nextAt: 2 * HOUR })
  call(a, { ...ask, requestId: 'overlap' })
  assert.equal(call(b, active).notice.count, 0)
  assert.equal(call(b, notice).notice.count, 0)
  call(a, { ...ask, requestId: 'fresh' })
  assert.deepEqual(call(b, notice).notice, { count: 1, stop: false, nextAt: null })
  assert.equal(call(b, check).unread, 9)
})

test('활성 대화를 바꾼 뒤에는 하루 안의 답장만 원래 물은 대화에 신호를 준다', t => {
  const { call, advance } = setup(t)
  const notify = { ...check, notify: true }
  call(a, { ...check, active: true })
  const first = call(a, ask)
  const second = call(a, { ...ask, requestId: 'other' })
  call(sibling, { ...check, active: true })
  call(b, { ...ask, to: a, requestId: 'direct' })
  assert.equal(call(a, notify).notice.count, 0)
  const reply = { action: 'send', requestId: 'reply', replyTo: first.id, body: '검토를 마쳤어요.' }
  call(b, reply)
  assert.equal(call(a, notify).notice.count, 1)
  advance(DAY)
  call(b, { ...reply, requestId: 'late', replyTo: second.id })
  assert.equal(call(a, notify).notice.count, 0)
  assert.equal(call(a, check).unread, 3)
  assert.equal(call(sibling, check).unread, 0)
})

test('알림은 받는 대화만 읽고 답한다. 확인 결과에는 본문이 없으며 재시도해도 한 건이다', t => {
  const { call, advance } = setup(t)
  const sent = call(a, ask)
  assert.equal(sent.wake, true)
  assert.deepEqual(call(a, { ...ask, to: { session: b.session, device: b.device } }), sent)
  assert.equal(call(a, { ...ask, body: '다른 내용' }).code, 'request_conflict')
  assert.equal(call(a, { ...ask, to: a }).code, 'request_conflict')
  assert.equal(call(a, check).unanswered.length, 1)
  assert.deepEqual(call(b, check).senders, [{ ...a, count: 1, wake: 1 }])
  const { id } = sent
  const answer = { action: 'send', requestId: 'answer', replyTo: id, body: '여기서 검토하고 있어요.' }
  for (const other of [a, sibling, { ...b, session: sibling.session }]) {
    assert.equal(call(other, check).unread, 0)
    for (const request of [{ ...read, id }, { action: 'ack', id }, answer]) {
      assert.equal(call(other, request).code, 'not_found')
    }
  }
  for (const actor of [a, b, sibling]) assert.equal(JSON.stringify(call(actor, check)).includes(ask.body), false)
  const [message] = call(b, read).messages
  assert.equal(message.body, ask.body)
  assert.equal(message.seenAt, null)
  assert.equal(call(b, check).unread, 1)
  const ack = { action: 'ack', id }
  assert.equal(call(b, ack).seenAt, 0)
  advance(2 * HOUR)
  assert.equal(call(b, ack).seenAt, 0)
  assert.deepEqual(call(b, check).reminders.map(row => row.id), [id])
  assert.deepEqual(call(b, check).reminders, [])
  assert.equal(call(b, { ...answer, to: sibling }).code, 'not_found')
  const reply = call(b, answer)
  assert.equal(reply.wake, true)
  assert.deepEqual(call(b, answer), reply)
  assert.equal(call(b, { ...answer, requestId: 'again' }).code, 'answered')
  assert.deepEqual(call(a, check).unanswered, [])
  const [received] = call(a, read).messages
  assert.equal(received.replyTo, id)
  assert.equal(received.about, '#123')
  assert.equal(received.body, answer.body)
  assert.equal(received.ask, false)
  assert.deepEqual(call(b, { ...read, unreadOnly: true }).messages, [])
})

test('답하면서 되물으면 앞 물음은 답한 것이 되고, 되물은 것은 새 물음으로 답을 기다린다', t => {
  const { call } = setup(t)
  const { id } = call(a, ask)
  const back = call(b, { action: 'send', requestId: 'back', replyTo: id, ask: true, body: '여기서 검토하고 있어요. 언제까지 필요한가요?' })
  assert.equal(back.ok, true, back.message)
  assert.deepEqual(call(a, check).unanswered, [])
  assert.deepEqual(call(b, check).unanswered.map(row => row.id), [back.id])
  const [received] = call(a, read).messages
  assert.deepEqual([received.replyTo, received.ask, received.wake], [id, true, true])
  assert.equal(call(a, { action: 'send', requestId: 'done', replyTo: back.id, body: '오늘 안이면 돼요.' }).ok, true)
  assert.deepEqual(call(b, check).unanswered, [])
})

test('기기 앞으로 온 글은 마지막 사용자 대화에 한 번만 배달하고, 수신 전에는 임의 대화가 가져가지 못한다', t => {
  const { call, advance } = setup(t)
  const post = { ...ask, to: { device: a.device, session: null } }
  const sent = call(b, post)
  assert.equal(call(a, check).unread, 0)
  assert.deepEqual(call(sibling, read).messages, [])
  assert.equal(call(a, { ...check, active: true }).unread, 1)
  assert.equal(call(sibling, { ...check, active: true }).unread, 0)
  assert.deepEqual(call(b, post), sent)
  call(b, { ...post, requestId: 'second' })
  assert.deepEqual(call(a, read).messages.map(row => row.id), [sent.id])
  assert.deepEqual(call(sibling, read).messages.map(row => row.id), [sent.id + 1])
  advance(DAY)
  assert.equal(call(b, check).unanswered.filter(q => q.overdue).length, 2)
  advance(6 * DAY)
  assert.deepEqual(call(b, check).unanswered, [])
  assert.deepEqual(call(a, read).messages, [])
  assert.ok(call(b, post).id > sent.id + 1)
})

test('미확인 PR 알림은 해당 차례를 유지한 채 알리고 읽음 처리 후 같은 번호가 유효하다', t => {
  const { call } = setup(t)
  const { id } = call(a, ask)
  assert.equal(call(b, claim).ok, true)
  const request = { ...claim, about: '#123', requestId: 'merge' }
  const held = call(b, request)
  assert.equal(held.code, 'unread')
  assert.equal(call(a, claim).code, 'busy')
  const validate = { action: 'validate', resource: 'main', fence: held.fence }
  assert.equal(call(b, validate).code, 'unread')
  assert.equal(call(b, { ...validate, about: '#999' }).code, 'unread')
  call(b, { action: 'ack', id })
  assert.equal(call(b, validate).ok, true)
  assert.equal(call(b, request).fence, held.fence)
  assert.equal(call(b, { action: 'release', resource: 'main', fence: held.fence }).ok, true)
  assert.equal(call(a, claim).fence, 2)
})

test('완료 알림은 하루 안의 30개만 남기고 읽기는 20개씩 이어서 받는다', t => {
  const { call, advance } = setup(t)
  const done = { ...ask, about: 'done', ask: false, wake: false }
  for (let i = 1; i <= 32; i++) {
    assert.equal(call(a, { ...done, requestId: String(i) }).wake, false)
  }
  assert.equal(call(b, check).completed.length, 30)
  const first = call(b, read).messages
  assert.equal(first.length, 20)
  assert.equal(first[0].id, 32)
  const rest = call(b, { ...read, before: first.at(-1).id }).messages
  assert.equal(rest.length, 10)
  assert.equal(rest.at(-1).id, 3)
  advance(DAY)
  assert.deepEqual(call(b, read).messages, [])
  assert.equal(call(a, { ...done, requestId: '32' }).id, 32)
  assert.equal(call(b, check).unread, 0)
})

test('일하는 대화에는 물음과 깨우는 알림을 바로, 나머지는 모아서 첫 줄만 한 번 준다', t => {
  const { call, advance } = setup(t)
  const news = { action: 'news' }
  const note = { action: 'send', to: b, wake: false }
  const { id } = call(a, { ...ask, body: '병합해도 될까요?\n까닭은 아래에 적습니다.' })
  call(a, { ...note, body: '회의록을 옮겼습니다.', requestId: 'n1' })
  const first = call(b, news)
  assert.deepEqual(first.notices, [{ id, at: 0, ...a, ask: true, wake: true, about: '#123', replyTo: null,
    text: '병합해도 될까요?', more: true }])
  assert.equal(first.nextAt, 600_000)
  assert.deepEqual(call(b, news).notices, [])
  assert.deepEqual(call(sibling, news).notices, [])
  advance(540_000)
  call(a, { ...note, body: '색인을 다시 만들었습니다.', requestId: 'n2' })
  assert.deepEqual(call(b, news).notices, [])
  advance(60_000)
  assert.deepEqual(call(b, news).notices.map(row => row.text), ['회의록을 옮겼습니다.', '색인을 다시 만들었습니다.'])
  assert.deepEqual(call(b, news), { ok: true, at: 600_000, ready: [], nextAt: null, notices: [] })
  call(a, { ...note, body: '가'.repeat(400), requestId: 'n3' })
  const [long] = call(b, { ...news, turn: true }).notices
  assert.equal(long.more, true)
  assert.ok([...long.text].length <= 140)
  assert.equal(call(b, check).unread, 4)
  advance(2 * HOUR)
  assert.deepEqual(call(b, check).reminders.map(row => row.id), [id])
  assert.equal(call(b, { ...news, quiet: true }).code, 'invalid_request')
})

test('읽기, 깨우기, 도구 결과 가운데 한 길로 전한 알림은 다른 길이 되풀이하지 않는다', t => {
  const { call } = setup(t)
  const news = { action: 'news' }
  call(b, { ...check, active: true })
  const sent = n => call(a, { ...ask, requestId: String(n) }).id
  sent(1)
  call(b, read)
  assert.deepEqual(call(b, news).notices, [])
  const woken = sent(2)
  assert.equal(call(b, { action: 'wake_peek' }).pending.id, woken)
  assert.equal(call(b, { action: 'wake_accept', id: woken }).recorded, true)
  assert.deepEqual(call(b, news).notices, [])
  const told = sent(3)
  assert.deepEqual(call(b, news).notices.map(row => row.id), [told])
  assert.equal(call(b, { action: 'wake_peek' }).pending, null)
  assert.equal(call(b, { ...check, notify: true }).notice.count, 0)
})

test('기다리던 차례가 비면 일하는 대화에 한 번 알리고, 그사이 일을 마친 대화는 기다림에서 뺀다', t => {
  const { call, advance } = setup(t)
  const news = { action: 'news' }
  const held = run(1), mine = run(2)
  call(a, held)
  for (const actor of [b, sibling]) assert.equal(call(actor, mine).at, 0)
  assert.equal(call(b, news).nextAt, 300_000)
  assert.equal(call(sibling, { ...finish(mine), successful: true }).code, 'stale_fence')
  advance(1000)
  call(a, finish(held))
  assert.deepEqual(call(b, news).ready, ['main'])
  assert.deepEqual(call(b, news).ready, [])
  assert.deepEqual(call(sibling, news).ready, [])
  call(a, run(3))
  call(b, run(4))
  advance(300_000)
  assert.deepEqual(call(b, news).ready, ['main'])
})

test('끝난 일은 명령을 돌린 쪽이 적은 말로 알리고, 확실하지 않으면 차례만 돌려준다', t => {
  const { call } = setup(t)
  const last = () => call(b, { ...read, limit: 1 }).messages[0]?.body
  call(b, { ...check, register: true })
  const end = (n, fields) => {
    call(a, run(n))
    return call(a, { ...finish(run(n)), successful: true, ...fields })
  }
  assert.equal(end(1, { note: 'main에 올렸습니다(커밋 3개, 마지막: 단추를 고친다)' }).released, true)
  assert.equal(last(), undefined)
  call(sibling, { ...check, register: true })
  end(2, { note: 'main에 올렸습니다(커밋 3개, 마지막: 단추를 고친다)' })
  const body = () => call(sibling, { ...read, limit: 1 }).messages[0].body
  assert.equal(body(), 'main에 올렸습니다(커밋 3개, 마지막: 단추를 고친다)')
  assert.equal(end(3, { quiet: true, note: '알리지 않는 말' }).released, true)
  assert.equal(end(4, { successful: false }).released, true)
  assert.equal(call(sibling, check).completed.length, 1)
  end(5)
  assert.equal(body(), 'main 병합을 마쳤습니다')
  const opened = { action: 'completed', commandId: run(6).commandId, kind: 'pr-open', note: 'PR 7을 열었습니다' }
  assert.equal(call(a, opened).sent, 1)
  assert.equal(call(a, opened).duplicate, true)
  assert.equal(body(), 'PR 7을 열었습니다')
  assert.equal(call(a, { ...opened, commandId: run(7).commandId, note: ' ' }).code, 'invalid_request')
  for (const secret of Object.values(fakeSecrets())) {
    assert.equal(call(a, { ...opened, commandId: run(8).commandId, note: secret }).code, 'secret_blocked')
  }
})

test('허용된 일과 형식만 받고 비밀값은 응답과 파일 양쪽에 남기지 않는다', t => {
  const dir = tempDir('co')
  const { call } = setup(t, join(dir, 'test.sqlite'))
  for (const request of [
    {}, null, [], { action: 'constructor' }, { ...claim, resource: 'other' }, { ...claim, now: 123 },
    { ...claim, ttlSeconds: 901 }, { ...claim, ttlSeconds: '90' }, { ...claim, ttlSeconds: 0 },
    { ...claim, force: true }, { ...claim, what: ' ' }, { ...claim, session: 'replace' },
    { ...claim, action: 'release', fence: 1, delaySeconds: 121 }, { ...claim, action: 'validate' },
    { ...ask, requestId: null }, { ...ask, body: ' ' }, { ...ask, body: '가'.repeat(1501) },
    { ...ask, body: '\u0000' }, { ...ask, to: { device: 'other device' } },
    { ...ask, ask: 'true' }, { ...ask, about: 'body' }, { ...read, limit: 21 },
  ]) assert.equal(call(a, request).code, 'invalid_request')
  for (const actor of [null, {}, { ...a, session: 'a'.repeat(81) }, { ...a, session: '' }, { ...a, device: 'X\n' }]) {
    assert.equal(call(actor, claim).code, 'invalid_request')
  }
  for (const secret of Object.values(fakeSecrets())) {
    const split = secret.slice(0, 1) + '\u0001' + secret.slice(1)
    for (const request of [{ ...ask, body: secret }, { ...claim, what: secret }, { ...ask, body: split }]) {
      const result = call(a, request)
      assert.equal(result.code, 'secret_blocked')
      assert.equal(JSON.stringify(result).includes(secret), false)
    }
    assert.equal(bytesContain(dir, secret), false)
  }
  assert.deepEqual(call(a, check).leases, [])
  assert.equal(call(b, check).unread, 0)
  assert.equal(call(a, { ...ask, body: '🚀'.repeat(1500) }).ok, true)
  assert.equal(call(b, read).messages[0].body, '🚀'.repeat(1500))
})

test('잠금을 얻은 다음 서버 시각을 한 번만 읽고 시계 오류에는 차례를 내주지 않는다', t => {
  const { db } = setup(t)
  const reads = []
  const call = createReleaseCoordination(db, { now() { reads.push(db.isTransaction); return reads.length === 1 ? NaN : 500 } })
  assert.equal(call(a, claim).code, 'clock')
  const held = call(b, claim)
  assert.equal(held.fence, 1)
  assert.equal(held.lease.since, 500)
  assert.deepEqual(reads, [true, true])
})

test('요청 장부를 적을 수 없으면 같은 거래의 차례와 알림도 취소한다', t => {
  const { db, call } = setup(t)
  db.exec(`CREATE TRIGGER fail_write BEFORE INSERT ON release_coord_receipts
    BEGIN SELECT RAISE(ABORT, 'write failed'); END;`)
  assert.equal(call(a, { ...claim, requestId: 'q' }).code, 'storage')
  assert.equal(call(a, ask).code, 'storage')
  assert.deepEqual(call(b, check).leases, [])
  assert.equal(call(b, check).unread, 0)
  db.exec('DROP TRIGGER fail_write')
  assert.equal(call(a, claim).fence, 1)
  assert.equal(call(a, ask).id, 1)
})

test('별도 프로세스 둘이 같은 새 DB에서 동시에 잡고 보내도 차례와 같은 알림은 각각 하나다', { timeout: 15_000 }, async t => {
  const dir = tempDir('co')
  const path = join(dir, 'central.sqlite')
  const url = new URL('../src/release-coordination.mjs', import.meta.url).href
  const childCode = `
    import { DatabaseSync } from 'node:sqlite'
    import { createReleaseCoordination } from ${JSON.stringify(url)}
    const db = new DatabaseSync(process.argv[1])
    process.once('message', ({ actor, claim, sender, ask }) => {
      const call = createReleaseCoordination(db, { now: () => 0 })
      const held = call(actor, claim)
      const sent = call(sender, ask)
      db.close()
      process.send({ actor, held, sent })
      process.disconnect()
    })
    process.send('ready')
  `
  const peers = [a, b].map(actor => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', childCode, path], {
      env: isolatedEnv(dir), cwd: dir, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    const ready = once(child, 'message')
    const exit = once(child, 'close')
    let detail = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { detail += chunk })
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill() })
    return { actor, child, ready, exit, error: () => new Error(detail || '시험 프로세스가 응답 없이 끝났어요.') }
  })
  const receive = (peer, promise) => Promise.race([promise, peer.exit.then(() => { throw peer.error() })])
  await Promise.all(peers.map(async peer => assert.equal((await receive(peer, peer.ready))[0], 'ready')))
  const results = await Promise.all(peers.map(async peer => {
    const message = once(peer.child, 'message')
    peer.child.send({ actor: peer.actor, claim, sender: sibling, ask })
    const [result] = await receive(peer, message)
    assert.deepEqual(await peer.exit, [0, null])
    return result
  }))
  assert.equal(results.filter(row => row.held.ok).length, 1)
  assert.equal(results.filter(row => row.held.code === 'busy').length, 1)
  assert.deepEqual(results.map(row => row.sent.id), [1, 1])
  const winner = results.find(row => row.held.ok)
  const { call } = setup(t, path)
  assert.deepEqual(call(a, check).leases, [winner.held.lease])
  assert.equal(call(b, check).unread, 1)
  assert.equal(call(winner.actor, { action: 'release', resource: 'main', fence: 1 }).ok, true)
  assert.equal(call(sibling, claim).fence, 2)
})
