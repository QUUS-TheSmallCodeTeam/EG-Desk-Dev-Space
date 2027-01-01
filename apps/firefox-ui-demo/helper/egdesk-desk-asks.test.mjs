// 사람이 보통 말로 하는 부탁을 바깥 AI가 책상 도구로 옮길 때: 한 번에 통하는지, 안 될 때 까닭과 다음 할 일을 듣는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { createDeskToolsHttpHandler, validateDeskAnnotatePayload, validateDeskArrangePayload } from './egdesk-desk-tools-http.mjs'
import { DESK_MCP_TOOLS } from './egdesk-desk-mcp-core.mjs'
import { createEarlierDesk } from './egdesk-desk-earlier.mjs'
import { openDeskStore } from './egdesk-desk-store.mjs'
import { DESK_WIDGET_SHAPES, widgetSpecAsMeant } from './egdesk-desk-widget-shapes.mjs'
import { createEgdeskMcpServer } from './egdesk-mcp-core.mjs'
import { validateVisualWidgetSpec } from '../overlay/resources/EGDeskVisualWidgets.sys.mjs'

const schemaOf = name => DESK_MCP_TOOLS.find(tool => tool.name === name).inputSchema.properties

test('치워 달라는 부탁은 takeBack 하나로 가고, 다른 바꾸기와 섞이지 않는다', () => {
  assert.deepEqual(validateDeskArrangePayload({ takeBack: ['all'] }), { ok: true, payload: { takeBack: ['all'] } })
  assert.deepEqual(validateDeskArrangePayload({ takeBack: 'egd-memo-card-7', undoGroupId: 'any' }).payload, { takeBack: ['egd-memo-card-7'] })
  for (const bad of [{ takeBack: [] }, { takeBack: [''] }, { takeBack: ['a/b'] }, { takeBack: [3] }, { takeBack: ['all'], placements: [] }, { takeBack: Array(65).fill('card') }]) {
    const refused = validateDeskArrangePayload(bad)
    assert.equal(refused.ok, false)
    assert.match(refused.error, /\["all"\]/)
  }
  assert.ok(schemaOf('desk_arrange').takeBack)
})

test('폴더 카드에 보이는 이름으로 파일을 열고, 경로는 받지 않는다', () => {
  const file = { kind: 'file', folder: 'egd-file-card-2', name: '가온 견적.md' }
  const { payload } = validateDeskArrangePayload({ openCards: [{ ...file, near: ['egd-file-card-2', '../x'], topic: '세 곳 견주기', side: 'below', path: '/tmp/x', record: {} }] })
  assert.deepEqual(payload.openCards, [{ ...file, near: ['egd-file-card-2'], topic: '세 곳 견주기', side: 'below' }])
  for (const bad of [{ name: undefined }, { folder: '' }, { name: '안/가온.md' }, { name: '..\\x' }, { name: 'a\nb' }]) {
    const refused = validateDeskArrangePayload({ openCards: [{ ...file, ...bad }] })
    assert.equal(refused.reason, 'invalid-file-card')
    assert.match(refused.error, /desk_inspect/)
  }
  assert.equal(validateDeskArrangePayload({ openCards: [{ kind: 'terminal' }] }).reason, 'invalid-open-card', '모르는 종류를 말없이 버리지 않는다')
  assert.match(validateDeskArrangePayload({ openCards: [{ kind: 'browser', url: 'http://127.0.0.1:3000/' }] }).error, /이 컴퓨터나 사설망/)
})

test('이미 놓은 메모의 글만 고칠 수 있다', () => {
  assert.equal(validateDeskAnnotatePayload({ kind: 'memo', targetCardId: 'egd-memo-card-9', text: '바꾼 글' }).payload.targetCardId, 'egd-memo-card-9')
  for (const extra of [{ kind: 'arrow', geometry: { x: 0, y: 0 } }, { geometry: { x: 1, y: 1 } }, { targetCardId: 'a b' }]) {
    assert.equal(validateDeskAnnotatePayload({ kind: 'memo', targetCardId: 'egd-memo-card-9', text: '바꾼 글', ...extra }).ok, false)
  }
})

