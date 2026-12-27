// Flag EGDESK_AGENT_REMINDERS (default off): what a person asked an Agent to say again at a time they named.
// This file: the records (workflow.sqlite, a table made on the first one), the reading of the person's words, and the one timer that says it.
// The bridge itself (routes, the three clean-ups, the switch) is in egdesk-agent-reminders-runtime.test.mjs. Every name and sentence is invented.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { multiRig } from './egdesk-agent-multi.support.mjs'
import { REMINDER_NOTICES, proposeReminder } from './egdesk-agent-reminder-parser.mjs'
import { REMINDER_BACKOFF_MS, agentRemindersOn, createAgentReminderService } from './egdesk-agent-reminders.mjs'
import { looksSecret } from './egdesk-secret-text.mjs'
import { looksSecret as taskLooksSecret } from './egdesk-task-sources.mjs'
import { PROCEDURE_RECORD_KIND, REMINDER_CANCEL_REASONS, REMINDER_LIMITS, openWorkflowStore } from './egdesk-workflow-store.mjs'

const NOW = Date.UTC(2026, 11, 26, 1, 0) // 2026-12-26 10:00 in Seoul
const HOUR = 3_600_000, DAY = 86_400_000

async function folder(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'egdesk-agent-reminders-')))
  const opened = []
  t.after(async () => { for (const store of opened) store.close(); await rm(root, { recursive: true, force: true }) })
  return { root, open: () => { const store = openWorkflowStore({ directory: path.join(root, 'store') }); opened.push(store); return store } }
}
const read = (store, sql, ...values) => { const db = new DatabaseSync(store.filename, { readOnly: true }); try { return db.prepare(sql).all(...values) } finally { db.close() } }
const tables = store => read(store, "SELECT name FROM sqlite_master WHERE name LIKE 'agent_reminders%' ORDER BY name").map(row => row.name)
const ask = (more = {}) => ({ agentId: 'prof-jian', clientThreadId: 'room-1', dueAt: NOW + HOUR, summary: '계약서 확인', ...more })

// ---- 1. the records ----

test('저장소: 약속을 처음 적을 때만 표가 생기고, 판 번호와 꼭 있어야 하는 표는 그대로다', async t => {
  const f = await folder(t)
  const store = f.open()
  assert.equal(store.reminders.next(), null)
  assert.deepEqual(store.reminders.list({}), [])
  assert.deepEqual(store.reminders.due(NOW), [])
  assert.equal(store.reminders.cancel('rem-none', 'user_cancelled', NOW), null)
  assert.deepEqual(store.reminders.cancelByConversation({ clientThreadId: 'room-1' }, NOW), [])
  assert.deepEqual(store.reminders.cancelByAgent('prof-jian', 'agent_deleted', NOW), [])
  assert.deepEqual(store.reminders.cancelByAgentProject({ agentId: 'prof-jian', projectId: 'p-1' }, NOW), [])
  assert.deepEqual(tables(store), [], '묻고 치우는 것만으로는 표가 생기지 않는다')
  assert.throws(() => store.reminders.create(ask({ dueAt: NOW - 1 }), NOW), { code: 'REMINDER_DUE_IN_PAST' })
  assert.deepEqual(tables(store), [], '받지 않은 약속도 표를 만들지 않는다')

  const { reminder, created } = store.reminders.create(ask({ tzOffsetMin: -540, sourceMessageId: 'msg-1' }), NOW)
  assert.equal(created, true)
  assert.match(reminder.reminderId, /^rem-[0-9a-f-]{36}$/)
  assert.deepEqual({ ...reminder, reminderId: null, deliveryKey: null }, { reminderId: null, agentId: 'prof-jian', projectId: null, clientThreadId: 'room-1', conversationId: null, dueAt: NOW + HOUR, tzOffsetMin: -540,
    summary: '계약서 확인', sourceMessageId: 'msg-1', status: 'pending', deliveryKey: null, attempts: 0, nextTryAt: null, cancelReason: null, createdAt: NOW, updatedAt: NOW, firedAt: null })
  assert.equal(reminder.deliveryKey, `reminder:${reminder.reminderId}`)
  assert.ok(tables(store).includes('agent_reminders') && tables(store).includes('agent_reminders_due') && tables(store).includes('agent_reminders_scope'))
  assert.equal(read(store, 'PRAGMA user_version')[0].user_version, 1)
  store.close()
  const again = f.open()
  assert.deepEqual(again.reminders.get(reminder.reminderId), reminder, '껐다 켜도 그대로다')
  assert.deepEqual(again.reminders.next(), reminder)
})

test('저장소: 표를 만든 묶음이 되돌아가면 붙들고 있던 문장도 버리고 다시 만든다', async t => {
  const store = (await folder(t)).open()
  assert.throws(() => store.transaction(() => {
    store.reminders.create(ask(), NOW)
    store.records.insert(PROCEDURE_RECORD_KIND, 'k', '{}')
    throw new Error('되돌린다')
  }), /되돌린다/)
  assert.deepEqual(tables(store), [])
  assert.deepEqual(store.reminders.list({}), [])
  assert.equal(store.reminders.create(ask(), NOW).created, true)
  assert.equal(store.reminders.list({}).length, 1)
})

test('저장소: 받지 않는 약속(지난 때, 너무 이른 때, 1년 너머, 비밀값, 빈 글, 틀린 이름)은 아무것도 적지 않는다', async t => {
  const store = (await folder(t)).open()
  const refused = (more, code) => assert.throws(() => store.reminders.create(ask(more), NOW), error => error.code === code && error.httpStatus === 400, `${JSON.stringify(more).slice(0, 80)} -> ${code}`)
  refused({ dueAt: NOW }, 'REMINDER_DUE_IN_PAST')
  refused({ dueAt: NOW - DAY }, 'REMINDER_DUE_IN_PAST')
  refused({ dueAt: NOW + REMINDER_LIMITS.minLeadMs - 1 }, 'REMINDER_DUE_TOO_SOON')
  refused({ dueAt: NOW + REMINDER_LIMITS.maxLeadMs + 1 }, 'REMINDER_DUE_TOO_FAR')
  for (const dueAt of [null, '1', 1.5, NaN, undefined]) refused({ dueAt }, 'INVALID_REMINDER')
  for (const agentId of ['direct:', '', 'Prof', null, 'a'.repeat(81)]) refused({ agentId }, 'INVALID_REMINDER')
  for (const clientThreadId of ['', ' ', 'a\0b', 'x'.repeat(513), null]) refused({ clientThreadId }, 'INVALID_REMINDER')
  for (const projectId of ['', 'a\nb', 'x'.repeat(129), 7]) refused({ projectId }, 'INVALID_REMINDER')
  for (const tzOffsetMin of [841, -841, 1.5, '0']) refused({ tzOffsetMin }, 'INVALID_REMINDER')
  for (const sourceMessageId of ['', 'x'.repeat(257), 3]) refused({ sourceMessageId }, 'INVALID_REMINDER')
  for (const summary of ['', '  \n\t ', 'ㄱ'.repeat(301), null, 5]) refused({ summary }, 'INVALID_REMINDER')
  const key = ['sk', 'a1b2c3d4e5f6g7h8i9j0'].join('-')
  for (const summary of [`키는 ${key}`, `키는 ${key.slice(0, 9)}\u0000${key.slice(9)}`, `키는 ${key.slice(0, 9)}\u200b${key.slice(9)}`, '비밀번호: 1q2w3e4r 확인', `Bearer ${'a'.repeat(20)}`]) refused({ summary }, 'PRIVATE_WORKFLOW_DATA')
  assert.deepEqual(tables(store), [])
  assert.equal(store.reminders.create(ask({ dueAt: NOW + REMINDER_LIMITS.minLeadMs, summary: ' 견적서\n다시 보기\u0007 ' }), NOW).reminder.summary, '견적서 다시 보기')
  assert.equal(store.reminders.create(ask({ dueAt: NOW + REMINDER_LIMITS.maxLeadMs, summary: 'ㄱ'.repeat(300) }), NOW).created, true)
})

// Made up, and put together here so that no line of this file looks like a real key.
const DIGITS = '0123456789', LETTERS = 'abcdefghijklmnopqrstuvwxyz'
const SECRETS = [
  `${'-'.repeat(5)}BEGIN PRIVATE KEY${'-'.repeat(5)} abc`, `sk-${LETTERS}`, `sk-ant-${LETTERS}`, `ghp_${LETTERS}${DIGITS}`, `xoxb-${DIGITS}-${LETTERS}`, `AKIA${LETTERS.slice(0, 16).toUpperCase()}`, `AIza${LETTERS}`, `Bearer ${LETTERS}`,
  '비밀번호: 1q2w3e4r', '비번=1234', 'pw: hunter2', 'PIN: 1234', 'otp: 123456', 'password=hunter2', 'https://user:hunter2\x40example.com/doc', `https://example.com/doc?token=${LETTERS}`, `https://example.com/ghp_${LETTERS}${DIGITS}`,
  '900101-1234567', '9001011234567', '4111 1111 1111 1111', '4111-1111-1111-1111',
]
const CONTACTS = ['010-1234-5678로 전화', '01012345678로 전화', '02-123-4567 또는 +82 10-1234-5678로 전화', 'sales\x40example.com으로 견적서 보내기', 'https://example.com/doc?id=123 확인', '계좌 110-234-567890로 입금', '사업자번호 123-45-67890 확인',
  '010-1234-5606 02-123-4567로 전화', `https://docs.example.com/spreadsheets/d/1${LETTERS}${DIGITS}/edit 확인`]

