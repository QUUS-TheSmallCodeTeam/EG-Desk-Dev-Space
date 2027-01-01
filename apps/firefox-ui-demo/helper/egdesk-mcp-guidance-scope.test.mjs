// 임시 이름: 첫 호출 지침(`{}`)의 "방 범위" 시험 (P5T, R2-B1).
// Codex·Claude 경로는 브리지를 핵심이 직접 읽는다. 데스크 상태(/v1/desk/current)는 모든 보드의 카드를 담으므로,
// 지침에는 지금 보드(방)의 카드만 실리고 다른 보드 카드의 제목·종류·id 는 어디에도 없어야 한다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'

import { createEgdeskMcpServer, fitGuidanceContextToBudget } from './egdesk-mcp-core.mjs'
import { startEgdeskStdioMcp } from './egdesk-mcp-stdio.mjs'
import {
  createAntigravitySingleToolRpcWrapper,
  createClaudeSingleToolMcp,
  createCodexSingleToolController,
} from './egdesk-engine-single-mcp.mjs'
import {
  createAntigravityCardMcpServer,
  createEgdeskReadOnlyCardReader,
} from './antigravity-card-mcp-server.mjs'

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

test('첫 안내가 지금 화면에 걸친 카드와 화면 밖 선택, 저장된 위젯을 구별한다', async () => {
  const { body: { context }, text } = await guidance({
    '/health': { process: { screens: 1 } },
    '/v1/desk/inspect': { ok: true, live: true, board: { id: 'here' }, selectedCardId: 'away', cards: [
      { id: 'chat', kind: 'chat', title: '작업 대화', inView: false, side: '위쪽', seenPart: 0.88 },
      { id: 'widget', kind: 'widget', title: '비교', inView: false, side: '오른쪽', seenPart: 0.55 },
      { id: 'away', kind: 'memo', title: '선택한 메모', inView: false, side: '왼쪽' },
      { id: 'other', boardId: 'elsewhere', inView: true, title: '다른 방 위젯' },
    ] },
    '/v1/brief/context': { board: { id: 'here' }, cards: [
      { cardId: 'chat', title: '예전에 저장한 제목' }, { cardId: 'closed', kind: 'widget', title: '이미 닫은 표' },
    ] },
    '/v1/desk/current': { state: { cards: [{ id: 'old', type: 'widget', title: '저장본 그림' }] } },
  })
  assert.deepEqual(ids(context.visibleCards), ['chat', 'widget'])
  assert.equal(context.visibleCardsCount, 2)
  assert.deepEqual(context.visibleCards.map(c => [c.inView, c.seenPart, c.side]), [[false, 0.88, '위쪽'], [false, 0.55, '오른쪽']])
  assert.deepEqual(context.screenEvidence, { source: 'desk_inspect', image: false, onCanvas: 3, inView: 0, partial: 2 })
  assert.deepEqual(ids(context.selectedCards), ['away'])
  assert.equal(context.selectedCards[0].inView, false)
  assert.match(context.note, /화면 이미지/)
  assert.doesNotMatch(text, /저장본 그림|다른 방 위젯|이미 닫은 표|예전에 저장한 제목/)
  const trimmed = fitGuidanceContextToBudget(context, { cardsBudgetBytes: 134 })
  assert.deepEqual(ids(trimmed.selectedCards), ['away'])
  assert.equal(trimmed.visibleCards.length, 0)
  assert.equal(trimmed.visibleCardsCount, 2)
})

test('실시간 위치가 있으면 보이는 카드부터 세고, 다른 자료에만 있는 가림 표시는 유지한다', async () => {
  const { body: { context }, text } = await guidance({
    '/v1/desk/inspect': { ok: true, live: true, cards: [
      ...Array.from({ length: 65 }, (_, i) => ({ id: 'off-' + i, kind: 'memo', inView: false, side: '위쪽' })),
      { id: 'here', kind: 'browser', title: '가릴 창 제목', host: 'example.com', inView: true },
    ] },
    '/v1/brief/context': { cards: [{ cardId: 'here', kind: 'browser', opaque: true }] },
  })
  assert.deepEqual(ids(context.visibleCards), ['here'])
  assert.equal(context.visibleCards[0].opaque, true)
  assert.equal(context.visibleCards[0].inView, true)
  assert.equal(context.screenEvidence.onCanvas, 66)
  assert.doesNotMatch(text, /가릴 창 제목|example\.com/)
})

