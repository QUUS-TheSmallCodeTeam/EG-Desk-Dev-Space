// 라이브 브리지 읽기 시험. 실제 브리지에는 붙지 않고, 이 시험이 띄운 가짜 로컬 서버만 쓴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { bridgeOrigin, readBridge } from '../src/bridge-client.mjs'
import { HELPER_DIR, fixtureRepo, mcpClient } from './helpers.mjs'

/** 실제 브리지의 /health와 같은 모양. 아래 시험이 브리지 코드와 견준다. */
const HEALTH = { ok: true, port: 1, appServerReady: true, chatStorageReady: true, agentWiki: { ready: true, api: '/v1/agent-wiki' }, ontology: { profileId: '비밀-프로필', ready: true } }
const DESK = { generation: 12, state: { cards: [{ id: 'a', type: 'browser', title: '사적인 제목', url: 'https://example.test/private' }, { id: 'b', type: 'note', text: '사적인 메모' }, { id: 'c', type: 'note' }], activeAgendaId: 'agenda-1' } }

async function fakeBridge(t, handler) {
  const requests = []
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`)
    handler(req, res)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return { url: `http://127.0.0.1:${server.address().port}`, requests }
}
const json = (res, value, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
const normal = (req, res) => (req.url === '/health' ? json(res, HEALTH) : req.url === '/v1/desk/current' ? json(res, DESK) : json(res, {}, 404))
/** 방금 닫아 아무도 듣지 않는 주소. */
async function closedUrl() {
  const server = http.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return `http://127.0.0.1:${port}`
}

test('주소는 이 컴퓨터 안(루프백)만 받는다', () => {
  assert.equal(bridgeOrigin({}), 'http://127.0.0.1:39218')
  assert.equal(bridgeOrigin({ EGDESK_BRIDGE_PORT: '40000' }), 'http://127.0.0.1:40000')
  assert.equal(bridgeOrigin({ EGDESK_BRIDGE_URL: 'http://localhost:4000/x' }), 'http://localhost:4000')
  assert.equal(bridgeOrigin({ EGDESK_BRIDGE_URL: 'http://[::1]:4000' }), 'http://[::1]:4000')
  for (const url of ['http://example.test', 'https://127.0.0.1:1', 'http://127.0.0.1.example.test', 'http://user:pw@127.0.0.1:1', 'file:///etc/hosts', 'x']) assert.equal(bridgeOrigin({ EGDESK_BRIDGE_URL: url }), null, url)
})

test('켜져 있으면 준비 상태와 카드 수만 주고, 제목, 주소, 메모, 프로필은 옮기지 않는다', async t => {
  const bridge = await fakeBridge(t, normal)
  const status = await readBridge({ EGDESK_BRIDGE_URL: bridge.url })
  assert.deepEqual(status, { reachable: true, ready: { appServer: true, chatStorage: true, ontology: true, agentWiki: true }, desk: { generation: 12, cards: 3, byType: { browser: 1, note: 2 } } })
  assert.deepEqual(bridge.requests.sort(), ['GET /health', 'GET /v1/desk/current'])
})

test('읽는 칸이 실제 브리지의 /health 답에 있고, 위키가 준비되지 않았으면 false다', async t => {
  // 실제 브리지는 켜지 않고 답을 만드는 자리만 읽는다. 칸 이름이 바뀌면 여기서 걸린다.
  const source = fs.readFileSync(path.join(HELPER_DIR, 'codex-bridge-server.mjs'), 'utf8')
  const reply = source.split("route === '/health') {")[1].match(/sendJson\(res, 200, (\{ ok: true, .+)/)[1]
  for (const field of ['appServerReady', 'chatStorageReady', 'ontology']) assert.match(reply, new RegExp(`\\b${field}[:,]`), field)
  assert.match(reply, /\bagentWiki: \{ ready\b/)
  for (const agentWiki of [{ ready: false, api: 'x' }, undefined, null, true]) {
    const bridge = await fakeBridge(t, (req, res) => json(res, req.url === '/health' ? { ...HEALTH, agentWiki } : DESK))
    assert.equal((await readBridge({ EGDESK_BRIDGE_URL: bridge.url })).ready.agentWiki, false, JSON.stringify(agentWiki))
  }
})

test('꺼져 있거나, 멈췄거나, 이상한 답을 줘도 오류 없이 reachable로 알려 준다', async t => {
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: await closedUrl() }), { reachable: false, reason: 'not_running' })
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: 'http://example.test' }), { reachable: false, reason: 'not_loopback' })
  const hanging = await fakeBridge(t, () => {})
  const started = Date.now()
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: hanging.url }), { reachable: false, reason: 'timeout' })
  assert.ok(Date.now() - started < 2500, `${Date.now() - started}ms`)
  const dripping = await fakeBridge(t, (req, res) => { res.writeHead(200); const timer = setInterval(() => res.write(' '), 50); res.on('close', () => clearInterval(timer)) })
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: dripping.url }), { reachable: false, reason: 'timeout' })
  const huge = await fakeBridge(t, (req, res) => { res.writeHead(200); res.end(`"${'a'.repeat(5 * 1024 * 1024)}"`) })
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: huge.url }), { reachable: false, reason: 'unexpected_reply' })
  const target = await fakeBridge(t, normal)
  const moved = await fakeBridge(t, (req, res) => { res.writeHead(302, { location: `${target.url}/health` }); res.end() })
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: moved.url }), { reachable: false, reason: 'unexpected_reply' })
  assert.deepEqual(target.requests, [], '다른 주소로 넘기는 답은 따라가지 않는다')
  const stranger = await fakeBridge(t, (req, res) => json(res, ['다른 서버']))
  assert.deepEqual(await readBridge({ EGDESK_BRIDGE_URL: stranger.url }), { reachable: false, reason: 'unexpected_reply' })
  const noDesk = await fakeBridge(t, (req, res) => (req.url === '/health' ? json(res, HEALTH) : json(res, {}, 503)))
  assert.deepEqual((await readBridge({ EGDESK_BRIDGE_URL: noDesk.url })).desk, null)
})

test('도구는 달라고 할 때만 브리지를 부르고, 꺼져 있어도 위키 답은 그대로 온다', async t => {
  const bridge = await fakeBridge(t, normal)
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env: { ...env, EGDESK_BRIDGE_URL: bridge.url }, cwd: root })
  await mcp.call('wiki_bootstrap')
  await mcp.call('wiki_catalog')
  await mcp.call('wiki_search', { query: '브리지' })
  await mcp.call('wiki_sync')
  assert.deepEqual(bridge.requests, [])
  const boot = await mcp.call('wiki_bootstrap', { includeBridge: true })
  assert.equal(boot.data.bridge.reachable, true)
  assert.doesNotMatch(boot.text, /사적인|비밀-프로필|example\.test/)
  assert.equal((await mcp.call('wiki_sync', { checkBridge: true })).data.bridge.desk.cards, 3)
  assert.equal(bridge.requests.length, 4)
  assert.ok(bridge.requests.every(line => line.startsWith('GET ')))

  const off = mcpClient(t, { env: { ...env, EGDESK_BRIDGE_URL: await closedUrl() }, cwd: root })
  const alone = await off.call('wiki_bootstrap', { includeBridge: true })
  assert.deepEqual([alone.isError, alone.data.bridge.reachable, alone.data.included.length >= 5], [false, false, true])
})
