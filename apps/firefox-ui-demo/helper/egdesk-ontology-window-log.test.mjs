import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { openOntologyStore } from './egdesk-ontology-store.mjs'
import { handleOntologyHttp } from './egdesk-ontology-http.mjs'
import { createMembrainOntology } from './egdesk-membrain-ontology.mjs'
import { ontologyWindowLogEnabled, windowLogProvenance, windowLogRevert, windowLogRunRoomName } from './egdesk-ontology-window-log.mjs'

// Round l (L109, flag EGDESK_ONTOLOGY_WINDOW_LOG): provenance for the screen, the window's revert, the graph mark. The window's own rows are tested in scripts/egdesk-ontology-window-log-ui.test.mjs.
const rawGraph = readFileSync(new URL('../overlay/resources/ontology/graph.json', import.meta.url))
const FUTURE = 'company-server@future'
const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const choice = (value, confidence = 0.95) => ({ type: 'choice', choice: value, confidence, probabilities: [{ value, probability: confidence }, { value: '__other', probability: 0.02 }] })
const TURN = { conversationId: 'c1', runId: 'r1', answerId: 'a1' }
const MSG = '서버 랙 말고 NAS로 가기로 했어. 아직 옮기진 않았어. 이 문장은 사십 자를 훨씬 넘는 아주 긴 문장입니다 정말로'
const client = () => ({ decide: async request => { const answers = Object.create(null)
  for (const q of request.questions) { const values = q.choices.map(c => c.value)
    answers[q.name] = q.name === 'plan' ? choice('회사 서버 · 미래') : q.name === 'transition_kind' ? choice('changed') : q.name === 'plan_part' ? choice('해당 없음') : choice(values[0]) }
  return { answers, model: 'fake', usage: USAGE, latencyMs: 1 } } })
const writeText = async () => '# x\n\n서버 대신 NAS를 둔다.'
const waitJob = async (m, jobId) => { for (let i = 0; i < 200; i++) { const j = m.job(jobId); if (j && j.status !== 'running') return j; await new Promise(r => setTimeout(r, 5)) } throw new Error('job did not finish') }
function fixture(t) {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'egdesk-window-log-')))
  const dbPath = path.join(dir, 'ontology.sqlite')
  const store = openOntologyStore({ dbPath })
  store.importGraph(JSON.parse(rawGraph.toString('utf8')))
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  return { dir, dbPath, store }
}
const userVersion = file => { const db = new DatabaseSync(file); try { return db.prepare('PRAGMA user_version').get().user_version } finally { db.close() } }
async function confirmed(fx, extra) {
  const m = createMembrainOntology({ enabled: () => true, store: () => fx.store, client: client(), writeText, ...extra })
  const proposal = await m.propose({ message: MSG, turn: TURN })
  assert.equal(proposal.status, 'proposal')
  const started = m.confirm({ proposalId: proposal.proposalId, turn: TURN })
  const job = await waitJob(m, started.jobId)
  assert.equal(job.status, 'done')
  return job
}

test('flag helper: only the exact value on turns it on', () => {
  assert.equal(ontologyWindowLogEnabled('on'), true)
  for (const v of [undefined, '', '1', 'true', 'ON', 'off']) assert.equal(ontologyWindowLogEnabled(v), false)
})

test('provenance extras: room name and message piece, each at most 40 characters on one line; nothing when empty', () => {
  assert.deepEqual(windowLogProvenance({ roomName: 'A사', message: '짧은 말' }), { roomName: 'A사', messageSnippet: '짧은 말' })
  const long = windowLogProvenance({ roomName: 'r'.repeat(100), message: `${'가'.repeat(30)}\n${'나'.repeat(30)}` })
  assert.equal(long.roomName.length, 40); assert.ok(long.messageSnippet.length <= 40); assert.doesNotMatch(long.messageSnippet, /\n/)
  assert.deepEqual(windowLogProvenance({ roomName: null, message: '   ' }), {})
})

test('confirmation path: the record gets room name, time and message piece only with the flag; user_version stays 1', async t => {
  const on = fixture(t), off = fixture(t)
  await confirmed(on, { windowLog: () => true, roomOf: turn => (turn.conversationId === 'c1' ? 'A사 서버 방' : null) })
  await confirmed(off, {})
  const a = on.store.changeLog().at(-1).provenance, b = off.store.changeLog().at(-1).provenance
  assert.equal(a.roomName, 'A사 서버 방'); assert.equal(a.messageSnippet, MSG.replace(/\s+/g, ' ').slice(0, 40)); assert.ok(a.confirmedAt)
  assert.deepEqual(Object.keys(b).sort(), ['confirmationId', 'confirmedAt', 'messageHash', 'proposalId', 'source', 'turn'])
  assert.equal(userVersion(on.dbPath), 1)
  // flag on but the room unknown: only the piece of the message
  const none = fixture(t)
  await confirmed(none, { windowLog: () => true, roomOf: () => { throw new Error('x') } })
  assert.equal(none.store.changeLog().at(-1).provenance.roomName, undefined)
  // flag on without a room lookup: nothing added (the lookup is part of the feature)
  const bare = fixture(t)
  await confirmed(bare, { windowLog: () => true })
  assert.equal(bare.store.changeLog().at(-1).provenance.messageSnippet, undefined)
})

