// 기존 도구 응답 가림 플래그(EGDESK_LEGACY_TOOL_REDACT, 임시 이름, 기본 꺼짐) 시험.
// - 꺼짐(미설정·off): 단일 도구가 위임한 기존 핸들러 응답과 옛 stdio 서버 응답이 기존 핸들러 출력과 바이트 단위로 같고, 브리지 요청도 늘지 않는다.
// - 켜짐: 지침(P5T)과 같은 규칙. 로그인·사설 카드 제목·host 비움, password=·주민번호·전화·이메일·로컬 경로 가림, 다른 방 카드 제외.
// - 음성 대조: 같은 검사기를 가림 없는 응답(꺼짐)에 대면 실패한다(검사가 빈 응답을 보고 통과하지 않음).
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'

import {
  EGDESK_LEGACY_TOOL_REDACT_ACTIONS,
  EGDESK_LEGACY_TOOL_REDACT_FLAG,
  EGDESK_SINGLE_TOOL_MCP_FLAG,
  createEgdeskMcpServer,
  isLegacyToolRedactEnabled,
  redactLegacyToolPayload,
} from './egdesk-mcp-core.mjs'
import { BRIDGE_COMPOSITION } from './egdesk-real-engine-check.mjs'
import { createBriefMcpServer } from './egdesk-brief-mcp-core.mjs'
import { createDeskMcpServer } from './egdesk-desk-mcp-core.mjs'
import { startBriefStdioMcp } from './egdesk-brief-mcp-stdio.mjs'
import { startDeskStdioMcp } from './egdesk-desk-mcp-stdio.mjs'
import { createAntigravityCardMcpServer, createEgdeskReadOnlyCardReader } from './antigravity-card-mcp-server.mjs'
import { createAntigravitySingleToolRpcWrapper } from './egdesk-engine-single-mcp.mjs'

const BOARD_ID = 'agenda-lr'
const OTHER_BOARD_ID = 'agenda-lr-other'
const CANARY = Object.freeze({
  normalTitle: '분기 로드맵 메모',
  normalBrowserTitle: 'Roadmap Docs',
  normalHost: 'docs.example.com',
  loginTitle: 'Google Login LR-LOGIN-TITLE',
  loginHost: 'accounts.google.com',
  loginUrlTitle: 'Bank Portal LR-LOGINURL-TITLE',
  loginUrlHost: 'bank.example.com',
  privateTitle: 'Private Research LR-PRIVATE-TITLE',
  privateHost: 'private.example.org',
  kvSecret: 'LrKvSecretCANARY77',
  rrn: '900101-1234567',
  phone: '010-1234-5678',
  email: 'lr.canary@example.com',
  localPath: '/Users/someone/lr-private-dir/notes.txt',
  otherBoardTitle: '다른 보드 메모 LR-OTHERBOARD-TITLE',
})

function deskStateFixture() {
  const memo = (id, title, extra = {}) => ({ id, type: 'memo', title, boardId: BOARD_ID, sourceRef: null, runtimeState: { title, text: `${title} 본문` }, ...extra })
  const browser = (id, title, uri, extra = {}, rtExtra = {}) => ({
    id, type: 'browser', title, boardId: BOARD_ID, sourceRef: { uri, title }, runtimeState: { uri, title, visibleText: `${title} 본문`, ...rtExtra }, ...extra,
  })
  const cards = [
    memo('card-lr-memo', CANARY.normalTitle),
    browser('card-lr-browser', CANARY.normalBrowserTitle, `https://${CANARY.normalHost}/roadmap`),
    browser('card-lr-auth', CANARY.loginTitle, `https://${CANARY.loginHost}/signin/v2/identifier`, { authRole: true }),
    browser('card-lr-login-url', CANARY.loginUrlTitle, `https://${CANARY.loginUrlHost}/login?token=LR-URLTOKEN-1`),
    browser('card-lr-private', CANARY.privateTitle, `https://${CANARY.privateHost}/lr-private-path`, {}, { privateBrowsing: true }),
    memo('card-lr-secret-kv', `접속 정보 password=${CANARY.kvSecret} 메모`),
    memo('card-lr-secret-pii', `주민번호 ${CANARY.rrn} 연락처 ${CANARY.phone} 메일 ${CANARY.email}`),
    memo('card-lr-secret-path', `작업 폴더 ${CANARY.localPath} 확인`),
    { id: 'card-lr-other', type: 'memo', title: CANARY.otherBoardTitle, boardId: OTHER_BOARD_ID, sourceRef: null, runtimeState: { title: CANARY.otherBoardTitle, text: '다른 보드 본문' } },
  ]
  return {
    version: 1,
    desk: { activeAgendaId: BOARD_ID, activeCardId: 'card-lr-memo' },
    agenda: { id: BOARD_ID, title: 'LR 합성 보드', memberCardIds: cards.filter(c => c.boardId === BOARD_ID).map(c => c.id) },
    activeBoardId: BOARD_ID,
    cards,
  }
}

// 브리지의 /v1/desk/inspect·/v1/brief/context 처럼 카드마다 {cardId, kind, title, host?} 만 낸다(로그인·사설·보드 표시 없음).
function reportCards(state) {
  return state.cards.map(c => {
    const uri = c.runtimeState?.uri || c.sourceRef?.uri || null
    const host = uri ? new URL(uri).host : null
    return { cardId: c.id, kind: c.type, title: c.title, ...(host ? { host } : {}) }
  })
}

