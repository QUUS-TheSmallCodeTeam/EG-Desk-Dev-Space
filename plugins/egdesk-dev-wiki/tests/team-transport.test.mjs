import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { startTeamService, teamRequest } from '../src/team-service.mjs'
import { provisionTeamDevice, sendTeamRequest, startTeamServer } from '../src/team-transport.mjs'
import { waitForTurn } from '../src/team-watch.mjs'
import { tempDir } from './helpers.mjs'

const directory = () => path.join(tempDir('team'), 'devices')
const request = { action: 'claim', key: 'main' }
const client = (url, issued, session = 'session-1') => ({ url, ...issued, session, request })
const deny = (value, code) => {
  assert.deepEqual(Object.keys(value).sort(), ['code', 'message', 'ok'])
  assert.equal(value.ok, false)
  assert.equal(value.code, code)
  assert.ok(value.message.length > 0)
}

function copyDevice({ device, file }) {
  const local = path.join(tempDir('client'), 'team.key')
  fs.copyFileSync(file, local)
  return { device, file: local }
}

async function serve(t, dir, handle) {
  const server = await startTeamServer({ dir, handle })
  t.after(() => server.close())
  assert.match(server.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  return server.url
}

test('두 기기의 다른 파일로 같은 대화 번호를 써도 주인이 구별되고, 기기 안의 대화도 구별된다', async t => {
  const dir = directory()
  const a = copyDevice(provisionTeamDevice(dir, 'PC_A:1'))
  const b = copyDevice(provisionTeamDevice(dir, 'pc_a:1'))
  const url = await serve(t, dir, (actor, command) => ({ ok: true, actor, command }))
  for (const [device, session] of [[a, 'one.1'], [b, 'one.1'], [a, 'two:2']]) {
    assert.deepEqual(await sendTeamRequest(client(url, device, session)), {
      ok: true, actor: { device: device.device, session }, command: request,
    })
  }
})

test('재발급은 파일을 바꾸지 않으며, 원본을 없애면 복사본으로 다음 요청을 할 수 없다', async t => {
  const dir = directory()
  const initial = provisionTeamDevice(dir, 'mac-1')
  const a = copyDevice(initial)
  assert.deepEqual(Object.keys(initial).sort(), ['device', 'file'])
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700)
  assert.equal(fs.statSync(initial.file).mode & 0o777, 0o600)
  assert.deepEqual(provisionTeamDevice(dir, 'mac-1'), initial)
  let calls = 0
  const url = await serve(t, dir, () => ({ ok: true, calls: ++calls }))
  assert.deepEqual(await sendTeamRequest(client(url, a)), { ok: true, calls: 1 })
  fs.unlinkSync(initial.file)
  deny(await sendTeamRequest(client(url, a)), 'TEAM_AUTH')
  assert.equal(fs.existsSync(initial.file), false)
  const replacement = provisionTeamDevice(dir, 'mac-1')
  deny(await sendTeamRequest(client(url, a)), 'TEAM_AUTH')
  assert.deepEqual(await sendTeamRequest(client(url, replacement)), { ok: true, calls: 2 })
})

test('기기 이름과 다른 파일, 다른 모임의 같은 이름 파일, 잘못된 권한과 링크를 거절한다', async t => {
  const dir = directory()
  const device = provisionTeamDevice(dir, 'pc')
  const other = provisionTeamDevice(dir, 'other')
  let calls = 0
  const url = await serve(t, dir, () => ({ ok: true, calls: ++calls }))
  const check = file => sendTeamRequest(client(url, { ...device, file }))
  for (const file of [other.file, provisionTeamDevice(directory(), 'pc').file, 'relative', undefined]) {
    deny(await check(file), 'TEAM_AUTH')
  }
  const local = copyDevice(device).file
  const link = local + '.link'
  fs.symlinkSync(local, link)
  deny(await check(link), 'TEAM_AUTH')
  fs.linkSync(local, local + '.copy')
  deny(await check(local), 'TEAM_AUTH')
  fs.unlinkSync(local + '.copy')
  fs.chmodSync(local, 0o640)
  deny(await check(local), 'TEAM_AUTH')
  fs.chmodSync(local, 0o600)
  fs.chmodSync(path.dirname(local), 0o755)
  deny(await check(local), 'TEAM_AUTH')
  fs.chmodSync(path.dirname(local), 0o700)
  fs.chmodSync(device.file, 0o644)
  deny(await check(local), 'TEAM_AUTH')
  assert.throws(() => provisionTeamDevice(dir, 'pc'), { code: 'TEAM_AUTH' })
  fs.unlinkSync(device.file)
  fs.symlinkSync(local, device.file)
  deny(await check(local), 'TEAM_AUTH')
  assert.throws(() => provisionTeamDevice(dir, 'pc'), { code: 'TEAM_AUTH' })
  fs.symlinkSync(dir, dir + '-link')
  assert.throws(() => provisionTeamDevice(dir + '-link', 'next'), { code: 'TEAM_AUTH' })
  assert.equal(calls, 0)
})