test('revert from the window: newest per track (user record not blocked by place_topics); success restores bytes; already reverted and not-latest are refused with a reason', async t => {
  const fx = fixture(t)
  const before = JSON.stringify(fx.store.readGraph())
  await confirmed(fx, {})
  const first = fx.store.changeLog().at(-1).changeId
  const second = fx.store.applyFactNote({ aboutConceptId: 'ram', label: 'RAM 용량', text: '64GB', provenance: { confirmationId: 'conf-2', source: 'membrain-fact', turn: { conversationId: 'c1', runId: 'r2', answerId: 'a2' } } }).changeId
  const placed = fx.store.applyPlaceObservations({ boardId: 'it', boardTitle: '전산', topics: [{ conceptId: 'actor.runtime' }], turnId: 't1', at: 1000 })
  assert.ok(placed.changeId)
  // Older user record behind a newer unreverted user record is still refused as not_latest
  assert.deepEqual(windowLogRevert({ store: fx.store, changeId: first }), { status: 'refused', reason: 'not_latest' })
  // Background place_topics observation on top does NOT block reverting the newest user record (P1-05)
  assert.equal(windowLogRevert({ store: fx.store, changeId: second }).status, 'reverted')
  // The background observation itself can still be reverted independently
  const reverted = windowLogRevert({ store: fx.store, changeId: placed.changeId })
  assert.equal(reverted.status, 'reverted')
  assert.equal(fx.store.readGraph().edges.some(e => e.relation === 'discussed_at'), false)
  assert.equal(windowLogRevert({ store: fx.store, changeId: placed.changeId }).reason, 'already_reverted')
  assert.equal(windowLogRevert({ store: fx.store, changeId: first }).status, 'reverted')
  assert.equal(JSON.stringify({ ...fx.store.readGraph(), membrainLog: undefined }), JSON.stringify({ ...JSON.parse(before), membrainLog: undefined }))
  assert.equal(windowLogRevert({ store: fx.store, changeId: 'nope' }).reason, 'unknown')
  assert.equal(windowLogRevert({ store: fx.store, changeId: 7 }).reason, 'bad_request')
  // the store's own rule: rows changed after the change -> refused, closed reason
  const stub = { changeLog: () => [{ changeId: 'x' }], revertChange: () => { throw Object.assign(new Error('c'), { code: 'ONTOLOGY_CHANGED_SINCE' }) } }
  assert.deepEqual(windowLogRevert({ store: stub, changeId: 'x' }), { status: 'refused', reason: 'changed_since' })
})

const request = (method, url, body) => { const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); req.method = method; req.url = url
  req.headers = { host: '127.0.0.1:39218', 'content-type': 'application/json', 'x-egdesk-ontology-profile': 'p', 'x-egdesk-ontology-token': 't' }; req.socket = { remoteAddress: '127.0.0.1' }; return req }
async function call(options, method, url, body) { const sent = []
  await handleOntologyHttp(request(method, url, body), new URL(url, 'http://127.0.0.1:39218'), { binding: { profileId: 'p', token: 't'.repeat(1) }, ...options, send: (status, data) => sent.push({ status, data }) }); return sent[0] }

test('bridge: graph carries windowLog and the revert path exists only while the flag is on; off is byte-identical to before', async t => {
  const fx = fixture(t)
  const hex = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const withAuth = (method, url, body) => { const req = request(method, url, body); req.headers['x-egdesk-ontology-profile'] = hex.profileId; req.headers['x-egdesk-ontology-token'] = hex.token; return req }
  const run = async (windowLog, method, url, body) => { const sent = []; await handleOntologyHttp(withAuth(method, url, body), new URL(url, 'http://127.0.0.1:39218'), { binding: hex, store: fx.store, windowLog, send: (status, data) => sent.push({ status, data }) }); return sent[0] }
  const plain = await run(null, 'GET', '/ontology/graph')
  const off = await run(() => false, 'GET', '/ontology/graph')
  assert.deepEqual(off.data, plain.data); assert.equal('windowLog' in plain.data, false)
  assert.equal((await run(() => false, 'POST', '/ontology/log/revert', { changeId: 'x' })).status, 404)
  assert.equal((await run(null, 'POST', '/ontology/log/revert', { changeId: 'x' })).status, 404)
  const on = await run(() => true, 'GET', '/ontology/graph')
  assert.equal(on.data.windowLog, true); assert.deepEqual({ ...on.data, windowLog: undefined }, { ...plain.data, windowLog: undefined })
  await confirmed(fx, {})
  const id = fx.store.changeLog().at(-1).changeId
  assert.deepEqual((await run(() => true, 'POST', '/ontology/log/revert', { changeId: 'zzz' })).data, { status: 'refused', reason: 'unknown' })
  const done = await run(() => true, 'POST', '/ontology/log/revert', { changeId: id })
  assert.equal(done.status, 200); assert.equal(done.data.status, 'reverted')
  assert.equal(fx.store.changeLog().at(-1).revertedBy.source, 'window-log-revert')
  assert.equal(userVersion(fx.dbPath), 1)
})

