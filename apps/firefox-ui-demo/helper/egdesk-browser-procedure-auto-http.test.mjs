import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { openWorkflowStore } from './egdesk-workflow-store.mjs'
import { openDiskActJournal } from './egdesk-browser-procedure-disk-journal.mjs'
import { createProcedureService } from './egdesk-browser-procedure-service.mjs'
import { createProcedureHttp } from './egdesk-browser-procedure-http.mjs'
import { procedureAutoOn } from './egdesk-browser-procedure-auto-store.mjs'
import { createRecordingDrafts } from './egdesk-recording-to-procedure.mjs'
import { FORGETTER_NAMES, registerConversationForgetters } from './egdesk-conversation-forgetters.mjs'
import { boardMemberThreadId } from './codex-chat-runtime.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HOST = 'http://127.0.0.1:8770'
const ID = 'rec-20261226101500-a1b2c3', LIVE = 'rec-20261226111500-a1b2c3', SIGN_IN = 'rec-20261226091500-a1b2c3', CUT = 'rec-20261226081500-a1b2c3'
const T0 = 1_790_000_000_000
const NOT_FOUND = [404, { status: 'not-found' }]

function setup(t, { auto = () => true, now } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egd-auto-http-')), dir = path.join(root, 'recordings')
  fs.mkdirSync(dir)
  const store = openWorkflowStore({ directory: path.join(root, 'store') }), journal = openDiskActJournal({ filename: path.join(root, 'store', 'procedure-journal.sqlite') })
  t.after(() => { store.close(); journal.close(); fs.rmSync(root, { recursive: true, force: true }) })
  let clock = 1000
  const service = createProcedureService({ store, journal, now: now ?? (() => ++clock), auto })
  const recordings = createRecordingDrafts({ recordingsDir: () => dir, activeRecordingId: () => LIVE })
  for (const [id, url] of [[ID, `${HOST}/orders`], [LIVE, `${HOST}/orders`], [SIGN_IN, 'https://claude.ai/login']]) {
    const line = (at, source, kind, data, more = {}) => JSON.stringify({ tMs: at, wallMs: T0 + at, source, cardId: 'card-b1', kind, data, ...more })
    const touched = (at, stepId, data) => [line(at, 'desk', 'step.start', { actor: 'human' }, { stepId }), line(at, 'browser', 'input.element', { sensitiveField: false, selectorHint: data.label, ...data }, { stepId })]
    fs.writeFileSync(path.join(dir, `${id}.timeline.jsonl`), [line(0, 'desk', 'recording.start', { recordingId: id, startedAtMs: T0 }, { cardId: null }),
      line(5, 'browser', 'network.request', { channelId: '1', method: 'GET', url, queryRedacted: false, resourceType: 'document', isTopDocument: true }),
      ...touched(10, 'step-b1-1', { eventType: 'change', tag: 'input', inputType: 'text', label: '주문번호' }), ...touched(3000, 'step-b1-2', { eventType: 'click', tag: 'button', label: '조회' }),
      line(4000, 'desk', 'recording.stop', { recordingId: id }, { cardId: null })].join('\n') + '\n')
  }
  const http = createProcedureHttp({ service, enabled: () => true, auto, recordings: () => recordings })
  const snapshot = id => ({ procedure: service.get(id), autoRow: store.procedureAuto.get(id) })
  return { http, service, journal, store, dir, snapshot }
}
function call(http, method, url, body, { host = '127.0.0.1:39218', remote = '127.0.0.1' } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  Object.assign(req, { method, url, headers: { host, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, socket: { remoteAddress: remote } })
  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h) }, end(x) { this.body = x ? JSON.parse(x) : null; this.writableEnded = true } }
  return http.handle(req, res, new URL(url, 'http://127.0.0.1:39218')).then(() => ({ status: res.status, body: res.body, headers: res.headers }))
}
const answer = (...args) => call(...args).then(r => [r.status, r.body])
const step = (id, label) => ({ id, op: 'click', target: { label } })
const raw = (labels = ['메뉴', '주문', '조회']) => ({ name: '주문 조회', start: { url: `${HOST}/orders` }, params: [], steps: labels.map((label, index) => step(`s${index + 1}`, label)) })
/** A procedure of three steps with a two-step way waiting for the person's word. */
function withIdea(service) {
  const { procedure } = service.save(raw())
  assert.equal(service.proposeShortcut({ id: procedure.id, clientThreadId: 'ui-1', candidateMs: 900, candidate: raw(['주문', '조회']) }).ok, true)
  return procedure.id
}
const NEW_PATHS = id => [['GET', '/v1/procedures/recordings'], ['POST', '/v1/procedures/from-recording'], ['POST', `/v1/procedures/${id}/suggestion/accept`], ['POST', `/v1/procedures/${id}/suggestion/dismiss`], ['POST', `/v1/procedures/${id}/stale/clear`]]

