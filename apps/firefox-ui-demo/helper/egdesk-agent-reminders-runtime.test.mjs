// Flag EGDESK_AGENT_REMINDERS (default off) in the bridge itself: the routes, what a start says, the three clean-ups, and nothing at all while the switch is off.
// The real bridge process runs on a temporary folder with made-up engine programs. No model is called and nothing leaves the machine. Every name and sentence is invented.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createAgentReminderHttpHandler } from './egdesk-agent-reminder-http.mjs'
import { openChatStore } from './egdesk-chat-store.mjs'
import { EGDESK_FILE_ENDPOINTS } from './egdesk-file-http.mjs'
import { openProfileStore } from './egdesk-profile-store.mjs'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'

const BOTH = { EGDESK_AGENT_CHAT_LIST: 'on', EGDESK_AGENT_REMINDERS: 'on' }
const HOUR = 3_600_000
const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.once('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const until = async (look, what, tries = 750) => { for (let i = 0; i < tries; i++) { const found = await look(); if (found) return found; await new Promise(resolve => setTimeout(resolve, 20)) } assert.fail(what()) }

/** A data folder with two Agents, each with a conversation, and the bridge on it as often as asked. */
async function home(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'egdesk-reminders-bridge-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  for (const sub of ['bin', 'home', 'data', 'tmp', 'quote']) mkdirSync(path.join(dir, sub), { mode: 0o700 })
  const stub = (name, body) => { const file = path.join(dir, 'bin', name); writeFileSync(file, `#!/bin/bash\n${body}\nexit 0\n`); chmodSync(file, 0o755); return file }
  const codex = stub('fake-codex', 'if [[ "${1:-}" == "--version" ]]; then echo "codex-cli 9.9.9-fake"; exit 0; fi\nif [[ "${1:-}" == "app-server" && " $* " == *" --listen "* ]]; then exec /bin/sleep 30; fi')
  const claude = stub('fake-claude', 'if [[ "${1:-}" == "--version" ]]; then echo "2.1.300 (Claude Code)"; fi'), recorder = stub('fake-recorder', '')
  const data = path.join(dir, 'data'), chatDir = path.join(data, 'chat')
  const openChat = () => openChatStore({ dataDir: chatDir, ownerScope: 'local-desktop-v1' })
  const chat = openChat(), profiles = openProfileStore({ dataDir: chatDir, ownerHash: 'local-desktop-v1' })
  const makeAgent = name => {
    const draft = profiles.createDraft({ name, avatar: { kind: 'initial', value: name[0] }, role: '담당', personality: { tone: 'concise' }, expertise: [], instructions: '짧게 답한다.', model: { engine: 'codex' } })
    profiles.activate(draft.id, 1, null)
    return draft.id
  }
  const jian = makeAgent('지안'), seoyeon = makeAgent('서연')
  const room = (clientThreadId, agentId) => { chat.createConversation({ clientThreadId, title: '일반 대화', createdAt: Date.now() }); chat.setRoomAgent({ clientThreadId, profileId: agentId, revision: null, ts: Date.now() }) }
  room('room-jian', jian); room('room-jian-2', jian); room('room-seoyeon', seoyeon)
  chat.close(); profiles.close()
  const database = path.join(data, 'workflow-store', 'workflow.sqlite')
  return {
    dir, jian, seoyeon,
    /** A reminder kept as if it had been confirmed a while ago. */
    keep(dueAt, more = {}) {
      const store = openWorkflowStore({ directory: path.dirname(database) })
      try { return store.reminders.create({ agentId: jian, clientThreadId: 'room-jian', dueAt, tzOffsetMin: -540, summary: '계약서 확인', ...more }, Math.min(dueAt - 60_000, Date.now())).reminder } finally { store.close() }
    },
    rows() { const db = new DatabaseSync(database, { readOnly: true }); try { return db.prepare('SELECT reminder_id AS id, status, cancel_reason AS reason, summary FROM agent_reminders ORDER BY rowid').all().map(row => ({ ...row })) } finally { db.close() } },
    tables() { const db = new DatabaseSync(database, { readOnly: true }); try { return db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'agent_reminders%'").all().length } finally { db.close() } },
    said(clientThreadId = 'room-jian') { const store = openChat(); try { return store.listMessages(clientThreadId, { limit: 100 }).messages.filter(message => message.phase === 'reminder') } finally { store.close() } },
    async bridge(flags = {}) {
      const port = await freePort(), base = `http://127.0.0.1:${port}`
      const child = spawn(process.execPath, [new URL('./codex-bridge-server.mjs', import.meta.url).pathname], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: '/usr/bin:/bin', HOME: path.join(dir, 'home'), TMPDIR: path.join(dir, 'tmp'), EGDESK_DATA_DIR: data,
        EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(await freePort()), EGDESK_CODEX_BIN: codex, EGDESK_CLAUDE_BIN: claude, EGDESK_SCREEN_RECORDER_BIN: recorder, ...flags } })
      let out = ''
      child.stdout.on('data', chunk => { out += chunk }); child.stderr.on('data', chunk => { out += chunk })
      const ended = new Promise(resolve => child.once('exit', resolve))
      t.after(() => { if (child.exitCode === null) child.kill('SIGKILL') })
      await until(() => out.includes(`listening on ${base}`), () => out)
      let channel = null
      const b = {
        port, frames: [],
        async call(method, pathname, body) {
          const res = await fetch(`${base}${pathname}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json', ...(channel ? { 'x-egdesk-picker-channel': channel } : {}) }, body: JSON.stringify(body) }) })
          return { status: res.status, body: await res.json() }
        },
        async file(name, body) {
          channel ??= (await (await fetch(`${base}${EGDESK_FILE_ENDPOINTS.openPickerChannel}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json()).result.token
          const answer = await b.call('POST', EGDESK_FILE_ENDPOINTS[name], body)
          assert.equal(answer.status, 200, JSON.stringify(answer.body))
          return answer.body.result
        },
        async listen() {
          const res = await fetch(`${base}/events?chatProtocol=2`), reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
          let text = ''
          b.reading = (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) return; text += value; const parts = text.split('\n\n'); text = parts.pop(); for (const part of parts) { const line = part.split('\n').filter(row => row.startsWith('data:')).map(row => row.slice(5)).join('\n'); if (line.trim()) b.frames.push(JSON.parse(line)) } } } catch { /* the bridge went away */ } })()
          await until(() => b.frames.length > 0, () => `no stream: ${out}`)
        },
        events: type => b.frames.filter(frame => frame.type === `agent.reminder.${type}`),
        async stop() { child.kill('SIGTERM'); assert.equal(await ended, 0, out); assert.doesNotMatch(out, /did not close cleanly|reminder/, out) },
      }
      return b
    },
  }
}