test('임의 주소와 대화 사칭, 범위를 벗어나는 식별자와 큰 요청은 보내지 않는다', async t => {
  const dir = directory()
  let calls = 0
  const url = await serve(t, dir, () => ({ ok: true, calls: ++calls }))
  const options = client(url, provisionTeamDevice(dir, 'a'.repeat(80)), 'z'.repeat(80))
  deny(await sendTeamRequest(null), 'TEAM_INVALID')
  for (const timeoutMs of [null, 0, -1, 1.2, Infinity]) {
    deny(await sendTeamRequest({ ...options, timeoutMs }), 'TEAM_INVALID')
  }
  assert.equal((await sendTeamRequest(options)).ok, true)
  for (const value of ['', 'a/b', 'a b', '기기', 'x'.repeat(81), null, []]) {
    assert.throws(() => provisionTeamDevice(dir, value), { code: 'TEAM_INVALID' })
    deny(await sendTeamRequest({ ...options, session: value }), 'TEAM_INVALID')
  }
  for (const endpoint of [url + '/other', url + '?q', url + '#x', url.replace('127.0.0.1', 'localhost'),
    url.replace('127.0.0.1', '127.1'), url.replace('http:', 'https:'), url.replace('//', '//user@'),
    'http://127.0.0.1:65536', 'http://127.0.0.1:0', 'http://0.0.0.0:1', null]) {
    deny(await sendTeamRequest({ ...options, url: endpoint }), 'TEAM_INVALID')
  }
  const loop = { ...request }
  loop.next = loop
  for (const command of [{}, [], null, { action: ' ' }, { ...request, actor: { device: 'other' } },
    { ...request, device: 'other' }, { ...request, session: 'other' }, { ...request, token: 'x' }, loop,
    { ...request, body: 'x'.repeat(4 * 1024 * 1024) }]) {
    deny(await sendTeamRequest({ ...options, request: command }), 'TEAM_INVALID')
  }
  assert.equal(calls, 1)
})

test('서버는 지정하지 않은 기기 파일을 만들지 않고 이미 쓰는 포트를 공유하지 않는다', async t => {
  const dir = directory()
  const handle = () => ({ ok: true })
  const url = await serve(t, dir, handle)
  await assert.rejects(startTeamServer({ dir, handle, port: Number(new URL(url).port) }), { code: 'TEAM_OFFLINE' })
  await assert.rejects(startTeamServer({ dir, handle, port: -1 }), { code: 'TEAM_INVALID' })
  await assert.rejects(startTeamServer({ dir: 'relative', handle }), { code: 'TEAM_INVALID' })
  deny(await sendTeamRequest(client(url, provisionTeamDevice(directory(), 'other'))), 'TEAM_AUTH')
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('두 기기의 비동기 처리도 겹치지 않으며 한 번 실패해도 다음 호출은 이어진다', async t => {
  const dir = directory()
  const devices = ['one', 'two'].map(name => provisionTeamDevice(dir, name))
  let active = 0, peak = 0, count = 0
  const url = await serve(t, dir, async () => {
    peak = Math.max(peak, ++active)
    await wait(10)
    active--
    if (++count === 1) throw new Error('private detail')
    return { ok: false, code: 'OCCUPIED', message: '다른 대화가 작업하고 있어요.' }
  })
  const replies = await Promise.all(devices.map(device => sendTeamRequest(client(url, device))))
  assert.equal(peak, 1)
  assert.equal(count, 2)
  const failed = replies.find(value => value.code === 'TEAM_FAILED')
  deny(failed, 'TEAM_FAILED')
  assert.equal(failed.message.includes('private detail'), false)
  assert.ok(replies.some(value => value.code === 'OCCUPIED'))
})

test('시간을 넘긴 요청은 저절로 다시 보내지 않고 서버가 꺼진 뒤 연결 오류를 구별한다', async () => {
  const dir = directory()
  const device = provisionTeamDevice(dir, 'pc')
  let calls = 0
  const server = await startTeamServer({ dir, handle: async () => {
    calls++
    await wait(180)
    return { ok: true }
  } })
  const options = client(server.url, device)
  try { deny(await sendTeamRequest({ ...options, timeoutMs: 80 }), 'TEAM_TIMEOUT') }
  finally { await server.close() }
  assert.ok(calls <= 1)
  deny(await sendTeamRequest(options), 'TEAM_OFFLINE')
})

test('차례를 기다리는 사이 서버가 다시 켜져도 이어서 기다리고, 돌아오지 않거나 기기를 거절하면 끝낸다', async t => {
  const dir = directory()
  const [here, there] = ['mac', 'laptop'].map(name => provisionTeamDevice(dir, name))
  let server = await startTeamService({ dir })
  t.after(() => server.close())
  const port = Number(new URL(server.url).port)
  const holder = { url: server.url, ...here, session: 'holder' }
  const waiter = { url: server.url, ...there, session: 'waiter' }
  const { fence } = await teamRequest(holder, { action: 'claim', resource: 'main', what: '배포' })
  let settled = false
  const waiting = waitForTurn(waiter, 'main', { timeoutMs: 60_000 }).finally(() => { settled = true })
  await wait(500)
  await server.close()
  await wait(1500)
  assert.equal(settled, false, '서버가 꺼지자마자 기다림이 실패로 끝나 뒤에 이은 일이 시작되지 않는다')
  server = await startTeamService({ dir, port })
  await wait(1500)
  assert.equal(settled, false)
  assert.equal((await teamRequest(holder, { action: 'release', resource: 'main', fence })).ok, true)
  assert.deepEqual(await waiting, { ok: true, resource: 'main', ready: true })

  await teamRequest(holder, { action: 'claim', resource: 'main', what: '배포' })
  const refused = waitForTurn(waiter, 'main', { timeoutMs: 60_000 })
  await wait(300)
  fs.unlinkSync(there.file)
  deny(await refused, 'TEAM_AUTH')
  const lost = waitForTurn(holder, 'db', { lostMs: 1500, ours: () => false, take: () => false })
  await server.close()
  deny(await lost, 'TEAM_OFFLINE')
})

// 격리된 두 로컬 포트 사이에서 전달한다. 실제 SSH, 앱, 계정과 접촉하지 않는다.
async function forward(t, processPacket) {
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    const response = await processPacket({ path: req.url, headers: req.headers, data: Buffer.concat(chunks) })
    res.writeHead(response.status, response.headers)
    res.end(response.data)
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  return 'http://127.0.0.1:' + server.address().port
}

function deliver(url, packet) {
  return new Promise((resolve, reject) => {
    const req = http.request(url + packet.path, { agent: false, method: 'POST', headers: packet.headers }, async res => {
      const chunks = []
      for await (const part of res) chunks.push(part)
      resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(chunks) })
    })
    req.on('error', reject)
    req.end(packet.data)
  })
}