test('off: the two reads answer as before, and none of the new paths is there', async t => {
  let on = true
  const { http, service, snapshot } = setup(t, { auto: () => on })
  const id = withIdea(service), before = snapshot(id)
  on = false
  const list = await call(http, 'GET', '/v1/procedures'), one = await call(http, 'GET', `/v1/procedures/${id}`)
  assert.equal(JSON.stringify(list.body), JSON.stringify({ procedures: service.list() }))
  assert.equal(JSON.stringify(one.body), JSON.stringify({ procedure: service.get(id) }))
  for (const [method, url] of NEW_PATHS(id)) assert.deepEqual(await answer(http, method, url, method === 'POST' ? { recordingId: ID } : undefined), NOT_FOUND, url)
  for (const act of ['accept', 'dismiss']) {
    const url = `/v1/procedures/${id}/suggestion/${act}`
    assert.deepEqual(await answer(http, 'POST', url, '{'), NOT_FOUND)
    assert.deepEqual(await answer(http, 'POST', url, { suggestionId: service.getAutoMeta(id).suggestion.id }), NOT_FOUND)
  }
  assert.deepEqual(snapshot(id), before)
  const plain = createProcedureHttp({ service, enabled: () => true })
  assert.deepEqual(await answer(plain, 'GET', '/v1/procedures/recordings'), NOT_FOUND, 'the switch itself is off unless it is set')
  assert.deepEqual(await answer(createProcedureHttp({ service, enabled: () => false, auto: () => true }), 'GET', '/v1/procedures/recordings'), [404, { status: 'off' }])
})

test('PUT with auto off or unset ignores version fields, including malformed ones', async t => {
  for (const flag of [undefined, 'off']) {
    const { http, service } = setup(t, { auto: () => procedureAutoOn({ EGDESK_BROWSER_PROCEDURES: 'on', EGDESK_BROWSER_PROCEDURE_AUTO: flag }) })
    const { procedure } = service.save(raw()), url = `/v1/procedures/${procedure.id}`
    let updatedAt = procedure.updatedAt
    for (const data of [{ procedure: raw(), expectedRevision: 9, expectedUpdatedAt: 0 }, { ...raw(), expectedRevision: null, expectedUpdatedAt: '' }]) {
      assert.deepEqual(await answer(http, 'PUT', url, data), [200, { procedure: { ...procedure, updatedAt: ++updatedAt } }])
    }
    assert.deepEqual(await answer(http, 'PUT', url, { ...raw(), steps: [], expectedRevision: null }), [400, { status: 'invalid', errors: ['steps must be 1..100 items'] }])
    assert.deepEqual(await answer(http, 'PUT', '/v1/procedures/proc-000000000000', { ...raw(), expectedRevision: null }), NOT_FOUND)
  }
})

const changed = ({ procedure, auto }) => [409, { ok: false, status: 'procedure-changed',
  error: '그사이 다른 곳에서 절차가 바뀌어 저장하지 않았습니다. 최신 내용을 확인한 뒤 다시 저장해 주세요.', procedure: { ...procedure, auto } }]

test('PUT after accept returns the current public view and keeps the next suggestion intact', async t => {
  const { http, service, snapshot } = setup(t)
  const id = withIdea(service), url = `/v1/procedures/${id}`, previous = service.get(id)
  const accepted = await call(http, 'POST', `${url}/suggestion/accept`, { suggestionId: service.getAutoMeta(id).suggestion.id })
  assert.equal(accepted.status, 200)
  assert.equal(service.proposeShortcut({ id, clientThreadId: 'internal-thread', candidate: raw(['조회']) }).ok, true)
  const before = snapshot(id), current = (await call(http, 'GET', url)).body
  assert.equal(current.procedure.revision, 2)
  assert.ok(current.auto.suggestion)
  for (const guard of [{ expectedRevision: 1 }, { expectedRevision: 1, expectedUpdatedAt: current.procedure.updatedAt }, { expectedUpdatedAt: previous.updatedAt }]) {
    const response = await answer(http, 'PUT', url, { procedure: previous, ...guard })
    assert.deepEqual(response, changed(current))
    assert.ok(!JSON.stringify(response).includes('internal-thread'))
    assert.deepEqual(snapshot(id), before)
  }
})