test('꺼져 있을 때: 길도 표도 타이머도 화면 표시도 없고, 켜져 있을 때 잡은 약속도 말하지 않는다', async t => {
  const h = await home(t)
  for (const [i, flags] of [{}, { EGDESK_AGENT_REMINDERS: 'on' }, { ...BOTH, EGDESK_AGENT_REMINDERS: 'true' }].entries()) {
    const b = await h.bridge(flags)
    const nowhere = await b.call('GET', '/chat/nowhere')
    assert.equal(nowhere.status, 404)
    for (const [method, pathname, body] of [['GET', '/chat/reminders'], ['GET', '/chat/reminders?status=pending'], ['POST', '/chat/reminders/propose', { text: '내일 오전 9시에 알려 줘' }],
      ['POST', '/chat/reminders', { agentId: h.jian, clientThreadId: 'room-jian', dueAt: Date.now() + HOUR, summary: '계약서' }], ['POST', '/chat/reminders/rem-00000000-0000-4000-8000-000000000000/cancel', {}]]) {
      assert.deepEqual(await b.call(method, pathname, body), nowhere, `${method} ${pathname}`)
    }
    const { capabilities } = (await b.call('GET', '/v1/state')).body
    assert.equal(Object.hasOwn(capabilities, 'agentReminders'), false)
    assert.equal((await b.call('POST', `/profiles/${h.seoyeon}/lifecycle`, { action: i % 2 ? 'restore' : 'archive' })).status, 200)
    if (i === 0) assert.equal(h.tables(), 0, '표가 생기지 않는다')
    await b.stop()
    if (i === 0) { assert.equal(h.tables(), 0); h.keep(Date.now() - HOUR) }
  }
  assert.deepEqual(h.rows().map(row => row.status), ['pending'])
  assert.deepEqual(h.said(), [])
})

