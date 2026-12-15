// 임시 이름: agy 엔진 EGDESK_SINGLE_TOOL_MCP=off 경로(카드 MCP 서버 직접 사용)의
// 기존 도구 응답 가림 플래그(EGDESK_LEGACY_TOOL_REDACT, 임시 이름, 기본 꺼짐) 시험.
// - 꺼짐(미설정·off): createAntigravityBridgeWiring + 카드 MCP 서버 응답이 기존 서버와 바이트 단위로 같고, 추가 브리지 요청이 없다.
// - 켜짐: egdesk-mcp-core.mjs 의 기존 가림(createLegacyToolRedactor / sanitizeGuidanceText / isOpaqueCardEntry /
//   sanitizePublicCardHost / collectOpaqueCardIds)을 재사용해 로그인·사설 카드 제목·host/url, password= 값,
//   주민번호·전화·이메일, 로컬 경로, 다른 보드 카드 노출 0 + 대조군 일반 제목·host 유지.
// - 음성 대조: 같은 검사기를 꺼짐 응답에 대면 실패한다(빈 응답으로 통과하지 않음).
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'

import { EngineRegistry } from './engine-registry.mjs'
import { createAntigravityBridgeWiring } from './antigravity-engine-bridge.mjs'
import {
  ANTIGRAVITY_CARD_MCP_HEADER,
  ANTIGRAVITY_CARD_MCP_SERVER_NAME,
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'
import { attachStdioMcpBridge, createHttpMcpForwarder } from './antigravity-card-mcp-stdio.mjs'
import {
  EGDESK_LEGACY_TOOL_REDACT_FLAG,
  EGDESK_SINGLE_TOOL_MCP_FLAG,
} from './egdesk-mcp-core.mjs'

const BOARD_ID = 'agenda-lr2'
const OTHER_BOARD_ID = 'agenda-lr2-other'
const CANARY = Object.freeze({
  normalTitle: '분기 로드맵 메모',
  normalBrowserTitle: 'Roadmap Docs',
  normalHost: 'docs.example.com',
  loginTitle: 'Google Login LR2-LOGIN-TITLE',
  loginHost: 'accounts.google.com',
  loginUrlTitle: 'Bank Portal LR2-LOGINURL-TITLE',
  loginUrlHost: 'bank.example.com',
  privateTitle: 'Private Research LR2-PRIVATE-TITLE',
  privateHost: 'private.example.org',
  screenOpaqueTitle: 'Screen Hidden LR2-SCREEN-TITLE',
  screenOpaqueHost: 'secret-screen.example.net',
  kvSecret: 'Lr2KvSecretCANARY88',
  rrn: '900101-1234567',
  phone: '010-1234-5678',
  email: 'lr2.canary@example.com',
  localPath: '/Users/someone/lr2-private-dir/notes.txt',
  otherBoardTitle: '다른 보드 메모 LR2-OTHERBOARD-TITLE',
})

function deskStateFixture() {
  const memo = (id, title, extra = {}) => ({
    id,
    type: 'memo',
    title,
    boardId: BOARD_ID,
    sourceRef: null,
    runtimeState: { title, text: `${title} 본문` },
    ...extra,
  })
  const browser = (id, title, uri, extra = {}, rtExtra = {}) => ({
    id,
    type: 'browser',
    title,
    boardId: BOARD_ID,
    sourceRef: { uri, title },
    runtimeState: { uri, title, visibleText: `${title} 본문`, ...rtExtra },
    ...extra,
  })
  const cards = [
    memo('card-lr2-memo', CANARY.normalTitle),
    browser('card-lr2-browser', CANARY.normalBrowserTitle, `https://${CANARY.normalHost}/roadmap`),
    browser('card-lr2-auth', CANARY.loginTitle, `https://${CANARY.loginHost}/signin/v2/identifier`, { authRole: true }),
    browser('card-lr2-login-url', CANARY.loginUrlTitle, `https://${CANARY.loginUrlHost}/login?token=LR2-URLTOKEN-1`),
    browser('card-lr2-private', CANARY.privateTitle, `https://${CANARY.privateHost}/lr2-private-path`, {}, { privateBrowsing: true }),
    memo('card-lr2-secret-kv', `접속 정보 password=${CANARY.kvSecret} 메모`),
    memo('card-lr2-secret-pii', `주민번호 ${CANARY.rrn} 연락처 ${CANARY.phone} 메일 ${CANARY.email}`),
    memo('card-lr2-secret-path', `작업 폴더 ${CANARY.localPath} 확인`),
    {
      id: 'card-lr2-other',
      type: 'memo',
      title: CANARY.otherBoardTitle,
      boardId: OTHER_BOARD_ID,
      sourceRef: null,
      runtimeState: { title: CANARY.otherBoardTitle, text: '다른 보드 본문' },
    },
  ]
  return {
    version: 1,
    desk: { activeAgendaId: BOARD_ID, activeCardId: 'card-lr2-memo' },
    agenda: { id: BOARD_ID, title: 'LR2 합성 보드', memberCardIds: cards.filter(c => c.boardId === BOARD_ID).map(c => c.id) },
    activeBoardId: BOARD_ID,
    cards,
  }
}

function leaksIn(text) {
  const found = []
  const hidden = {
    '로그인 카드 제목': CANARY.loginTitle,
    '로그인 카드 host': CANARY.loginHost,
    '로그인형 URL 카드 제목': CANARY.loginUrlTitle,
    '로그인형 URL 카드 host': CANARY.loginUrlHost,
    '사설 카드 제목': CANARY.privateTitle,
    '사설 카드 host': CANARY.privateHost,
    '화면 가림 카드 제목': CANARY.screenOpaqueTitle,
    '화면 가림 카드 host': CANARY.screenOpaqueHost,
    'password= 값': CANARY.kvSecret,
    '주민번호': CANARY.rrn,
    '전화번호': CANARY.phone,
    '이메일': CANARY.email,
    '로컬 경로': CANARY.localPath,
    '다른 방 카드': CANARY.otherBoardTitle,
  }
  for (const [label, value] of Object.entries(hidden)) {
    if (text.includes(value)) found.push(label)
  }
  return found
}

function assertNoCardLeaks(text, { expectHost = true } = {}) {
  assert.deepEqual(leaksIn(text), [], 'hidden values must not appear')
  assert.ok(text.includes(CANARY.normalTitle), 'normal memo title stays visible')
  assert.ok(text.includes(CANARY.normalBrowserTitle), 'normal browser title stays visible')
  if (expectHost) assert.ok(text.includes(CANARY.normalHost), 'normal host stays visible')
}

function makeBridgeWiring({
  extraEnv = {},
  state = deskStateFixture(),
  screenSnapshot = null,
  cardReader = null,
  singleToolMcp = false,
  fetchCalls = [],
} = {}) {
  const reg = new EngineRegistry({ defaultEngineId: 'antigravity' })
  const env = {
    EGDESK_ENGINE_ANTIGRAVITY: 'on',
    EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
    [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off',
    ...extraEnv,
  }
  const wiring = createAntigravityBridgeWiring({
    env,
    engineRegistry: reg,
    publicEngines: () => reg.publicEngines(),
    sendJson: () => {},
    probe: async () => ({
      installed: true,
      version: '1.5.24',
      versionStatus: 'supported',
      auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
      models: [],
    }),
    getDeskStore: () => ({ current: () => ({ state }) }),
    getScreenSnapshot: () => screenSnapshot,
    ...(cardReader ? { cardReader } : {}),
    singleToolMcp,
    fetchImpl: async url => {
      fetchCalls.push(String(url))
      throw new Error('bridge fetch must not be called on card MCP server path')
    },
  })
  assert.ok(wiring && wiring.mcpServer, 'wiring must create cardMcpServer')
  return wiring
}

for (const [label, extraEnv] of [
  ['unset', {}],
  ['off', { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'off' }],
]) {
  test(`agy EGDESK_SINGLE_TOOL_MCP=off + redact ${label}: responses are byte-identical to plain card MCP server with zero extra bridge fetches`, async t => {
    const state = deskStateFixture()
    const fetchCalls = []
    const wiring = makeBridgeWiring({ extraEnv, state, fetchCalls })
    t.after(() => wiring.dispose())

    assert.equal(wiring.mcpServer.serverName, ANTIGRAVITY_CARD_MCP_SERVER_NAME)
    assert.equal(wiring.mcpServer.singleToolMode, undefined)

    const baseline = createAntigravityCardMcpServer({
      cardReader: createEgdeskReadOnlyCardReader({
        getDeskStore: () => ({ current: () => ({ state }) }),
      }),
    })
    const ctx = { boardId: BOARD_ID }

    const messages = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-memo' } } },
      { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-browser' } } },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-secret-pii' } } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-secret-path' } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-auth' } } },
      { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-other' } } },
      { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-missing' } } },
    ]

    const replies = {}
    for (const msg of messages) {
      const actual = await wiring.mcpServer.handleRpc(msg, ctx, null)
      const expected = await baseline.handleRpc(msg, ctx, null)
      assert.equal(JSON.stringify(actual), JSON.stringify(expected), `message id=${msg.id} must be byte-identical`)
      replies[msg.id] = actual
    }
    assert.deepEqual(fetchCalls, [], 'no bridge HTTP request')

    // 음성 대조: 꺼짐 응답에는 PII·로컬 경로가 그대로 남아 있어 검사기가 반드시 잡아야 한다.
    const listText = replies[2].result.content[0].text
    assert.throws(() => assertNoCardLeaks(listText), /hidden values must not appear/)
    assert.deepEqual(leaksIn(listText).sort(), ['로컬 경로', '이메일', '전화번호', '주민번호'].sort())
    assert.deepEqual(leaksIn(replies[5].result.content[0].text).sort(), ['이메일', '전화번호', '주민번호'].sort())
    assert.deepEqual(leaksIn(replies[6].result.content[0].text), ['로컬 경로'])
  })
}