test('PUT detects a rename even when the revision stayed the same and returns no sensitive value', async t => {
  const { http, service, snapshot } = setup(t)
  const { procedure } = service.save({ ...raw(), revision: 2 }), url = `/v1/procedures/${procedure.id}`
  const edit = { ...procedure, name: '새 이름', params: [{ name: '입력', sensitive: true, default: 'private-value' }] }
  const renamed = await call(http, 'PUT', url, { procedure: edit })
  assert.equal(renamed.status, 200)
  assert.equal(renamed.body.procedure.revision, 2)
  const before = snapshot(procedure.id), current = (await call(http, 'GET', url)).body
  assert.deepEqual(renamed.body, { procedure: current.procedure })
  assert.ok(current.procedure.updatedAt > procedure.updatedAt)
  for (const expectedRevision of [undefined, 2]) {
    const response = await answer(http, 'PUT', url, { ...procedure, expectedRevision, expectedUpdatedAt: procedure.updatedAt })
    assert.deepEqual(response, changed(current))
    assert.ok(!JSON.stringify(response).includes('private-value'))
    assert.deepEqual(snapshot(procedure.id), before)
  }
})

test('a same-millisecond PUT without checks cannot restore either part of an old version', async t => {
  const { http, service } = setup(t, { now: () => 1000 })
  for (const guardedFirst of [false, true]) {
    const { procedure } = service.save(raw()), url = `/v1/procedures/${procedure.id}`
    const stale = { procedure, expectedRevision: 1, expectedUpdatedAt: procedure.updatedAt }
    if (guardedFirst) assert.equal((await call(http, 'PUT', url, stale)).status, 200)
    const before = service.get(procedure.id)
    const edited = await call(http, 'PUT', url, { ...raw(), name: '새 이름' })
    assert.equal(edited.status, 200)
    assert.equal(edited.body.procedure.revision, guardedFirst ? 2 : undefined)
    assert.equal(edited.body.procedure.updatedAt, before.updatedAt + 1)
    const current = (await call(http, 'GET', url)).body
    assert.deepEqual(await answer(http, 'PUT', url, stale), changed(current))
    assert.deepEqual(service.get(procedure.id), edited.body.procedure)
  }
})

test('neither PUT nor accept can wrap the revision back to one and discard the pending suggestion', async t => {
  const { http, service, snapshot } = setup(t)
  const { procedure } = service.save({ ...raw(), revision: 999_999 }), id = procedure.id, url = `/v1/procedures/${id}`
  const last = await call(http, 'PUT', url, { procedure, expectedRevision: 999_999 })
  assert.equal(last.status, 200)
  assert.equal(last.body.procedure.revision, 1_000_000)
  assert.ok(service.proposeShortcut({ id, candidate: raw(['조회']) }).ok)
  const before = snapshot(id)
  const refused = [400, { status: 'invalid', errors: ['procedure revision limit reached'] }]
  assert.deepEqual(await answer(http, 'PUT', url, { procedure, expectedRevision: 1_000_000 }), refused)
  assert.deepEqual(await answer(http, 'POST', `${url}/suggestion/accept`, { suggestionId: service.getAutoMeta(id).suggestion.id }), refused)
  assert.deepEqual(snapshot(id), before)
})

test('the last safe timestamp cannot be replaced by one that a client cannot send back', async t => {
  const { http, service, snapshot } = setup(t, { now: () => Number.MAX_SAFE_INTEGER })
  const id = withIdea(service), url = `/v1/procedures/${id}`, before = snapshot(id)
  const refused = [400, { status: 'invalid', errors: ['procedure timestamp limit reached'] }]
  assert.deepEqual(await answer(http, 'PUT', url, raw()), refused)
  assert.deepEqual(await answer(http, 'PUT', url, { ...raw(), expectedUpdatedAt: Number.MAX_SAFE_INTEGER }), refused)
  assert.deepEqual(await answer(http, 'POST', `${url}/suggestion/accept`, {}), refused)
  assert.deepEqual(snapshot(id), before)
})

