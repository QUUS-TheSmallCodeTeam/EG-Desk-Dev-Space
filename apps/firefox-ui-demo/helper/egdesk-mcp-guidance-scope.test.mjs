// 임시 이름: 첫 호출 지침(`{}`)의 "방 범위" 시험 (P5T, R2-B1).
// Codex·Claude 경로는 브리지를 핵심이 직접 읽는다. 데스크 상태(/v1/desk/current)는 모든 보드의 카드를 담으므로,
// 지침에는 지금 보드(방)의 카드만 실리고 다른 보드 카드의 제목·종류·id 는 어디에도 없어야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'

import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// 경로별 응답을 주는 가짜 브리지. 목록에 없는 경로는 404.
function bridge(routes) {
  return async url => {
    const body = routes[new URL(url).pathname]
    return body === undefined ? json({ ok: false }, 404) : json(body)
  }
}

async function guidance(routes) {
  const server = createEgdeskMcpServer({ port: 39681, fetchImpl: bridge(routes) }) // 가짜 fetchImpl 만 쓴다. 새어 나가도 시험 전용 포트(라이브 39218 아님)
  const result = await server.callTool('egdesk', {})
  assert.equal(result.isError, undefined)
  const text = result.content[0].text
  return { text, body: JSON.parse(text) }
}

const ids = cards => cards.map(card => card.cardId)

test('P5T room scope: desk-state cards of another board (own boardId, projection membership) are left out; cards with no board mark and this room cards stay', async () => {
  const { text, body } = await guidance({
    '/v1/desk/current': {
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        boardProjections: { projections: { 'proj-b': { boardId: 'board-b', members: [{ viewId: 'card-via-projection' }] } } },
        desk: { selectedCardIds: ['card-a', 'card-b', 'card-via-projection'] },
        cards: [
          { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모' },
          { id: 'card-b', type: 'memo', boardId: 'board-b', title: '방 B 비밀 메모' },
          { id: 'card-via-projection', type: 'memo', title: '투영으로만 방 B 소속인 카드' },
          { id: 'card-via-board-field', type: 'memo', board: 'board-b', title: '보드 필드로 방 B 소속인 카드' },
          { id: 'card-free', type: 'memo', title: '소속 표시가 없는 카드' },
        ],
      },
    },
  })
  assert.equal(body.context.board.id, 'board-a')
  assert.deepEqual(ids(body.context.visibleCards), ['card-a', 'card-free'])
  // 선택 카드 id 도 다른 방 카드는 싣지 않는다.
  assert.deepEqual(ids(body.context.selectedCards), ['card-a'])
  for (const leaked of ['방 B 비밀 메모', '투영으로만 방 B 소속인 카드', '보드 필드로 방 B 소속인 카드', 'card-b', 'card-via-projection', 'card-via-board-field', 'board-b']) {
    assert.equal(text.includes(leaked), false, `leaked into guidance: ${leaked}`)
  }
})

test('P5T room scope: every card source is filtered — inspect, brief context and screen snapshot — by the card own board mark', async () => {
  const { text, body } = await guidance({
    '/v1/brief/context': {
      board: { id: 'board-a', title: '방 A 보드' },
      cards: [
        { cardId: 'brief-a', kind: 'memo', title: '브리프 방 A', boardId: 'board-a' },
        { cardId: 'brief-b', kind: 'memo', title: '브리프 방 B 카드', boardId: 'board-b' },
      ],
    },
    '/v1/desk/inspect': {
      ok: true,
      live: true,
      board: { id: 'board-a', title: '방 A 보드' },
      cards: [
        { id: 'inspect-a', kind: 'memo', title: '점검 방 A', boardId: 'board-a' },
        { id: 'inspect-b', kind: 'memo', title: '점검 방 B 카드', boardId: 'board-b' },
      ],
    },
    '/v1/screen/snapshot': {
      snapshot: {
        activeBoard: '방 A 보드',
        windows: [
          { id: 'screen-a', kind: 'memo', title: '화면 방 A', boardId: 'board-a' },
          { id: 'screen-b', kind: 'memo', title: '화면 방 B 카드', boardId: 'board-b' },
        ],
      },
    },
  })
  assert.deepEqual(ids(body.context.visibleCards).sort(), ['brief-a', 'inspect-a', 'screen-a'])
  for (const leaked of ['브리프 방 B 카드', '점검 방 B 카드', '화면 방 B 카드', 'brief-b', 'inspect-b', 'screen-b']) {
    assert.equal(text.includes(leaked), false, `leaked into guidance: ${leaked}`)
  }
})

test('P5T room scope: a report that names another board drops its cards that carry no board mark, but a card own board mark wins over the report', async () => {
  const { text, body } = await guidance({
    '/v1/brief/context': { board: { id: 'board-a', title: '방 A 보드' }, cards: [{ cardId: 'brief-a', kind: 'memo', title: '브리프 방 A' }] },
    '/v1/desk/inspect': {
      ok: true,
      live: true,
      board: { id: 'board-b', title: '방 B 보드' },
      cards: [
        { id: 'unmarked-in-b-report', kind: 'memo', title: '방 B 보고서의 표시 없는 카드' },
        { id: 'marked-a-in-b-report', kind: 'memo', title: '방 B 보고서 안의 방 A 카드', boardId: 'board-a' },
      ],
    },
  })
  assert.equal(body.context.board.id, 'board-a')
  assert.deepEqual(ids(body.context.visibleCards).sort(), ['brief-a', 'marked-a-in-b-report'])
  assert.equal(text.includes('방 B 보고서의 표시 없는 카드'), false)
  assert.equal(text.includes('unmarked-in-b-report'), false)
})