test('비교표는 AI가 자연스럽게 적는 모양 그대로 표가 된다', () => {
  const table = widget => { const made = validateVisualWidgetSpec(widgetSpecAsMeant(widget)); assert.equal(made.ok, true, made.error); return made.widget }
  const wanted = { columns: ['가온', '나래'], rows: [['단가', '1,200원', '1,050원'], ['납기', '7일', '14일']] }
  const said = [
    { columns: ['항목', '가온', '나래'], rows: wanted.rows },
    { columns: wanted.columns, rows: wanted.rows },
    { headers: ['항목', '가온', '나래'], rows: wanted.rows.map(([label, ...cells]) => ({ label, cells })) },
    { variant: 'matrix', columns: wanted.columns, rows: wanted.rows.map(([label, ...cells]) => ({ label, cells })) },
  ]
  for (const spec of said) {
    const { variant, columns, rows } = table({ widgetType: 'compare', title: '견적', ...spec })
    assert.equal(variant, 'matrix')
    assert.deepEqual(columns, wanted.columns)
    assert.deepEqual(rows.map(row => [row.label, ...row.cells.map(cell => cell.text)]), wanted.rows)
  }
  const options = table({ widgetType: 'compare', options: [{ title: '가온', items: ['7일'] }, { title: '나래', items: ['14일'] }, { title: '다온', items: ['5일'] }] })
  assert.deepEqual(options.sides.map(side => [side.heading, ...side.points]), [['가온', '7일'], ['나래', '14일'], ['다온', '5일']])
  assert.deepEqual(table({ widgetType: 'compare', left: { title: '가온', items: ['7일'] }, right: { title: '나래', items: ['14일'] } }).sides.map(side => side.heading), ['가온', '나래'])
  const kept = { widgetType: 'compare', sides: [{ heading: '가', points: ['x'] }, { heading: '나', points: ['y'] }], verdict: '가' }
  assert.deepEqual(table(kept).sides.map(side => side.points), [['x'], ['y']])
  for (const other of [{ widgetType: 'diagram', nodes: [] }, { widgetType: 'compare', variant: 'quadrant', points: [] }, null]) assert.equal(widgetSpecAsMeant(other), other)
})

test('안내에 적은 모양은 그대로 보내도 거절되지 않는다', () => {
  const read = text => [...text.matchAll(/\{ widgetType:.*?\}(?= ?(?:이고|,? ?[가-힣]|$))/g)].map(([found]) => Function(`const title = '제목'; return ${found}`)())
  const shapes = Object.values(DESK_WIDGET_SHAPES).flatMap(read)
  assert.ok(shapes.length >= 7, String(shapes.length))
  for (const shape of shapes) assert.equal(validateVisualWidgetSpec(widgetSpecAsMeant(shape)).ok, true, JSON.stringify(shape))
  for (const type of Object.keys(DESK_WIDGET_SHAPES)) assert.ok(schemaOf('desk_annotate').spec.description.includes(DESK_WIDGET_SHAPES[type]), type)
})

