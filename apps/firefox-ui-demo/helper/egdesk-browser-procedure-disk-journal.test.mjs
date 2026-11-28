import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'
import { JOURNAL_RETENTION_DAYS, journalSafeEntry, openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { createProcedureHttp } from './egdesk-browser-procedure-http.mjs'

// Round g2: the act journal on disk (owner 2026-11-29). Persists across a restart, captures one named run, keeps 14 days,
// drops a forgotten conversation's rows, and never writes the value of a field that is not safe to show.
const DAY = 24 * 60 * 60 * 1000
async function tmp(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'egd-dj-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const fill = (label, text, runId, { at = 1, safe = true, role = 'textbox', url = 'http://127.0.0.1:8770/form', title = '폼' } = {}) => ({ at, runId, tool: 'egdesk_browser_fill',
  expectedTarget: { ref: 'e1', role, label, href: '', value: text, tag: 'input' }, ...(safe ? { text } : {}), postcondition: { kind: 'target-value', value: text },
  pageUrl: url, pageTitle: title, displaySafe: safe })
const click = (label, runId, at = 1) => ({ at, runId, tool: 'egdesk_browser_click', expectedTarget: { ref: 'e9', role: 'button', label, href: '', value: '', tag: 'button' },
  postcondition: { kind: 'url', value: 'http://127.0.0.1:8770/done' }, pageUrl: 'http://127.0.0.1:8770/form', pageTitle: '폼', displaySafe: false })

test('disk journal: a run survives closing and reopening the file; lastRun and run() return oldest first', async t => {
  const root = await tmp(t)
  const filename = path.join(root, 'procedure-journal.sqlite')
  let clock = 10 * DAY
  const a = openDiskActJournal({ filename, now: () => clock })
  a.record('t', 'c', fill('이름', '하늘', 'r1', { at: clock }))
  a.record('t', 'c', fill('이름', '바다', 'r2', { at: ++clock }))
  a.record('t', 'c', click('보내기', 'r2', ++clock))
  a.record('t', 'other-card', fill('남의', 'z', 'r9', { at: ++clock }))
  a.close()
  const b = openDiskActJournal({ filename, now: () => clock })
  t.after(() => b.close())
  assert.equal(b.size(), 4)
  assert.deepEqual(b.lastRun('t', 'c').map(e => [e.runId, e.tool]), [['r2', 'egdesk_browser_fill'], ['r2', 'egdesk_browser_click']])
  assert.deepEqual(b.run('t', 'c', 'r1').map(e => e.text), ['하늘'], 'an older run by its id, not the newest')
  assert.deepEqual(b.run('t', 'c', 'nope'), [])
  assert.deepEqual(b.run('t', 'c', ''), [])
  assert.deepEqual(b.lastRun('x', 'c'), [])
})

test('disk journal: lastRunOnCard takes the newest run on that card in any conversation', async t => {
  const root = await tmp(t)
  let clock = 1000
  const j = openDiskActJournal({ filename: path.join(root, 'j.sqlite'), now: () => clock })
  t.after(() => j.close())
  j.record('t1', 'c', fill('이름', '하늘', 'r1', { at: ++clock }))
  j.record('t2', 'c', fill('이름', '바다', 'r2', { at: ++clock }))
  j.record('t2', 'c', fill('주소', '서울', 'r2', { at: ++clock }))
  j.record('t3', 'd', fill('이름', '산', 'r3', { at: ++clock }))
  assert.deepEqual(j.lastRunOnCard('c').map(e => e.text), ['바다', '서울'])
  assert.deepEqual(j.lastRunOnCard('none'), [])
})