test('P5T room scope: login/private masking is merged across sources, and another board login card is not even listed as an opaque id', async () => {
  const { text, body } = await guidance({
    '/v1/desk/inspect': {
      ok: true,
      live: true,
      board: { id: 'board-a', title: '방 A 보드' },
      // 이 출처에는 가림 표시가 없다(평범한 제목·공개 호스트).
      cards: [
        { id: 'card-private-a', kind: 'browser', title: '평범해 보이는 제목', host: 'example.org' },
        { id: 'card-excluded-a', kind: 'memo', title: '제외 요청한 메모' },
        { id: 'card-public-a', kind: 'browser', title: '공개 문서', host: 'example.org' },
      ],
    },
    '/v1/desk/current': {
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        cards: [
          // 같은 카드가 데스크 상태에서는 사설·제외로 표시돼 있다.
          { id: 'card-private-a', type: 'browser', boardId: 'board-a', title: '평범해 보이는 제목', privateBrowsing: true, runtimeState: { uri: 'https://example.org/p' } },
          { id: 'card-excluded-a', type: 'memo', boardId: 'board-a', title: '제외 요청한 메모', userExcluded: true },
          { id: 'card-public-a', type: 'browser', boardId: 'board-a', title: '공개 문서', runtimeState: { uri: 'https://example.org/doc' } },
          { id: 'card-login-b', type: 'browser', boardId: 'board-b', title: '방 B 로그인', runtimeState: { uri: 'https://accounts.google.com/signin' } },
        ],
      },
    },
  })
  const byId = Object.fromEntries(body.context.visibleCards.map(card => [card.cardId, card]))
  for (const id of ['card-private-a', 'card-excluded-a']) {
    assert.equal(byId[id]?.opaque, true, `${id} must be opaque`)
    assert.equal(byId[id].title, '')
    assert.equal(Object.hasOwn(byId[id], 'host'), false)
  }
  assert.equal(byId['card-public-a'].title, '공개 문서')
  assert.equal(byId['card-public-a'].opaque, undefined)
  assert.equal(byId['card-login-b'], undefined)
  for (const leaked of ['평범해 보이는 제목', '제외 요청한 메모', '방 B 로그인', 'card-login-b', 'accounts.google.com']) {
    assert.equal(text.includes(leaked), false, `leaked into guidance: ${leaked}`)
  }
})

test('P5T room scope: when the reports only know the board title, the desk-state active board is used so this room cards are not all dropped', async () => {
  const { body } = await guidance({
    '/v1/screen/snapshot': { snapshot: { activeBoard: '방 A 보드', windows: [{ id: 'screen-a', kind: 'memo', title: '화면 방 A', boardId: 'board-a' }] } },
    '/v1/desk/current': {
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        cards: [
          { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모' },
          { id: 'card-b', type: 'memo', boardId: 'board-b', title: '방 B 비밀 메모' },
        ],
      },
    },
  })
  assert.equal(body.context.board.title, '방 A 보드')
  assert.deepEqual(ids(body.context.visibleCards).sort(), ['card-a', 'screen-a'])
})

test('P5T room scope: when no source tells which board this is, cards with a board mark are not listed and the guidance says so', async () => {
  const { text, body } = await guidance({
    '/v1/desk/current': {
      generation: 1,
      state: {
        cards: [
          { id: 'card-marked', type: 'memo', boardId: 'board-x', title: '소속이 확인된 카드 제목' },
          { id: 'card-free', type: 'memo', title: '표시 없는 카드' },
        ],
      },
    },
  })
  assert.deepEqual(ids(body.context.visibleCards), ['card-free'])
  assert.equal(text.includes('소속이 확인된 카드 제목'), false)
  const note = body.context.unavailable.find(item => item.field === 'visibleCards' && /현재 보드를 알 수 없어/.test(item.reason))
  assert.ok(note, 'must say that marked cards were left out because the board is unknown')
})

test('P5T room scope: the board is picked from agenda.id / desk.activeAgendaId when the reports only give a title, and the desk record wins when a screen window claims the current board for another board card', async () => {
  const title = '합성 보드 A'
  const deskCards = [
    { id: 'card-a-1', type: 'memo', boardId: 'agenda-a', title: '방 A 첫 메모' },
    { id: 'card-a-2', type: 'browser', boardId: 'agenda-a', title: '방 A 문서', runtimeState: { uri: 'https://example.org/doc' } },
    { id: 'card-other', type: 'memo', boardId: 'agenda-other', title: '다른 보드 메모 제목' },
  ]
  const { text, body } = await guidance({
    // activeBoardId 가 없는 데스크 상태(보드는 agenda·desk.activeAgendaId 로만 알 수 있다)
    '/v1/desk/current': { generation: 1, state: { desk: { activeAgendaId: 'agenda-a' }, agenda: { id: 'agenda-a', title }, cards: deskCards } },
    // 화면 스냅샷은 모든 창이 현재 보드 제목을 달고 온다(다른 보드 카드의 창도 포함).
    '/v1/screen/snapshot': {
      snapshot: {
        activeBoard: title,
        windows: deskCards.map(card => ({ id: card.id, kind: card.type, title: card.title, board: title })),
      },
    },
  })
  assert.equal(body.context.board.title, title)
  assert.deepEqual(ids(body.context.visibleCards).sort(), ['card-a-1', 'card-a-2'])
  assert.equal(text.includes('다른 보드 메모 제목'), false)
  assert.equal(text.includes('card-other'), false)
})