function makeBridge() {
  const state = deskStateFixture()
  const requests = []
  const board = { id: BOARD_ID, title: 'LR 합성 보드' }
  const routes = {
    '/v1/desk/current': () => ({ ok: true, state }),
    '/v1/desk/inspect': () => ({ ok: true, available: true, board, cards: reportCards(state), capturedAt: 1797000000000, live: false, selectedCardIds: ['card-lr-memo', 'card-lr-other'] }),
    '/v1/brief/context': () => ({ available: true, board, cards: reportCards(state), capturedAt: 1797000000000, selectedCardId: 'card-lr-other' }),
  }
  const fetchImpl = async (url, init = {}) => {
    const { pathname } = new URL(url)
    requests.push(`${init.method || 'GET'} ${pathname}`)
    const route = routes[pathname]
    if (!route) return new Response(JSON.stringify({ ok: false, error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify(route()), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetchImpl, requests, state }
}

const BASE = 'http://127.0.0.1:39901'

async function guided(core, sessionId = 'lr') {
  const guidance = await core.callTool('egdesk', {}, { sessionId })
  const token = JSON.parse(guidance.content[0].text).sessionToken
  assert.match(token, /^egd-sess-[0-9a-f]{32}$/)
  return (action, args = {}) => core.callTool('egdesk', { action, args, sessionToken: token }, { sessionId })
}

// 노출 검사기: 켜짐 응답에서 통과해야 하고, 가림이 없는 응답(꺼짐)에서는 실패해야 한다(음성 대조).
function leaksIn(text) {
  const found = []
  const hidden = {
    '로그인 카드 제목': CANARY.loginTitle,
    '로그인형 URL 카드 제목': CANARY.loginUrlTitle,
    '로그인형 URL 카드 host': CANARY.loginUrlHost,
    '사설 카드 제목': CANARY.privateTitle,
    '사설 카드 host': CANARY.privateHost,
    'password= 값': CANARY.kvSecret,
    '주민번호': CANARY.rrn,
    '전화번호': CANARY.phone,
    '이메일': CANARY.email,
    '로컬 경로': CANARY.localPath,
    '다른 방 카드': CANARY.otherBoardTitle,
  }
  for (const [label, value] of Object.entries(hidden)) if (text.includes(value)) found.push(label)
  return found
}
function assertNoLegacyLeaks(text, { expectHost = true } = {}) {
  assert.deepEqual(leaksIn(text), [], 'hidden values must not appear')
  // 대조군: 일반 카드 제목(과 host)은 그대로 보인다(빈 응답으로 통과하지 않음).
  assert.ok(text.includes(CANARY.normalTitle), 'normal memo title stays visible')
  assert.ok(text.includes(CANARY.normalBrowserTitle), 'normal browser title stays visible')
  if (expectHost) assert.ok(text.includes(CANARY.normalHost), 'normal host stays visible')
}

test('flag semantics: unset/empty/off are off (default off); on/1/true/yes/enabled are on', () => {
  assert.equal(EGDESK_LEGACY_TOOL_REDACT_FLAG, 'EGDESK_LEGACY_TOOL_REDACT')
  for (const value of [undefined, '', 'off', '0', 'false', 'no', 'disabled', 'garbage']) {
    assert.equal(isLegacyToolRedactEnabled(value === undefined ? {} : { EGDESK_LEGACY_TOOL_REDACT: value }), false, String(value))
  }
  for (const value of ['on', '1', 'true', 'yes', 'enabled', ' ON ']) {
    assert.equal(isLegacyToolRedactEnabled({ EGDESK_LEGACY_TOOL_REDACT: value }), true, value)
  }
  assert.deepEqual([...EGDESK_LEGACY_TOOL_REDACT_ACTIONS], ['desk_inspect', 'egdesk_canvas_context', 'egdesk_list_cards', 'egdesk_read_card'])
})

for (const offEnv of [{}, { EGDESK_LEGACY_TOOL_REDACT: 'off' }]) {
  const label = Object.keys(offEnv).length ? 'off' : 'unset'
  test(`flag ${label}: single tool desk_inspect / egdesk_canvas_context are byte-identical to the existing handlers and make no extra bridge request`, async () => {
    const bridge = makeBridge()
    const core = createEgdeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: bridge.fetchImpl, readFile: () => '' })
    const call = await guided(core)
    const direct = makeBridge()
    const deskDirect = await createDeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: direct.fetchImpl }).callTool('desk_inspect', {})
    const briefDirect = await createBriefMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: direct.fetchImpl }).callTool('egdesk_canvas_context', {})
    bridge.requests.length = 0
    const desk = await call('desk_inspect')
    const brief = await call('egdesk_canvas_context')
    assert.equal(JSON.stringify(desk), JSON.stringify(deskDirect))
    assert.equal(JSON.stringify(brief), JSON.stringify(briefDirect))
    assert.deepEqual(bridge.requests, ['GET /v1/desk/inspect', 'GET /v1/brief/context'])
    // 꺼짐 응답에는 기존 노출이 그대로 있다(이 시험이 바꾸지 않는 기준선).
    assert.ok(leaksIn(desk.content[0].text).includes('로그인 카드 제목'))
  })
}

test('flag on: desk_inspect and egdesk_canvas_context via the single tool hide login/private titles and hosts, mask secrets/PII, and drop other-room cards', async () => {
  const bridge = makeBridge()
  const core = createEgdeskMcpServer({ baseUrl: BASE, env: { EGDESK_LEGACY_TOOL_REDACT: 'on' }, fetchImpl: bridge.fetchImpl, readFile: () => '' })
  const call = await guided(core)
  for (const action of ['desk_inspect', 'egdesk_canvas_context']) {
    const res = await call(action)
    const text = res.content[0].text
    assert.ok(text.startsWith('{\n'), 'keeps the handler\'s pretty JSON form')
    assertNoLegacyLeaks(text)
    const payload = JSON.parse(text)
    const byId = new Map(payload.cards.map(c => [c.cardId, c]))
    for (const id of ['card-lr-auth', 'card-lr-login-url', 'card-lr-private']) {
      assert.equal(byId.get(id)?.title, '', `${id} title emptied`)
      assert.equal(byId.get(id)?.opaque, true, `${id} marked opaque`)
      assert.ok(!byId.get(id)?.host, `${id} host removed`)
    }
    assert.equal(byId.has('card-lr-other'), false, 'other-room card excluded')
    assert.equal(byId.get('card-lr-browser')?.host, CANARY.normalHost)
    assert.match(byId.get('card-lr-secret-kv').title, /password=\[redacted\]/)
    assert.equal(payload.board.id, BOARD_ID)
    if (action === 'desk_inspect') assert.deepEqual(payload.selectedCardIds, ['card-lr-memo'])
    else assert.equal(payload.selectedCardId, null)
  }
})