test('PUT checks version syntax before looking up the procedure', async t => {
  const { http, service, snapshot } = setup(t)
  const id = withIdea(service), url = `/v1/procedures/${id}`, before = snapshot(id)
  for (const key of ['expectedRevision', 'expectedUpdatedAt']) {
    assert.equal((await call(http, 'PUT', '/v1/procedures/proc-000000000000', { ...raw(), [key]: null })).status, 400)
    assert.equal((await call(http, 'PUT', url, { procedure: { ...raw(), [key]: null } })).status, 400)
    assert.equal((await call(http, 'PUT', url, { procedure: { ...raw(), [key]: 1 }, [key]: 2 })).status, 400)
    for (const value of [null, '', '1', '2026-01-01T00:00:00Z', -1, 1.5, false, {}, [], Number.MAX_SAFE_INTEGER + 1, ...(key === 'expectedRevision' ? [0] : [])]) {
      const data = { procedure: raw(), expectedRevision: 1, expectedUpdatedAt: before.procedure.updatedAt, [key]: value }
      assert.equal((await call(http, 'PUT', url, data)).status, 400, JSON.stringify(data))
    }
    for (const token of ['NaN', '1e999']) {
      const data = JSON.stringify({ ...raw(), [key]: 'bad' }).replace('"bad"', token)
      assert.equal((await call(http, 'PUT', url, data)).status, 400)
    }
  }
  assert.deepEqual(snapshot(id), before)
  assert.deepEqual(await answer(http, 'PUT', '/v1/procedures/proc-000000000000', { ...raw(), expectedRevision: 1, expectedUpdatedAt: 0 }), NOT_FOUND)
  const current = (await call(http, 'GET', url)).body
  assert.deepEqual(await answer(http, 'PUT', url, { procedure: { ...raw(), expectedUpdatedAt: 0 } }), changed(current))
  assert.deepEqual(snapshot(id), before)
})

test('only one of two PUTs from the same version succeeds, with either or both checks', async t => {
  const { http, service } = setup(t)
  for (const fields of ['both', 'revision', 'time']) {
    const id = withIdea(service), url = `/v1/procedures/${id}`, original = service.get(id)
    const guard = { expectedRevision: fields === 'time' ? undefined : 1, expectedUpdatedAt: fields === 'revision' ? undefined : original.updatedAt }
    const replies = await Promise.all(['첫 창', '둘째 창'].map(name => answer(http, 'PUT', url, { procedure: { ...original, name }, ...guard })))
    const current = (await call(http, 'GET', url)).body
    assert.deepEqual(replies.sort(([a], [b]) => a - b), [[200, { procedure: current.procedure }], changed(current)])
    assert.ok(['첫 창', '둘째 창'].includes(current.procedure.name))
    assert.equal(current.procedure.revision, 2)
    assert.ok(current.procedure.updatedAt > original.updatedAt)
    assert.equal(current.auto.suggestion, null)
    assert.ok(!('expectedRevision' in current.procedure || 'expectedUpdatedAt' in current.procedure))
  }
})

test('on: the numbers come with the list and with one procedure; from this computer only, and by the right method', async t => {
  const { http, service } = setup(t)
  const id = withIdea(service)
  service.recordRun({ id, status: 'done', done: ['s1', 's2', 's3'], elapsedMs: 1400 })
  const [row] = (await call(http, 'GET', '/v1/procedures')).body.procedures
  assert.deepEqual(row, service.listWithAuto()[0])
  assert.deepEqual([row.auto.runCount, row.auto.medianMs, row.auto.hasPendingSuggestion, 'draft' in row.auto.suggestionPreview], [1, 1400, true, false])
  const one = (await call(http, 'GET', `/v1/procedures/${id}`)).body
  assert.deepEqual(one, { procedure: service.get(id), auto: service.getAutoMeta(id) })
  assert.equal(one.auto.suggestion.draft.steps.length, 2)
  assert.equal(JSON.stringify(one).includes('ui-1'), false, 'which conversation it came from stays inside')
  assert.deepEqual(await answer(http, 'GET', '/v1/procedures/proc-000000000000'), NOT_FOUND)
  for (const [method, url] of NEW_PATHS(id)) {
    assert.equal((await call(http, method, url, method === 'POST' ? {} : undefined, { remote: '10.0.0.5' })).status, 403, url)
    assert.equal((await call(http, method, url, method === 'POST' ? {} : undefined, { host: 'evil.test' })).status, 403, url)
    const wrong = await call(http, method === 'GET' ? 'POST' : 'GET', url)
    assert.deepEqual([wrong.status, wrong.headers.Allow], [405, method], url)
  }
  assert.equal(service.getAutoMeta(id).suggestion.status, 'pending', 'none of those changed anything')
})