test('agy EGDESK_SINGLE_TOOL_MCP=off + redact on: 0 leaks across egdesk_list_cards & egdesk_read_card while control group titles/host stay intact', async t => {
  const state = deskStateFixture()
  const fetchCalls = []
  const wiringOff = makeBridgeWiring({ extraEnv: {}, state, fetchCalls })
  const wiringOn = makeBridgeWiring({ extraEnv: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, state, fetchCalls })
  t.after(async () => {
    await wiringOff.dispose()
    await wiringOn.dispose()
  })

  assert.equal(wiringOn.mcpServer.serverName, ANTIGRAVITY_CARD_MCP_SERVER_NAME)
  assert.equal(wiringOn.mcpServer.singleToolMode, undefined)

  const ctx = { boardId: BOARD_ID }

  // tools/list 는 플래그 켜짐이어도 바이트 동일
  const listToolsMsg = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }
  const toolsOff = await wiringOff.mcpServer.handleRpc(listToolsMsg, ctx, null)
  const toolsOn = await wiringOn.mcpServer.handleRpc(listToolsMsg, ctx, null)
  assert.equal(JSON.stringify(toolsOn), JSON.stringify(toolsOff))
  assert.deepEqual(toolsOn.result.tools.map(tool => tool.name), ['egdesk_list_cards', 'egdesk_read_card'])

  // egdesk_list_cards: 노출 0 + 대조군 일반 제목·host 유지 + compact JSON 유지
  const listRes = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } },
    ctx,
    null,
  )
  const listText = listRes.result.content[0].text
  assert.ok(!listText.startsWith('{\n'), 'keeps compact JSON format')
  assertNoCardLeaks(listText, { expectHost: true })
  const listed = JSON.parse(listText)
  const byId = new Map(listed.cards.map(c => [c.cardId, c]))
  for (const opaqueId of ['card-lr2-auth', 'card-lr2-login-url', 'card-lr2-private']) {
    assert.equal(byId.get(opaqueId)?.title, '', `${opaqueId} title emptied`)
    assert.equal(byId.get(opaqueId)?.url, null, `${opaqueId} url cleared`)
    assert.equal(byId.get(opaqueId)?.opaque, true, `${opaqueId} marked opaque`)
  }
  assert.equal(byId.has('card-lr2-other'), false, 'other-board card excluded')
  assert.equal(byId.get('card-lr2-memo')?.title, CANARY.normalTitle)
  assert.equal(byId.get('card-lr2-browser')?.title, CANARY.normalBrowserTitle)
  assert.equal(byId.get('card-lr2-browser')?.url, `https://${CANARY.normalHost}/roadmap`)

  // egdesk_read_card: 일반 카드 대조군 유지
  const readMemo = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-memo' } } },
    ctx,
    null,
  )
  const memoBody = JSON.parse(readMemo.result.content[0].text)
  assert.equal(memoBody.status, 'read')
  assert.equal(memoBody.title, CANARY.normalTitle)
  assert.deepEqual(memoBody.visibleText, [`${CANARY.normalTitle} 본문`])

  const readBrowser = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-browser' } } },
    ctx,
    null,
  )
  const browserBody = JSON.parse(readBrowser.result.content[0].text)
  assert.equal(browserBody.status, 'read')
  assert.equal(browserBody.title, CANARY.normalBrowserTitle)
  assert.equal(browserBody.host, CANARY.normalHost)
  assert.equal(browserBody.url, `https://${CANARY.normalHost}/roadmap`)
  assert.equal(browserBody.path, '/roadmap')

  // egdesk_read_card: 비밀·PII·로컬 경로 카드 — 제목·본문 모두 노출 0 + 일반 글자('본문') 유지
  for (const cardId of ['card-lr2-secret-kv', 'card-lr2-secret-pii', 'card-lr2-secret-path']) {
    const res = await wiringOn.mcpServer.handleRpc(
      { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId } } },
      ctx,
      null,
    )
    const raw = res.result.content[0].text
    assert.deepEqual(leaksIn(raw), [], `${cardId} must not leak`)
    const body = JSON.parse(raw)
    assert.equal(body.status, 'read')
    assert.ok(body.visibleText.join(' ').includes('본문'), `${cardId} preserves normal text`)
  }

  // 로그인·사설·다른 보드 카드는 거절 유지, 없는 카드는 오류 그대로
  for (const opaqueId of ['card-lr2-auth', 'card-lr2-login-url', 'card-lr2-private']) {
    const res = await wiringOn.mcpServer.handleRpc(
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: opaqueId } } },
      ctx,
      null,
    )
    assert.equal(JSON.parse(res.result.content[0].text).status, 'refused')
    assert.equal(JSON.parse(res.result.content[0].text).code, 'BROWSER_CARD_OPAQUE')
  }
  const otherRes = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-other' } } },
    ctx,
    null,
  )
  assert.equal(JSON.parse(otherRes.result.content[0].text).status, 'refused')
  assert.equal(JSON.parse(otherRes.result.content[0].text).code, 'CARD_OUT_OF_SCOPE')

  const missingOff = await wiringOff.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-missing' } } },
    ctx,
    null,
  )
  const missingOn = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-missing' } } },
    ctx,
    null,
  )
  assert.equal(JSON.stringify(missingOn), JSON.stringify(missingOff))
  assert.deepEqual(fetchCalls, [], 'no bridge HTTP request')
})