test('가림 카드의 정보는 지워도 사용자가 닫아야 할 창이 있다는 안내는 남긴다', async () => {
  const bridge = makeBridge()
  let obstruction = 'window-dialog'
  const fetchImpl = (url, init) => new URL(url).pathname === '/v1/desk/inspect'
    ? Response.json({
      ok: true, live: true, opaque: true, ontologyMapObstruction: obstruction,
      note: CANARY.loginTitle, screenEvidence: { source: CANARY.privateTitle, image: true },
      cards: reportCards(bridge.state),
    })
    : bridge.fetchImpl(url, init)
  const core = createEgdeskMcpServer({ baseUrl: BASE, env: { EGDESK_LEGACY_TOOL_REDACT: 'on' }, fetchImpl, readFile: () => '' })
  const call = await guided(core)
  const inspect = async () => {
    const text = (await call('desk_inspect')).content[0].text
    assertNoLegacyLeaks(text)
    const body = JSON.parse(text)
    assert.equal(body.opaque, true)
    assert.equal(body.cards.find(c => c.cardId === 'card-lr-auth').opaque, true)
    return body
  }
  const seen = await inspect()
  assert.equal(seen.visibleCardsRead, false)
  assert.equal(seen.ontologyMapObstruction, obstruction)
  assert.deepEqual(seen.screenEvidence, { source: 'obstructed', image: false })
  assert.match(seen.note, /Firefox 대화상자/)
  obstruction = null
  const restored = await inspect()
  assert.equal(restored.note, undefined)
  assert.equal(restored.screenEvidence, undefined)
})

test('flag on: card read tools via the single tool mask PII in titles (login/private already refused by the reader)', async () => {
  const bridge = makeBridge()
  const core = createEgdeskMcpServer({ baseUrl: BASE, env: { EGDESK_LEGACY_TOOL_REDACT: 'on' }, fetchImpl: bridge.fetchImpl, readFile: () => '' })
  const call = await guided(core)
  const list = await call('egdesk_list_cards')
  assert.ok(!list.isError)
  assert.ok(!list.content[0].text.startsWith('{\n'), 'keeps the reader\'s compact JSON form')
  assertNoLegacyLeaks(list.content[0].text, { expectHost: false })
  const read = await call('egdesk_read_card', { cardId: 'card-lr-secret-pii' })
  const body = JSON.parse(read.content[0].text)
  assert.equal(body.status, 'read')
  assert.deepEqual(leaksIn(read.content[0].text), [])
  assert.ok(body.visibleText.join(' ').includes('본문'))
})

test('negative control: the same leak check fails on unredacted (flag off) responses, and removing the redaction step re-exposes every class', async () => {
  const bridge = makeBridge()
  const core = createEgdeskMcpServer({ baseUrl: BASE, env: {}, fetchImpl: bridge.fetchImpl, readFile: () => '' })
  const call = await guided(core)
  const desk = await call('desk_inspect')
  const brief = await call('egdesk_canvas_context')
  const list = await call('egdesk_list_cards')
  assert.throws(() => assertNoLegacyLeaks(desk.content[0].text), /hidden values must not appear/)
  assert.throws(() => assertNoLegacyLeaks(brief.content[0].text), /hidden values must not appear/)
  assert.throws(() => assertNoLegacyLeaks(list.content[0].text, { expectHost: false }), /hidden values must not appear/)
  assert.deepEqual(leaksIn(desk.content[0].text).sort(), ['다른 방 카드', '로그인 카드 제목', '로그인형 URL 카드 host', '로그인형 URL 카드 제목', '로컬 경로', '사설 카드 host', '사설 카드 제목', '전화번호', '주민번호', '이메일', 'password= 값'].sort())
  assert.deepEqual(leaksIn(list.content[0].text).sort(), ['로컬 경로', '전화번호', '주민번호', '이메일'].sort())
  // 가림 단계를 빼면(같은 응답을 그대로 두면) 아래 분류가 다시 보인다.
  assert.deepEqual(leaksIn(brief.content[0].text).sort(), ['password= 값', '다른 방 카드', '로그인 카드 제목', '로그인형 URL 카드 host', '로그인형 URL 카드 제목', '로컬 경로', '사설 카드 host', '사설 카드 제목', '전화번호', '주민번호', '이메일'].sort())
  // 같은 응답에 가림 단계를 적용하면 노출 0.
  const redacted = redactLegacyToolPayload(JSON.parse(brief.content[0].text), { deskState: bridge.state, roomScoped: true })
  assertNoLegacyLeaks(JSON.stringify(redacted))
})

test('flag on: engine-path custom actions (card list from the engine\'s own reader) get the same text masking without extra bridge reads; off is unchanged', async () => {
  const listed = {
    status: 'ok', readOnly: true, count: 3,
    cards: [
      { cardId: 'card-lr-memo', type: 'memo', title: CANARY.normalTitle, url: null, board: 'LR 합성 보드' },
      { cardId: 'card-lr-browser', type: 'browser', title: CANARY.normalBrowserTitle, url: `https://${CANARY.normalHost}/roadmap`, board: 'LR 합성 보드' },
      { cardId: 'card-lr-secret-pii', type: 'memo', title: `주민번호 ${CANARY.rrn} 연락처 ${CANARY.phone} 메일 ${CANARY.email} ${CANARY.localPath}`, url: null, board: 'LR 합성 보드' },
    ],
  }
  const result = { content: [{ type: 'text', text: JSON.stringify(listed) }] }
  const customActions = [{ action: 'egdesk_list_cards', group: 'card', argsSchema: { type: 'object', properties: {} }, execute: async () => result }]
  const requests = []
  const fetchImpl = async url => { requests.push(new URL(url).pathname); return new Response('{}', { status: 404 }) }
  const getGuidanceContext = async () => ({ reachable: false, visibleCards: [], selectedCards: [] })
  const offCore = createEgdeskMcpServer({ baseUrl: BASE, env: {}, fetchImpl, customActions, getGuidanceContext, readFile: () => '' })
  const off = await (await guided(offCore))('egdesk_list_cards')
  assert.equal(JSON.stringify(off), JSON.stringify(result))
  const onCore = createEgdeskMcpServer({ baseUrl: BASE, env: { EGDESK_LEGACY_TOOL_REDACT: 'on' }, fetchImpl, customActions, getGuidanceContext, readFile: () => '' })
  const on = await (await guided(onCore))('egdesk_list_cards')
  assert.deepEqual(leaksIn(on.content[0].text), [])
  assert.ok(on.content[0].text.includes(CANARY.normalHost))
  assert.equal(JSON.parse(on.content[0].text).count, 3)
  assert.deepEqual(requests, [], 'no bridge request on the engine path')
})

