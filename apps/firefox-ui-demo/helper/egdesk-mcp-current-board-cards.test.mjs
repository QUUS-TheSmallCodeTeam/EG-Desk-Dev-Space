// 보드를 따로 나누지 않은 책상에서 바깥 AI(하나뿐인 egdesk 도구)가 지금 책상의 카드를 읽는지 확인한다.
// 이런 책상에는 boardProjections 가 비어 있고, 지금 보드에 든 카드는 agenda.memberCardIds 에만 적혀 있다.
import test from 'node:test'
import assert from 'node:assert/strict'

import { extractVisualBriefCanvasContext } from './codex-bridge-http.mjs'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'

const memo = (id, body, more = {}) => ({ id, type: 'memo', title: `${id} 제목`, runtimeState: { id, title: `${id} 제목`, text: body }, ...more })

// closed: 화면이 닫혀 있을 때의 브리지. 저장된 카드를 모두, 지금 보드의 제목만 붙여 돌려준다.
async function deskWith(state, { closed = false } = {}) {
  const saved = { ok: true, available: true, live: false, ...extractVisualBriefCanvasContext({ deskCurrent: { state } }) }
  const server = createEgdeskMcpServer({
    baseUrl: 'http://127.0.0.1:41237',
    env: {},
    fetchImpl: async url => {
      const { pathname } = new URL(url)
      if (pathname === '/v1/desk/current') return Response.json({ state })
      if (closed && (pathname === '/v1/desk/inspect' || pathname === '/v1/brief/context')) return Response.json(saved)
      return Response.json({ ok: false }, { status: 404 })
    },
  })
  const text = async (action, args) => JSON.parse((await server.callTool('egdesk', { action, args, sessionToken })).content[0].text)
  const { sessionToken } = JSON.parse((await server.callTool('egdesk', {})).content[0].text)
  return { list: async () => (await text('egdesk_list_cards', {})).cards.map(card => card.cardId), read: cardId => text('egdesk_read_card', { cardId }) }
}

test('보드를 나누지 않은 책상에서도 지금 책상에 든 카드를 나열하고 읽는다', async () => {
  const desk = await deskWith({
    agenda: { id: 'agenda-default', title: '내 책상', memberCardIds: ['mine', 'theirs'] },
    desk: { activeAgendaId: 'agenda-default' },
    boardProjections: { projections: {}, activeProjectionId: null },
    cards: [memo('mine', '내일 할 일'), memo('stray', '목록에 없는 카드'), memo('theirs', '다른 보드의 글', { boardId: 'board-other' })],
  })
  assert.deepEqual(await desk.list(), ['mine'])
  const mine = await desk.read('mine')
  assert.notEqual(mine.status, 'refused')
  assert.equal(mine.title, 'mine 제목')
  assert.match(JSON.stringify(mine), /내일 할 일/)
  for (const id of ['stray', 'theirs']) assert.equal((await desk.read(id)).code, 'CARD_OUT_OF_SCOPE', id)
})

test('화면이 닫혀 있어도 저장된 책상에서 지금 보드의 카드만 나열하고 읽는다', async () => {
  const desk = await deskWith({
    agenda: { id: 'agenda-default', title: '내 책상', memberCardIds: ['mine', 'theirs'] },
    desk: { activeAgendaId: 'agenda-default' },
    boardProjections: { projections: {}, activeProjectionId: null },
    cards: [memo('mine', '내일 할 일'), memo('stray', '목록에 없는 카드'), memo('theirs', '다른 보드의 글', { boardId: 'board-other' })],
  }, { closed: true })
  assert.deepEqual(await desk.list(), ['mine'])
  assert.match(JSON.stringify(await desk.read('mine')), /내일 할 일/)
  for (const id of ['stray', 'theirs']) assert.equal((await desk.read(id)).code, 'CARD_OUT_OF_SCOPE', id)
})