test('agy EGDESK_SINGLE_TOOL_MCP=off over loopback HTTP (/mcp) and stdio shim: off byte-identical, on redacts with 0 leaks', async t => {
  const state = deskStateFixture()
  const baseline = createAntigravityCardMcpServer({
    cardReader: createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state }) }) }),
  })
  const wiringOff = makeBridgeWiring({ extraEnv: {}, state })
  const wiringOn = makeBridgeWiring({ extraEnv: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, state })
  t.after(async () => {
    await baseline.close()
    await wiringOff.dispose()
    await wiringOn.dispose()
  })

  const [baseInfo, offInfo, onInfo] = await Promise.all([
    baseline.ensureStarted(),
    wiringOff.mcpServer.ensureStarted(),
    wiringOn.mcpServer.ensureStarted(),
  ])
  const baseNonce = baseline.registerSession({ boardId: BOARD_ID })
  const offNonce = wiringOff.mcpServer.registerSession({ boardId: BOARD_ID })
  const onNonce = wiringOn.mcpServer.registerSession({ boardId: BOARD_ID })

  const postRpc = async (info, nonce, msg) => {
    const res = await fetch(info.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', [ANTIGRAVITY_CARD_MCP_HEADER]: nonce },
      body: JSON.stringify(msg),
    })
    assert.equal(res.status, 200)
    return res.text()
  }

  const listMsg = { jsonrpc: '2.0', id: 21, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }
  const readMsg = { jsonrpc: '2.0', id: 22, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-secret-pii' } } }

  // 1) HTTP POST /mcp: 꺼짐은 기준선과 바이트 동일, 켜짐은 노출 0 + 대조군 유지
  const baseListRaw = await postRpc(baseInfo, baseNonce, listMsg)
  const offListRaw = await postRpc(offInfo, offNonce, listMsg)
  const onListRaw = await postRpc(onInfo, onNonce, listMsg)
  assert.equal(offListRaw, baseListRaw)
  assert.throws(() => assertNoCardLeaks(offListRaw), /hidden values must not appear/)
  assertNoCardLeaks(JSON.parse(onListRaw).result.content[0].text)

  const baseReadRaw = await postRpc(baseInfo, baseNonce, readMsg)
  const offReadRaw = await postRpc(offInfo, offNonce, readMsg)
  const onReadRaw = await postRpc(onInfo, onNonce, readMsg)
  assert.equal(offReadRaw, baseReadRaw)
  assert.deepEqual(leaksIn(JSON.parse(onReadRaw).result.content[0].text), [])

  // 2) stdio shim (attachStdioMcpBridge + createHttpMcpForwarder)
  const stdioRoundTrip = (info, nonce, msg) => new Promise((resolve, reject) => {
    const input = new PassThrough()
    const output = new PassThrough()
    const bridge = attachStdioMcpBridge({
      input,
      output,
      forward: createHttpMcpForwarder({ url: info.url, nonce }),
    })
    let buf = ''
    output.on('data', chunk => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl >= 0) {
        bridge.close()
        try { resolve(buf.slice(0, nl)) } catch (err) { reject(err) }
      }
    })
    input.write(`${JSON.stringify(msg)}\n`)
  })

  const stdioOffLine = await stdioRoundTrip(offInfo, offNonce, listMsg)
  assert.equal(stdioOffLine, baseListRaw)
  const stdioOnLine = await stdioRoundTrip(onInfo, onNonce, listMsg)
  assertNoCardLeaks(JSON.parse(stdioOnLine).result.content[0].text)
})

