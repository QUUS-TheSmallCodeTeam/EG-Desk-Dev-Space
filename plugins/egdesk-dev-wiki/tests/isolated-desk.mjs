// 격리 연결 시험의 준비물: 실제 EG-Desk 브리지를 빈 포트와 임시 데이터 폴더로 띄우고, 결정 모델 서버와 책상 창을 이 컴퓨터 안에서 대신한다.
// 실제 앱의 포트와 홈 폴더, 실제 결정 모델에는 닿지 않는다.
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { APP_DIR, HELPER_DIR, REPO_ROOT, decisionAnswers } from './helpers.mjs'

/** 사람이 쓰는 앱과 브라우저 자동 조작이 쓰는 포트. 빈 포트로 뽑혀도 쓰지 않고, 시험이 띄운 프로세스는 이리로 연결하지 못한다. */
const TAKEN = new Set([2828, 39218, 39219, 39228, 39229])

const listen = async (t, server) => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections?.(); server.close() })
  return server.address().port
}
async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  return TAKEN.has(port) ? freePort() : port
}

/**
 * 자식 프로세스에 먼저 읽히는 파일. 결정 모델로 가는 요청만 port의 가짜 서버로 돌리고, 이 컴퓨터 밖이나 사람이 쓰는 앱으로 가려는 연결은 막아 log에 적는다.
 * 제품 코드에는 주소를 바꾸는 설정이 없고, 시험을 위해 만들지도 않는다.
 */
export function sealNetwork(dir, port) {
  const log = path.join(dir, 'blocked.txt')
  const file = path.join(dir, 'seal.mjs')
  fs.writeFileSync(file, `
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
const { request } = https
https.request = (url, options, done) => url instanceof URL && url.href === 'https://generativelanguage.googleapis.com/v1beta/decisions'
  ? http.request('http://127.0.0.1:${port}/v1beta/decisions', { ...options, agent: undefined }, done)
  : request(url, options, done)
const { connect } = net.Socket.prototype
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof first === 'object' ? (first.path ? 'localhost' : first.host ?? 'localhost') : typeof args[1] === 'string' ? args[1] : 'localhost'
  const port = Number(typeof first === 'object' ? first.port : first)
  if (['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host) && !${JSON.stringify([...TAKEN])}.includes(port)) return connect.apply(this, args)
  fs.appendFileSync(${JSON.stringify(log)}, host + ':' + port + '\\n')
  this.destroy(new Error('시험에서 막은 연결: ' + host + ':' + port))
  return this
}
`)
  return { env: { NODE_OPTIONS: `--import=${pathToFileURL(file).href}` }, blocked: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '') }
}

const PASSING = { grounded: 'grounded', value: 'essential', form: 'visual_fit', board_placement: 'natural_contextual', comprehension_3s: 'clear_3s' }

/** 가짜 결정 모델 서버. 위키가 묻는 것은 weights(body)가, 책상 그림 검수가 묻는 것은 모두 통과로 답한다. asked에는 받은 열쇠와 글이 쌓인다. */
export async function fakeGemini(t, weights) {
  const asked = []
  const port = await listen(t, http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    asked.push({ url: req.url, key: req.headers['x-goog-api-key'], body })
    const audit = Object.fromEntries(Object.keys(body.questions).filter(name => name in PASSING || name.startsWith('el_')).map(name => [name, { [PASSING[name] ?? PASSING[name.split('_').at(-1)]]: 0.95 }]))
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(Object.keys(audit).length ? auditAnswers(body, audit) : decisionAnswers(body, { weights: weights(body) })))
  }))
  return { port, asked }
}
function auditAnswers(body, weights) {
  const answers = Object.fromEntries(Object.entries(body.questions).map(([name, { criteria }]) => {
    const [choice] = Object.keys(weights[name])
    const others = Object.keys(criteria).filter(option => option !== choice)
    return [name, { type: 'choice', choice, confidence: 0.95, probabilities: { [choice]: 0.95, ...Object.fromEntries(others.map(option => [option, 0.05 / others.length])) } }]
  }))
  return { model: 'gemini-decision-2', answers, usage: { total_input_tokens: 500, total_output_tokens: 0, total_tokens: 500 } }
}

/** 앱의 설정 폴더에 결정 모델 열쇠를 넣는다. 사람이 앱에서 하는 일을 대신한다. */
export function saveDecisionKey(dataDir, key) {
  const dir = path.join(dataDir, 'settings')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  fs.writeFileSync(path.join(dir, 'gemini-decision-key.txt'), `GEMINI_API_KEY=${key}\n`, { mode: 0o600 })
}

/** 저장소의 실제 브리지(codex-bridge-server.mjs)를 하위 프로세스로 띄우고 준비될 때까지 기다린다. */
export async function realBridge(t, env) {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  const child = spawn(process.execPath, [path.join(HELPER_DIR, 'codex-bridge-server.mjs')], {
    cwd: path.join(REPO_ROOT, APP_DIR),
    env: {
      EGDESK_DECISION_PROVIDER: 'gemini', ...env, EGDESK_BRIDGE_PORT: String(port), EGDESK_APP_SERVER_PORT: String(await freePort()),
      EGDESK_CODEX_BIN: '/nonexistent/codex', EGDESK_CLAUDE_BIN: '/nonexistent/claude', EGDESK_ENGINE_ANTIGRAVITY: 'off',
      EGDESK_GRACEFUL_EXIT: 'on', EGDESK_PERF_FAST_BRIDGE_BOOT: 'on', EGDESK_DESK_TOOLS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => { log += chunk })
  const exited = new Promise(resolve => child.on('exit', resolve))
  const stop = async () => {
    child.kill('SIGTERM')
    const timer = setTimeout(() => child.kill('SIGKILL'), 6000)
    await exited
    clearTimeout(timer)
  }
  t.after(stop)
  const ask = async (route, body, headers = {}) => {
    const response = await fetch(url + route, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) })
    const text = await response.text()
    return { status: response.status, text, data: JSON.parse(text) }
  }
  for (const deadline = Date.now() + 20_000; ;) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`브리지가 뜨지 않음: ${log}`)
    if (await ask('/health').then(({ status }) => status === 200, () => false)) return { url, ask, stop, get log() { return log } }
    await new Promise(resolve => setTimeout(resolve, 60))
  }
}