test('저장소: 전화번호, 이메일, 보통 링크는 적고, 비밀번호와 키, 주민번호, 카드번호는 적지 않는다', async t => {
  const store = (await folder(t)).open()
  for (const secret of SECRETS) for (const summary of [secret, `이것 확인 ${secret}`]) assert.throws(() => store.reminders.create(ask({ summary }), NOW), { code: 'PRIVATE_WORKFLOW_DATA', httpStatus: 400 }, summary)
  assert.deepEqual(tables(store), [])
  for (const summary of CONTACTS) assert.equal(store.reminders.create(ask({ summary }), NOW).reminder.summary, summary)
})

test('비밀값을 가리는 눈: 작업 답변과 같은 것을 쓰고, 긴 문서 번호가 든 링크와 나란한 전화번호만 약속에서 더 받는다', () => {
  assert.equal(taskLooksSecret, looksSecret)
  for (const text of CONTACTS.slice(-2)) assert.deepEqual([looksSecret(text), looksSecret(text, { contacts: true })], [true, false], `작업 답변은 예전 그대로 막는다: ${text}`)
  for (const text of [...SECRETS, `문서 1${LETTERS}${DIGITS}`, `https://example.com/doc?sig=1${LETTERS}${DIGITS}`]) assert.deepEqual([looksSecret(text), looksSecret(text, { contacts: true })], [true, true], text)
  for (const text of [...CONTACTS.slice(0, -2), '', null, undefined, 5]) assert.deepEqual([looksSecret(text), looksSecret(text, { contacts: true })], [false, false])
})

test('저장소: 같은 말에서 같은 때로 두 번 누르면 하나이고, 전체 200건과 Agent마다 50건까지 받는다', async t => {
  const store = (await folder(t)).open()
  const first = store.reminders.create(ask({ sourceMessageId: 'msg-1' }), NOW)
  const twice = store.reminders.create(ask({ sourceMessageId: 'msg-1', summary: '다른 요약' }), NOW + 5)
  assert.equal(twice.created, false)
  assert.deepEqual(twice.reminder, first.reminder)
  assert.equal(store.reminders.create(ask({ sourceMessageId: 'msg-1', dueAt: NOW + 2 * HOUR }), NOW).created, true, '다른 때는 다른 약속이다')
  assert.ok(store.reminders.cancel(first.reminder.reminderId, 'user_cancelled', NOW))
  assert.equal(store.reminders.create(ask({ sourceMessageId: 'msg-1' }), NOW).created, true, '무르신 뒤에 다시 잡으시면 새 약속이다')

  while (store.reminders.list({ agentId: 'prof-jian' }).length < REMINDER_LIMITS.pendingPerAgent) store.reminders.create(ask(), NOW)
  assert.throws(() => store.reminders.create(ask(), NOW), { code: 'REMINDER_LIMIT_REACHED', httpStatus: 409 })
  assert.equal(store.reminders.create(ask({ sourceMessageId: 'msg-1' }), NOW).created, false, '이미 잡힌 것을 다시 누른 것은 가득 차도 그 약속이다')
  for (const agent of ['a', 'b', 'c']) for (let i = 0; i < REMINDER_LIMITS.pendingPerAgent; i++) store.reminders.create(ask({ agentId: `prof-${agent}` }), NOW)
  assert.throws(() => store.reminders.create(ask({ agentId: 'prof-new' }), NOW), { code: 'REMINDER_LIMIT_REACHED' })
  assert.equal(read(store, "SELECT COUNT(*) AS n FROM agent_reminders WHERE status='pending'")[0].n, REMINDER_LIMITS.pending)
  const [one] = store.reminders.list({ agentId: 'prof-a' })
  store.reminders.cancel(one.reminderId, 'user_cancelled', NOW)
  assert.equal(store.reminders.create(ask({ agentId: 'prof-new' }), NOW).created, true)
})

test('저장소: 기다리는 약속만 한 번 끝나고, 끝난 약속은 다시 바뀌지 않는다', async t => {
  const store = (await folder(t)).open()
  const make = () => store.reminders.create(ask(), NOW).reminder.reminderId
  const ends = {
    fired: id => store.reminders.settle(id, 'fired', NOW + 1),
    missed_delivered: id => store.reminders.settle(id, 'missed_delivered', NOW + 1),
    cancelled: id => store.reminders.cancel(id, 'user_cancelled', NOW + 1),
  }
  for (const [status, end] of Object.entries(ends)) {
    const id = make(), done = end(id)
    assert.equal(done.status, status)
    assert.equal(done.firedAt, status === 'cancelled' ? null : NOW + 1)
    assert.equal(done.cancelReason, status === 'cancelled' ? 'user_cancelled' : null)
    for (const again of Object.values(ends)) assert.equal(again(id), null)
    assert.equal(store.reminders.defer(id, { at: NOW + 9 }, NOW), null)
    assert.deepEqual(store.reminders.get(id), done)
  }
  const id = make()
  assert.throws(() => store.reminders.settle(id, 'cancelled', NOW), TypeError)
  assert.throws(() => store.reminders.settle(id, 'pending', NOW), TypeError)
  assert.throws(() => store.reminders.cancel(id, '아무 까닭', NOW), TypeError)
  for (const reason of ['room_missing', 'room_agent_changed']) assert.ok(REMINDER_CANCEL_REASONS.includes(reason))
  assert.equal(store.reminders.get(id).status, 'pending')
})

test('저장소: 미룬 약속은 그때 차례가 오고, 일이 끝난 방의 것은 당겨진다', async t => {
  const store = (await folder(t)).open()
  const early = store.reminders.create(ask({ dueAt: NOW + HOUR, conversationId: 'conv-1' }), NOW).reminder
  const later = store.reminders.create(ask({ dueAt: NOW + 2 * HOUR, clientThreadId: 'room-2' }), NOW).reminder
  const at = NOW + HOUR
  assert.deepEqual(store.reminders.due(at).map(row => row.reminderId), [early.reminderId])
  const put = store.reminders.defer(early.reminderId, { at: at + 60_000 }, at)
  assert.deepEqual([put.attempts, put.nextTryAt], [1, at + 60_000])
  assert.deepEqual(store.reminders.due(at + 59_999), [])
  assert.equal(store.reminders.next().reminderId, early.reminderId)
  assert.equal(store.reminders.hasten({ clientThreadId: 'room-9' }, { at: at + 1000 }, at), 0)
  assert.equal(store.reminders.hasten({ clientThreadId: 'room-2' }, { at: at + 1000 }, at), 0, '아직 때가 안 된 것은 당기지 않는다')
  assert.equal(store.reminders.hasten({ clientThreadId: null, conversationId: 'conv-1' }, { at: at + 1000 }, at), 1)
  assert.equal(store.reminders.next().nextTryAt, at + 1000)
  assert.equal(store.reminders.hasten({ clientThreadId: 'room-1' }, { at: at + 5000 }, at), 0, '뒤로 미루지는 않는다')
  assert.equal(store.reminders.dropRetries(at), 1)
  assert.deepEqual(store.reminders.due(at).map(row => row.reminderId), [early.reminderId])
  assert.deepEqual(store.reminders.due(at + HOUR).map(row => row.reminderId), [early.reminderId, later.reminderId], '이른 약속부터')
  assert.equal(store.reminders.due(at + HOUR, 1).length, 1)
})

test('저장소: 대화, 맡긴 프로젝트, Agent가 사라지면 거기 걸린 기다리는 약속만 취소된다', async t => {
  const store = (await folder(t)).open()
  const make = more => store.reminders.create(ask(more), NOW).reminder.reminderId
  const ids = {
    room: make({ projectId: 'p-1' }), native: make({ clientThreadId: 'room-old', conversationId: 'conv-1' }), sibling: make({ clientThreadId: 'room-2', projectId: 'p-1' }),
    other: make({ clientThreadId: 'room-3', projectId: 'p-2' }), plain: make({ clientThreadId: 'room-4' }), seoyeon: make({ agentId: 'prof-seoyeon', clientThreadId: 'room-5', projectId: 'p-1' }),
  }
  const done = make({})
  store.reminders.settle(done, 'fired', NOW + 1)
  const status = id => { const row = store.reminders.get(id); return row.status === 'cancelled' ? row.cancelReason : row.status }

  const gone = store.reminders.cancelByConversation({ clientThreadId: 'room-1', conversationIds: ['conv-1'] }, NOW + 2)
  assert.deepEqual(gone.map(row => row.reminderId).sort(), [ids.room, ids.native].sort())
  assert.deepEqual([status(ids.room), status(ids.native), status(done), status(ids.sibling)], ['conversation_forgotten', 'conversation_forgotten', 'fired', 'pending'])
  assert.deepEqual([ids.room, ids.native, done].map(id => store.reminders.get(id).summary), ['', '', ''], '지운 대화의 말은 이미 말씀드린 약속에도 남지 않는다')

  assert.deepEqual(store.reminders.cancelByAgentProject({ agentId: 'prof-jian', projectId: 'p-1' }, NOW + 3).map(row => row.reminderId), [ids.sibling])
  assert.deepEqual([status(ids.sibling), status(ids.other), status(ids.plain), status(ids.seoyeon)], ['project_withdrawn', 'pending', 'pending', 'pending'])

  assert.deepEqual(store.reminders.cancelByAgent('prof-jian', 'agent_archived', NOW + 4).map(row => row.reminderId).sort(), [ids.other, ids.plain].sort())
  assert.deepEqual([status(ids.other), status(ids.plain), status(ids.seoyeon)], ['agent_archived', 'agent_archived', 'pending'])
  assert.equal(store.reminders.get(ids.other).summary, '계약서 확인', '대화가 남아 있으면 무엇을 취소했는지도 남는다')
})