function stdioRoundTrip(start, env, fetchImpl, message) {
  const input = new PassThrough()
  const output = new PassThrough()
  const { bridge } = start({ input, output, env, fetchImpl, baseUrl: BASE })
  return new Promise((resolve, reject) => {
    let buf = ''
    output.on('data', chunk => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl >= 0) {
        bridge.close?.()
        try { resolve(buf.slice(0, nl)) } catch (error) { reject(error) }
      }
    })
    input.write(`${JSON.stringify(message)}\n`)
  })
}

for (const [name, start, tool, direct] of [
  ['egdesk-desk-mcp-stdio', startDeskStdioMcp, 'desk_inspect', fetchImpl => createDeskMcpServer({ baseUrl: BASE, env: {}, fetchImpl })],
  ['egdesk-brief-mcp-stdio', startBriefStdioMcp, 'egdesk_canvas_context', fetchImpl => createBriefMcpServer({ baseUrl: BASE, env: {}, fetchImpl })],
]) {
  test(`old ${name}: off output equals the handler's reply byte for byte; on output hides the same classes`, async () => {
    const message = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: tool, arguments: {} } }
    const ref = makeBridge()
    const expected = JSON.stringify(await direct(ref.fetchImpl).handleMessage(message))
    for (const env of [{}, { EGDESK_LEGACY_TOOL_REDACT: 'off' }]) {
      const bridge = makeBridge()
      const line = await stdioRoundTrip(start, env, bridge.fetchImpl, message)
      assert.equal(line, expected)
      assert.equal(bridge.requests.includes('GET /v1/desk/current'), false)
    }
    const bridge = makeBridge()
    const line = await stdioRoundTrip(start, { EGDESK_LEGACY_TOOL_REDACT: 'on' }, bridge.fetchImpl, message)
    const reply = JSON.parse(line)
    assert.equal(reply.id, 7)
    assertNoLegacyLeaks(reply.result.content[0].text)
    // tools/list 같은 다른 메서드는 켜짐이어도 그대로다.
    const listMsg = { jsonrpc: '2.0', id: 8, method: 'tools/list', params: {} }
    const listRef = JSON.stringify(await direct(makeBridge().fetchImpl).handleMessage(listMsg))
    assert.equal(await stdioRoundTrip(start, { EGDESK_LEGACY_TOOL_REDACT: 'on' }, makeBridge().fetchImpl, listMsg), listRef)
  })
}

test('room scope falls back safely: when the desk state cannot be read, no card is dropped for lack of a board and login/private marks in the reply still hide', () => {
  const payload = {
    ok: true,
    board: { id: BOARD_ID, title: 'LR 합성 보드' },
    cards: [
      { cardId: 'a', kind: 'memo', title: CANARY.normalTitle },
      { cardId: 'b', kind: 'browser', title: CANARY.loginTitle, host: CANARY.loginHost, authRole: true },
    ],
  }
  const out = redactLegacyToolPayload(payload, { deskState: null, roomScoped: true })
  assert.equal(out.cards.length, 2)
  assert.equal(out.cards[0].title, CANARY.normalTitle)
  assert.equal(out.cards[1].title, '')
  assert.equal(out.cards[1].host, null)
})

test('agy engine path (card MCP server + single-tool wrapper): off equals the reader reply byte for byte; on masks PII in titles, login/private stay refused', async () => {
  const state = deskStateFixture()
  const makeReader = () => createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state }) }) })
  const ctx = { boardId: BOARD_ID }
  const call = (server, id, args, nonce) => server.handleRpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'egdesk', arguments: args } }, ctx, nonce)
  const plain = createAntigravityCardMcpServer({ cardReader: makeReader() })
  const direct = await plain.handleRpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }, ctx, null)
  assert.ok(Array.isArray(JSON.parse(direct.result.content[0].text).cards))
  const results = {}
  for (const [label, env] of [['off', {}], ['on', { EGDESK_LEGACY_TOOL_REDACT: 'on' }]]) {
    const wrapper = createAntigravitySingleToolRpcWrapper({ port: 39901, env, fetchImpl: async () => { throw new Error('bridge not used') }, readFile: () => '' })
    const server = createAntigravityCardMcpServer({ cardReader: makeReader(), rpcWrapper: wrapper.rpcWrapper })
    const g = await call(server, 1, {}, `nonce-${label}`)
    const token = JSON.parse(g.result.content[0].text).sessionToken
    const list = await call(server, 2, { action: 'egdesk_list_cards', args: {}, sessionToken: token }, `nonce-${label}`)
    const readAuth = await call(server, 3, { action: 'egdesk_read_card', args: { cardId: 'card-lr-auth' }, sessionToken: token }, `nonce-${label}`)
    results[label] = { list: list.result, readAuth: readAuth.result }
  }
  assert.equal(JSON.stringify(results.off.list), JSON.stringify(direct.result))
  assert.deepEqual(leaksIn(results.off.list.content[0].text).sort(), ['로컬 경로', '전화번호', '주민번호', '이메일'].sort())
  assertNoLegacyLeaks(results.on.list.content[0].text, { expectHost: false })
  assert.equal(JSON.parse(results.on.list.content[0].text).cards.some(c => c.cardId === 'card-lr-other'), false)
  for (const label of ['off', 'on']) assert.equal(JSON.parse(results[label].readAuth.content[0].text).status, 'refused')
})