/**
 * 책상 창의 흉내. 앱의 창처럼 /events에 붙어 명령을 받고 /v1/desk/respond로 답한다. 그림은 그리지 않고 카드의 자리만 기억한다.
 * 겹침과 줄 맞춤 검사는 앱의 창이 쓰는 함수(EGDeskVisualAudit.sys.mjs)를 그대로 부른다.
 */
export async function openDesk(t, bridge) {
  const { auditVisualRegionGeometry } = await import(path.join(REPO_ROOT, APP_DIR, 'overlay', 'resources', 'EGDeskVisualAudit.sys.mjs'))
  const board = { cards: [], frames: [], connectors: [] }
  const GAP = 48
  const rectOf = ({ id, x, y, width, height }) => ({ id, rect: { left: x, top: y, right: x + width, bottom: y + height, width, height } })
  const linesOf = ({ title, left, right }) => [title, ...[left, right].filter(Boolean).flatMap(side => [side.heading, ...side.points])]
  const audit = (ids, strictAlignment) => {
    const cards = board.cards.filter(card => !ids?.length || ids.includes(card.id))
    const [first, ...rest] = cards.map(rectOf)
    const elements = cards.flatMap(card => linesOf(card.spec).map((text, line) => ({ cardId: card.id, text, line, card })))
      .map(({ cardId, text, line, card }, index) => ({ id: `E${index + 1}`, cardId, text, role: line ? 'paragraph' : 'heading', tag: line ? 'p' : 'h3', fontSizePx: 14, zoom: 1, rect: { left: card.x + 16, top: card.y + 16 + line * 28, width: 240, height: 22 } }))
    return auditVisualRegionGeometry({ cardId: first.id, cardRect: first.rect, elements }, { neighborCardRects: rest, strictAlignment })
  }
  const commands = {
    inspect: () => ({ board: { id: 'board-1', title: '시험 보드' }, camera: { pan: { x: 0, y: 0 }, zoom: 1 }, cards: board.cards.map(({ spec, ...card }) => ({ ...card, kind: 'widget', title: spec.title })), frames: board.frames, connectors: board.connectors, topography: { viewportWorldSafeRect: { x: 80, y: 80, width: 1440, height: 800 } } }),
    annotate({ kind, spec, geometry, placementIntent, undoGroupId }) {
      const anchor = board.cards.find(card => placementIntent?.anchorIds?.includes(card.id))
      const card = { id: `wgt-${board.cards.length + 1}`, spec, x: anchor ? anchor.x + anchor.width + GAP : 120, y: anchor?.y ?? 120, width: 400, height: 240, ...geometry }
      board.cards.push(card)
      return { boardId: 'board-1', undoGroupId, kind, createdId: card.id }
    },
    arrange({ placements = [], frames = [], undoGroupId }) {
      for (const { cardId, ...place } of placements) Object.assign(board.cards.find(card => card.id === cardId), place)
      const made = frames.filter(frame => frame.action === 'create').map(({ label, cardIds }) => ({ id: `frame-${board.frames.length + 1}`, label, cardIds }))
      board.frames.push(...made)
      return { boardId: 'board-1', undoGroupId, movedCount: placements.length, createdCardIds: [], frameIds: made.map(frame => frame.id), skippedMutex: [] }
    },
    connect({ from, to, label, undoGroupId }) {
      const connector = { id: `conn-${board.connectors.length + 1}`, from, to, label }
      board.connectors.push(connector)
      return { boardId: 'board-1', undoGroupId, connector }
    },
    audit_visual({ cardIds, strictAlignment }) {
      return { auditedCardIds: cardIds ?? board.cards.map(card => card.id), geometryAudit: audit(cardIds, strictAlignment === true) }
    },
  }
  const line = new AbortController()
  const { body } = await fetch(`${bridge.url}/events?chatProtocol=2`, { signal: line.signal })
  const ready = Promise.withResolvers()
  const reading = (async () => {
    let rest = ''
    for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
      const frames = (rest + chunk).split('\n\n')
      rest = frames.pop()
      for (const data of frames.map(frame => frame.split('\n').find(row => row.startsWith('data: '))).filter(Boolean).map(row => JSON.parse(row.slice(6)))) {
        if (data.browserTransportId) ready.resolve()
        if (data.type !== 'desk.command') continue
        const { requestId, transportId, op, payload } = data
        const reply = (() => { try { return { ok: true, result: commands[op](payload) } } catch (error) { return { ok: false, status: 500, error: error.message } } })()
        await bridge.ask('/v1/desk/respond', { requestId, transportId, ...reply })
      }
    }
  })().catch(error => { ready.reject(error) })
  const close = async () => { line.abort(); await reading }
  t.after(close)
  await ready.promise
  return { board, close }
}