test('닫힌 책상과 화면을 가린 안내에서는 저장 위치를 실시간 화면으로 단정하지 않는다', async () => {
  for (const [screens, obstruction] of [[0, undefined], [1, 'window-dialog'], [1, 'initial-browser']]) {
    const { body: { context } } = await guidance({
      '/health': { process: { screens } },
      '/v1/desk/inspect': { ok: true, live: true, ontologyMapObstruction: obstruction, cards: [{ id: 'm', kind: 'memo', inView: true }] },
    })
    assert.equal(context.screenEvidence.image, false)
    assert.equal(context.screenEvidence.source, screens ? 'obstructed' : 'saved')
    assert.equal(context.screenEvidence.inView, undefined)
    assert.doesNotMatch(context.note, /보이는 카드\(/)
    if (!screens) assert.deepEqual(ids(context.visibleCards), ['m'])
  }
})

test('가려진 책상은 화면에 보이는 카드와 선택 사실을 구분하고 다른 출처로 목록을 채우지 않는다', async () => {
  for (const obstruction of ['window-dialog', 'initial-browser']) {
    const { body: { context }, text } = await guidance({
      '/health': { process: { screens: 1 } },
      '/v1/desk/inspect': {
        ok: true, live: true, ontologyMapObstruction: obstruction, selectedCardId: 'choice',
        cards: [
          { id: 'choice', kind: 'browser', title: '가릴 선택 제목', inView: true },
          { id: 'behind', title: '창 뒤에 가려진 메모', inView: false, seenPart: 0.6 },
        ],
      },
      '/v1/brief/context': { cards: [{ cardId: 'choice', opaque: true }, { cardId: 'past', title: '예전 제목' }] },
      '/v1/desk/current': { state: { cards: [{ id: 'closed', type: 'memo', title: '닫은 메모' }] } },
    })
    assert.deepEqual(context.screenEvidence, { source: 'obstructed', image: false })
    assert.equal(context.ontologyMapObstruction, obstruction)
    assert.deepEqual(context.visibleCards, [])
    assert.equal(context.visibleCardsCount, 0)
    assert.equal(context.visibleCardsRead, false)
    assert.equal(context.status, 'partial')
    assert.match(context.note, /보이는 카드 수는 알 수 없습니다.*화면 이미지는 확인하지 않았습니다/)
    assert.doesNotMatch(context.note, /visibleCards|카드가 없습니다|카드 0장/)
    assert.ok(context.unavailable.some(u => u.field === 'visibleCards' && /가려/.test(u.reason)))
    assert.deepEqual(context.selectedCards, [{ cardId: 'choice', kind: 'browser', title: '', opaque: true }])
    assert.doesNotMatch(text, /창 뒤에 가려진 메모|가릴 선택 제목|예전 제목|닫은 메모/)
    const tiny = fitGuidanceContextToBudget(context, { cardsBudgetBytes: 5 })
    assert.equal(tiny.selectedCardsOmitted, 1)
    assert.equal(tiny.visibleCardsTruncated, undefined)
    assert.doesNotMatch(tiny.note, /0개 중 0개/)
  }
})

test('대화상자 뒤 61번째 선택도 보드 경계와 가림 규칙을 통과한 뒤 남는다', async () => {
  const { body: { context }, text } = await guidance({
    '/health': { process: { screens: 1 } },
    '/v1/desk/inspect': {
      ok: true, live: true, board: { id: 'here' }, ontologyMapObstruction: 'window-dialog',
      selectedCardIds: ['last', 'other-board'],
      cards: [
        ...Array.from({ length: 60 }, (_, i) => ({ id: 'item-' + i, kind: 'memo', inView: false })),
        { id: 'last', kind: 'browser', title: '숨은 제목', inView: true },
        { id: 'other-board', boardId: 'elsewhere', title: '다른 보드 제목', inView: true },
      ],
    },
    '/v1/brief/context': { cards: [{ cardId: 'last', opaque: true, boardId: 'elsewhere' }] },
  })
  assert.equal(context.visibleCardsRead, false)
  assert.deepEqual(context.visibleCards, [])
  assert.equal(context.selectedCardsRead, true)
  assert.deepEqual(context.selectedCards, [{ cardId: 'last', kind: 'browser', title: '', opaque: true }])
  assert.doesNotMatch(text, /다른 보드 제목|숨은 제목|other-board/)
})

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

const runIds = body => (body.context.ongoingWork?.activeRuns || []).map(run => run.id)

test('ONGOINGROOM scope: ongoingWork (threads, tasks, storyline) reuses room scope and drops every other-board item while keeping this room and unmarked items', async () => {
  const { text, body } = await guidance({
    '/v1/desk/current': {
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        boardProjections: {
          projections: {
            'proj-b': {
              boardId: 'board-b',
              members: [
                { viewId: 'card-b' },
                { viewId: 'chat-proj-b', record: { id: 'chat-proj-b', type: 'chat', runtimeState: { threadBinding: { clientThreadId: 'th-b-proj' } } } },
              ],
            },
          },
        },
        cards: [
          { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모' },
          { id: 'card-b', type: 'memo', boardId: 'board-b', title: '방 B 메모' },
          { id: 'chat-card-b', type: 'chat', boardId: 'board-b', title: '방 B 채팅', runtimeState: { threadBinding: { clientThreadId: 'th-b-chat-binding' } } },
        ],
        chat: {
          threads: [
            { id: 'th-b-desk-meta', boardId: 'board-b' },
          ],
        },
      },
    },
    '/v1/brief/context': {
      board: { id: 'board-a', title: '방 A 보드' },
      cards: [{ cardId: 'card-a', kind: 'memo', title: '방 A 메모', boardId: 'board-a' }],
    },
    '/v1/desk/inspect': {
      ok: true,
      live: true,
      board: { id: 'board-b', title: '방 B 보드' },
      cards: [],
      storyline: { id: 'story-other-board', playing: true },
    },
    '/v1/state': {
      chat: {
        threads: [
          { id: 'th-a', title: '방 A 진행 스레드', status: 'running', boardId: 'board-a' },
          { id: 'th-b-boardId', title: '방 B 비밀 스레드 OW-B1', status: 'running', boardId: 'board-b' },
          { id: 'th-b-board', title: '방 B 보드필드 스레드 OW-B2', status: 'running', board: 'board-b' },
          { id: 'th-b-agenda', title: '방 B 아젠다 스레드 OW-B3', status: 'running', agendaId: 'board-b' },
          { id: 'th-b-place', title: '방 B 배치보드 스레드 OW-B4', status: 'running', placeBoardId: 'board-b' },
          { id: 'th-b-card', title: '방 B 카드연결 스레드 OW-B5', status: 'running', cardId: 'card-b' },
          { id: 'th-b-chat-binding', title: '방 B 채팅카드 바인딩 스레드 OW-B6', status: 'running' },
          { id: 'th-b-proj', title: '방 B 투영 바인딩 스레드 OW-B7', status: 'running' },
          { id: 'th-b-desk-meta', title: '방 B 데스크메타 스레드 OW-B8', status: 'running' },
          { id: 'th-free', title: '표시 없는 진행 스레드', status: 'running' },
        ],
      },
      tasks: [
        { id: 'task-a', title: '방 A 진행 태스크', status: 'running', boardId: 'board-a' },
        { id: 'task-b', title: '방 B 비밀 태스크 OW-T1', status: 'running', boardId: 'board-b' },
        { id: 'task-b-cards', title: '방 B 카드목록 태스크 OW-T2', status: 'running', cardIds: ['card-b'] },
        { id: 'task-free', title: '표시 없는 진행 태스크', status: 'running' },
      ],
    },
  })

  assert.deepEqual(runIds(body).sort(), ['task-a', 'task-free', 'th-a', 'th-free'])
  assert.equal(body.context.ongoingWork.storyline, null)
  assert.ok(text.includes('방 A 진행 스레드'))
  assert.ok(text.includes('방 A 진행 태스크'))
  assert.ok(text.includes('표시 없는 진행 스레드'))
  assert.ok(text.includes('표시 없는 진행 태스크'))

  const leakedList = [
    'OW-B1', 'OW-B2', 'OW-B3', 'OW-B4', 'OW-B5', 'OW-B6', 'OW-B7', 'OW-B8',
    'OW-T1', 'OW-T2',
    'th-b-boardId', 'th-b-board', 'th-b-agenda', 'th-b-place', 'th-b-card',
    'th-b-chat-binding', 'th-b-proj', 'th-b-desk-meta', 'task-b', 'task-b-cards',
    'story-other-board',
  ]
  for (const leaked of leakedList) {
    assert.equal(text.includes(leaked), false, `other-board ongoingWork leaked into guidance: ${leaked}`)
  }
})

test('ONGOINGROOM sanitize: ongoingWork titles apply sanitizeGuidanceText (secrets, PII, local paths) and empty opaque-card work titles', async () => {
  const { text, body } = await guidance({
    '/v1/desk/current': {
      generation: 1,
      state: {
        activeBoardId: 'board-a',
        cards: [
          { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모' },
          { id: 'card-auth-a', type: 'browser', boardId: 'board-a', title: '로그인 화면', authRole: true, runtimeState: { uri: 'https://accounts.google.com/signin' } },
        ],
      },
    },
    '/v1/state': {
      chat: {
        threads: [
          {
            id: 'th-secret',
            boardId: 'board-a',
            status: 'running',
            title: '작업 password=OwSecretCANARY99 900101-1234567 010-1234-5678 ow@example.com /Users/alice/private/plan.md',
          },
          {
            id: 'th-opaque',
            boardId: 'board-a',
            cardId: 'card-auth-a',
            status: 'running',
            title: '로그인 카드 연결 진행 제목 OW-OPAQUE-TITLE',
          },
        ],
      },
      tasks: [
        {
          id: 'task-secret',
          boardId: 'board-a',
          status: 'running',
          title: '태스크 password=OwTaskSecret88 /Users/bob/secret/run.log',
        },
      ],
    },
  })

  const byId = Object.fromEntries(body.context.ongoingWork.activeRuns.map(r => [r.id, r]))
  assert.ok(byId['th-secret'])
  assert.ok(byId['task-secret'])
  assert.equal(byId['th-opaque']?.title, '')
  assert.match(byId['th-secret'].title, /password=\[redacted\]/)
  assert.match(byId['task-secret'].title, /password=\[redacted\]/)

  for (const leaked of [
    'OwSecretCANARY99', 'OwTaskSecret88', '900101-1234567', '010-1234-5678',
    'ow@example.com', '/Users/alice/private/plan.md', '/Users/bob/secret/run.log',
    'OW-OPAQUE-TITLE',
  ]) {
    assert.equal(text.includes(leaked), false, `sensitive ongoingWork text leaked: ${leaked}`)
  }
})

test('ONGOINGROOM unknown board: when current board is unknown, board-marked ongoingWork items are omitted and reported in unavailable (same rule as cards)', async () => {
  const { text, body } = await guidance({
    '/v1/desk/current': {
      generation: 1,
      state: {
        cards: [
          { id: 'card-marked', type: 'memo', boardId: 'board-x', title: '소속 확인된 카드' },
          { id: 'card-free', type: 'memo', title: '표시 없는 카드' },
        ],
      },
    },
    '/v1/state': {
      chat: {
        threads: [
          { id: 'th-marked', title: '소속 확인된 진행 스레드 OW-UNK-1', status: 'running', boardId: 'board-x' },
          { id: 'th-via-card', title: '소속 확인된 카드 스레드 OW-UNK-2', status: 'running', cardId: 'card-marked' },
          { id: 'th-free', title: '표시 없는 진행 스레드', status: 'running' },
        ],
      },
      tasks: [
        { id: 'task-marked', title: '소속 확인된 진행 태스크 OW-UNK-3', status: 'running', boardId: 'board-x' },
        { id: 'task-free', title: '표시 없는 진행 태스크', status: 'running' },
      ],
    },
  })

  assert.deepEqual(runIds(body).sort(), ['task-free', 'th-free'])
  for (const leaked of ['OW-UNK-1', 'OW-UNK-2', 'OW-UNK-3', 'th-marked', 'th-via-card', 'task-marked']) {
    assert.equal(text.includes(leaked), false, `board-marked ongoingWork leaked when board unknown: ${leaked}`)
  }
  const note = body.context.unavailable.find(item => item.field === 'ongoingWork' && /현재 보드를 알 수 없어/.test(item.reason))
  assert.ok(note, 'must report omitted board-marked ongoingWork items when current board is unknown')
})

test('ONGOINGROOM all 4 paths (Claude, Codex, stdio, agy): other-board ongoingWork titles never appear, and negative control detects unfiltered leaks', async () => {
  const ROOM_A_THREAD = '방 A 진행 스레드 PATH-OK-THREAD'
  const ROOM_A_TASK = '방 A 진행 태스크 PATH-OK-TASK'
  const OTHER_THREAD = '방 B 진행 스레드 PATH-LEAK-THREAD'
  const OTHER_TASK = '방 B 진행 태스크 PATH-LEAK-TASK'
  const OTHER_CARD = '방 B 비밀 카드 PATH-LEAK-CARD'
  const SECRET_VAL = 'PathSecretCANARY42'

  const stateFixture = {
    activeBoardId: 'board-a',
    agenda: { id: 'board-a', title: '방 A 보드' },
    desk: { activeAgendaId: 'board-a', activeCardId: 'card-a', selectedCardIds: ['card-a'] },
    cards: [
      { id: 'card-a', type: 'memo', boardId: 'board-a', title: '방 A 메모' },
      { id: 'card-b', type: 'memo', boardId: 'board-b', title: OTHER_CARD },
    ],
  }
  const routes = {
    '/v1/desk/current': { generation: 1, state: stateFixture },
    '/v1/brief/context': { board: { id: 'board-a', title: '방 A 보드' }, cards: [{ cardId: 'card-a', kind: 'memo', title: '방 A 메모', boardId: 'board-a' }] },
    '/v1/state': {
      chat: {
        threads: [
          { id: 'th-a', title: `${ROOM_A_THREAD} password=${SECRET_VAL}`, status: 'running', boardId: 'board-a' },
          { id: 'th-b', title: OTHER_THREAD, status: 'running', boardId: 'board-b' },
        ],
      },
      tasks: [
        { id: 'task-a', title: ROOM_A_TASK, status: 'running', boardId: 'board-a' },
        { id: 'task-b', title: OTHER_TASK, status: 'running', boardId: 'board-b' },
      ],
    },
  }
  const fetchImpl = bridge(routes)

  // 누출 검사기(양성/음성 대조 공용)
  const ongoingLeaksIn = text => {
    const leaks = []
    for (const [label, needle] of [
      ['다른 방 진행 스레드 제목', OTHER_THREAD],
      ['다른 방 진행 태스크 제목', OTHER_TASK],
      ['다른 방 카드 제목', OTHER_CARD],
      ['비밀값', SECRET_VAL],
    ]) {
      if (text.includes(needle)) leaks.push(label)
    }
    return leaks
  }
  const assertNoOtherRoomOngoing = (text, { expectRoomAWork = true } = {}) => {
    assert.deepEqual(ongoingLeaksIn(text), [], 'other-room ongoingWork or secret must not appear')
    if (expectRoomAWork) {
      assert.ok(text.includes(ROOM_A_THREAD), 'this room ongoing thread title stays visible')
      assert.ok(text.includes(ROOM_A_TASK), 'this room ongoing task title stays visible')
    }
  }

  // 음성 대조: 필터·가림이 없는 원시 브리지 상태에 같은 검사기를 대면 실패한다.
  const unfilteredSnapshot = JSON.stringify({ state: stateFixture, ongoing: routes['/v1/state'] })
  assert.throws(() => assertNoOtherRoomOngoing(unfilteredSnapshot), /other-room ongoingWork or secret must not appear/)
  assert.deepEqual(
    ongoingLeaksIn(unfilteredSnapshot).sort(),
    ['다른 방 진행 스레드 제목', '다른 방 진행 태스크 제목', '다른 방 카드 제목', '비밀값'].sort(),
  )

  // 1) stdio 경로 (startEgdeskStdioMcp)
  const stdioText = await new Promise((resolve, reject) => {
    const input = new PassThrough()
    const output = new PassThrough()
    const { bridge: stdioBridge } = startEgdeskStdioMcp({ input, output, port: 39681, fetchImpl })
    let buf = ''
    output.on('data', chunk => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl >= 0) {
        stdioBridge.close?.()
        try {
          const reply = JSON.parse(buf.slice(0, nl))
          resolve(reply.result.content[0].text)
        } catch (err) { reject(err) }
      }
    })
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } })}\n`)
  })
  assertNoOtherRoomOngoing(stdioText)

  // 2) Claude 경로 (createClaudeSingleToolMcp)
  const claude = createClaudeSingleToolMcp({
    threadId: 'th-claude-ow',
    tools: [{ type: 'function', name: 'egdesk_list_context', description: 'List context', inputSchema: { type: 'object', properties: {} } }],
    bridgePort: 39681,
    fetchImpl,
    readFile: () => '',
  })
  const claudeOut = await claude.handle({
    kind: 'mcpMessage',
    requestId: 'req-ow-1',
    request: {
      subtype: 'mcp_message',
      server_name: 'egdesk',
      message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    },
  })
  const claudeText = claudeOut.write.response.response.mcp_response.result.content[0].text
  assertNoOtherRoomOngoing(claudeText)

  // 3) Codex 경로 (createCodexSingleToolController)
  const codexReplies = []
  const codex = createCodexSingleToolController({
    respond: (id, payload) => codexReplies.push({ id, payload }),
    bridgePort: 39681,
    fetchImpl,
    readFile: () => '',
  })
  codex.bindThread('th-codex-ow', [{ type: 'function', name: 'egdesk_list_context', description: 'List context', inputSchema: { type: 'object', properties: {} } }])
  codex.interceptServerRequest(
    { id: 11, method: 'item/tool/call', params: { threadId: 'th-codex-ow', tool: 'egdesk', arguments: {} } },
    undefined,
    () => { throw new Error('guidance call must not delegate') },
  )
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(codexReplies.length, 1)
  const codexText = codexReplies[0].payload.contentItems[0].text
  assertNoOtherRoomOngoing(codexText)

  // 4) Antigravity(agy) 경로 (createAntigravitySingleToolRpcWrapper + createAntigravityCardMcpServer)
  const reader = createEgdeskReadOnlyCardReader({ getDeskStore: () => ({ current: () => ({ state: stateFixture }) }) })
  const wrapper = createAntigravitySingleToolRpcWrapper({ port: 39681, fetchImpl, readFile: () => '' })
  const agyServer = createAntigravityCardMcpServer({ cardReader: reader, rpcWrapper: wrapper.rpcWrapper })
  const agyReply = await agyServer.handleRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'egdesk', arguments: {} } },
    { boardId: 'board-a' },
    'nonce-ow-agy',
  )
  const agyText = agyReply.result.content[0].text
  const agyBody = JSON.parse(agyText)
  assert.equal(agyBody.context.ongoingWork, null)
  assert.equal(agyBody.context.ongoingWorkRead, false)
  assertNoOtherRoomOngoing(agyText, { expectRoomAWork: false })
  assert.ok(agyText.includes('방 A 메모'))
})