test('wiring: bridge passes the flag to http and the membrain job; real-engine check lists it', () => {
  const server = readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8')
  assert.match(server, /windowLog: \(\) => isDefaultOnFlag\(process\.env\.EGDESK_ONTOLOGY_WINDOW_LOG\)/)
  assert.match(server, /roomOf: turn => \{ const run = chat\.runFor/)
  assert.match(readFileSync(new URL('./egdesk-real-engine-check.mjs', import.meta.url), 'utf8'), /'EGDESK_ONTOLOGY_WINDOW_LOG'/)
})

test('L135: roomOf for a Board member run uses the room conversation title; falls back to the old name', () => {
  const titles = { room1: 'A사 Board 대화', 'board-member:x': '', c1: 'DM 방' }
  const titleOf = id => titles[id]
  const member = { clientThreadId: 'board-member:x', engine: { id: 'claude' }, board: { roomClientThreadId: 'room1' } }
  assert.equal(windowLogRunRoomName({ run: member, titleOf }), 'A사 Board 대화')
  assert.equal(windowLogRunRoomName({ run: { ...member, board: { roomClientThreadId: 'gone' } }, titleOf }), 'Claude', 'room title unknown: as before')
  assert.equal(windowLogRunRoomName({ run: { ...member, board: undefined }, titleOf }), 'Claude')
  assert.equal(windowLogRunRoomName({ run: { clientThreadId: 'c1', engine: { id: 'codex' } }, titleOf }), 'DM 방')
  assert.equal(windowLogRunRoomName({ run: member, titleOf: () => { throw new Error('x') } }), 'Claude')
  assert.equal(windowLogRunRoomName({ run: null, titleOf }), '')
  assert.match(readFileSync(new URL('./codex-bridge-server.mjs', import.meta.url), 'utf8'), /windowLogRunRoomName\(\{ run, titleOf/)
})

// Main (real window 03:43): a Board member's record names the bound Board when neither the member thread nor the room has a stored title.
test('room name of a Board member run falls back to the bound Board name before the engine name', async () => {
  const { windowLogRunRoomName } = await import('./egdesk-ontology-window-log.mjs')
  const run = { clientThreadId: 'board-member:x', engine: { id: 'claude' }, board: { roomClientThreadId: 'room-1' } }
  assert.equal(windowLogRunRoomName({ run, titleOf: () => null, boardTitleOf: room => room === 'room-1' ? 'A사' : null }), 'A사')
  assert.equal(windowLogRunRoomName({ run, titleOf: id => id === 'room-1' ? 'A사 Board 대화' : null, boardTitleOf: () => 'A사' }), 'A사 Board 대화')
  assert.equal(windowLogRunRoomName({ run, titleOf: () => null, boardTitleOf: () => { throw new Error('x') } }), 'Claude')
  assert.equal(windowLogRunRoomName({ run, titleOf: () => null }), 'Claude')
})

test('windowLogRevert and POST /ontology/log/revert distinguish unavailable store from invalid request', async () => {
  assert.deepEqual(windowLogRevert({ store: null, changeId: 'chg-valid' }), { status: 'refused', reason: 'store_unavailable' })
  assert.deepEqual(windowLogRevert({ store: null, changeId: '' }), { status: 'refused', reason: 'bad_request' })

  const binding = { profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
  const postRevert = async (storeOpt, bodyText = '{"changeId":"chg-1"}') => {
    let reply = null
    const req = {
      method: 'POST',
      url: '/ontology/log/revert',
      headers: {
        host: '127.0.0.1:39218',
        origin: 'chrome://browser',
        'content-type': 'application/json',
        'x-egdesk-ontology-profile': binding.profileId,
        'x-egdesk-ontology-token': binding.token,
      },
      socket: { remoteAddress: '127.0.0.1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(bodyText) },
    }
    await handleOntologyHttp(req, new URL('http://127.0.0.1:39218/ontology/log/revert'), {
      binding,
      store: storeOpt,
      runtime: { ok: true },
      windowLog: () => true,
      send: (status, data) => { reply = { status, data } },
    })
    return reply
  }

  const throwingStore = await postRevert(() => { throw new Error('sqlite busy') })
  assert.equal(throwingStore.status, 503)
  assert.equal(throwingStore.data.code, 'ONTOLOGY_STORE_UNAVAILABLE')

  const nullStore = await postRevert(() => null)
  assert.equal(nullStore.status, 200)
  assert.deepEqual(nullStore.data, { status: 'refused', reason: 'store_unavailable' })

  const badJson = await postRevert(() => null, '{not-json')
  assert.equal(badJson.status, 400)
  assert.equal(badJson.data.code, 'ONTOLOGY_REQUEST_INVALID')
})