function makeGraphInspectBridge() {
  const base = makeBridge()
  const state = base.state
  const board = { id: BOARD_ID, title: 'LR 합성 보드' }
  const frames = [
    { id: 'frame-lr-normal', subjectId: 'subj:roadmap', label: '로드맵 프레임', cardIds: ['card-lr-memo', 'card-lr-browser'] },
    {
      id: 'frame-lr-mixed',
      subjectId: `subj:${CANARY.localPath}`,
      label: `비밀 password=${CANARY.kvSecret} 메일 ${CANARY.email} 프레임`,
      cardIds: ['card-lr-memo', 'card-lr-other'],
    },
    { id: 'frame-lr-other-cards', subjectId: 'subj:other-room', label: '다른 방 카드 프레임 LR-OTHERFRAME-LABEL', cardIds: ['card-lr-other'] },
    { id: 'frame-lr-other-board', boardId: OTHER_BOARD_ID, label: '다른 방 보드 프레임 LR-OTHERBOARD-FRAME', cardIds: [] },
  ]
  const connections = [
    { id: 'conn-lr-normal', from: 'card-lr-memo', to: 'card-lr-browser', label: '정상 전달물' },
    { id: 'conn-lr-pii', from: 'card-lr-memo', to: 'card-lr-browser', label: `연락처 ${CANARY.phone} 주민번호 ${CANARY.rrn}` },
    { id: 'conn-lr-other-card', from: 'card-lr-memo', to: 'card-lr-other', label: '다른 방 카드 연결 LR-OTHERCONN-LABEL' },
    { id: 'conn-lr-other-frame', from: 'frame:frame-lr-other-cards', to: 'card-lr-memo', label: '다른 방 프레임 연결 LR-OTHERFRAME-CONN' },
    { id: 'conn-lr-other-board', boardId: OTHER_BOARD_ID, from: 'card-lr-memo', to: 'card-lr-browser', label: '다른 방 보드 연결 LR-OTHERBOARD-CONN' },
  ]
  const connectors = [
    { id: 'ctr-lr-normal', from: { kind: 'card', id: 'card-lr-memo', side: 'right' }, to: { kind: 'card', id: 'card-lr-browser', side: 'left' }, label: '정상 커넥터' },
    {
      id: 'ctr-lr-pii',
      from: { kind: 'card', id: 'card-lr-memo', side: 'right' },
      to: { kind: 'frame', id: 'frame-lr-normal', side: 'left' },
      label: `경로 ${CANARY.localPath} password=${CANARY.kvSecret}`,
    },
    { id: 'ctr-lr-other-card', from: { kind: 'card', id: 'card-lr-memo', side: 'right' }, to: { kind: 'card', id: 'card-lr-other', side: 'left' }, label: '다른 방 커넥터 LR-OTHERCTR-LABEL' },
    { id: 'ctr-lr-other-frame', from: { kind: 'frame', id: 'frame-lr-other-cards', side: 'right' }, to: { kind: 'card', id: 'card-lr-memo', side: 'left' }, label: '다른 방 프레임 커넥터 LR-OTHERFRAME-CTR' },
  ]
  const inspectPayload = {
    ok: true,
    available: true,
    board,
    cards: reportCards(state),
    frames,
    connections,
    connectors,
    capturedAt: 1797000000000,
    live: true,
    selectedCardIds: ['card-lr-memo', 'card-lr-other'],
    selectedFrameIds: ['frame-lr-normal', 'frame-lr-other-cards'],
  }
  const requests = []
  const fetchImpl = async (url, init = {}) => {
    const { pathname } = new URL(url)
    requests.push(`${init.method || 'GET'} ${pathname}`)
    if (pathname === '/v1/desk/inspect') {
      return new Response(JSON.stringify(inspectPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return base.fetchImpl(url, init)
  }
  return { fetchImpl, requests, state, inspectPayload }
}

function graphLeaksIn(text) {
  const found = [...leaksIn(text)]
  const extra = {
    '다른 방 카드 프레임 라벨': 'LR-OTHERFRAME-LABEL',
    '다른 방 보드 프레임 라벨': 'LR-OTHERBOARD-FRAME',
    '다른 방 카드 연결 라벨': 'LR-OTHERCONN-LABEL',
    '다른 방 프레임 연결 라벨': 'LR-OTHERFRAME-CONN',
    '다른 방 보드 연결 라벨': 'LR-OTHERBOARD-CONN',
    '다른 방 카드 커넥터 라벨': 'LR-OTHERCTR-LABEL',
    '다른 방 프레임 커넥터 라벨': 'LR-OTHERFRAME-CTR',
    '다른 방 카드 id': 'card-lr-other',
    '다른 방 프레임 id': 'frame-lr-other-cards',
    '다른 방 보드 프레임 id': 'frame-lr-other-board',
  }
  for (const [label, needle] of Object.entries(extra)) {
    if (text.includes(needle)) found.push(label)
  }
  return found
}

function assertNoGraphLeaks(text) {
  assert.deepEqual(graphLeaksIn(text), [], 'graph hidden values must not appear')
  assertNoLegacyLeaks(text)
  assert.ok(text.includes('로드맵 프레임'), 'normal frame label stays visible')
  assert.ok(text.includes('정상 전달물'), 'normal connection label stays visible')
  assert.ok(text.includes('정상 커넥터'), 'normal connector label stays visible')
}

test('R5 frames & connections/connectors: flag off is byte-identical; flag on redacts labels and drops out-of-room frames, connections, connectors, and cardIds (single tool + old desk stdio) with negative control', async () => {
  // 1) 꺼짐(unset / off): 바이트 동일 유지 + 추가 브리지 요청 없음
  for (const offEnv of [{}, { EGDESK_LEGACY_TOOL_REDACT: 'off' }]) {
    const bridge = makeGraphInspectBridge()
    const direct = makeGraphInspectBridge()
    const core = createEgdeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: bridge.fetchImpl, readFile: () => '' })
    const call = await guided(core)
    bridge.requests.length = 0
    const res = await call('desk_inspect')
    const expected = await createDeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: direct.fetchImpl }).callTool('desk_inspect', {})
    assert.equal(JSON.stringify(res), JSON.stringify(expected))
    assert.deepEqual(bridge.requests, ['GET /v1/desk/inspect'])

    // 음성 대조: 가림이 없는(꺼짐) 응답에 같은 검사기를 대면 실패한다.
    assert.throws(() => assertNoGraphLeaks(res.content[0].text), /graph hidden values must not appear/)
    const offLeaks = graphLeaksIn(res.content[0].text)
    for (const cls of [
      '다른 방 카드 프레임 라벨', '다른 방 보드 프레임 라벨',
      '다른 방 카드 연결 라벨', '다른 방 프레임 연결 라벨', '다른 방 보드 연결 라벨',
      '다른 방 카드 커넥터 라벨', '다른 방 프레임 커넥터 라벨',
      '다른 방 카드 id', '다른 방 프레임 id', '다른 방 보드 프레임 id',
    ]) {
      assert.ok(offLeaks.includes(cls), `negative control must detect ${cls}`)
    }
  }

  // 2) 켜짐(단일 도구 desk_inspect): frames·connections·connectors 가림 + 방 범위 적용
  const onBridge = makeGraphInspectBridge()
  const onCore = createEgdeskMcpServer({ baseUrl: BASE, env: { EGDESK_LEGACY_TOOL_REDACT: 'on' }, fetchImpl: onBridge.fetchImpl, readFile: () => '' })
  const onCall = await guided(onCore)
  const onRes = await onCall('desk_inspect')
  const onText = onRes.content[0].text
  assertNoGraphLeaks(onText)

  const payload = JSON.parse(onText)
  assert.deepEqual(payload.frames.map(f => f.id), ['frame-lr-normal', 'frame-lr-mixed'])
  const mixed = payload.frames.find(f => f.id === 'frame-lr-mixed')
  assert.deepEqual(mixed.cardIds, ['card-lr-memo'])
  assert.match(mixed.label, /password=\[redacted\]/)
  assert.equal(mixed.label.includes(CANARY.email), false)
  assert.equal(mixed.subjectId.includes(CANARY.localPath), false)

  assert.deepEqual(payload.connections.map(c => c.id), ['conn-lr-normal', 'conn-lr-pii'])
  assert.deepEqual(payload.connectors.map(c => c.id), ['ctr-lr-normal', 'ctr-lr-pii'])
  assert.deepEqual(payload.selectedFrameIds, ['frame-lr-normal'])

  // 3) 켜짐(옛 egdesk-desk-mcp-stdio): 같은 규칙 적용
  const msg = { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'desk_inspect', arguments: {} } }
  const stdioOffLine = await stdioRoundTrip(startDeskStdioMcp, {}, makeGraphInspectBridge().fetchImpl, msg)
  const directStdioRef = JSON.stringify(await createDeskMcpServer({ baseUrl: BASE, env: {}, fetchImpl: makeGraphInspectBridge().fetchImpl }).handleMessage(msg))
  assert.equal(stdioOffLine, directStdioRef)

  const stdioOnLine = await stdioRoundTrip(startDeskStdioMcp, { EGDESK_LEGACY_TOOL_REDACT: 'on' }, makeGraphInspectBridge().fetchImpl, msg)
  const stdioOnText = JSON.parse(stdioOnLine).result.content[0].text
  assertNoGraphLeaks(stdioOnText)
})