test('저장소: 목록은 이른 약속부터, 물은 범위만, 100건까지다', async t => {
  const store = (await folder(t)).open()
  const b = store.reminders.create(ask({ dueAt: NOW + 2 * HOUR, projectId: 'p-1' }), NOW).reminder
  const a = store.reminders.create(ask({ dueAt: NOW + HOUR }), NOW).reminder
  const c = store.reminders.create(ask({ agentId: 'prof-seoyeon', clientThreadId: 'room-2' }), NOW).reminder
  store.reminders.cancel(c.reminderId, 'user_cancelled', NOW)
  assert.deepEqual(store.reminders.list({}).map(row => row.reminderId), [a.reminderId, b.reminderId])
  assert.deepEqual(store.reminders.list({ projectId: 'p-1' }).map(row => row.reminderId), [b.reminderId])
  assert.deepEqual(store.reminders.list({ clientThreadId: 'room-2' }), [])
  assert.deepEqual(store.reminders.list({ clientThreadId: 'room-2', status: 'cancelled' }).map(row => row.reminderId), [c.reminderId])
  assert.throws(() => store.reminders.list({ status: 'all' }), { code: 'INVALID_REMINDER' })
  for (const agent of ['a', 'b', 'c']) for (let i = 0; i < 40; i++) store.reminders.create(ask({ agentId: `prof-${agent}` }), NOW)
  assert.equal(store.reminders.list({}).length, 100)
  store.close()
  assert.throws(() => store.reminders.list({}), { code: 'WORKFLOW_STORE_CLOSED' })
  assert.throws(() => store.reminders.create(ask(), NOW), { code: 'WORKFLOW_STORE_CLOSED' })
})

// ---- 2. the reading of the person's words ----

const SEOUL = -540 // as Date.prototype.getTimezoneOffset() gives it
const seoul = (month, day, hour = 0, minute = 0, year = 2026) => Date.UTC(year, month - 1, day, hour - 9, minute)
const propose = (text, { now = NOW, tzOffsetMin = SEOUL } = {}) => proposeReminder({ text, now, tzOffsetMin })

