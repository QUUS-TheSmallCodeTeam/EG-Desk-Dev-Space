// 서버와 각 기기는 자기 디스크에 둔 같은 기기 파일로 서로를 확인한다.
// 기기 사이의 연결은 사용자가 연 터널에 맡긴다. 양쪽 모두 이 컴퓨터 안의 주소만 쓴다.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { assertPlainAncestors, WikiError } from './schema.mjs'
import { readPrivateTeamFile } from './team-connection.mjs'

const HOST = '127.0.0.1'
const HELLO = '/v1/team/hello'
const CALL = '/v1/team/call'
const MAX_BYTES = 4 * 1024 * 1024
const id = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,80}$/.test(value)
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const validRequest = value => object(value) && typeof value.action === 'string' && value.action.trim().length > 0 &&
  !['actor', 'device', 'session', 'authorization', 'credential', 'token', 'secret'].some(name => Object.hasOwn(value, name))
const messages = {
  TEAM_INVALID: '공동 위키 주소와 기기, 대화, 요청 내용을 확인해 주세요.',
  TEAM_AUTH: '기기를 확인할 수 없어요. 기기 파일과 폴더 권한을 확인해 주세요.',
  TEAM_OFFLINE: '공동 위키에 연결할 수 없어요. 서버와 로컬 연결을 확인해 주세요.',
  TEAM_TIMEOUT: '응답 시간이 지났어요. 처리 결과를 확인한 뒤 다시 시도해 주세요.',
  TEAM_FAILED: '공동 위키에서 요청을 처리하지 못했어요.',
}
const failure = code => ({ ok: false, code, message: messages[code] })
const fail = code => { throw new WikiError(code, messages[code]) }

function privateDirectory(dir, create = false) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail('TEAM_INVALID')
  const folder = path.resolve(dir)
  try {
    if (create) {
      assertPlainAncestors(folder)
      fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
    }
    assertPlainAncestors(folder)
    const info = fs.lstatSync(folder)
    if (!info.isDirectory() || !privateOwner(info)) fail('TEAM_AUTH')
    return folder
  } catch { fail('TEAM_AUTH') }
}

const privateOwner = info => typeof process.getuid === 'function' && info.uid === process.getuid() && (info.mode & 0o077) === 0
// 대소문자를 구별하지 않는 파일 시스템에서도 다른 기기가 같은 이름으로 겹치지 않는다.
const deviceFile = (dir, device) => path.join(dir, 'device-' + Buffer.from(device).toString('hex') + '.key')
const marker = device => Buffer.from('egdesk-team-v1\n' + device + '\n')

function readKey(file, device) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) fail('TEAM_AUTH')
  const target = path.resolve(file)
  privateDirectory(path.dirname(target))
  const prefix = marker(device)
  const size = prefix.length + 32
  try {
    const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    try {
      const info = fs.fstatSync(fd)
      if (!info.isFile() || !privateOwner(info) || info.nlink !== 1 || info.size !== size) fail('TEAM_AUTH')
      const data = Buffer.alloc(size)
      if (fs.readSync(fd, data) !== size || !data.subarray(0, prefix.length).equals(prefix)) fail('TEAM_AUTH')
      return data.subarray(prefix.length)
    } finally { fs.closeSync(fd) }
  } catch { fail('TEAM_AUTH') }
}

/** 명시한 기기만 발급한다. 같은 요청은 이미 있는 파일을 확인하고 위치만 돌려준다. */
export function provisionTeamDevice(dir, device) {
  if (!id(device)) fail('TEAM_INVALID')
  const file = deviceFile(privateDirectory(dir, true), device)
  try {
    fs.writeFileSync(file, Buffer.concat([marker(device), randomBytes(32)]), { flag: 'wx', mode: 0o600 })
  } catch (error) { if (error.code !== 'EEXIST') fail('TEAM_AUTH') }
  readKey(file, device)
  return { device, file }
}