test('R5 frames & connections: unknown current board drops board-marked frames/connections and card-linked items; deskState fallback still masks labels', () => {
  const deskState = {
    cards: [
      { id: 'c-marked', type: 'memo', boardId: 'board-x', title: '표시 있는 카드' },
      { id: 'c-free', type: 'memo', title: '표시 없는 카드' },
    ],
  }
  const payload = {
    ok: true,
    cards: [
      { cardId: 'c-marked', kind: 'memo', title: '표시 있는 카드' },
      { cardId: 'c-free', kind: 'memo', title: '표시 없는 카드' },
    ],
    frames: [
      { id: 'f-marked', label: '표시 있는 프레임', cardIds: ['c-marked'] },
      { id: 'f-free', label: `표시 없는 프레임 password=${CANARY.kvSecret}`, cardIds: ['c-free'] },
    ],
    connections: [
      { id: 'cn-marked', from: 'c-free', to: 'c-marked', label: '표시 있는 연결' },
      { id: 'cn-free', from: 'c-free', to: 'c-free', label: `표시 없는 연결 ${CANARY.email}` },
    ],
  }
  const out = redactLegacyToolPayload(payload, { deskState, roomScoped: true })
  assert.deepEqual(out.frames.map(f => f.id), ['f-free'])
  assert.deepEqual(out.connections.map(c => c.id), ['cn-free'])
  assert.equal(JSON.stringify(out).includes(CANARY.kvSecret), false)
  assert.equal(JSON.stringify(out).includes(CANARY.email), false)
  assert.equal(JSON.stringify(out).includes('c-marked'), false)

  // deskState 를 못 읽은 폴백에서도 라벨의 비밀/PII 는 여전히 가려진다.
  const fallback = redactLegacyToolPayload(payload, { deskState: null, roomScoped: true })
  assert.equal(fallback.frames.length, 2)
  assert.equal(JSON.stringify(fallback).includes(CANARY.kvSecret), false)
  assert.equal(JSON.stringify(fallback).includes(CANARY.email), false)
})