test('열려 있는 보드가 따로 정해져 있으면 agenda 목록이 그 보드 밖의 카드를 열어 주지 않는다', async () => {
  const desk = await deskWith({
    activeBoardId: 'board-now',
    agenda: { id: 'agenda-default', memberCardIds: ['old'] },
    cards: [memo('now', '지금 보드의 글', { boardId: 'board-now' }), memo('old', '앞서 보던 글')],
  })
  assert.deepEqual(await desk.list(), ['now'])
  assert.equal((await desk.read('old')).code, 'CARD_OUT_OF_SCOPE')
})

test('그림·표 카드는 화면에 보이는 글을 줄 단위로 읽고, 색이나 식별자 같은 속값은 싣지 않는다', async () => {
  const widget = (id, runtimeState) => ({ id, type: 'widget', runtimeState: { id, ...runtimeState } })
  const desk = await deskWith({
    agenda: { id: 'agenda-default', memberCardIds: ['table', 'drawing'] },
    cards: [
      widget('table', {
        widgetType: 'compare', variant: 'matrix', title: '비교표', subtitle: '두 가지 안', columns: ['비용', '속도'],
        rows: [{ label: '첫째 안', cardId: 'secret-card', cells: [{ text: '3만 원', tone: 'good' }, { text: '빠름', tone: 'neutral' }] }],
      }),
      widget('drawing', {
        widgetType: 'diagram', variant: 'artboard', title: '그림', footer: '끝',
        panels: [{ step: '1', title: '평소', tone: 'neutral', svg: { viewBox: '0 0 10 10', children: [{ tag: 'g', attrs: { id: 'grp' }, children: [{ tag: 'text', attrs: { x: '1' }, text: '레일 숨김' }] }] } }],
      }),
    ],
  })
  const table = await desk.read('table')
  assert.equal(table.status, 'read')
  assert.equal(table.title, '비교표')
  assert.deepEqual(table.visibleText, ['두 가지 안', '비용', '속도', '첫째 안', '3만 원', '빠름'])
  const drawing = await desk.read('drawing')
  assert.deepEqual(drawing.visibleText, ['끝', '1 · 평소', '레일 숨김'])
})

test('허락 카드를 읽으면 무엇을 물었고 사람이 무엇이라고 답했는지가 온다', async () => {
  const at = new Date(2026, 11, 30, 8, 5).getTime()
  const asked = (id, more) => ({ id, type: 'widget', runtimeState: { id, widgetType: 'approval', variant: 'receipt', title: '메일 보내기', requestId: 'req-1', headline: '가온에 견적 요청 메일을 보낼까요?', targetLabel: '가온 상자',
    previewLines: ['단가와 납기를 알려 주세요.'], consequence: '보내면 되돌릴 수 없어요.', approveLabel: '보내기', cancelLabel: '취소', status: 'pending', decidedAt: null, ...more } })
  const desk = await deskWith({
    agenda: { id: 'agenda-default', memberCardIds: ['waits', 'yes', 'no', 'back', 'told'] },
    cards: [asked('waits'), asked('yes', { status: 'approved', decidedAt: at }), asked('no', { status: 'cancelled', decidedAt: at }), asked('back', { status: 'cancelled', rejectMode: true, cancelLabel: '반려', reason: '단가부터 다시', decidedAt: at }), asked('told', { status: 'approved' })],
  })
  const says = async id => (await desk.read(id)).visibleText
  const question = ['가온에 견적 요청 메일을 보낼까요?', '대상: 가온 상자', '보내면 되돌릴 수 없어요.', '단가와 납기를 알려 주세요.']
  assert.deepEqual(await says('waits'), ['승인 대기: 사용자가 아직 답하지 않음', ...question])
  assert.deepEqual(await says('yes'), ['사용자의 답: 승인 (12월 30일 08:05)', ...question])
  assert.deepEqual(await says('no'), ['사용자의 답: 취소 (12월 30일 08:05)', ...question])
  assert.deepEqual(await says('back'), ['사용자의 답: 반려 (12월 30일 08:05)', '까닭: 단가부터 다시', ...question])
  assert.deepEqual(await says('told'), ['카드에 적힌 상태: 승인', ...question], '누른 적이 없는 답을 사용자가 했다고 하지 않는다')
})