test('disk journal: runs() lists runs newest first with a summary, filters by conversation and card, caps at 50', async t => {
  const root = await tmp(t)
  let clock = 100 * DAY
  const j = openDiskActJournal({ filename: path.join(root, 'j.sqlite'), now: () => clock })
  t.after(() => j.close())
  j.record('t', 'c', fill('이름', '하늘', 'r1', { at: clock - 2 * DAY, url: 'https://a.example/form?x=1', title: '신청' }))
  for (const label of ['이름', '이메일', '전화', '주소', '메모']) j.record('t', 'c', fill(label, 'v', 'r2', { at: clock - DAY }))
  j.record('t', 'c', fill('이름', '또', 'r2', { at: clock - DAY + 1 }))
  j.record('u', 'd', click('확인', 'r3', clock - 10))
  const all = j.runs()
  assert.deepEqual(all.map(r => r.runId), ['r3', 'r2', 'r1'])
  const r2 = all.find(r => r.runId === 'r2')
  assert.deepEqual([r2.clientThreadId, r2.cardId, r2.stepCount, r2.host, r2.title, r2.labels], ['t', 'c', 6, '127.0.0.1:8770', '폼', ['이름', '이메일', '전화', '주소']])
  assert.equal(r2.startedAt, clock - DAY); assert.equal(r2.endedAt, clock - DAY + 1)
  assert.equal(all.find(r => r.runId === 'r1').host, 'a.example')
  assert.deepEqual(j.runs({ clientThreadId: 't', cardId: 'c' }).map(r => r.runId), ['r2', 'r1'])
  assert.deepEqual(j.runs({ days: 1, clientThreadId: 't', cardId: 'c' }).map(r => r.runId), ['r2'], 'days narrows the window')
  assert.deepEqual(j.runs({ days: 400 }).length, 3, 'days never reaches past the retention window')
  for (let i = 0; i < 60; i++) j.record('m', 'c', click('b', `many-${i}`, clock - 5))
  assert.equal(j.runs().length, 50)
  assert.equal(j.runs({ limit: 5 }).length, 5)
})

test('disk journal: rows older than 14 days go on open and on prune(); forgetThread drops only that conversation', async t => {
  const root = await tmp(t)
  const filename = path.join(root, 'j.sqlite')
  assert.equal(JOURNAL_RETENTION_DAYS, 14)
  let clock = 30 * DAY
  const a = openDiskActJournal({ filename, now: () => clock })
  a.record('t', 'c', fill('이름', '옛', 'old', { at: clock - 15 * DAY }))
  a.record('t', 'c', fill('이름', '새', 'new', { at: clock - 13 * DAY }))
  a.record('u', 'c', fill('이름', '남', 'u1', { at: clock - 1 }))
  a.close()
  const b = openDiskActJournal({ filename, now: () => clock })
  t.after(() => b.close())
  assert.equal(b.size(), 2, 'the 15-day-old row went on open')
  assert.deepEqual(b.run('t', 'c', 'old'), [])
  clock += 2 * DAY
  assert.equal(b.prune(), 1)
  assert.deepEqual(b.lastRun('t', 'c'), [])
  assert.equal(b.forgetThread('u'), 1)
  assert.equal(b.size(), 0)
  assert.equal(b.forgetThread(''), 0)
})

test('disk journal: an unsafe field never writes its value to the file', async t => {
  const root = await tmp(t)
  const filename = path.join(root, 'j.sqlite')
  const j = openDiskActJournal({ filename })
  j.record('t', 'c', fill('비밀번호', 'hunter2-secret', 'r1', { safe: true, role: 'textbox' }))
  j.record('t', 'c', fill('PIN', 'pin-4321-secret', 'r1', { safe: false }))
  j.record('t', 'c', fill('암호', 'pw-9876-secret', 'r1', { safe: true, role: 'password' }))
  j.record('t', 'c', { ...fill('카드 메모', 'region-5555-secret', 'r1', { safe: true }), facts: { sensitiveRegion: true } })
  j.record('t', 'c', fill('이름', '하늘', 'r1'))
  const rows = j.lastRun('t', 'c')
  j.close()
  assert.deepEqual(rows.map(e => e.text), [undefined, undefined, undefined, undefined, '하늘'])
  assert.deepEqual(rows.map(e => e.postcondition), [...Array(4).fill({ kind: 'target-value' }), { kind: 'target-value', value: '하늘' }])
  assert.deepEqual(rows.map(e => e.expectedTarget.value), ['', '', '', '', '하늘'])
  for (const name of ['j.sqlite', 'j.sqlite-wal']) {
    const bytes = await readFile(path.join(root, name)).catch(() => Buffer.alloc(0))
    for (const secret of ['hunter2-secret', 'pin-4321-secret', 'pw-9876-secret', 'region-5555-secret']) assert.equal(bytes.includes(Buffer.from(secret)), false, `${secret} in ${name}`)
  }
  assert.deepEqual(journalSafeEntry(click('보내기', 'r')).postcondition, { kind: 'url', value: 'http://127.0.0.1:8770/done' }, 'a url postcondition stays')
  assert.equal(journalSafeEntry(null), null)
})