test('켜져 있을 때: 말에서 후보를 읽고, 누른 것만 잡고, 목록에서 보고 취소한다', async t => {
  const h = await home(t), b = await h.bridge(BOTH)
  await b.listen()
  assert.equal((await b.call('GET', '/v1/state')).body.capabilities.agentReminders, true)
  assert.deepEqual(await b.call('GET', '/chat/reminders'), { status: 200, body: { ok: true, reminders: [] } })

  const now = Date.UTC(2026, 11, 26, 1)
  const read = await b.call('POST', '/chat/reminders/propose', { text: '30일에 계약서 다시 말해 줘', now, tzOffsetMin: -540 })
  assert.deepEqual(read, { status: 200, body: { ok: true, proposal: { dueAt: Date.UTC(2026, 11, 30), dueLabel: '12월 30일 오전 9:00', summary: '계약서', timeAssumed: true, tzOffsetMin: -540, promptText: '아직 잡지는 않았어요. 그날로 잡을까요?' } } })
  // The time in the request counts, whatever day this test runs on; without one the bridge's own clock does.
  for (const [year, month, day] of [[2026, 6, 10], [2031, 4, 2]]) assert.equal((await b.call('POST', '/chat/reminders/propose', { text: '30일에 계약서 다시 말해 줘', now: Date.UTC(year, month - 1, day, 1), tzOffsetMin: -540 })).body.proposal.dueAt, Date.UTC(year, month - 1, 30))
  const near = (await b.call('POST', '/chat/reminders/propose', { text: '2시간 뒤에 알려 줘' })).body.proposal.dueAt - Date.now() - 2 * HOUR
  assert.ok(Math.abs(near) < 60_000, String(near))
  for (const bad of [null, 'garbage', String(now), -1, 1.5]) {
    const answer = await b.call('POST', '/chat/reminders/propose', { text: '내일 오전 9시에 알려 줘', now: bad, tzOffsetMin: -540 })
    assert.deepEqual([answer.status, answer.body.ok, answer.body.code], [400, false, 'INVALID_REMINDER'], String(bad))
  }
  assert.deepEqual((await b.call('POST', '/chat/reminders/propose', { text: '30일이 마감이에요', now })).body, { ok: true, proposal: null })
  assert.deepEqual(Object.keys((await b.call('POST', '/chat/reminders/propose', { text: '나중에 알려 줘', now })).body), ['ok', 'proposal', 'notice'])
  assert.equal(h.tables(), 0, '말을 읽는 것만으로는 아무것도 적지 않는다')

  const ask = { agentId: h.jian, clientThreadId: 'room-jian', dueAt: Date.now() + HOUR, tzOffsetMin: -540, summary: '계약서 확인', sourceMessageId: 'lm-1' }
  const made = await b.call('POST', '/chat/reminders', ask)
  assert.equal(made.status, 201)
  assert.deepEqual([made.body.ok, made.body.reminder.status, made.body.reminder.summary, made.body.reminder.agentId], [true, 'pending', '계약서 확인', h.jian])
  assert.deepEqual((await b.call('POST', '/chat/reminders', ask)).body, made.body, '두 번 눌러도 하나다')
  const id = made.body.reminder.reminderId
  for (const [body, status, code] of [
    [{ ...ask, dueAt: Date.now() - 1000 }, 400, 'REMINDER_DUE_IN_PAST'], [{ ...ask, dueAt: Date.now() + 2000 }, 400, 'REMINDER_DUE_TOO_SOON'], [{ ...ask, dueAt: Date.now() + 400 * 24 * HOUR }, 400, 'REMINDER_DUE_TOO_FAR'],
    [{ ...ask, sourceMessageId: 'lm-2', summary: '비밀번호: 1q2w3e4r' }, 400, 'PRIVATE_WORKFLOW_DATA'], [{ ...ask, clientThreadId: 'room-none' }, 404, 'CONVERSATION_NOT_FOUND'], [{ ...ask, clientThreadId: 'room-seoyeon' }, 409, 'REMINDER_AGENT_MISMATCH'],
    [{ ...ask, extra: 1 }, 400, 'INVALID_REMINDER'], [{}, 400, 'INVALID_REMINDER'],
  ]) {
    const { status: got, body: answer } = await b.call('POST', '/chat/reminders', body)
    assert.deepEqual([got, answer.ok, answer.code, typeof answer.error], [status, false, code, 'string'])
  }
  const listed = async query => (await b.call('GET', `/chat/reminders${query}`)).body.reminders.map(row => row.reminderId)
  assert.deepEqual(await listed(`?agentId=${h.jian}&projectId=&clientThreadId=room-jian&status=pending`), [id])
  assert.deepEqual([await listed(`?agentId=${h.seoyeon}`), await listed('?status=cancelled')], [[], []])
  for (const query of ['?status=soon', '?status=pending&status=fired', '?who=me']) assert.equal((await b.call('GET', `/chat/reminders${query}`)).status, 400, query)
  const cancelled = await b.call('POST', `/chat/reminders/${id}/cancel`, {})
  assert.deepEqual([cancelled.status, cancelled.body.ok, cancelled.body.reminder.cancelReason], [200, true, 'user_cancelled'])
  assert.deepEqual([(await b.call('POST', `/chat/reminders/${id}/cancel`, {})).status, (await b.call('POST', `/chat/reminders/${id}/cancel`, {})).body.code], [409, 'REMINDER_NOT_PENDING'])
  assert.deepEqual([(await b.call('POST', '/chat/reminders/rem-00000000-0000-4000-8000-000000000000/cancel', {})).body.code, (await b.call('DELETE', '/chat/reminders')).status, (await b.call('GET', '/chat/reminders/other')).status], ['REMINDER_NOT_FOUND', 404, 404])
  await until(() => b.events('cancelled').length, () => 'no cancelled event')
  assert.deepEqual([b.events('created').map(event => event.reminder.reminderId), b.events('cancelled').map(event => event.reminder.reminderId)], [[id], [id]])
  assert.ok(b.events('created')[0].v && b.events('created')[0].provider && Number.isSafeInteger(b.events('created')[0].ts))
  await b.stop()
})