test('the person takes the shorter way, leaves it, or lets a stale procedure be used again', async t => {
  const { http, service } = setup(t)
  const taken = withIdea(service)
  const accepted = await call(http, 'POST', `/v1/procedures/${taken}/suggestion/accept`)
  assert.equal(accepted.status, 200)
  assert.deepEqual([accepted.body.procedure.revision, accepted.body.procedure.steps.length, accepted.body.auto.suggestion], [2, 2, null])
  assert.deepEqual(accepted.body.procedure, service.get(taken))
  assert.deepEqual(await answer(http, 'POST', `/v1/procedures/${taken}/suggestion/accept`, {}), [409, { status: 'no-suggestion' }])

  const left = withIdea(service), before = service.get(left)
  assert.deepEqual(await answer(http, 'POST', `/v1/procedures/${left}/suggestion/dismiss`, {}), [200, { status: 'dismissed', auto: service.getAutoMeta(left) }])
  assert.deepEqual([service.get(left), service.getAutoMeta(left).suggestion], [before, null])

  for (let run = 0; run < 2; run++) service.recordRun({ id: left, status: 'cannot_proceed', done: ['s1'], stepId: 's2', code: 'target_not_found', elapsedMs: 10 })
  assert.equal(service.getAutoMeta(left).stale, true)
  const cleared = await call(http, 'POST', `/v1/procedures/${left}/stale/clear`)
  assert.deepEqual([cleared.status, cleared.body.status, cleared.body.auto.stale, cleared.body.auto.staleSteps, cleared.body.auto.failCount], [200, 'cleared', false, [], 2])
  for (const what of ['suggestion/accept', 'suggestion/dismiss', 'stale/clear']) assert.deepEqual(await answer(http, 'POST', `/v1/procedures/proc-000000000000/${what}`), NOT_FOUND)
  for (const odd of [`${left}/suggestion`, `${left}/stale/clear/x`, `${left}/suggestion/draft`, 'nothing/stale/clear']) assert.deepEqual(await answer(http, 'POST', `/v1/procedures/${odd}`, {}), NOT_FOUND, odd)
})

for (const act of ['accept', 'dismiss']) {
  test(`${act}: only the suggestion shown to the person can be acted on, and only once`, async t => {
    const { http, service, snapshot } = setup(t)
    const id = withIdea(service), url = `/v1/procedures/${id}/suggestion/${act}`
    const preview = async () => (await call(http, 'GET', '/v1/procedures')).body.procedures[0].auto.suggestionPreview.id
    const first = await preview()
    assert.equal(service.proposeShortcut({ id, candidate: raw(['조회']), candidateMs: 500 }).ok, true)
    const next = await preview(), before = snapshot(id)
    assert.notEqual(next, first)
    const conflict = async suggestionId => {
      const { status, body } = await call(http, 'POST', url, { suggestionId })
      assert.deepEqual([status, body.ok, body.status], [409, false, 'suggestion-changed'])
      assert.match(body.error, /\S/)
    }
    await conflict(first)
    assert.deepEqual(snapshot(id), before)
    await conflict(` ${next} `)
    assert.deepEqual(snapshot(id), before, 'the id must match exactly')

    const { status, body } = await call(http, 'POST', url, { suggestionId: next })
    assert.equal(status, 200)
    assert.equal(body.auto.suggestion, null)
    assert.equal(service.getAutoMeta(id).suggestion, null)
    if (act === 'accept') {
      assert.deepEqual(body.procedure, service.get(id))
      assert.deepEqual([body.procedure.revision, body.procedure.steps.length], [2, 1])
    } else {
      assert.equal(body.status, 'dismissed')
      assert.deepEqual(service.get(id), before.procedure)
    }
    const after = snapshot(id)
    await conflict(next)
    assert.deepEqual(snapshot(id), after, 'there is no longer a pending suggestion')
  })

  test(`${act}: an invalid body or suggestionId never falls back to the current suggestion`, async t => {
    const { http, service, snapshot } = setup(t)
    const id = withIdea(service), url = `/v1/procedures/${id}/suggestion/${act}`, before = snapshot(id)
    for (const data of ['{', '  ', 'null', '[]', ...[null, '', ' \t ', 7, false, {}, []].map(suggestionId => ({ suggestionId }))]) {
      assert.equal((await call(http, 'POST', url, data)).status, 400, JSON.stringify(data))
      assert.deepEqual(snapshot(id), before)
    }
  })

  test(`${act}: an empty body or omitted suggestionId still acts on the waiting suggestion`, async t => {
    const { http, service } = setup(t)
    for (const data of [undefined, '', {}]) {
      const id = withIdea(service)
      assert.equal((await call(http, 'POST', `/v1/procedures/${id}/suggestion/${act}`, data)).status, 200)
      assert.equal(service.getAutoMeta(id).suggestion, null)
      assert.equal(service.get(id).steps.length, act === 'accept' ? 2 : 3)
    }
  })
}