export function importTeamDevice(dir, source) {
  const data = readPrivateTeamFile(source, 160)
  const header = /^egdesk-team-v1\n([A-Za-z0-9_.:-]{1,80})\n/.exec(data.toString('latin1'))
  if (!header || data.length !== header[0].length + 32) fail('TEAM_AUTH')
  const [, device] = header
  const file = deviceFile(privateDirectory(dir, true), device)
  try { fs.writeFileSync(file, data, { flag: 'wx', mode: 0o600 }) }
  catch (error) {
    if (error.code !== 'EEXIST' || !timingSafeEqual(readKey(file, device), data.subarray(header[0].length))) fail('TEAM_AUTH')
  }
  return { device, file }
}

// 서버가 먼저 기기 파일을 가졌음을 증명해야 요청 본문을 보낸다.
// 서버에서 한 번만 쓰는 번호라 기기 시계가 달라도 된다. 열쇠 자체는 전송하지 않는다.
const nonce = () => randomBytes(32).toString('hex')
const isNonce = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const sign = (key, purpose, ticket, bytes) => createHmac('sha256', key)
  .update('egdesk-team-v1\n' + purpose + '\n' + ticket + '\n').update(bytes).digest('hex')
const matches = (proof, expected) => isNonce(proof) && timingSafeEqual(Buffer.from(proof), Buffer.from(expected))

async function readBytes(stream, limit) {
  const size = Number(stream.headers['content-length'])
  if (!Number.isSafeInteger(size) || size < 1 || size > limit) fail('TEAM_INVALID')
  const chunks = []
  let got = 0
  for await (const chunk of stream) {
    got += chunk.length
    if (got > size) fail('TEAM_INVALID')
    chunks.push(chunk)
  }
  if (got !== size) fail('TEAM_INVALID')
  return Buffer.concat(chunks)
}

function reply(res, status, bytes, proof) {
  res.writeHead(status, {
    'content-type': 'application/json', 'content-length': bytes.length,
    'cache-control': 'no-store', connection: 'close',
    ...(proof && { 'x-egdesk-proof': proof }),
  })
  res.end(bytes)
}

function serialize(result) {
  try {
    if (object(result)) {
      const bytes = Buffer.from(JSON.stringify(result))
      if (bytes.length <= MAX_BYTES) return bytes
    }
  } catch { /* 원래 예외나 경로를 돌려주지 않는다. */ }
  return Buffer.from(JSON.stringify(failure('TEAM_FAILED')))
}

export async function startTeamServer(options) {
  const { dir, port = 0, handle, wait } = options ?? {}
  if (!Number.isInteger(port) || port < 0 || port > 65535 || typeof handle !== 'function') fail('TEAM_INVALID')
  const folder = privateDirectory(dir, true)
  const tickets = new Map()
  let pending = Promise.resolve()

  async function serve(req, res) {
    const { headers } = req
    if (req.method !== 'POST' || ![HELLO, CALL].includes(req.url) || headers.origin !== undefined ||
        !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(headers.host) || headers['content-type'] !== 'application/json') fail('TEAM_INVALID')
    const device = headers['x-egdesk-device']
    if (!id(device)) fail('TEAM_AUTH')
    const bytes = await readBytes(req, req.url === HELLO ? 256 : MAX_BYTES)
    // 매번 파일을 다시 확인한다. 발급을 취소하면 이미 받은 번호로도 부를 수 없다.
    const key = readKey(deviceFile(folder, device), device)
    const proof = headers['x-egdesk-proof']
    if (req.url === HELLO) {
      if (!matches(proof, sign(key, 'hello', device, bytes))) fail('TEAM_AUTH')
      const { challenge } = JSON.parse(bytes)
      if (!isNonce(challenge)) fail('TEAM_INVALID')
      const ticket = nonce()
      if (tickets.size >= 1024) tickets.delete(tickets.keys().next().value)
      tickets.set(ticket, { device, until: performance.now() + 15000 })
      const body = Buffer.from(JSON.stringify({ ticket }))
      return reply(res, 200, body, sign(key, 'ready', challenge, body))
    }
    const ticket = headers['x-egdesk-ticket']
    const issued = tickets.get(ticket)
    if (!issued || issued.device !== device || issued.until < performance.now() ||
        !matches(proof, sign(key, 'call', ticket, bytes))) fail('TEAM_AUTH')
    tickets.delete(ticket)
    const { session, request } = JSON.parse(bytes)
    if (!id(session) || !validRequest(request)) fail('TEAM_INVALID')
    if (request.action === 'wait_signal' && wait) {
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      res.setTimeout(28000, () => controller.abort())
      const body = serialize(await wait(request, controller.signal))
      if (!res.destroyed) reply(res, 200, body, sign(key, 'reply', ticket, body))
      return
    }
    // 비동기 처리기도 호출 순서대로 끝낸다. 한 번 실패해도 다음 차례를 막지 않는다.
    const result = pending.then(() => {
      if (!res.destroyed) return handle({ device, session }, request)
    }).then(serialize, () => serialize(failure('TEAM_FAILED')))
    pending = result.then(() => {}) // 다음 호출을 기다리는 동안 직전 응답 본문을 보관하지 않는다.
    const body = await result
    if (!res.destroyed) reply(res, 200, body, sign(key, 'reply', ticket, body))
  }

  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 5000 }, (req, res) => {
    serve(req, res).catch(error => {
      if (res.destroyed || res.headersSent) return
      const auth = error.code === 'TEAM_AUTH'
      reply(res, auth ? 401 : 400, serialize(failure(auth ? 'TEAM_AUTH' : 'TEAM_INVALID')))
    })
  })
  server.setTimeout(15000, socket => socket.destroy())
  server.maxConnections = 64
  try { await once(server.listen(port, HOST), 'listening') } catch { fail('TEAM_OFFLINE') }
  return {
    url: 'http://' + HOST + ':' + server.address().port,
    async close() {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections() })
      await pending
      tickets.clear()
    },
  }
}