test('다시 켤 때: 지난 약속은 한 번만 말하고, 다가온 약속은 제때 말하며, 또 켜도 되풀이하지 않는다', async t => {
  const h = await home(t)
  const past = h.keep(Date.UTC(2026, 11, 20, 0, 30)), soon = h.keep(Date.now() + 1500, { clientThreadId: 'room-jian-2', summary: '도면 보기' }), later = h.keep(Date.now() + HOUR)
  const b = await h.bridge(BOTH)
  await b.listen()
  await until(() => h.rows()[1].status !== 'pending', () => JSON.stringify(h.rows()))
  assert.deepEqual(h.rows().map(row => row.status), ['missed_delivered', 'fired', 'pending'])
  const history = (await b.call('GET', '/chat/history?clientThreadId=room-jian&limit=20')).body
  assert.equal(JSON.stringify(history).split('약속하신 시각(12월 20일 09:30)이 지나 지금 말씀드려요. 계약서 확인').length > 1, true, '화면이 읽는 대화 기록에 있다')
  await b.stop()
  assert.deepEqual(h.said().map(message => [message.localMessageId, message.text]), [[past.deliveryKey, '약속하신 시각(12월 20일 09:30)이 지나 지금 말씀드려요. 계약서 확인']])
  assert.deepEqual(h.said('room-jian-2').map(message => [message.localMessageId, message.text]), [[soon.deliveryKey, '약속하신 시간이 되었어요. 도면 보기']])
  const again = await h.bridge(BOTH)
  assert.deepEqual((await again.call('GET', '/chat/reminders')).body.reminders.map(row => row.reminderId), [later.reminderId])
  await again.stop()
  assert.deepEqual([h.said().length, h.said('room-jian-2').length], [1, 1])
})