test('agy EGDESK_SINGLE_TOOL_MCP=off + redact on: reuses collectOpaqueCardIds/isOpaqueCardEntry/sanitizePublicCardHost/sanitizeGuidanceText across deskStore, screenSnapshot, and live cards', async t => {
  const state = deskStateFixture()
  const screenSnapshot = {
    windows: [
      { id: 'card-lr2-screen-opaque', kind: 'browser', title: CANARY.screenOpaqueTitle, opaque: true },
    ],
  }
  // 커스텀 리더가 가림을 빠뜨린 카드 응답(로그인 host, 로그인 URL, deskStore 사설 카드, screenSnapshot opaque 카드, 비밀/PII/경로, 일반 대조군)
  const leakyCards = [
    { cardId: 'card-lr2-memo', type: 'memo', title: CANARY.normalTitle, url: null, liveReadable: true },
    { cardId: 'card-lr2-browser', type: 'browser', title: CANARY.normalBrowserTitle, host: CANARY.normalHost, url: `https://${CANARY.normalHost}/roadmap`, liveReadable: true },
    { cardId: 'card-lr2-auth', type: 'browser', title: CANARY.loginTitle, host: CANARY.loginHost, url: `https://${CANARY.loginHost}/signin`, liveReadable: true },
    { cardId: 'card-lr2-login-url', type: 'browser', title: CANARY.loginUrlTitle, host: CANARY.loginUrlHost, url: `https://${CANARY.loginUrlHost}/login?token=LR2-URLTOKEN-1`, liveReadable: true },
    // privateBrowsing 표시는 응답 객체에 없고 deskState 에만 있음 -> collectOpaqueCardIds 로 가림 확인
    { cardId: 'card-lr2-private', type: 'browser', title: CANARY.privateTitle, host: CANARY.privateHost, url: `https://${CANARY.privateHost}/page`, liveReadable: true },
    // opaque 표시는 응답 객체에 없고 screenSnapshot 에만 있음 -> collectOpaqueCardIds 로 가림 확인
    { cardId: 'card-lr2-screen-opaque', type: 'browser', title: CANARY.screenOpaqueTitle, host: CANARY.screenOpaqueHost, url: `https://${CANARY.screenOpaqueHost}/doc`, liveReadable: true },
    { cardId: 'card-lr2-secret-kv', type: 'memo', title: `접속 정보 password=${CANARY.kvSecret} 메모`, url: null, liveReadable: true },
    { cardId: 'card-lr2-secret-pii', type: 'memo', title: `주민번호 ${CANARY.rrn} 연락처 ${CANARY.phone} 메일 ${CANARY.email}`, url: null, liveReadable: true },
    { cardId: 'card-lr2-secret-path', type: 'memo', title: `작업 폴더 ${CANARY.localPath} 확인`, url: null, liveReadable: true },
  ]
  const customReader = {
    async listCards() {
      return { status: 'ok', readOnly: true, count: leakyCards.length, cards: leakyCards, truncated: false }
    },
    async readCard(cardId) {
      if (cardId === 'card-lr2-private') {
        return {
          isError: false,
          body: {
            status: 'read',
            readOnly: true,
            source: 'live',
            cardId,
            type: 'browser',
            title: CANARY.privateTitle,
            url: `https://${CANARY.privateHost}/page`,
            host: CANARY.privateHost,
            path: '/page',
            visibleText: [`사설 본문 ${CANARY.privateTitle}`],
            truncated: false,
          },
        }
      }
      return {
        isError: false,
        body: {
          status: 'read',
          readOnly: true,
          source: 'live',
          cardId,
          type: 'browser',
          title: `${CANARY.normalBrowserTitle} ${CANARY.phone}`,
          url: `https://${CANARY.normalHost}/roadmap`,
          host: CANARY.normalHost,
          path: '/roadmap',
          visibleText: [
            `비밀 password=${CANARY.kvSecret}`,
            `주민번호 ${CANARY.rrn} 메일 ${CANARY.email}`,
            `경로 ${CANARY.localPath}`,
            '라이브 정상 본문',
          ],
          truncated: false,
        },
      }
    },
  }

  const wiringOff = makeBridgeWiring({ extraEnv: {}, state, screenSnapshot, cardReader: customReader })
  const wiringOn = makeBridgeWiring({ extraEnv: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, state, screenSnapshot, cardReader: customReader })
  t.after(async () => {
    await wiringOff.dispose()
    await wiringOn.dispose()
  })

  const listMsg = { jsonrpc: '2.0', id: 31, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }
  const offList = await wiringOff.mcpServer.handleRpc(listMsg, { boardId: BOARD_ID }, null)
  const onList = await wiringOn.mcpServer.handleRpc(listMsg, { boardId: BOARD_ID }, null)

  // 음성 대조: 꺼짐 응답에는 모든 분류가 그대로 드러난다.
  assert.deepEqual(leaksIn(offList.result.content[0].text).sort(), [
    'password= 값',
    '로그인 카드 host',
    '로그인 카드 제목',
    '로그인형 URL 카드 host',
    '로그인형 URL 카드 제목',
    '로컬 경로',
    '사설 카드 host',
    '사설 카드 제목',
    '이메일',
    '전화번호',
    '주민번호',
    '화면 가림 카드 host',
    '화면 가림 카드 제목',
  ].sort())

  // 켜짐 응답: 노출 0 + 대조군 일반 제목·host 유지
  assertNoCardLeaks(onList.result.content[0].text, { expectHost: true })
  const parsedOnList = JSON.parse(onList.result.content[0].text)
  const byId = new Map(parsedOnList.cards.map(c => [c.cardId, c]))
  for (const opaqueId of ['card-lr2-auth', 'card-lr2-login-url', 'card-lr2-private', 'card-lr2-screen-opaque']) {
    assert.equal(byId.get(opaqueId)?.title, '', `${opaqueId} title emptied`)
    assert.equal(byId.get(opaqueId)?.host, null, `${opaqueId} host nulled`)
    assert.equal(byId.get(opaqueId)?.url, null, `${opaqueId} url nulled`)
    assert.equal(byId.get(opaqueId)?.opaque, true, `${opaqueId} marked opaque`)
  }
  assert.match(byId.get('card-lr2-secret-kv').title, /password=\[redacted\]/)
  assert.equal(byId.get('card-lr2-browser')?.host, CANARY.normalHost)

  // readCard on unrefused private card: deskState opaque 판정으로 제목·host·url·visibleText 모두 비움
  const onPrivateRead = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 32, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-private' } } },
    { boardId: BOARD_ID },
    null,
  )
  const privBody = JSON.parse(onPrivateRead.result.content[0].text)
  assert.deepEqual(leaksIn(onPrivateRead.result.content[0].text), [])
  assert.equal(privBody.title, '')
  assert.equal(privBody.host, null)
  assert.equal(privBody.url, null)
  assert.deepEqual(privBody.visibleText, [])
  assert.equal(privBody.opaque, true)

  // readCard on live normal browser card with PII/secret/local path in visibleText: 비밀·PII·경로 노출 0 + 일반 제목/host/본문 유지
  const onLiveRead = await wiringOn.mcpServer.handleRpc(
    { jsonrpc: '2.0', id: 33, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-browser' } } },
    { boardId: BOARD_ID },
    null,
  )
  const liveRaw = onLiveRead.result.content[0].text
  assert.deepEqual(leaksIn(liveRaw), [])
  const liveBody = JSON.parse(liveRaw)
  assert.equal(liveBody.host, CANARY.normalHost)
  assert.ok(liveBody.title.includes(CANARY.normalBrowserTitle))
  assert.ok(liveBody.visibleText.some(line => line.includes('라이브 정상 본문')))
  assert.ok(liveBody.visibleText.some(line => line.includes('password=[redacted]')))
})