test('다른 포트로 전달할 때 열쇠는 보내지 않고, 한 번 처리한 요청과 브라우저 출처는 거절한다', async t => {
  const dir = directory()
  const device = provisionTeamDevice(dir, 'pc')
  const key = fs.readFileSync(device.file).subarray(-32)
  let calls = 0, last, leaked = false
  const url = await serve(t, dir, () => ({ ok: true, calls: ++calls }))
  const tunnel = await forward(t, async packet => {
    last = packet
    const result = await deliver(url, packet)
    for (const part of [packet.data, result.data, Buffer.from(JSON.stringify([packet.headers, result.headers]))]) {
      leaked ||= part.includes(key) || part.includes(key.toString('hex')) || part.includes(key.toString('base64'))
    }
    return result
  })
  assert.deepEqual(await sendTeamRequest(client(tunnel, device)), { ok: true, calls: 1 })
  assert.equal(leaked, false)
  assert.equal((await deliver(url, last)).status, 401)
  for (const extra of [{ origin: 'null' }, { host: 'localhost' }]) {
    assert.equal((await deliver(url, { ...last, headers: { ...last.headers, ...extra } })).status, 400)
  }
  assert.equal(calls, 1)
})

test('서버가 기기 파일을 증명하지 못하면 작업 본문을 보내지 않고 다른 주소도 따라가지 않는다', async t => {
  const device = provisionTeamDevice(directory(), 'pc')
  const seen = []
  const url = await forward(t, packet => {
    seen.push(packet)
    return { status: 302, headers: { location: '/another', 'content-length': 2 }, data: '{}' }
  })
  deny(await sendTeamRequest(client(url, device)), 'TEAM_AUTH')
  assert.equal(seen.length, 1)
  assert.deepEqual(Object.keys(JSON.parse(seen[0].data)), ['challenge'])
})

test('전달 도중 달라진 본문은 처리하지 않고 달라진 결과는 사용하지 않는다', async t => {
  const dir = directory()
  const device = provisionTeamDevice(dir, 'pc')
  let calls = 0
  const url = await serve(t, dir, () => ({ ok: true, calls: ++calls }))
  const tunnel = await forward(t, async packet => {
    if (!packet.headers['x-egdesk-ticket']) return deliver(url, packet)
    if (JSON.parse(packet.data).session === 'first') {
      packet.data = Buffer.from(packet.data.toString().replace('main', 'test'))
      return deliver(url, packet)
    }
    const result = await deliver(url, packet)
    result.data = Buffer.from(result.data.toString().replace('"calls":1', '"calls":2'))
    return result
  })
  deny(await sendTeamRequest(client(tunnel, device, 'first')), 'TEAM_AUTH')
  assert.equal(calls, 0)
  deny(await sendTeamRequest(client(tunnel, device, 'second')), 'TEAM_AUTH')
  assert.equal(calls, 1)
})