// 화면 대신 답하는 브리지 하나와, T3의 AI가 부르는 것과 같은 도구.
async function desk(t, { answer = () => ({ ok: true, result: {} }), client = { name: 'claude-code', version: '1' }, earlierDesk = null } = {}) {
  const asked = []
  let base = ''
  const handler = createDeskToolsHttpHandler({
    enabled: () => true, clientCount: () => 1, getOfflineContext: () => ({ cards: [] }), rpcTimeoutMs: 1000, earlierDesk,
    send: (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) },
    readBody: async req => { let text = ''; for await (const chunk of req) text += chunk; return text ? JSON.parse(text) : {} },
    broadcast: event => { asked.push(event); setImmediate(() => fetch(`${base}/v1/desk/respond`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requestId: event.requestId, ...answer(event) }) })) },
  })
  const http = createServer(async (req, res) => { if (!await handler(req, res, new URL(req.url, 'http://127.0.0.1'))) { res.writeHead(404); res.end('{}') } })
  await new Promise(done => http.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${http.address().port}`
  t.after(async () => { handler.dispose(); http.closeAllConnections(); await new Promise(done => http.close(done)) })
  const open = async () => {
    const server = createEgdeskMcpServer({ baseUrl: base, env: {} })
    await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: client } })
    const { sessionToken } = JSON.parse((await server.callTool('egdesk', {})).content[0].text)
    return async (action, args = {}) => { const reply = await server.callTool('egdesk', { action, args, sessionToken }); return { ...JSON.parse(reply.content[0].text), failed: reply.isError === true, size: reply.content[0].text.length } }
  }
  return { asked, base, open }
}

test('화면은 어느 AI의 어느 대화가 놓는지 듣고, 부탁마다 맞는 길로 간다', async t => {
  const { asked, open } = await desk(t)
  const call = await open(), other = await open()
  await call('desk_arrange', { takeBack: ['all'] })
  await call('desk_arrange', { openCards: [{ kind: 'file', folder: 'f', name: '가온 견적.md' }] })
  await call('desk_annotate', { kind: 'memo', text: '한 줄' })
  await other('desk_annotate', { kind: 'memo', targetCardId: 'm', text: '고친 줄' })
  const sent = asked.filter(event => event.op !== 'inspect')
  assert.deepEqual(sent.map(event => event.op), ['take_back', 'arrange_lookup', 'annotate', 'annotate_target'])
  assert.equal(new Set(sent.map(event => event.payload.agent.name)).size, 1)
  assert.equal(sent[0].payload.agent.name, 'claude-code')
  assert.equal(sent[0].payload.agent.run, sent[2].payload.agent.run)
  assert.notEqual(sent[3].payload.agent.run, sent[0].payload.agent.run, '대화마다 따로 거둘 수 있다')
})

test('누구라고 적은 머리글이 이상하면 이름 없이 다룬다', async t => {
  const { asked, base } = await desk(t)
  for (const said of ['<b>x</b>/abcd1234', 'claude', 'claude/ZZZZ', `${'a'.repeat(41)}/abcd1234`]) {
    await fetch(`${base}/v1/desk/arrange`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, 'Sec-Fetch-Site': 'same-origin', 'X-EGDesk-Agent': said }, body: JSON.stringify({ takeBack: ['all'] }) })
  }
  assert.equal(asked.length, 4)
  assert.ok(asked.every(event => event.payload.agent === undefined))
})

test('모양이 틀리면 맞는 모양을, 책상 상태 때문이면 그 까닭만 짧게 듣는다', async t => {
  let reply = { ok: false, status: 400, reason: 'invalid-widget', error: '흐름 도식 위젯에는 최소 2개 이상의 노드가 필요합니다.' }
  const { open } = await desk(t, { answer: event => (event.op === 'inspect' ? { ok: true, result: { cards: [] } } : reply) })
  const call = await open()
  const wrong = await call('desk_annotate', { kind: 'widget', spec: { widgetType: 'diagram', steps: ['가', '나'] } })
  assert.equal(wrong.failed, true)
  assert.equal(wrong.writeLike, DESK_WIDGET_SHAPES.diagram)
  assert.equal(wrong.argsSchema, undefined)
  assert.deepEqual((await call('desk_annotate', { kind: 'widget', spec: { widgetType: 'table' } })).writeLike, DESK_WIDGET_SHAPES, '없는 종류면 넷을 다 알려 준다')
  reply = { ok: false, status: 409, code: 'DESK_EDIT_UNAVAILABLE', error: '사용자가 고쳤어요. 이 메모는 그대로 두었습니다.' }
  const held = await call('desk_annotate', { kind: 'memo', targetCardId: 'm', text: '고친 줄' })
  assert.equal(held.error, reply.error)
  assert.ok(held.size < 400, String(held.size))
  const mistaken = await call('desk_connect', { from: 'a', to: 'b', label: '' })
  assert.ok(mistaken.argsSchema?.properties?.label, '적는 법을 틀린 것이면 양식이 함께 온다')
})

test('책상을 읽으면 같은 카드가 두 번 실리지 않는다', async t => {
  const cards = [{ id: 'm', kind: 'memo', title: '공방 방문', inView: true }]
  const { open } = await desk(t, { answer: () => ({ ok: true, result: { cards, emptyPlaces: [], topography: { clusters: [], existingArtifacts: [{ cardId: 'm' }] } } }) })
  const seen = await (await open())('desk_inspect')
  assert.deepEqual(seen.cards, cards)
  assert.deepEqual(seen.topography, { clusters: [] })
})

test('가려진 책상의 위치와 선택은 남기되 보이는 카드로 보고하지 않고 창이 닫히면 안내를 거둔다', async t => {
  const cards = [{ id: 'm', kind: 'memo', inView: false, seenPart: 0.9 }]
  let obstruction
  const { base, open } = await desk(t, { answer: () => ({ ok: true, result: {
    ontologyMapVersion: 1, ontologyMapObstruction: obstruction, cards, selectedCardId: 'm',
    ...(obstruction ? { note: '이미지를 확인함', screenEvidence: { image: true }, visibleCardsRead: true,
      visibleCards: cards, visibleCardsCount: 1 } : {}),
    emptyPlaces: [], topography: { existingArtifacts: cards, clusters: [] },
  } }) })
  const call = await open()
  for (const reason of ['window-dialog', 'initial-browser']) {
    obstruction = reason
    for (const seen of [await (await fetch(base + '/v1/desk/inspect')).json(), await call('desk_inspect')]) {
      assert.equal(seen.live, true)
      assert.equal(seen.ontologyMapObstruction, reason)
      assert.equal(seen.visibleCardsRead, false)
      assert.equal(seen.visibleCards, undefined)
      assert.equal(seen.visibleCardsCount, undefined)
      assert.deepEqual(seen.screenEvidence, { source: 'obstructed', image: false })
      assert.match(seen.note, reason === 'window-dialog' ? /Firefox 대화상자/ : /처음 열린 브라우저/)
      assert.match(seen.note, /inView.*seenPart/)
      assert.doesNotMatch(seen.note, /이미지를 확인함/)
      assert.deepEqual(seen.cards, cards)
      assert.equal(seen.selectedCardId, 'm')
    }
  }
  obstruction = null
  const restored = await call('desk_inspect')
  assert.equal(restored.screenEvidence, undefined)
  assert.equal(restored.visibleCardsRead, undefined)
  assert.equal(restored.note, undefined)
  assert.deepEqual(restored.cards, cards)
  assert.deepEqual(restored.topography, { clusters: [] })
})

test('카드가 많아 위치 정보가 잘려도 응답 첫머리에서 가림을 알린다', async t => {
  const cards = Array.from({ length: 180 }, (_, i) => ({
    id: 'm' + i, kind: 'memo', seenPart: 0.9, samples: Array(100).fill(1),
  }))
  const { base } = await desk(t, { answer: () => ({ ok: true, result: {
    cards, ontologyMapVersion: 1, ontologyMapObstruction: 'window-dialog',
  } }) })
  const seen = await (await fetch(base + '/v1/desk/inspect')).json()
  assert.ok(seen.cards.length > 0 && seen.cards.length < cards.length)
  assert.equal(seen.cards[0].seenPart, 0.9)
  assert.equal(seen.ontologyMapObstruction, 'window-dialog')
  assert.equal(seen.visibleCardsRead, false)
  assert.equal(seen.screenEvidence.source, 'obstructed')
  assert.ok(Object.keys(seen).indexOf('note') < Object.keys(seen).indexOf('cards'))
})

test('첫 안내의 카드 이름은 종류가 아니라 책상에 보이는 이름이고, 글을 못 주는 카드는 대신 할 일을 말한다', async () => {
  const state = { agenda: { id: 'agenda-default', memberCardIds: ['b', 'f', 'm'] }, desk: { activeAgendaId: 'agenda-default' }, cards: [
    { id: 'b', type: 'browser', title: 'browser', sourceRef: { uri: 'https://gongbang.example/visit' }, runtimeState: { uri: 'https://gongbang.example/visit', title: '공방 방문 안내' } },
    { id: 'f', type: 'file', title: 'file' }, { id: 'm', type: 'memo', title: 'memo', runtimeState: { text: '공방 방문\n견본 상자' } }] }
  const cards = [['b', 'browser', '공방 방문 안내'], ['f', 'file', '견적 비교'], ['m', 'memo', '공방 방문']].map(([id, kind, title]) => ({ id, kind, title }))
  const server = createEgdeskMcpServer({ baseUrl: 'http://127.0.0.1:41238', env: {}, fetchImpl: async url => {
    const { pathname } = new URL(url)
    if (pathname === '/v1/desk/current') return Response.json({ state })
    if (pathname === '/v1/desk/inspect') return Response.json({ ok: true, live: true, cards })
    return Response.json({ ok: false }, { status: 404 })
  } })
  const guide = JSON.parse((await server.callTool('egdesk', {})).content[0].text)
  assert.deepEqual(guide.context.visibleCards.map(card => card.title), ['공방 방문 안내', '견적 비교', '공방 방문'])
  const read = async cardId => JSON.parse((await server.callTool('egdesk', { action: 'egdesk_read_card', args: { cardId }, sessionToken: guide.sessionToken })).content[0].text)
  const page = await read('b')
  assert.equal(page.status, 'metadata_only')
  assert.equal(page.url, 'https://gongbang.example/visit')
  assert.match(page.next, /웹 읽기 도구/)
  assert.match((await read('f')).next, /files/)
  const memo = await read('m')
  assert.equal(memo.next, undefined)
  assert.match(JSON.stringify(memo.visibleText), /견본 상자/)
})

test('고른 카드는 저장해 둔 때가 아니라 지금 화면의 것이다', async () => {
  const card = (id, title) => ({ id, kind: 'memo', title })
  const cards = [card('a', '가온'), card('b', '나래'), card('c', '다온')]
  const saved = { agenda: { id: 'agenda-default', memberCardIds: ['a', 'b', 'c'] }, desk: { activeAgendaId: 'agenda-default', activeCardId: 'c' }, cards: cards.map(({ id }) => ({ id, type: 'memo' })) }
  const chosen = async inspect => {
    const server = createEgdeskMcpServer({ baseUrl: 'http://127.0.0.1:41238', env: {}, fetchImpl: async url => {
      const { pathname } = new URL(url)
      if (pathname === '/v1/desk/current') return Response.json({ state: saved })
      return pathname === '/v1/desk/inspect' ? Response.json({ ok: true, cards, ...inspect }) : Response.json({ ok: false }, { status: 404 })
    } })
    return JSON.parse((await server.callTool('egdesk', {})).content[0].text).context.selectedCards.map(item => item.title)
  }
  assert.deepEqual(await chosen({ live: true, selectedCardId: null }), [])
  assert.deepEqual(await chosen({ live: true, selectedCardId: 'a' }), ['가온'])
  assert.deepEqual(await chosen({ live: true, selectedCardId: 'b', selectedCardIds: ['a', 'b'] }), ['가온', '나래'])
  assert.deepEqual(await chosen({ live: false }), ['다온'], '창이 닫혀 있으면 마지막에 저장된 것을 말한다')
})

// 어제 저녁까지 쓰고 오늘 아침에 두 장을 닫은 책상.
function usedYesterday(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'desk-earlier-'))
  let now = new Date(2026, 11, 29, 18, 20).getTime()
  const store = openDeskStore({ dataDir: path.join(dataDir, 'desk'), ownerScope: 'test', now: () => now })
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true }) })
  const card = (id, type, runtimeState) => ({ id, type, geometry: { x: 1, y: 1, width: 240, height: 160 }, runtimeState })
  const all = [
    card('memo-1', 'memo', { text: '\n공방 방문\n견본 상자 준비' }), card('page-1', 'browser', { uri: 'https://gongbang.example/visit?q=1', title: '' }),
    card('table-1', 'widget', { widgetType: 'compare', title: '견적 비교표' }), card('shell-1', 'terminal', {}), card('of-board', 'memo', { text: '보드의 메모' }),
  ]
  const save = cards => store.saveCurrent({ state: { version: 1, agenda: { id: 'a' }, cards, boardProjections: { projections: { p: { id: 'p', members: [{ viewId: 'of-board' }] } } } }, parentGeneration: store.current().generation, reason: 'explicit' })
  save(all)
  now = new Date(2026, 11, 30, 9, 5).getTime()
  save(all.filter(item => !['memo-1', 'table-1'].includes(item.id)))
  return { earlier: createEarlierDesk({ store: () => store, now: () => now }), later: at => { now = at } }
}

test('어제 마지막에 있었고 지금은 없는 카드를 이름으로 알려 준다', t => {
  const { earlier, later } = usedYesterday(t)
  assert.deepEqual(earlier.since([{ id: 'page-1' }, { id: 'new-today' }]), { when: '어제 18:20', stillOpen: 1,
    closedSince: [{ id: 'memo-1', kind: 'memo', title: '공방 방문' }, { id: 'table-1', kind: 'widget', title: '견적 비교표' }] })
  assert.deepEqual(earlier.find('memo-1'), { generation: 1, when: '어제 18:20' })
  for (const other of ['shell-1', 'of-board', 'new-today', undefined]) assert.equal(earlier.find(other), null, String(other))
  assert.equal(earlier.since([]).closedSince.find(item => item.id === 'page-1').title, 'gongbang.example', '제목이 없으면 주소의 이름만')
  later(new Date(2026, 11, 31, 8, 0).getTime())
  assert.equal(earlier.since([]).when, '어제 09:05', '날이 바뀌면 그날 마지막 책상을 다시 본다')
  assert.equal(earlier.find('memo-1'), null)
  assert.equal(createEarlierDesk({ store: () => null }).since([]), null)
  assert.equal(createEarlierDesk({ store: () => ({ generations() { throw new Error('locked') } }) }).since([]), null, '기록을 못 읽어도 지금 책상은 답한다')
})

test('어제 하던 것을 펼쳐 달라면 책상을 읽고 그 id로 한 번에 연다', async t => {
  const { earlier } = usedYesterday(t)
  const { asked, open } = await desk(t, { earlierDesk: earlier, answer: event => ({ ok: true, result: event.op === 'inspect' ? { cards: [{ id: 'page-1' }] } : {} }) })
  const call = await open()
  const { lastDay } = await call('desk_inspect')
  assert.deepEqual(lastDay.closedSince.map(item => item.id), ['memo-1', 'table-1'])
  assert.equal(JSON.stringify(lastDay).includes('견본 상자'), false, '카드의 내용은 AI를 거치지 않는다')
  await call('desk_arrange', { openCards: lastDay.closedSince.map(({ id }) => ({ kind: 'earlier', id, topic: '이어서 보기' })) })
  const sent = asked.at(-1)
  assert.equal(sent.op, 'arrange_lookup')
  assert.deepEqual(sent.payload.openCards, ['memo-1', 'table-1'].map(id => ({ kind: 'earlier', id, topic: '이어서 보기', generation: 1, when: '어제 18:20' })))
  const before = asked.length, unknown = await call('desk_arrange', { openCards: [{ kind: 'earlier', id: 'no-such' }] })
  assert.equal(unknown.reason, 'earlier-card-unknown')
  assert.match(unknown.error, /lastDay\.closedSince/)
  assert.equal(unknown.argsSchema, undefined)
  assert.equal(asked.length, before, '모르는 카드면 화면에 보내지 않는다')
})

test('전용 책상이 꺼져 있으면 그 책상의 폴더에서 여는 명령을 그대로 알려 준다', async t => {
  const folder = mkdtempSync(path.join(tmpdir(), "it's a desk "))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const opens = async env => {
    const mcp = createEgdeskMcpServer({ env, projectProbe: async () => 'absent', fetchImpl: async () => { throw new Error('꺼져 있음') } })
    try {
      const { note } = JSON.parse((await mcp.callTool('egdesk', {})).content[0].text).context
      assert.match(note, /백그라운드로 실행/, '그냥 돌리면 시간이 다 되어 창이 다시 닫힌다')
      const [, cd] = note.match(/(cd .+) && node apps\/firefox-ui-demo\/scripts\/run-egdesk-project\.mjs /)
      return execFileSync('/bin/sh', ['-c', cd + ' && pwd -P'], { encoding: 'utf8' }).trim()
    } finally {
      mcp.dispose()
    }
  }
  assert.equal(await opens({}), realpathSync(path.resolve(import.meta.dirname, '../../..')))
  assert.equal(await opens({ EGDESK_PROJECT_DESK_ROOT: folder }), realpathSync(folder), '고정판은 이 파일을 다른 폴더에서 돌린다')
})