function makeFailingSourcesBridge({ deskCurrentMode = '503', screenSnapshotMode = '404' } = {}) {
  const base = makeGraphInspectBridge()
  const requests = []
  const handleMode = (mode, okPayload) => {
    if (mode === 'ok') return new Response(JSON.stringify(okPayload), { status: 200, headers: { 'content-type': 'application/json' } })
    if (mode === 'null-state') return new Response(JSON.stringify({ ok: true, state: null }), { status: 200, headers: { 'content-type': 'application/json' } })
    if (mode === '503') return new Response(JSON.stringify({ ok: false, error: 'desk store unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } })
    if (mode === '500') return new Response(JSON.stringify({ ok: false, error: 'internal error' }), { status: 500, headers: { 'content-type': 'application/json' } })
    if (mode === '404') return new Response(JSON.stringify({ ok: false, error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })
    if (mode === 'network') throw new TypeError('fetch failed')
    throw new Error(`unknown mode: ${mode}`)
  }
  const fetchImpl = async (url, init = {}) => {
    const { pathname } = new URL(url)
    requests.push(`${init.method || 'GET'} ${pathname}`)
    if (pathname === '/v1/desk/current') return handleMode(deskCurrentMode, { ok: true, state: base.state })
    if (pathname === '/v1/screen/snapshot') return handleMode(screenSnapshotMode, { snapshot: { activeBoard: 'LR 합성 보드', windows: [] } })
    return base.fetchImpl(url, init)
  }
  return { fetchImpl, requests, state: base.state }
}

function assertFailClosedPayload(text, { expectCards = true } = {}) {
  const payload = JSON.parse(text)
  assert.deepEqual(leaksIn(text), [], 'no hidden values may leak on source read failure')
  assert.equal(text.includes(CANARY.normalTitle), false, 'normal memo title must be emptied on source read failure')
  assert.equal(text.includes(CANARY.normalBrowserTitle), false, 'normal browser title must be emptied on source read failure')
  assert.equal(text.includes(CANARY.normalHost), false, 'normal browser host must be emptied on source read failure')
  if (expectCards) {
    assert.ok(Array.isArray(payload.cards) && payload.cards.length > 0, 'cards list preserved with redacted entries')
  }
  if (Array.isArray(payload.cards)) {
    for (const card of payload.cards) {
      assert.equal(card.opaque, true, `${card.cardId || card.id} marked opaque`)
      if (Object.hasOwn(card, 'title')) assert.equal(card.title, '', `${card.cardId || card.id} title emptied`)
      for (const key of ['host', 'url', 'uri', 'path', 'lastObservedUrl']) {
        if (Object.hasOwn(card, key)) assert.equal(card[key], null, `${card.cardId || card.id} ${key} nulled`)
      }
      if (Object.hasOwn(card, 'visibleText')) assert.deepEqual(card.visibleText, [], `${card.cardId || card.id} visibleText emptied`)
    }
  }
  if (Array.isArray(payload.frames)) {
    for (const frame of payload.frames) {
      assert.equal(frame.opaque, true, `${frame.id} frame marked opaque`)
      for (const key of ['label', 'title', 'name', 'subjectId', 'description']) {
        if (Object.hasOwn(frame, key)) assert.equal(frame[key], '', `${frame.id} ${key} emptied`)
      }
    }
  }
  for (const listKey of ['connections', 'connectors']) {
    if (Array.isArray(payload[listKey])) {
      for (const conn of payload[listKey]) {
        assert.equal(conn.opaque, true, `${conn.id} ${listKey} marked opaque`)
        for (const key of ['label', 'title', 'name', 'subjectId', 'description']) {
          if (Object.hasOwn(conn, key)) assert.equal(conn[key], '', `${conn.id} ${key} emptied`)
        }
      }
    }
  }
}

test('R5-L4 fail-closed: when bridge source read fails under EGDESK_LEGACY_TOOL_REDACT=on, host/url/title are emptied across single tool and old stdio servers (flag off stays byte-identical)', async () => {
  // 1) 음성 대조(플래그 꺼짐 unset/off): 브리지 출처 읽기 실패와 무관하게 기존 응답과 바이트 동일, 추가 요청 0, 원본 노출 그대로.
  for (const offEnv of [{}, { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'off' }]) {
    const bridge = makeFailingSourcesBridge({ deskCurrentMode: '503', screenSnapshotMode: '404' })
    const direct = makeFailingSourcesBridge({ deskCurrentMode: '503', screenSnapshotMode: '404' })
    const core = createEgdeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: bridge.fetchImpl, readFile: () => '' })
    const call = await guided(core)
    bridge.requests.length = 0
    const desk = await call('desk_inspect')
    const brief = await call('egdesk_canvas_context')
    const deskDirect = await createDeskMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: direct.fetchImpl }).callTool('desk_inspect', {})
    const briefDirect = await createBriefMcpServer({ baseUrl: BASE, env: offEnv, fetchImpl: direct.fetchImpl }).callTool('egdesk_canvas_context', {})
    assert.equal(JSON.stringify(desk), JSON.stringify(deskDirect))
    assert.equal(JSON.stringify(brief), JSON.stringify(briefDirect))
    assert.deepEqual(bridge.requests, ['GET /v1/desk/inspect', 'GET /v1/brief/context'])
    // 같은 닫힌 검사기를 꺼짐(원본) 응답에 대면 실패한다.
    assert.throws(() => assertFailClosedPayload(desk.content[0].text))
    assert.throws(() => assertFailClosedPayload(brief.content[0].text))
  }

  // 2) 켜짐: 여러 읽기 실패 양상(503, 네트워크 오류, state:null, screen/snapshot 500) 모두 닫힌 쪽으로 host·url·제목 비움.
  for (const scenario of [
    { label: 'desk 503 + screen 404', deskCurrentMode: '503', screenSnapshotMode: '404' },
    { label: 'desk network + screen network', deskCurrentMode: 'network', screenSnapshotMode: 'network' },
    { label: 'desk null-state + screen 404', deskCurrentMode: 'null-state', screenSnapshotMode: '404' },
    { label: 'desk ok + screen 500', deskCurrentMode: 'ok', screenSnapshotMode: '500' },
  ]) {
    const bridge = makeFailingSourcesBridge(scenario)
    const core = createEgdeskMcpServer({ baseUrl: BASE, env: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, fetchImpl: bridge.fetchImpl, readFile: () => '' })
    const call = await guided(core)

    for (const action of ['desk_inspect', 'egdesk_canvas_context', 'egdesk_list_cards']) {
      const res = await call(action)
      assert.ok(!res.isError, `${scenario.label} ${action} should succeed with fail-closed redaction`)
      assertFailClosedPayload(res.content[0].text, {
        expectCards: action !== 'egdesk_list_cards' || scenario.deskCurrentMode === 'ok',
      })
    }

    // 옛 stdio 서버(desk/brief)도 동일하게 닫힌 쪽으로 비운다.
    for (const [start, tool] of [
      [startDeskStdioMcp, 'desk_inspect'],
      [startBriefStdioMcp, 'egdesk_canvas_context'],
    ]) {
      const msg = { jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: tool, arguments: {} } }
      const onLine = await stdioRoundTrip(start, { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, makeFailingSourcesBridge(scenario).fetchImpl, msg)
      assertFailClosedPayload(JSON.parse(onLine).result.content[0].text)
    }
  }
})

test('BRIDGE_COMPOSITION registers EGDESK_SINGLE_TOOL_MCP and EGDESK_LEGACY_TOOL_REDACT in notReproduced.flags', () => {
  for (const flag of [EGDESK_SINGLE_TOOL_MCP_FLAG, EGDESK_LEGACY_TOOL_REDACT_FLAG]) {
    assert.ok(BRIDGE_COMPOSITION.notReproduced.flags.includes(flag), `${flag} must be listed in BRIDGE_COMPOSITION.notReproduced.flags`)
    assert.equal(BRIDGE_COMPOSITION.notReproduced.flags.filter(f => f === flag).length, 1, `${flag} must appear exactly once`)
  }
})