test('a recording becomes a draft that nobody saved; what cannot be one says why', async t => {
  const { http, service, dir } = setup(t)
  const listed = await call(http, 'GET', '/v1/procedures/recordings?limit=20')
  assert.deepEqual([listed.status, listed.body.recordings.map(row => [row.recordingId, row.hosts, row.humanStepCount])], [200, [[ID, ['127.0.0.1:8770'], 2]]])
  assert.equal((await call(http, 'GET', '/v1/procedures/recordings')).body.recordings.length, 1)
  assert.equal((await call(http, 'GET', '/v1/procedures/recordings?limit=9999')).status, 200)
  for (const bad of ['0', '-1', 'x', '1.5']) assert.deepEqual(await answer(http, 'GET', `/v1/procedures/recordings?limit=${bad}`), [400, { status: 'invalid', reason: 'limit' }])

  const made = await call(http, 'POST', '/v1/procedures/from-recording', { recordingId: ID, cardId: 'card-b1', name: '내 절차' })
  assert.equal(made.status, 200)
  assert.deepEqual(Object.keys(made.body), ['draft', 'stats'])
  assert.deepEqual([made.body.draft.name, made.body.draft.id, made.body.draft.steps.map(s => s.op), made.body.stats.convertedSteps], ['내 절차', undefined, ['fill', 'click'], 2])
  assert.deepEqual(service.list(), [], 'nothing is saved')
  assert.equal((await call(http, 'POST', '/v1/procedures', made.body.draft)).status, 201, 'the person can save it as it is')

  const ask = body => answer(http, 'POST', '/v1/procedures/from-recording', body)
  for (const recordingId of [undefined, 7, '', '../x', `${ID}/..`]) assert.deepEqual(await ask({ recordingId }), [400, { status: 'invalid', reason: 'recordingId' }])
  assert.deepEqual(await ask({ recordingId: ID, cardId: 5 }), [400, { status: 'invalid', reason: 'cardId' }])
  assert.deepEqual(await ask({ recordingId: ID, name: 5 }), [400, { status: 'invalid', reason: 'name' }])
  assert.deepEqual(await ask({ recordingId: LIVE }), [409, { status: 'recording-active' }])
  assert.deepEqual(await ask({ recordingId: 'rec-20200101000000-ffffff' }), NOT_FOUND)
  const cut = path.join(dir, `${CUT}.timeline.jsonl`)
  fs.writeFileSync(cut, fs.readFileSync(path.join(dir, `${ID}.timeline.jsonl`), 'utf8').replaceAll(ID, CUT).replace('"kind":"network.request"', '"kind":"network'))
  assert.deepEqual(await ask({ recordingId: CUT }), [422, { status: 'corrupt' }])
  fs.writeFileSync(cut, fs.readFileSync(path.join(dir, `${ID}.timeline.jsonl`), 'utf8').replaceAll(ID, CUT).split('\n').slice(0, -2).join('\n') + '\n')
  assert.deepEqual(await ask({ recordingId: CUT }), [409, { status: 'recording-active' }])
  const [status, empty] = await ask({ recordingId: SIGN_IN })
  assert.deepEqual([status, empty.status, empty.reason, empty.stats.skippedOpaqueEvents], [409, 'empty', 'no-safe-steps', 3])
  assert.equal((await ask('{')).at(0), 400)
  assert.equal((await ask({ recordingId: ID, name: 'x'.repeat(70_000) })).at(0), 413)
  assert.equal((await answer(createProcedureHttp({ service, enabled: () => true, auto: () => true }), 'GET', '/v1/procedures/recordings')).at(0), 503)
})