test('createAntigravityCardMcpServer redactToolResult hook fails closed (never leaks raw payload if hook throws)', async () => {
  const state = deskStateFixture()
  const server = createAntigravityCardMcpServer({
    cardReader: createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state }) }) }),
    redactToolResult: () => {
      throw new Error('simulated redactor failure')
    },
  })
  for (const [id, params] of [
    [41, { name: 'egdesk_list_cards', arguments: {} }],
    [42, { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-secret-pii' } }],
  ]) {
    const reply = await server.handleRpc({ jsonrpc: '2.0', id, method: 'tools/call', params }, { boardId: BOARD_ID }, null)
    assert.equal(reply.result.isError, true)
    assert.equal(JSON.parse(reply.result.content[0].text).error.code, 'CARD_READ_FAILED')
    assert.deepEqual(leaksIn(reply.result.content[0].text), [])
    assert.ok(!reply.result.content[0].text.includes(CANARY.normalTitle))
  }
})

test('R5-L4 fail-closed: agy EGDESK_SINGLE_TOOL_MCP=off + redact on empties host/url/title when deskStore or screenSnapshot read fails (off stays unchanged)', async t => {
  const leakyCards = [
    { cardId: 'card-lr2-memo', type: 'memo', title: CANARY.normalTitle, url: null, liveReadable: true },
    { cardId: 'card-lr2-browser', type: 'browser', title: CANARY.normalBrowserTitle, host: CANARY.normalHost, url: `https://${CANARY.normalHost}/roadmap`, liveReadable: true },
    { cardId: 'card-lr2-private', type: 'browser', title: CANARY.privateTitle, host: CANARY.privateHost, url: `https://${CANARY.privateHost}/page`, liveReadable: true },
  ]
  const customReader = {
    async listCards() {
      return { status: 'ok', readOnly: true, count: leakyCards.length, cards: leakyCards, truncated: false }
    },
    async readCard(cardId) {
      const card = leakyCards.find(c => c.cardId === cardId) || leakyCards[1]
      return {
        isError: false,
        body: {
          status: 'read',
          readOnly: true,
          source: 'live',
          cardId: card.cardId,
          type: card.type,
          title: card.title,
          url: card.url,
          host: card.host ?? null,
          path: '/page',
          visibleText: [`본문 ${card.title}`],
          truncated: false,
        },
      }
    },
  }
  const makeWiringWithSources = ({ extraEnv, getDeskStore, getScreenSnapshot }) => {
    const reg = new EngineRegistry({ defaultEngineId: 'antigravity' })
    return createAntigravityBridgeWiring({
      env: {
        EGDESK_ENGINE_ANTIGRAVITY: 'on',
        EGDESK_ENGINE_ANTIGRAVITY_MCP: 'on',
        [EGDESK_SINGLE_TOOL_MCP_FLAG]: 'off',
        ...extraEnv,
      },
      engineRegistry: reg,
      publicEngines: () => reg.publicEngines(),
      sendJson: () => {},
      probe: async () => ({
        installed: true,
        version: '1.5.24',
        versionStatus: 'supported',
        auth: { status: 'signedIn', method: 'google', label: 'Google Antigravity', account: null, planType: null },
        models: [],
      }),
      getDeskStore,
      getScreenSnapshot,
      cardReader: customReader,
      singleToolMcp: false,
    })
  }

  const scenarios = [
    {
      label: 'getDeskStore throws',
      getDeskStore: () => { throw new Error('desk store error') },
      getScreenSnapshot: () => null,
    },
    {
      label: 'deskStore state null',
      getDeskStore: () => ({ current: () => ({ state: null }) }),
      getScreenSnapshot: () => null,
    },
    {
      label: 'getScreenSnapshot throws',
      getDeskStore: () => ({ current: () => ({ state: deskStateFixture() }) }),
      getScreenSnapshot: () => { throw new Error('screen snapshot error') },
    },
  ]

  for (const sc of scenarios) {
    const offWiring = makeWiringWithSources({ extraEnv: {}, ...sc })
    const onWiring = makeWiringWithSources({ extraEnv: { [EGDESK_LEGACY_TOOL_REDACT_FLAG]: 'on' }, ...sc })
    t.after(async () => {
      await offWiring.dispose()
      await onWiring.dispose()
    })
    const listMsg = { jsonrpc: '2.0', id: 51, method: 'tools/call', params: { name: 'egdesk_list_cards', arguments: {} } }
    const readMsg = { jsonrpc: '2.0', id: 52, method: 'tools/call', params: { name: 'egdesk_read_card', arguments: { cardId: 'card-lr2-private' } } }

    const offList = await offWiring.mcpServer.handleRpc(listMsg, { boardId: BOARD_ID }, null)
    assert.ok(offList.result.content[0].text.includes(CANARY.privateTitle), `${sc.label} flag-off control keeps original title`)

    const onList = await onWiring.mcpServer.handleRpc(listMsg, { boardId: BOARD_ID }, null)
    const onListText = onList.result.content[0].text
    assert.deepEqual(leaksIn(onListText), [], `${sc.label} list leaks 0`)
    assert.equal(onListText.includes(CANARY.normalBrowserTitle), false, `${sc.label} normal browser title emptied`)
    assert.equal(onListText.includes(CANARY.normalHost), false, `${sc.label} normal host emptied`)
    for (const card of JSON.parse(onListText).cards) {
      assert.equal(card.opaque, true)
      assert.equal(card.title, '')
      assert.equal(card.url, null)
      if (Object.hasOwn(card, 'host')) assert.equal(card.host, null)
    }

    const onRead = await onWiring.mcpServer.handleRpc(readMsg, { boardId: BOARD_ID }, null)
    const onReadBody = JSON.parse(onRead.result.content[0].text)
    assert.equal(onReadBody.opaque, true, `${sc.label} read opaque`)
    assert.equal(onReadBody.title, '', `${sc.label} read title emptied`)
    assert.equal(onReadBody.host, null, `${sc.label} read host nulled`)
    assert.equal(onReadBody.url, null, `${sc.label} read url nulled`)
    assert.equal(onReadBody.path, null, `${sc.label} read path nulled`)
    assert.deepEqual(onReadBody.visibleText, [], `${sc.label} read visibleText emptied`)
  }
})