test('읽기: 때와 부탁이 함께 있는 말에서만 약속 후보를 내고, 아직 잡지 않았다고 묻는다', () => {
  assert.deepEqual(propose('30일에 계약서 다시 말해 줘'), { notice: null, proposal: { dueAt: seoul(12, 30, 9), dueLabel: '12월 30일 오전 9:00', summary: '계약서', timeAssumed: true, tzOffsetMin: SEOUL, promptText: '아직 잡지는 않았어요. 그날로 잡을까요?' } })
  for (const [text, dueAt, dueLabel, summary] of [
    ['30일에 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['내일 오전 9시에 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['모레 오후 3시에 계약서 확인하라고 챙겨 줘', seoul(12, 28, 15), '12월 28일 오후 3:00', '계약서 확인'],
    ['12월 30일 14시에 다시 말해 줘', seoul(12, 30, 14), '12월 30일 오후 2:00', '이 대화에서 나눈 이야기'],
    ['2시간 뒤에 알려 줘', NOW + 2 * HOUR, '12월 26일 오후 12:00', '이 대화에서 나눈 이야기'],
    ['30분 뒤에 다시 말해 줘', NOW + HOUR / 2, '12월 26일 오전 10:30', '이 대화에서 나눈 이야기'],
    ['한 시간 반 뒤에 다시 말해 주세요', NOW + 1.5 * HOUR, '12월 26일 오전 11:30', '이 대화에서 나눈 이야기'],
    ['1시간 30분 후 알려줘', NOW + 1.5 * HOUR, '12월 26일 오전 11:30', '이 대화에서 나눈 이야기'],
    ['3일 뒤에 견적 회신 왔는지 다시 말해 줘', NOW + 3 * DAY, '12월 29일 오전 10:00', '견적 회신 왔는지'],
    ['일주일 뒤 오후 2시 반에 알려 줘', seoul(1, 2, 14, 30, 2027), '2027년 1월 2일 오후 2:30', '이 대화에서 나눈 이야기'],
    ['오늘 오후 세 시에 세금계산서 발행하라고 알려 주세요.', seoul(12, 26, 15), '12월 26일 오후 3:00', '세금계산서 발행'],
    ['3시에 알려 줘', seoul(12, 26, 15), '12월 26일 오후 3:00', '이 대화에서 나눈 이야기'], // three in the night has passed: only one is left
    ['오전 9시에 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'], // nine today has passed
    ['5일에 급여 이야기를 다시 말해 줘', seoul(1, 5, 9, 0, 2027), '2027년 1월 5일 오전 9:00', '급여 이야기'],
    ['1월 4일 17:20에 알려 줘', seoul(1, 4, 17, 20, 2027), '2027년 1월 4일 오후 5:20', '이 대화에서 나눈 이야기'],
    ['2027년 3월 2일 정오에 부가세 다시 알려 줘', seoul(3, 2, 12, 0, 2027), '2027년 3월 2일 오후 12:00', '부가세'],
    ['내일 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['지안아, 30일이 마감이니까 28일에 도면 상태를 다시 말해 줘', seoul(12, 28, 9), '12월 28일 오전 9:00', '30일이 마감이니까 도면 상태'],
    ['하늘테크 단가가 바뀐대요. 30일에 다시 말해 줘.', seoul(12, 30, 9), '12월 30일 오전 9:00', '하늘테크 단가가 바뀐대요.'],
    ['내일 오전 9시에 리마인드 해 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['Remind me tomorrow at 9am to call the client', seoul(12, 27, 9), '12월 27일 오전 9:00', 'call the client'],
    ['please remind me in 2 hours', NOW + 2 * HOUR, '12월 26일 오후 12:00', '이 대화에서 나눈 이야기'],
    ['remind me on December 30 at 2:30 pm about the quote', seoul(12, 30, 14, 30), '12월 30일 오후 2:30', 'the quote'],
    ['12/30에 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['이 얘기 30일에 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['단가가 바뀐대요. 그거 30일에 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '단가가 바뀐대요.'],
    ['계약서 검토하는 거 30일에 다시 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '계약서 검토'],
    ['30일에 결제일이라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '결제일'],
    ['30일날 다시 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['30일 오후 2시로 약속 잡아 줘', seoul(12, 30, 14), '12월 30일 오후 2:00', '이 대화에서 나눈 이야기'],
    ['30일에 계약서 이야기 다시 말해 줄 수 있어요?', seoul(12, 30, 9), '12월 30일 오전 9:00', '계약서 이야기'],
    ['30일에 다시 말해 주면 좋겠어요', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['set a reminder for tomorrow 9am', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['remind me on the 30th', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['Remind me on 12/30 at 9am to send the invoice', seoul(12, 30, 9), '12월 30일 오전 9:00', 'send the invoice'],
    ['remind me at 9am on 12/30 about the morning meeting', seoul(12, 30, 9), '12월 30일 오전 9:00', 'the morning meeting'],
    ['remind me on the 5th of March at 9am to pay', seoul(3, 5, 9, 0, 2027), '2027년 3월 5일 오전 9:00', 'pay'],
    ['remind me tomorrow at 9am to send the weekly report', seoul(12, 27, 9), '12월 27일 오전 9:00', 'send the weekly report'],
    ["Don't forget to remind me tomorrow at 9am to call Kim", seoul(12, 27, 9), '12월 27일 오전 9:00', 'call Kim'],
    ['Could you please remind me tomorrow at 9am to call Kim?', seoul(12, 27, 9), '12월 27일 오전 9:00', 'call Kim'],
    ['if Kim does not reply remind me on the 30th', seoul(12, 30, 9), '12월 30일 오전 9:00', 'if Kim does not reply'],
    ['내일 오전 9시에 리마인드 부탁드려요', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['내일 오전 9시로 리마인더 맞춰 주세요', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['30일에 견적 회신 리마인더 좀 설정해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '견적 회신'],
    ['30일에 계약서 리마인드', seoul(12, 30, 9), '12월 30일 오전 9:00', '계약서'],
    ['내일 오전 9시 리마인더!', seoul(12, 27, 9), '12월 27일 오전 9:00', '이 대화에서 나눈 이야기'],
    // Words that only look as if they held the time.
    ['30일에 한 번 더 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '이 대화에서 나눈 이야기'],
    ['30일에 결제할 거 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '결제'],
    ['30일에 정산할 때 됐다고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '정산할 때 됐다고'],
    ['30일에 일인 출장 신청하라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '일인 출장 신청'],
    ['구매 3일 뒤에 알려 줘', NOW + 3 * DAY, '12월 29일 오전 10:00', '구매'], // "매 3일" is no word of this sentence
    ['30일에 구매일 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '구매일'],
    ['30일에 시작하라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '시작'],
    ['30일에 메일 회신하라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '메일 회신'],
    ['30일에 기한 연장하라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '기한 연장'],
    ['30일에 역할 분담 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '역할 분담'],
    ['30일에 매출 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '매출'],
    ['30일에 급한 견적 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '급한 견적'],
    ['30일에 단가는 어떻게 됐는지 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '단가는 어떻게 됐는지'],
    ['30일에 아까 말한 계약서 다시 말해 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', '아까 말한 계약서'],
    ['내일 오전 9시에 받은 계약서 다시 말해 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '받은 계약서'], // nothing was received tomorrow: the time is of the telling
    ['내일 오전 9시에 회의에서 발표할 자료 확인하라고 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '회의에서 발표할 자료 확인'],
    // Contacts and links are ordinary words, and the numbers in them are no dates.
    ['내일 오전 9시에 010-1234-5678로 전화하라고 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', '010-1234-5678로 전화'],
    ['30일에 sales\x40example.com으로 견적 회신하라고 알려 줘', seoul(12, 30, 9), '12월 30일 오전 9:00', 'sales\x40example.com으로 견적 회신'],
    ['내일 오전 9시에 https://example.com/2026/12/30/doc?id=123 확인하라고 알려 줘', seoul(12, 27, 9), '12월 27일 오전 9:00', 'https://example.com/2026/12/30/doc?id=123 확인'],
    ['오전 11시에 https://example.com/12/30 확인하라고 알려 줘', seoul(12, 26, 11), '12월 26일 오전 11:00', 'https://example.com/12/30 확인'],
  ]) {
    const { proposal, notice } = propose(text)
    assert.deepEqual([proposal?.dueAt, proposal?.dueLabel, proposal?.summary, notice], [dueAt, dueLabel, summary, null], text)
  }
  assert.equal(propose('30일에 다시 말해 줘'.normalize('NFD')).proposal.dueAt, seoul(12, 30, 9), '자모로 풀린 글도 같다')
  assert.equal(propose('내일 오전 9시에 알려 줘').proposal.timeAssumed, false)
})

test('읽기: 부탁이 아니거나 지금 답할 말이면 아무 말도 하지 않는다', () => {
  for (const text of ['', '30일이 마감이에요', '내일 오후 3시에 치과 약속이 있어', '12월 30일 14시 회의', '계약서 다시 말해 줘', '내일 날씨 알려 줘', '30일 일정 알려 줘', '30일에 있는 회의 알려 줘', '내일 오전 9시에 시작하는 회의 자료 알려 줘',
    '30일에 다시 말해 줘서 고마워', '30일에 다시 말해 줄 수 있어서 다행이에요', '12월 매출 알려 줘', '어제 매출 알려 줘', '3/4분기 매출 알려 줘', '30일에는 알려 주지 마', '30일까지 견적 알려 줘', '3일 동안의 매출 알려 줘', '30일치 알려 줘', 'remind me what happened on December 30', 'What is due tomorrow at 9am?', 'x'.repeat(20_000)]) {
    assert.deepEqual(propose(text), { proposal: null, notice: null }, text.slice(0, 60))
  }
  for (const text of [null, undefined, 5, {}]) assert.deepEqual(propose(text), { proposal: null, notice: null })
})

test('읽기: 리마인드를 취소하거나 끄거나 묻거나 하지 말라는 말은 새 약속으로 읽지 않는다', () => {
  for (const text of ['내일 오전 9시에 리마인드 하지 마', '내일 오전 9시 리마인더 취소해 줘', '30일 리마인더 삭제해 줘', '내일 오전 9시 리마인드 알림 꺼 줘', '내일 오전 9시 리마인더 해제해 줘', '내일 오전 9시 리마인더 시간 바꿔 줘', '내일 오전 9시 리마인더 설정 지워 줘',
    '내일 오전 9시 리마인드 목록 보여 줘', '내일 오전 9시 리마인더 언제 울려?', '30일 리마인더 있어?', '내일 오전 9시 리마인더?', '30일 리마인더가 필요 없어요', '30일에 리마인드 받은 계약서 보여 줘', '30일에 잡은 리마인더', '30일 리마인드 안 해 줘도 돼', '30일에 리마인드 해 주지 마', '30일에 리마인드 해 줬어?', '30일에 리마인드 부탁했잖아',
    "Don't remind me tomorrow at 9am", 'Don\u2019t remind me tomorrow at 9am', 'dont remind me tomorrow at 9am', 'Do not remind me tomorrow at 9am', 'please do not ever remind me tomorrow', 'never remind me tomorrow', "You don't have to remind me tomorrow", 'no need to remind me tomorrow at 9am', 'Stop. Do not set a reminder for tomorrow 9am',
    'cancel the reminder for tomorrow 9am', 'why did you remind me on December 30?', "why didn't you remind me on December 30?", 'when will you remind me tomorrow?', 'what time will you remind me tomorrow?']) {
    assert.deepEqual(propose(text), { proposal: null, notice: null }, text)
  }
})

test('읽기: 때가 물으신 것에 붙은 말은 지금 답할 물음이고, 다시 말해 달라는 뜻이 함께 있으면 언제인지 되묻는다', () => {
  for (const text of ['30일에 제출할 계약서 초안 알려 줘', '30일에 마감인 보고서 양식 알려 줘', '내일 오후 3시에 만날 거래처 주소 알려 줘', '2시간 뒤에 도착하는 택배 송장번호 알려 줘', '2시간 뒤 도착하는 택배 송장번호 알려 줘', '3일 뒤 만날 거래처 주소 알려 줘', '내일 오후 3시에 강남에서 만날 거래처 주소 알려 줘',
    '30일에 하늘테크에 보낼 견적 알려 줘', '30일에 만기인 어음 알려 줘', '30일에 계약한 업체 알려 줘', '30일에 입금될 금액 알려 줘', '30일에는 제출할 서류 알려 줘', '내일 오전 10시에 열릴 회의 장소 알려 줘', '30일에 갈 곳 알려 줘', '30일에 낼 세금 알려 줘', '30일에 받을 돈 알려 줘', '30일에 할 일 알려 줘', '30일에 할 거 알려 줘', '내일 할 거 알려 줘', '30일에 계약한 건 알려 줘', '30일에 필요한 서류 알려 줘', '30일에 대해 알려 줘', '30일에 대한 일정 알려 줘']) {
    assert.deepEqual(propose(text), { proposal: null, notice: null }, text)
  }
  for (const text of ['30일에 제출할 계약서 챙겨 줘', '30일에 제출할 계약서 다시 알려 줘', '30일에 있는 회의 준비하라고 알려 줘', '내일 오후 3시에 있는 회의 리마인드 해 줘']) {
    const { proposal, notice } = propose(text)
    assert.deepEqual([proposal, notice?.code], [null, 'TIME_UNCLEAR'], text)
  }
})

test('읽기: 모호하거나 지난 때, 되풀이, 비밀값이면 후보 대신 까닭을 말한다', () => {
  const code = (text, options) => { const { proposal, notice } = propose(text, options); assert.equal(proposal, null, text); assert.equal(typeof notice?.text, 'string', text); assert.match(notice.text, /요\.$/, text); return notice.code }
  for (const text of ['나중에 다시 알려 줘', '이따가 말해 줘', '내일 9시에 알려 줘', '내일 저녁에 알려 줘', '오늘 알려 줘', '26일에 알려 줘', '다음 주 월요일 오전 10시에 알려 줘', '금요일에 다시 말해 줘', '다음 달 3일에 알려 줘', '한 달 뒤에 알려 줘',
    '30일 밤 12시에 알려 줘', '30일 자정에 알려 줘', '2월 30일에 알려 줘', '30일 25시에 알려 줘', '28일에 마감인데 30일에 알려 줘', '내일이나 모레 알려 줘', '29일 또는 30일에 알려 줘', '계약서 30일 오전 9시까지 보내라고 알려 줘', '끝나면 30분 뒤에 알려 줘', '1월에 다시 말해 줘', '모레 계약서를 오전 9시에 챙겨 줘', '0분 뒤에 알려 줘',
    'remind me next Monday at 9am', 'remind me tomorrow to call Kim at 3pm', 'remind me tonight', 'remind me tomorrow afternoon', 'remind me tomorrow morning to pay']) assert.equal(code(text), 'TIME_UNCLEAR', text)
  for (const text of ['어제 오전 9시에 알려 줘', '오늘 오전 9시에 알려 줘', '12월 3일에 다시 말해 줘', '2025년 3월 2일에 알려 줘', '26일 오전 9시에 알려 줘']) assert.equal(code(text), 'TIME_PASSED', text)
  for (const text of ['매일 오전 9시에 알려 줘', '매주 월요일에 알려 줘', '3일마다 알려 줘', '2시간마다 알려 줘', '두 시간마다 알려 줘', '30분마다 알려 줘', '이틀마다 알려 줘', '주말마다 알려 줘', '월요일마다 알려 줘', '평일마다 오전 9시에 알려 줘', '오전 9시마다 알려 줘', '매시간 알려 줘', '격주로 알려 줘', '격주 월요일에 알려 줘',
    '격일로 알려 줘', '일주일에 한 번 알려 줘', '한 달에 한 번씩 알려 줘', '3일마다 재고 확인하라고 알려 줘',
    'remind me every day at 9am', 'remind me every 3 days', 'remind me every other day at 9am', 'remind me every two weeks', 'remind me each morning', 'remind me weekly']) assert.equal(code(text), 'REPEATING', text)
  assert.equal(code('2028년 3월 2일에 알려 줘'), 'TIME_TOO_FAR')
  assert.equal(code('500일 뒤에 알려 줘'), 'TIME_TOO_FAR')
  for (const secret of SECRETS) assert.equal(code(`내일 오전 9시에 ${secret} 확인하라고 알려 줘`), 'PRIVATE', secret)
  for (const word of ['비밀번호', '인증키', '주민번호', '카드번호']) assert.ok(REMINDER_NOTICES.PRIVATE.includes(word), word)
  assert.doesNotMatch(REMINDER_NOTICES.PRIVATE, /전화|이메일/)
})

test('읽기: 시간대를 주지 않으면 이 컴퓨터의 시계로, 달과 해가 바뀌는 날에도 맞게 셈한다', () => {
  const local = proposeReminder({ text: '내일 오전 9시에 알려 줘', now: NOW }).proposal
  const there = new Date(NOW)
  assert.equal(local.dueAt, new Date(there.getFullYear(), there.getMonth(), there.getDate() + 1, 9).getTime())
  assert.equal(local.tzOffsetMin, new Date(local.dueAt).getTimezoneOffset())
  assert.equal(propose('내일 오전 9시에 알려 줘', { now: seoul(12, 31, 23, 30) }).proposal.dueAt, seoul(1, 1, 9, 0, 2027))
  assert.equal(propose('내일 오전 9시에 알려 줘', { tzOffsetMin: 300 }).proposal.dueAt, Date.UTC(2026, 11, 26, 14), '뉴욕에서는 아직 25일이다')
  assert.equal(propose('31일에 알려 줘', { now: seoul(1, 31, 10, 0, 2027) }).notice.code, 'TIME_UNCLEAR', '오늘이 그날이면 몇 시인지 묻는다')
  assert.equal(propose('30일에 알려 줘', { now: seoul(1, 31, 10, 0, 2027) }).proposal.dueAt, seoul(3, 30, 9, 0, 2027), '2월에는 30일이 없다')
  assert.equal(propose('2월 29일에 알려 줘', { now: seoul(1, 10, 10, 0, 2028) }).proposal.dueAt, seoul(2, 29, 9, 0, 2028))
  for (const bad of [{ now: NaN }, { tzOffsetMin: 900 }, { tzOffsetMin: 1.5 }]) assert.throws(() => propose('내일 알려 줘', bad), { code: 'INVALID_REMINDER' })
})

test('읽기: 아주 긴 글과 되풀이 글자에도 금방 끝난다', () => {
  const started = performance.now()
  for (const piece of ['30일에 ', '1시간 ', '다시 ', '오전 9시', 'remind me ', '내일 ', ' ', '12월', '하라고 ', '에 보낼 ', 'a', 'a.', '30-', 'do not ', 'https://', '하늘에 ']) propose(`${piece.repeat(4000)}알려 줘`)
  assert.ok(performance.now() - started < 2000)
})

// ---- 3. the one timer that says it ----

/** A clock that only moves when told to, with the one timer the service may have. */
function clockwork(at = NOW) {
  const c = {
    timer: null, made: 0,
    now: () => at,
    setTimer(fn, delay) { assert.equal(c.timer, null, '타이머는 한 번에 하나뿐이다'); c.made++; return c.timer = { fn, delay, at: at + delay, unrefs: 0, unref() { this.unrefs++; return this } } },
    clearTimer(timer) { if (c.timer === timer) c.timer = null },
    async ring() { const { fn } = c.timer; c.timer = null; await fn() },
    async pass(ms) {
      const end = at + ms
      for (let rings = 0; c.timer && c.timer.at <= end; rings++) { assert.ok(rings < 200, '쉬지 않고 도는 타이머'); at = Math.max(at, c.timer.at); await c.ring() }
      at = end
    },
    sleep(ms) { at += ms }, // the computer slept: the time went by and no timer rang
  }
  return c
}

async function desk(t, options = {}) {
  const rig = await multiRig(t, options.rig), f = await folder(t), store = f.open(), clock = clockwork(), sent = [], services = []
  const make = (more = {}) => {
    const service = createAgentReminderService({
      store: () => store.reminders, chat: rig.chat, chatStore: () => rig.store, profiles: () => rig.profiles,
      projectState: args => rig.files.inspectAgentProject({ ...args, ownerScope: 'owner' }),
      broadcast: event => sent.push(event), now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, log: () => {}, ...more,
    })
    services.push(service)
    return service
  }
  t.after(async () => { for (const service of services) await service.close() })
  const room = rig.plainRoom('room-1')
  const d = {
    rig, store, clock, sent, room, make, service: null,
    ask: (more = {}) => ({ agentId: rig.jian, clientThreadId: room, dueAt: clock.now() + HOUR, tzOffsetMin: SEOUL, summary: '계약서 확인', ...more }),
    promise: async (more = {}) => (await d.service.create(d.ask(more))).reminder,
    row: ({ reminderId }) => store.reminders.get(reminderId),
    said: (where = room) => rig.store.listMessages(where, { limit: 500 }).messages.filter(message => message.phase === 'reminder'),
    events: type => sent.filter(event => event.type === `agent.reminder.${type}`),
  }
  if (options.start !== false) { d.service = make(); await d.service.start() }
  return d
}

test('스위치: 두 스위치가 모두 정확히 on일 때만 켜진다', () => {
  assert.equal(agentRemindersOn({}), false)
  assert.equal(agentRemindersOn({ EGDESK_AGENT_REMINDERS: 'on' }), false)
  assert.equal(agentRemindersOn({ EGDESK_AGENT_CHAT_LIST: 'on' }), false)
  for (const value of ['1', 'true', 'ON', ' on']) assert.equal(agentRemindersOn({ EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_REMINDERS: value }), false)
  assert.equal(agentRemindersOn({ EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_REMINDERS: 'on' }), true)
})

test('타이머: 약속한 때에 그 대화에 한 번 적고 알리며, AI는 부르지 않는다', async t => {
  const d = await desk(t)
  assert.equal(d.clock.timer, null, '기다리는 약속이 없으면 타이머도 없다')
  const reminder = await d.promise()
  assert.deepEqual([d.clock.timer.delay, d.clock.timer.unrefs], [HOUR, 1])
  assert.deepEqual(d.sent, [{ type: 'agent.reminder.created', reminder }])
  await d.clock.pass(HOUR - 1)
  assert.deepEqual(d.said(), [])
  await d.clock.pass(1)
  const [message, ...more] = d.said()
  assert.deepEqual(more, [])
  const key = `reminder:${reminder.reminderId}`
  assert.deepEqual([message.localMessageId, message.messageId, message.role, message.text, message.phase, message.status, message.reminderId, message.dueAt, message.missed, message.agentId],
    [key, key, 'assistant', '약속하신 시간이 되었어요. 계약서 확인', 'reminder', 'complete', reminder.reminderId, reminder.dueAt, false, d.rig.jian])
  assert.deepEqual([d.row(reminder).status, d.row(reminder).firedAt, d.row(reminder).attempts], ['fired', reminder.dueAt, 0])
  assert.deepEqual(d.events('fired'), [{ type: 'agent.reminder.fired', reminder: d.row(reminder), message: { clientThreadId: d.room, localMessageId: key, text: message.text, missed: false } }])
  assert.equal(d.clock.timer, null, '다 말했으면 다시 쉰다')
  assert.deepEqual(d.rig.calls, [], '엔진에는 아무것도 보내지 않았다')
  await d.clock.pass(DAY)
  assert.equal(d.said().length, 1)
})

test('타이머: 가장 가까운 약속 하나에만 맞추고, 앞당겨지거나 취소되면 다시 맞추며, 아주 먼 날은 나누어 기다린다', async t => {
  const d = await desk(t)
  const far = await d.promise({ dueAt: NOW + 60 * DAY })
  assert.equal(d.clock.timer.delay, 2_147_000_000, 'Node 타이머가 셀 수 있는 만큼만')
  const near = await d.promise({ dueAt: NOW + 2 * HOUR })
  assert.equal(d.clock.timer.delay, 2 * HOUR)
  const nearest = await d.promise({ dueAt: NOW + HOUR, summary: '도면 보기' })
  assert.equal(d.clock.timer.delay, HOUR)
  assert.equal(d.service.cancel(nearest.reminderId).cancelReason, 'user_cancelled')
  assert.equal(d.clock.timer.delay, 2 * HOUR)
  assert.deepEqual(d.events('cancelled'), [{ type: 'agent.reminder.cancelled', reminder: d.row(nearest) }])
  assert.throws(() => d.service.cancel(nearest.reminderId), { code: 'REMINDER_NOT_PENDING', httpStatus: 409 })
  assert.throws(() => d.service.cancel('rem-none'), { code: 'REMINDER_NOT_FOUND', httpStatus: 404 })
  await d.clock.pass(2 * HOUR)
  assert.deepEqual(d.said().map(message => message.reminderId), [near.reminderId])
  await d.clock.pass(60 * DAY)
  assert.deepEqual(d.said().map(message => [message.reminderId, message.missed]), [[near.reminderId, false], [far.reminderId, false]])
  assert.equal(d.clock.timer, null)
})

test('타이머: 같은 때 같은 방의 두 약속은 하나씩 차례로 적는다', async t => {
  const d = await desk(t)
  const [a, b] = [await d.promise({ summary: '견적 회신' }), await d.promise({ summary: '도면 보기' })]
  await d.clock.pass(HOUR)
  assert.deepEqual(d.said().map(message => message.reminderId), [a.reminderId, b.reminderId])
})

test('바쁜 방: 하던 일이 끝날 때까지 끼어들지 않고 점점 드물게 다시 보며, 일이 끝나면 곧 말한다', async t => {
  const d = await desk(t)
  const working = await d.rig.send(d.room, '도면을 정리해 줘')
  const calls = d.rig.calls.length
  assert.equal(d.rig.chat.isRoomBusyForReminder({ clientThreadId: d.room }), true)
  const reminder = await d.promise({ dueAt: NOW + 10_000 })
  await d.clock.pass(10_000)
  const waits = [d.clock.timer.delay]
  while (waits.length < 7) { await d.clock.pass(d.clock.timer.delay); waits.push(d.clock.timer.delay) }
  assert.deepEqual(waits, [15_000, 30_000, 60_000, 120_000, 300_000, 300_000, 300_000])
  assert.deepEqual(waits.slice(0, 5), [...REMINDER_BACKOFF_MS])
  assert.deepEqual([d.said(), d.events('fired'), d.row(reminder).status, d.row(reminder).attempts], [[], [], 'pending', 7])
  assert.equal(d.rig.calls.length, calls, '하던 일도 그대로다')

  const over = (more = {}) => d.service.onChatEvent({ type: 'chat.event', event: 'run.completed', clientThreadId: d.room, conversationId: working.conversationId, ...more })
  over({ event: 'message.delta' }); over({ clientThreadId: 'room-other', conversationId: 'codex-other' }); over({ type: 'board.event' })
  assert.equal(d.clock.timer.delay, 300_000, '다른 방이나 다른 소식에는 움직이지 않는다')
  d.rig.chat.emitEvent = event => d.service.onChatEvent(event) // from here on what the runtime itself says, as in the bridge
  await d.rig.finish(working, '정리했어요.')
  assert.equal(d.rig.chat.isRoomBusyForReminder({ clientThreadId: d.room }), false)
  assert.equal(d.clock.timer.delay, 1000)
  await d.clock.pass(1000)
  assert.deepEqual(d.said().map(message => [message.reminderId, message.missed]), [[reminder.reminderId, true]], '5분 넘게 기다렸으면 지난 약속이라고 말한다')
  assert.equal(d.said()[0].text, '약속하신 시각(12월 26일 10:00)이 지나 지금 말씀드려요. 계약서 확인')
  assert.equal(d.row(reminder).status, 'missed_delivered')
  assert.deepEqual(d.rig.store.listMessages(d.room, { limit: 50 }).messages.map(message => message.role), ['user', 'assistant', 'assistant'], '하던 답 뒤에 놓인다')
})

test('바쁜 방: 보내려는 중, 시작하는 중, 다시 여는 중, 다른 실행이 남은 때를 모두 바쁨으로 보고 다른 방 일은 상관하지 않는다', async t => {
  const d = await desk(t), { chat } = d.rig, busy = (more = {}) => chat.isRoomBusyForReminder({ clientThreadId: d.room, ...more })
  assert.equal(busy(), false)
  await d.rig.say(d.room, '안녕하세요')
  const cid = d.rig.store.getConversation(d.room).conversationId
  assert.ok(cid)
  assert.equal(busy(), false)
  for (const [set, key] of [[chat.locks, `client:${d.room}`], [chat.locks, cid], [chat.uncertainThreads, cid]]) {
    set.add(key); assert.equal(busy(), true, key); set.delete(key); assert.equal(busy(), false)
  }
  for (const map of [chat.pendingStarts, chat.pendingResumes]) { map.set(cid, {}); assert.equal(busy(), true); map.delete(cid) }
  chat.locks.add('codex-kept'); assert.equal(busy(), false); assert.equal(busy({ conversationId: 'codex-kept' }), true, '약속을 부탁한 그 대화도 본다'); chat.locks.delete('codex-kept')
  chat.locks.add('client:room-other'); assert.equal(busy(), false); chat.locks.delete('client:room-other')
  const preparing = chat.beginSendPreparation()
  assert.equal(busy(), false, '아직 어느 방인지 모른다')
  preparing.bind({ clientThreadId: 'room-other' }); assert.equal(busy(), false); preparing.release()
  const mine = chat.beginSendPreparation()
  mine.bind({ clientThreadId: d.room }); assert.equal(busy(), true); mine.release()
  assert.equal(busy(), false)
  for (const nothing of [undefined, {}, { clientThreadId: '' }]) assert.equal(chat.isRoomBusyForReminder(nothing), false)
})

test('다시 켤 때: 꺼져 있던 사이 지난 약속을 한 번만 말하고, 남은 약속에 타이머를 맞춘다', async t => {
  const d = await desk(t)
  const [early, late, ahead] = [await d.promise({ dueAt: NOW + HOUR, summary: '견적 회신' }), await d.promise({ dueAt: NOW + 2 * HOUR }), await d.promise({ dueAt: NOW + 30 * HOUR })]
  await d.service.close()
  assert.equal(d.clock.timer, null)
  d.clock.sleep(20 * HOUR)
  const again = d.make()
  assert.equal(d.clock.timer, null, '시작하라고 할 때까지 아무것도 하지 않는다')
  await again.start()
  assert.deepEqual(d.said().map(({ reminderId, missed, text }) => [reminderId, missed, text]), [
    [early.reminderId, true, '약속하신 시각(12월 26일 11:00)이 지나 지금 말씀드려요. 견적 회신'], [late.reminderId, true, '약속하신 시각(12월 26일 12:00)이 지나 지금 말씀드려요. 계약서 확인']])
  assert.deepEqual([early, late, ahead].map(reminder => d.row(reminder).status), ['missed_delivered', 'missed_delivered', 'pending'])
  assert.equal(d.clock.timer.delay, 10 * HOUR)
  await again.close()
  await d.make().start()
  assert.equal(d.said().length, 2, '한 번 더 켜도 다시 말하지 않는다')
})

test('다시 켤 때: 적은 직후 꺼져 약속만 남아 있어도 같은 말을 두 번 적지 않는다', async t => {
  const d = await desk(t, { start: false }), real = d.store.reminders
  const dying = d.make({ store: () => ({ ...real, settle() { throw new Error('stopped here') }, defer() { throw new Error('stopped here') } }) })
  await dying.start()
  const { reminder } = await dying.create(d.ask())
  await d.clock.pass(HOUR)
  assert.deepEqual([d.said().length, d.row(reminder).status, d.events('fired').length], [1, 'pending', 0])
  assert.ok(d.clock.timer.delay >= 60_000, '저장이 안 되어도 쉬지 않고 돌지 않는다')
  await dying.close()
  d.clock.sleep(3 * HOUR)
  await d.make().start()
  assert.deepEqual([d.said().length, d.said()[0].text], [1, '약속하신 시간이 되었어요. 계약서 확인'])
  assert.equal(d.row(reminder).status, 'fired', '남은 말이 제때 한 말이므로 그대로 마감한다')
  assert.equal(d.events('fired').length, 1)
})

test('다시 켤 때: 지난 약속이 많으면 스무 건씩 나누어 말한다', async t => {
  const d = await desk(t)
  for (let i = 0; i < 25; i++) await d.promise({ summary: `약속 ${i}` })
  await d.service.close()
  d.clock.sleep(DAY)
  await d.make().start()
  assert.deepEqual([d.said().length, d.clock.timer.delay], [20, 0])
  await d.clock.pass(0)
  assert.deepEqual([d.said().length, d.clock.timer], [25, null])
  assert.equal(new Set(d.said().map(message => message.reminderId)).size, 25)
})

test('말하기 직전: Agent가 없거나 쉬고 있거나, 방이 없거나, 프로젝트를 거두었으면 말하지 않고 거둔다', async t => {
  const d = await desk(t, { start: false }), { rig } = d
  const project = await rig.projectRoom('panel', '패널 조립'), agents = ['삭제', '보관', '쉼'].map(name => {
    const draft = rig.profiles.createDraft({ name, avatar: { kind: 'initial', value: name[0] }, role: '담당', personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.', model: { engine: 'codex' } })
    rig.profiles.activate(draft.id, 1, null)
    return draft.id
  })
  const made = d.make()
  await made.start()
  const rows = {}
  for (const [i, reason] of ['agent_deleted', 'agent_archived', 'agent_disabled'].entries()) rows[reason] = (await made.create(d.ask({ agentId: agents[i], clientThreadId: rig.plainRoom(`room-${i + 10}`, { agentId: agents[i] }) }))).reminder
  rows.room_missing = (await made.create(d.ask({ clientThreadId: rig.plainRoom('room-gone') }))).reminder
  rows.conversation_forgotten = (await made.create(d.ask({ clientThreadId: rig.plainRoom('room-going') }))).reminder
  rows.project_withdrawn = (await made.create(d.ask({ clientThreadId: project.room }))).reminder
  assert.equal(rows.project_withdrawn.projectId, project.projectId)
  // The clean-ups at the event itself did not run (the switch was off then): only the look before speaking is left.
  rig.profiles.delete(agents[0]); rig.profiles.archive(agents[1]); rig.profiles.disable(agents[2])
  rig.store.deleteConversation('room-gone')
  rig.chat.deletedConversations.add('room-going')
  await rig.withdraw(rig.jian, project.projectId)
  await d.clock.pass(HOUR)
  for (const [reason, reminder] of Object.entries(rows)) assert.deepEqual([d.row(reminder).status, d.row(reminder).cancelReason], ['cancelled', reason])
  for (const where of ['room-10', 'room-11', 'room-12', 'room-going', project.room]) assert.deepEqual(d.said(where), [])
  assert.deepEqual([d.row(rows.room_missing).summary, d.row(rows.conversation_forgotten).summary], ['', ''], '없어진 대화의 말은 남기지 않는다')
  assert.deepEqual([d.events('fired').length, d.events('cancelled').length, d.clock.timer], [0, 6, null])
  assert.ok(d.events('cancelled').filter(({ reminder }) => ['room_missing', 'conversation_forgotten'].includes(reminder.cancelReason)).every(({ reminder }) => reminder.summary === ''))
})

test('말하기 직전: 그 대화의 Agent가 바뀌었거나 여럿이 쓰는 방이 되었으면 말하지 않고 거둔다', async t => {
  const d = await desk(t), { rig } = d, changed = {}
  const people = [{ memberKey: 'user', kind: 'user', profileId: null, label: '사람', role: 'owner' }, { memberKey: `agent:${rig.jian}`, kind: 'agent', profileId: rig.jian, label: '지안', role: 'member' }]
  for (const [where, change] of Object.entries({
    'room-hers': clientThreadId => rig.store.setRoomAgent({ clientThreadId, profileId: rig.seoyeon, revision: null, ts: rig.now() }),
    'room-nobody': clientThreadId => rig.store.setRoomAgent({ clientThreadId, profileId: null, revision: null, ts: rig.now() }),
    'room-many': clientThreadId => rig.store.setRoomMembers({ clientThreadId, ts: rig.now(), members: people }),
  })) { changed[where] = await d.promise({ clientThreadId: rig.plainRoom(where) }); change(where) }
  const back = await d.promise({ clientThreadId: rig.plainRoom('room-back') })
  for (const profileId of [rig.seoyeon, rig.jian]) rig.store.setRoomAgent({ clientThreadId: 'room-back', profileId, revision: null, ts: rig.now() })
  await d.clock.pass(HOUR)
  for (const [where, reminder] of Object.entries(changed)) assert.deepEqual([d.said(where), d.row(reminder).status, d.row(reminder).cancelReason], [[], 'cancelled', 'room_agent_changed'], where)
  assert.deepEqual([d.said('room-back').length, d.row(back).status], [1, 'fired'], '되돌려 놓으셨으면 약속대로 말한다')
  assert.deepEqual([d.events('fired').length, d.events('cancelled').length, d.clock.timer], [1, 3, null])
})

test('말하기 직전: 이미 적은 말이 있으면 그 뒤에 방이 바뀌었어도 취소가 아니라 말한 약속으로 마감한다', async t => {
  const d = await desk(t, { start: false }), real = d.store.reminders, { rig } = d
  const dying = d.make({ store: () => ({ ...real, settle() { throw new Error('stopped here') }, defer() { throw new Error('stopped here') } }) })
  await dying.start()
  const kept = []
  for (const where of ['room-hers', 'room-resting']) kept.push((await dying.create(d.ask({ clientThreadId: rig.plainRoom(where) }))).reminder)
  await d.clock.pass(HOUR)
  await dying.close()
  rig.store.setRoomAgent({ clientThreadId: 'room-hers', profileId: rig.seoyeon, revision: null, ts: rig.now() })
  rig.profiles.disable(rig.jian)
  await d.make().start()
  assert.deepEqual(kept.map(reminder => [d.said(reminder.clientThreadId).length, d.row(reminder).status]), [[1, 'fired'], [1, 'fired']])
})

test('말하기 직전: 무엇인지 알 수 없으면 말하지도 거두지도 않고 나중에 다시 본다', async t => {
  let profiles = null, projects = true
  const d = await desk(t, { start: false }), { rig } = d
  const project = await rig.projectRoom('panel', '패널 조립')
  const service = d.make({ profiles: () => profiles, projectState: args => { if (!projects) throw new Error('not now'); return rig.files.inspectAgentProject({ ...args, ownerScope: 'owner' }) } })
  profiles = rig.profiles
  await service.start()
  const plain = (await service.create(d.ask())).reminder, own = (await service.create(d.ask({ clientThreadId: project.room }))).reminder
  profiles = null; projects = false
  await d.clock.pass(HOUR)
  assert.deepEqual([plain, own].map(reminder => [d.row(reminder).status, d.row(reminder).attempts]), [['pending', 1], ['pending', 1]])
  profiles = rig.profiles; projects = true
  await d.clock.pass(60_000)
  assert.deepEqual([plain, own].map(reminder => d.row(reminder).status), ['fired', 'fired'])
})

test('말하기 직전: 확인하는 사이에 취소하면 아무것도 적지 않는다', async t => {
  const d = await desk(t, { start: false }), { rig } = d
  const project = await rig.projectRoom('panel', '패널 조립')
  let open = null, hold = false
  const service = d.make({ projectState: async args => { if (hold) await new Promise(resolve => { open = resolve }); return rig.files.inspectAgentProject({ ...args, ownerScope: 'owner' }) } })
  await service.start()
  const { reminder } = await service.create(d.ask({ clientThreadId: project.room }))
  hold = true
  const passing = d.clock.pass(HOUR)
  while (!open) await new Promise(resolve => setImmediate(resolve))
  assert.equal(service.cancel(reminder.reminderId).status, 'cancelled')
  open()
  await passing
  assert.deepEqual([d.said(project.room), d.events('fired'), d.row(reminder).status], [[], [], 'cancelled'])
})

test('실패: 한 약속을 적지 못해도 다른 약속은 말하고, 그 약속은 나중에 다시 해 본다', async t => {
  const d = await desk(t, { start: false }), other = d.rig.plainRoom('room-2')
  let broken = true
  const service = d.make({ chatStore: () => ({ getConversation: id => d.rig.store.getConversation(id), getMessage: (...args) => d.rig.store.getMessage(...args), appendMessage(input) { if (broken && input.clientThreadId === d.room) throw new Error('disk full'); return d.rig.store.appendMessage(input) } }) })
  await service.start()
  const [a, b] = [(await service.create(d.ask())).reminder, (await service.create(d.ask({ clientThreadId: other }))).reminder]
  await d.clock.pass(HOUR)
  assert.deepEqual([d.said().length, d.said(other).length, d.row(a).status, d.row(b).status], [0, 1, 'pending', 'fired'])
  assert.ok(d.clock.timer.delay >= 15_000)
  broken = false
  await d.clock.pass(60_000)
  assert.equal(d.row(a).status, 'fired')
})

test('잡기: 서버가 방과 Agent와 프로젝트를 스스로 확인하고, 맞지 않으면 적지 않는다', async t => {
  const d = await desk(t), { rig } = d, refused = (more, code, httpStatus = 409) => assert.rejects(d.service.create(d.ask(more)), { code, httpStatus }, code)
  const project = await rig.projectRoom('panel', '패널 조립')
  await refused({ clientThreadId: 'room-none' }, 'CONVERSATION_NOT_FOUND', 404)
  await refused({ agentId: rig.seoyeon }, 'REMINDER_AGENT_MISMATCH')
  await refused({ clientThreadId: rig.plainRoom('room-nobody', { agentId: null }) }, 'REMINDER_AGENT_MISMATCH')
  await refused({ clientThreadId: rig.boardRoom('room-board') }, 'REMINDER_ROOM_UNSUPPORTED')
  await refused({ projectId: project.projectId }, 'REMINDER_PROJECT_MISMATCH')
  await refused({ clientThreadId: project.room, projectId: 'project-other' }, 'REMINDER_PROJECT_MISMATCH')
  await refused({ dueAt: NOW - 1 }, 'REMINDER_DUE_IN_PAST', 400)
  await refused({ summary: '비밀번호: 1q2w3e4r' }, 'PRIVATE_WORKFLOW_DATA', 400)
  await refused({ agentId: undefined }, 'INVALID_REMINDER', 400)
  assert.deepEqual([tables(d.store), d.sent, d.clock.timer], [[], [], null], '받지 않은 약속은 아무것도 남기지 않는다')

  const kept = await d.promise({ clientThreadId: project.room, conversationId: 'made-up' })
  assert.deepEqual([kept.projectId, kept.conversationId], [project.projectId, null], '프로젝트와 대화 번호는 서버가 아는 것을 적는다')
  const twice = [await d.service.create(d.ask({ sourceMessageId: 'msg-1' })), await d.service.create(d.ask({ sourceMessageId: 'msg-1' }))]
  assert.deepEqual([twice[0].created, twice[1].created, twice[1].reminder], [true, false, twice[0].reminder])
  assert.equal(d.events('created').length, 2, '같은 단추를 두 번 눌러도 한 번만 알린다')
  assert.deepEqual(d.service.list({ clientThreadId: d.room }).map(row => row.reminderId), [twice[0].reminder.reminderId])
  await rig.withdraw(rig.jian, project.projectId)
  await refused({ clientThreadId: project.room }, 'PROJECT_WITHDRAWN')
  rig.profiles.disable(rig.jian)
  await refused({}, 'REMINDER_AGENT_UNAVAILABLE')
})

test('잡기: 말을 읽는 것만으로는 아무것도 적지 않고 타이머도 걸지 않는다', async t => {
  const d = await desk(t)
  const text = '30일에 다시 말해 줘', due = more => d.service.propose({ text, tzOffsetMin: SEOUL, ...more }).proposal.dueAt
  assert.deepEqual([due(), due({ now: undefined })], [seoul(12, 30, 9), seoul(12, 30, 9)], '때를 주지 않으면 이 컴퓨터의 시계로 읽는다')
  assert.deepEqual([due({ now: seoul(6, 10, 10) }), due({ now: seoul(3, 31, 10, 0, 2028) })], [seoul(6, 30, 9), seoul(4, 30, 9, 0, 2028)], '준 때가 있으면 그때부터 센다')
  for (const now of [null, 'garbage', String(NOW), -1, 1.5, NaN, Infinity, {}]) assert.throws(() => due({ now }), { code: 'INVALID_REMINDER', httpStatus: 400 }, String(now))
  assert.deepEqual([tables(d.store), d.sent, d.clock.timer], [[], [], null])
})

test('치우기: 대화를 잊거나 프로젝트를 거두거나 Agent를 지우고 보관하면 기다리던 약속도 그때 거둔다', async t => {
  const d = await desk(t), { rig } = d, project = await rig.projectRoom('panel', '패널 조립'), hers = rig.plainRoom('room-2', { agentId: rig.seoyeon })
  const [talk, given, own] = [await d.promise(), await d.promise({ clientThreadId: project.room }), await d.promise({ agentId: rig.seoyeon, clientThreadId: hers })]
  assert.equal(d.service.cancelByConversation({ clientThreadId: d.room, conversationIds: [] }), 1)
  assert.deepEqual([d.row(talk).cancelReason, d.row(talk).summary], ['conversation_forgotten', ''])
  assert.equal(d.service.cancelByAgentProject({ agentId: rig.jian, projectId: project.projectId }), 1)
  assert.equal(d.row(given).cancelReason, 'project_withdrawn')
  assert.equal(d.service.onProfileLifecycle({ profileId: rig.seoyeon, action: 'disable' }), 0)
  assert.equal(d.service.onProfileLifecycle({ profileId: rig.seoyeon, action: 'restore' }), 0)
  assert.equal(d.row(own).status, 'pending')
  assert.equal(d.service.onProfileLifecycle({ profileId: rig.seoyeon, action: 'archive' }), 1)
  assert.equal(d.row(own).cancelReason, 'agent_archived')
  const last = await d.promise({ agentId: rig.seoyeon, clientThreadId: hers })
  assert.equal(d.service.onProfileLifecycle({ profileId: rig.seoyeon, action: 'delete' }), 1)
  assert.equal(d.row(last).cancelReason, 'agent_deleted')
  assert.deepEqual([d.events('cancelled').length, d.clock.timer], [4, null])
  assert.equal(d.events('cancelled')[0].reminder.summary, '', '잊은 대화의 말은 알림에도 싣지 않는다')
})

test('저장소가 없거나 닫혔을 때: 묻는 쪽에는 알리고, 뒤에서 하는 일은 조용히 멈춘다', async t => {
  const d = await desk(t, { start: false })
  let store = null
  const service = d.make({ store: () => store })
  await service.start()
  await assert.rejects(service.create(d.ask()), { code: 'REMINDER_STORE_UNAVAILABLE', httpStatus: 503 })
  assert.throws(() => service.list({}), { code: 'REMINDER_STORE_UNAVAILABLE' })
  assert.throws(() => service.cancel('rem-1'), { code: 'REMINDER_STORE_UNAVAILABLE' })
  assert.equal(service.cancelByConversation({ clientThreadId: d.room, conversationIds: [] }), 0)
  service.onChatEvent({ type: 'chat.event', event: 'run.completed', clientThreadId: d.room })
  store = d.store.reminders
  const { reminder } = await service.create(d.ask())
  await service.close()
  assert.equal(d.clock.timer, null)
  await service.close()
  await assert.rejects(service.create(d.ask()), { code: 'REMINDER_STORE_UNAVAILABLE' })
  assert.equal(d.row(reminder).status, 'pending', '끄는 것은 취소가 아니다')
})

test('대화 저장소: 약속 알림은 마지막으로 나눈 말로 치지 않는다', async t => {
  const d = await desk(t)
  const before = d.rig.store.lastSpokenMessageTimestamp(d.room)
  await d.promise()
  await d.clock.pass(HOUR)
  assert.equal(d.said().length, 1)
  assert.equal(d.rig.store.lastSpokenMessageTimestamp(d.room), before)
  d.rig.write(d.room, 'lm-1', 'user', '고마워요')
  assert.ok(d.rig.store.lastSpokenMessageTimestamp(d.room) > before)
})

test('대화 저장소: 찾거나 붙일 때 약속 알림은 그 Agent의 말이고, 앞에 있던 다른 물음에 묶이지 않는다', async t => {
  const d = await desk(t), { rig } = d, { store } = rig, none = { afterTs: 0, runIds: new Set() }
  const before = d.clock.now() - HOUR
  store.appendMessage({ clientThreadId: d.room, eventKey: 'write:lm-old', ts: before, localMessageId: 'lm-old', message: { role: 'user', text: '예전 단가 이야기', status: 'accepted' } })
  const { deliveryKey: localMessageId } = await d.promise()
  await d.clock.pass(HOUR)
  const look = (agentId, forgotten = none) => { const { agentId: whose, heldBack } = store.talkMessage({ clientThreadId: d.room, localMessageId, agentId, forgotten }); return [whose, heldBack] }
  const recent = forgotten => store.recentSpokenMessages(d.room, { afterTs: forgotten.afterTs, forgotten }).map(message => message.localMessageId)
  assert.deepEqual([look(rig.jian), look(rig.seoyeon), look(null), look(rig.jian, null)], [[rig.jian, null], [rig.jian, 'otherAgent'], [rig.jian, 'otherAgent'], [rig.jian, 'unknown']])

  const old = { ...none, afterTs: before + 1 }
  assert.deepEqual([look(rig.jian, old), recent(old)], [[rig.jian, null], [localMessageId]], '잊은 것은 앞의 물음이지 그 뒤에 잡은 약속이 아니다')
  const since = { ...none, afterTs: NOW }
  assert.deepEqual([look(rig.jian, since), recent(since)], [[rig.jian, 'forgotten'], []], '잊기 전에 잡은 약속은 나중에 말했어도 잊은 이야기다')
  const span = (fromTs, toTs) => ({ ...none, spans: [{ fromTs, toTs }] })
  assert.deepEqual([span(NOW - 5, NOW + 5), span(NOW + 5, NOW + 2 * HOUR), span(before - 5, before + 5)].map(forgotten => look(rig.jian, forgotten)[1]), ['forgotten', null, null], '말의 때는 잡으신 때다')

  store.appendMessage({ clientThreadId: d.room, eventKey: 'write:lm-bare', ts: before + 10, localMessageId: 'lm-bare', message: { role: 'assistant', text: '약속하신 시간이 되었어요. 견적', phase: 'reminder', status: 'complete', agentId: rig.jian } })
  const bare = forgotten => store.talkMessage({ clientThreadId: d.room, localMessageId: 'lm-bare', agentId: rig.jian, forgotten }).heldBack
  assert.deepEqual([bare(old), bare(since)], [null, 'forgotten'], '잡은 때를 모르면 말한 때로 본다')
  const [hit] = (await rig.find('계약서 확인')).results
  assert.deepEqual([hit.agentId, hit.attachable, hit.heldBack], [rig.jian, true, null])
})