test('치우기: 대화를 잊거나, 맡긴 프로젝트를 거두거나, Agent를 보관하고 지우면 기다리던 약속을 함께 거둔다', async t => {
  const h = await home(t), b = await h.bridge({ ...BOTH, EGDESK_AGENT_PROJECTS: 'on' })
  await b.listen()
  const make = async (clientThreadId, agentId, more = {}) => { const answer = await b.call('POST', '/chat/reminders', { agentId, clientThreadId, dueAt: Date.now() + HOUR, summary: '계약서 확인', ...more }); assert.equal(answer.status, 201, JSON.stringify(answer.body)); return answer.body.reminder }
  const { projectId } = await b.file('entrustProject', { agentId: h.jian, title: '견적' })
  const room = (await b.call('POST', '/chat/rooms/project', { agentId: h.jian, projectId })).body.thread.clientThreadId
  assert.equal((await make(room, h.jian, { projectId })).projectId, projectId)
  await make('room-jian', h.jian); await make('room-jian-2', h.jian); await make('room-seoyeon', h.seoyeon)
  const state = () => h.rows().map(row => row.reason ?? row.status)

  assert.equal((await b.call('POST', '/chat/conversation/forget', { clientThreadId: 'room-jian' })).status, 200)
  assert.deepEqual(state(), ['pending', 'conversation_forgotten', 'pending', 'pending'])
  assert.equal(h.rows()[1].summary, '', '잊은 대화의 말은 남지 않는다')
  await b.file('withdrawProject', { agentId: h.jian, projectId })
  assert.deepEqual(state(), ['project_withdrawn', 'conversation_forgotten', 'pending', 'pending'])
  assert.equal((await b.call('POST', '/chat/reminders', { agentId: h.jian, clientThreadId: room, dueAt: Date.now() + HOUR, summary: '견적' })).body.code, 'PROJECT_WITHDRAWN')
  assert.equal((await b.call('POST', `/profiles/${h.seoyeon}/lifecycle`, { action: 'archive' })).body.lifecycle, 'archived')
  assert.deepEqual(state(), ['project_withdrawn', 'conversation_forgotten', 'pending', 'agent_archived'])
  assert.equal((await b.call('POST', `/profiles/${h.jian}/lifecycle`, { action: 'disable' })).body.lifecycle, 'disabled')
  assert.equal(state()[2], 'pending', '잠시 쉬게 한 것만으로는 지우지 않는다')
  assert.equal((await b.call('POST', `/profiles/${h.jian}/lifecycle`, { action: 'delete' })).body.lifecycle, 'deleted')
  assert.deepEqual(state(), ['project_withdrawn', 'conversation_forgotten', 'agent_deleted', 'agent_archived'])
  await until(() => b.events('cancelled').length === 4, () => JSON.stringify(b.events('cancelled')))
  await b.stop()
})

test('길: 믿을 수 없는 곳의 부름과 너무 큰 글은 받지 않고, 뜻밖의 오류는 속을 드러내지 않는다', async t => {
  const calls = [], service = { propose: given => { calls.push(given); return { proposal: null, notice: null } }, list() { throw new Error('secret inside') } }
  let port = 0
  const handler = createAgentReminderHttpHandler({ service, port: () => port })
  const server = http.createServer(async (req, res) => { if (!await handler(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.statusCode = 418; res.end('{}') } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  port = server.address().port
  const call = async (method, pathname, { body, headers = {} } = {}) => { const res = await fetch(`http://127.0.0.1:${port}${pathname}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body }); return { status: res.status, body: await res.json() } }
  for (const [method, pathname] of [['GET', '/chat/reminders'], ['POST', '/chat/reminders'], ['POST', '/chat/reminders/propose']]) {
    const refused = await call(method, pathname, { ...(method === 'POST' ? { body: '{}' } : {}), headers: { origin: 'https://example.com' } })
    assert.deepEqual([refused.status, refused.body.code], [403, 'REMINDER_LOOPBACK_REQUIRED'])
  }
  assert.equal((await call('GET', '/chat/remindersx')).status, 418, '다른 길은 건드리지 않는다')
  assert.equal((await call('POST', '/chat/reminders/propose', { body: JSON.stringify({ text: 'x'.repeat(70_000) }) })).status, 413)
  assert.equal((await call('POST', '/chat/reminders/propose', { body: '{"text":' })).status, 400)
  assert.deepEqual(calls, [])
  assert.deepEqual(await call('GET', '/chat/reminders'), { status: 500, body: { ok: false, code: 'REMINDER_ERROR', error: 'The reminder request could not be completed' } })
})

test('이음: 켜져 있을 때만 대화의 소식을 약속에도 알리고, 닫을 때는 저장소보다 먼저 멈춘다', () => {
  const bridge = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  const from = bridge.indexOf('\nif (agentRemindersOn()) {\n'), block = bridge.slice(from, bridge.indexOf('\n}\n', from))
  assert.ok(from > bridge.indexOf('workflow = await openWorkflowRuntime({'))
  for (const line of ['workflow.onChatEvent = event => { agentReminders.onChatEvent(event); return onChatEvent(event) }', 'workflow.close = async () => { await agentReminders.close(); return close() }']) assert.ok(block.includes(line), line)
})