// Round 20261215 R9FIX M1 (임시 이름: makeExternalCardFetch and the case labels below). R9 review M1: with EGDESK_LEGACY_TOOL_REDACT on, the card
// actions of the external card MCP forwarder (EGDESK_CARD_MCP_URL + NONCE) and of an injected cardServer/cardReader were judged on a desk
// snapshot that path never reads (sourceReadFailed stayed false), so a 503 bridge let card titles and hosts out. Now they fail closed like R5-L4.
const CARD_MCP_PORT = 39902
function makeExternalCardFetch(bridge, server) {
  const cardCalls = []
  const fetchImpl = async (url, init = {}) => {
    if (new URL(url).port === String(CARD_MCP_PORT)) {
      const message = JSON.parse(init.body)
      cardCalls.push(message.params?.name)
      const reply = await server.handleRpc(message, { boardId: BOARD_ID }, null)
      return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return bridge.fetchImpl(url, init)
  }
  return { fetchImpl, cardCalls }
}

test('R9FIX M1: external card forwarder and injected cardServer/cardReader fail closed on a 503 bridge under EGDESK_LEGACY_TOOL_REDACT=on (flag off stays byte-identical, engine path unchanged)', async () => {
  const state = deskStateFixture()
  const makeReader = () => createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state }) }) })
  const cases = [
    { label: 'injected cardReader', make: env => { const bridge = makeFailingSourcesBridge(); return { bridge, fetchImpl: bridge.fetchImpl, opts: { cardReader: makeReader() }, env, ctx: {} } } },
    { label: 'injected cardServer', make: env => { const bridge = makeFailingSourcesBridge(); return { bridge, fetchImpl: bridge.fetchImpl, opts: { cardServer: createAntigravityCardMcpServer({ cardReader: makeReader() }) }, env, ctx: {} } } },
    { label: 'external card MCP forwarder', make: env => {
      const bridge = makeFailingSourcesBridge()
      const ext = makeExternalCardFetch(bridge, createAntigravityCardMcpServer({ cardReader: makeReader() }))
      return { bridge, fetchImpl: ext.fetchImpl, ext, opts: {}, env: { ...env, EGDESK_CARD_MCP_URL: `http://127.0.0.1:${CARD_MCP_PORT}/mcp`, EGDESK_CARD_MCP_NONCE: 'r9fix-m1-nonce' }, ctx: { boardId: BOARD_ID } }
    } },
  ]
  for (const { label, make } of cases) {
    // 1) 음성 대조(꺼짐 unset/off): 같은 카드 서버의 직접 응답과 바이트 동일, 브리지 출처 요청 0, 닫힌 검사기는 이 응답에서 실패한다.
    for (const offEnv of [{}, { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'off' }]) {
      const w = make(offEnv)
      const core = createEgdeskMcpServer({ baseUrl: BASE, env: w.env, fetchImpl: w.fetchImpl, readFile: () => '', ...w.opts })
      const call = await guided(core)
      w.bridge.requests.length = 0
      const list = await call('egdesk_list_cards')
      const direct = await createAntigravityCardMcpServer({ cardReader: makeReader() }).handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }, w.ctx, null)
      assert.equal(JSON.stringify(list), JSON.stringify(direct.result), `${label} off: byte-identical to the card server reply`)
      assert.deepEqual(w.bridge.requests, [], `${label} off: no bridge source read`)
      if (w.ext) assert.deepEqual(w.ext.cardCalls, ['egdesk_list_cards'], `${label} off: the call went through the forwarder`)
      assert.ok(list.content[0].text.includes(CANARY.normalTitle), `${label} off: the normal title is there (what fail-closed must hide)`)
      assert.throws(() => assertFailClosedPayload(list.content[0].text))
    }

    // 2) 켜짐 + 브리지 /v1/desk/current 503: 카드 제목·host·url 을 비운다(닫힌 쪽). 출처는 가림이 직접 읽는다(요청 2개).
    const w = make({ [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' })
    const core = createEgdeskMcpServer({ baseUrl: BASE, env: w.env, fetchImpl: w.fetchImpl, readFile: () => '', ...w.opts })
    const call = await guided(core)
    w.bridge.requests.length = 0
    const list = await call('egdesk_list_cards')
    assert.ok(!list.isError, `${label} on: succeeds with fail-closed redaction`)
    assertFailClosedPayload(list.content[0].text)
    assert.deepEqual(w.bridge.requests.slice().sort(), ['GET /v1/desk/current', 'GET /v1/screen/snapshot'], `${label} on: the redactor read the sources itself`)
    if (w.ext) assert.deepEqual(w.ext.cardCalls, ['egdesk_list_cards'])
    const read = await call('egdesk_read_card', { cardId: 'card-lr-browser' })
    const readText = read.content[0].text
    assert.equal(readText.includes(CANARY.normalBrowserTitle), false, `${label} on: read_card title emptied on source read failure`)
    assert.equal(readText.includes(CANARY.normalHost), false, `${label} on: read_card host emptied on source read failure`)

    // 3) 켜짐 + 출처를 읽을 수 있으면 지금처럼 일반 카드 제목은 보이고 숨길 값만 가린다(빈 응답으로 통과하지 않음).
    const okBridge = makeFailingSourcesBridge({ deskCurrentMode: 'ok', screenSnapshotMode: '404' })
    const okFetch = w.ext ? makeExternalCardFetch(okBridge, createAntigravityCardMcpServer({ cardReader: makeReader() })).fetchImpl : okBridge.fetchImpl
    const okOpts = w.ext ? {} : (w.opts.cardReader ? { cardReader: makeReader() } : { cardServer: createAntigravityCardMcpServer({ cardReader: makeReader() }) })
    const okCall = await guided(createEgdeskMcpServer({ baseUrl: BASE, env: w.env, fetchImpl: okFetch, readFile: () => '', ...okOpts }))
    assertNoLegacyLeaks((await okCall('egdesk_list_cards')).content[0].text, { expectHost: false })
  }

  // 4) 엔진 경로(customActions)는 그대로: 켜짐에서도 브리지를 읽지 않고(503 이어도) 응답 안의 표시로만 가린다.
  const engineFetches = []
  const wrapper = createAntigravitySingleToolRpcWrapper({ port: 39901, env: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, fetchImpl: async url => { engineFetches.push(String(url)); return makeFailingSourcesBridge().fetchImpl(url) }, readFile: () => '' })
  const engine = createAntigravityCardMcpServer({ cardReader: makeReader(), rpcWrapper: wrapper.rpcWrapper })
  const ecall = (id, args) => engine.handleRpc({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'egdesk', arguments: args } }, { boardId: BOARD_ID }, 'nonce-r9fix')
  const token = JSON.parse((await ecall(1, {})).result.content[0].text).sessionToken
  const elist = await ecall(2, { action: 'egdesk_list_cards', args: {}, sessionToken: token })
  assertNoLegacyLeaks(elist.result.content[0].text, { expectHost: false })
  assert.equal(engineFetches.filter(u => /\/v1\/(desk\/current|screen\/snapshot)/.test(u)).length, 0, 'engine path reads no bridge source')
})