test('service + disk journal: capture by runId takes that run; without one, this conversation, then the card in any conversation', async t => {
  const root = await tmp(t)
  const store = openWorkflowStore({ directory: path.join(root, 'store') })
  let clock = 1000
  const journal = openDiskActJournal({ filename: path.join(root, 'store', 'procedure-journal.sqlite'), now: () => clock })
  t.after(() => { journal.close(); store.close() })
  const service = createProcedureService({ store, journal, now: () => ++clock })
  journal.record('t', 'c', fill('받는 분', '옛날', 'old', { at: ++clock }))
  journal.record('t', 'c', fill('받는 분', '새것', 'new', { at: ++clock }))
  assert.equal(service.captureDraft({ clientThreadId: 't', cardId: 'c', runId: 'old' }).params[0].default, '옛날')
  assert.equal(service.captureDraft({ clientThreadId: 't', cardId: 'c' }).params[0].default, '새것')
  assert.equal(service.captureDraft({ clientThreadId: 'fresh', cardId: 'c' }).params[0].default, '새것', 'a new conversation falls back to the card')
  assert.equal(service.captureDraft({ clientThreadId: 't', cardId: 'c', runId: 'missing' }), null, 'a named run that is gone is not replaced by another')
  assert.equal(service.captureDraft({ clientThreadId: 'fresh', cardId: 'nothing' }), null)
  assert.deepEqual(service.recentRuns().map(r => r.runId), ['new', 'old'])
  assert.equal(service.saveCaptured({ clientThreadId: 't', cardId: 'c', runId: 'old' }).procedure.params[0].default, '옛날')
})

function call(http, method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host: '127.0.0.1:39218', ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: '127.0.0.1' } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(x) { this.body = x ? JSON.parse(x) : null; this.writableEnded = true } }
  return http.handle(req, res, new URL(url, 'http://127.0.0.1:39218')).then(() => ({ status: res.status, body: res.body, headers: res.headers }))
}

test('http: GET /v1/procedures/runs lists recent runs; capture takes a runId and refuses a bad one', async t => {
  const root = await tmp(t)
  const store = openWorkflowStore({ directory: path.join(root, 'store') })
  let clock = 50 * DAY
  const journal = openDiskActJournal({ filename: path.join(root, 'store', 'procedure-journal.sqlite'), now: () => clock })
  t.after(() => { journal.close(); store.close() })
  const http = createProcedureHttp({ service: createProcedureService({ store, journal, now: () => ++clock }), enabled: () => true })
  assert.deepEqual((await call(http, 'GET', '/v1/procedures/runs')).body, { runs: [] })
  journal.record('t', 'c', fill('받는 분', '옛날', 'old', { at: clock - 2 * DAY }))
  journal.record('t', 'c', fill('받는 분', '새것', 'new', { at: clock - 1 }))
  journal.record('u', 'd', click('확인', 'other', clock))
  assert.deepEqual((await call(http, 'GET', '/v1/procedures/runs?days=14')).body.runs.map(r => r.runId), ['other', 'new', 'old'])
  assert.deepEqual((await call(http, 'GET', '/v1/procedures/runs?days=1&clientThreadId=t&cardId=c')).body.runs.map(r => r.runId), ['new'])
  const wrong = await call(http, 'POST', '/v1/procedures/runs', {})
  assert.deepEqual([wrong.status, wrong.headers.Allow], [405, 'GET'])
  const cap = await call(http, 'POST', '/v1/procedures/capture', { clientThreadId: 't', cardId: 'c', runId: 'old' })
  assert.deepEqual([cap.status, cap.body.draft.params[0].default], [200, '옛날'])
  assert.equal((await call(http, 'POST', '/v1/procedures/capture', { clientThreadId: 't', cardId: 'c', runId: '' })).status, 400)
  assert.equal((await call(http, 'POST', '/v1/procedures/capture', { clientThreadId: 't', cardId: 'c', runId: 7 })).status, 400)
  assert.equal((await call(http, 'POST', '/v1/procedures/capture', { clientThreadId: 't', cardId: 'c', runId: 'gone' })).status, 409)
})

test('bridge wiring: the tool service journals through the disk journal, opened with the flag, and forgetting a conversation drops its rows', () => {
  const src = readFileSync(fileURLToPath(new URL('./codex-bridge-server.mjs', import.meta.url)), 'utf8')
  assert.match(src, /import \{ openDiskActJournal \} from '\.\/egdesk-browser-procedure-disk-journal\.mjs'/)
  assert.match(src, /createBrowserToolService\(\{[^\n]*procedureJournal \}\)/)
  const block = src.slice(src.indexOf('if (procedureFlagOn() && workflow.workflowStore) {'))
  assert.match(block.slice(0, 900), /openDiskActJournal\(\{ filename: path\.join\(dataDir, 'workflow-store', 'procedure-journal\.sqlite'\) \}\)/)
  assert.match(block.slice(0, 900), /registerConversationForgetters\(chat, \{ procedureJournal: procedureDiskJournal \}\)/)
})