test('a deleted conversation takes its waiting ideas with it, and only those', t => {
  const { service } = setup(t)
  const mine = withIdea(service), { procedure: other } = service.save(raw())
  service.proposeShortcut({ id: other.id, clientThreadId: 'ui-2', candidateMs: 900, candidate: raw(['주문', '조회']) })
  const seen = new Map()
  registerConversationForgetters({ onForgetConversation: (name, fn) => seen.set(name, fn) }, { procedureAuto: service })
  assert.deepEqual([...seen.keys()], ['procedure_auto'])
  assert.equal(seen.get('procedure_auto')({ clientThreadId: 'ui-1', conversationIds: [] }), 1)
  assert.deepEqual([service.getAutoMeta(mine).suggestion, Boolean(service.getAutoMeta(other.id).suggestion), service.list().length], [null, true, 2])
  const store = { getConversation: id => (id === 'room-1' ? { id } : null), listEvents: () => ({ events: [{ event: 'board.routed', details: { recipients: [{ profileId: 'agent-1', clientThreadId: boardMemberThreadId('room-1', 'agent-1') }, { profileId: 'agent-1', clientThreadId: 'ui-2' }] } }], nextCursor: null }) }
  service.proposeShortcut({ id: mine, clientThreadId: boardMemberThreadId('room-1', 'agent-1'), candidateMs: 900, candidate: raw(['주문', '조회']) })
  registerConversationForgetters({ store, onForgetConversation: (name, fn) => seen.set(name, fn) }, { procedureAuto: service })
  assert.equal(seen.get('procedure_auto')({ clientThreadId: 'room-1', conversationIds: [] }), 1, 'a room of several takes those of its Agents too')
  assert.deepEqual([service.getAutoMeta(mine).suggestion, Boolean(service.getAutoMeta(other.id).suggestion)], [null, true])
  assert.deepEqual([...FORGETTER_NAMES], ['briefing_bindings', 'run_requesters', 'work_placement', 'pending_readings', 'conversation_memory', 'procedure_journal'])
})

test('switched off after an idea was kept: it still goes with its conversation; with none kept there is nothing to do', t => {
  let on = true
  const { service, store } = setup(t, { auto: () => on })
  assert.equal(service.keepsSuggestion(), false)
  assert.equal(store.procedureAuto.list().length, 0)
  const id = withIdea(service)
  on = false
  assert.equal(service.keepsSuggestion(), true)
  assert.equal(service.forgetThread('ui-1'), 1)
  assert.deepEqual([service.keepsSuggestion(), service.getAutoMeta(id).suggestion], [false, null])
  store.close()
  assert.equal(service.keepsSuggestion(), false, 'a store that cannot be read does not stop the start')
})

test('the bridge: told to the screen only with both switches, forgets through the shared module, and the engine check knows the switch', () => {
  const bridge = fs.readFileSync(path.join(HERE, 'codex-bridge-server.mjs'), 'utf8')
  const line = bridge.split('\n').map(own => own.trim()).filter(own => own.includes('browserProcedureAuto: true'))
  assert.deepEqual(line, ['...(procedureAutoOn() ? { browserProcedureAuto: true } : {}),'])
  assert.equal(bridge.split('registerConversationForgetters(chat, { procedureAuto: procedureService })').length, 2)
  assert.match(bridge, /if \(procedureAutoOn\(\) \|\| procedureService\.keepsSuggestion\(\)\) registerConversationForgetters\(chat, \{ procedureAuto: procedureService \}\)/)
  assert.equal(bridge.includes("chat.onForgetConversation('"), false)
  assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(flag => flag === 'EGDESK_BROWSER_PROCEDURE_AUTO').length, 1)
})