function post(port, route, device, bytes, proof, signal, ticket) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: HOST, port, path: route, method: 'POST', agent: false, signal,
      headers: {
        'content-type': 'application/json', 'content-length': bytes.length,
        'x-egdesk-device': device, 'x-egdesk-proof': proof, ...(ticket && { 'x-egdesk-ticket': ticket }),
      },
    }, res => {
      readBytes(res, route === HELLO ? 512 : MAX_BYTES).then(body => {
        if (res.statusCode !== 200) return reject(new WikiError('TEAM_AUTH', messages.TEAM_AUTH))
        resolve({ body, proof: res.headers['x-egdesk-proof'] })
      }, error => { res.destroy(); reject(error) })
    })
    req.on('error', reject)
    req.end(bytes)
  })
}

export async function sendTeamRequest(options) {
  const { url, device, file, session, request, timeoutMs = 5000, signal: cancelled } = options ?? {}
  const port = typeof url === 'string' && Number(/^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(url)?.[1])
  if (!port || port > 65535 || !id(device) || !id(session) || !validRequest(request) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) return failure('TEAM_INVALID')
  let bytes
  try { bytes = Buffer.from(JSON.stringify({ session, request })) } catch { return failure('TEAM_INVALID') }
  if (bytes.length > MAX_BYTES) return failure('TEAM_INVALID')
  const deadline = AbortSignal.timeout(timeoutMs)
  const signal = cancelled ? AbortSignal.any([deadline, cancelled]) : deadline
  try {
    const key = readKey(file, device)
    const challenge = nonce()
    const hello = Buffer.from(JSON.stringify({ challenge }))
    const ready = await post(port, HELLO, device, hello, sign(key, 'hello', device, hello), signal)
    if (!matches(ready.proof, sign(key, 'ready', challenge, ready.body))) return failure('TEAM_AUTH')
    const { ticket } = JSON.parse(ready.body)
    if (!isNonce(ticket)) return failure('TEAM_AUTH')
    const result = await post(port, CALL, device, bytes, sign(key, 'call', ticket, bytes), signal, ticket)
    if (!matches(result.proof, sign(key, 'reply', ticket, result.body))) return failure('TEAM_AUTH')
    const parsed = JSON.parse(result.body)
    return object(parsed) ? parsed : failure('TEAM_FAILED')
  } catch (error) {
    if (signal.aborted) return failure('TEAM_TIMEOUT')
    return failure(error instanceof WikiError ? error.code : 'TEAM_OFFLINE')
  }
}
