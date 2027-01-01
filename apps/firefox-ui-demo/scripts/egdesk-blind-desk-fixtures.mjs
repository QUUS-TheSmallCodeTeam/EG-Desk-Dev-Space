import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createEgdeskMcpServer } from '../helper/egdesk-mcp-core.mjs'
import { EGDESK_FILE_ENDPOINTS } from '../helper/egdesk-file-http.mjs'
import { waitUntil } from './egdesk-real-firefox-bridge.support.mjs'
import { startFixtureServer } from './real-window-qa/fixture-server.mjs'

export const BLIND_DESKS = ['messy', 'review', 'boards', 'laid', 'yesterday', 'interrupted']

async function deskCalls(bridge) {
  const mcp = createEgdeskMcpServer({ baseUrl: bridge.baseUrl })
  const body = async input => JSON.parse((await mcp.callTool('egdesk', input)).content[0].text)
  const { sessionToken } = await body({})
  return async (action, args) => {
    const result = await body({ action, args, sessionToken })
    assert.equal(result.ok, true, action)
    return result
  }
}

export async function registerFixtureFolder(origin, root) {
  const headers = { 'Content-Type': 'application/json' }
  const call = async (name, body) => {
    const reply = await fetch(origin + EGDESK_FILE_ENDPOINTS[name], {
      method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    assert.equal(reply.ok, true, name)
    const message = await reply.json()
    assert.equal(message.ok, true, name)
    return message.result
  }
  const channel = await call('openPickerChannel', {})
  headers['X-EGDesk-Picker-Channel'] = channel.token
  const { requestId } = await call('beginPicker', { purpose: 'folder' })
  const { selectionId } = await call('completePicker', { requestId, absolutePath: root })
  return call('registerRoot', { selectionId })
}

/** 사람이 고른 폴더처럼 카드가 기억하게 연다. 기억하지 않으면 껐다 켰을 때 폴더를 이은 적이 없는 카드가 된다. */
async function openSyntheticFile(firefox, rootHandle, pane) {
  const cardId = await firefox.callChrome((placement, root) => window.__egdesk.cardRuntime.openFileCard({
    openMode: 'new', restore: true, placement, record: { version: 1, root },
  }).id, pane, rootHandle)
  const opened = await waitUntil(() => firefox.callChrome(async (id, handle) => {
    const fileCard = document.getElementById(id)
    if (fileCard?.dataset.restored !== 'true') return false
    return fileCard._fileView.openRoot(handle)
  }, cardId, rootHandle), { label: 'fictional file folder' })
  assert.equal(opened, true)
  return cardId
}

const cardIds = () => [...document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card')].map(card => card.id)
const memo = (text, x, y, width, height) => ({ kind: 'memo', text, geometry: { x, y, width, height } })
const ESTIMATES = {
  id: 'fixture-estimates', widgetType: 'compare', variant: 'matrix', title: '이사 업체 세 곳', columns: ['금액', '보험'],
  rows: [{ label: '가온 이사', cells: ['320만 원', '따로'] }, { label: '나래 이사', cells: ['345만 원', '포함'] }, { label: '다온 이사', cells: ['410만 원', '포함'] }],
}
const PAGES = {
  visit: ['공방 방문 안내', '<p>시연은 금요일 오후 2시에 시작합니다.</p><p>준비물은 견본 상자입니다.</p>'],
  moving: ['창고 이사 견적 안내', '<p>견적은 짐을 본 날부터 7일 동안 그대로입니다.</p><p>보험을 넣으면 하루 먼저 알려 주세요.</p>'],
}

// 대화마다 [말한 쪽, 한 말, 몇 분 전]. run이 있으면 AI가 아직 하고 있는 일이다.
const TALKS = {
  boards: [
    { id: 'moving', title: '창고 이전 견적', board: '창고 이전 견적', said: [['user', '이사 업체 세 곳을 보험까지 넣어 다시 견줘 줘', 2]], run: { ago: 2 } },
    { id: 'closing', title: '12월 정산', board: '12월 정산', said: [['user', '12월 정산 맞춰 줘', 22], ['assistant', '은행 내역이 두 벌 있습니다. 어느 쪽으로 맞출지 골라 주세요.', 9]],
      run: { ago: 9, pendingUserInputs: [{ userInputId: 'ask', status: 'pending', questions: [{ questionId: 'which', header: '정산 기준', question: '어느 은행 내역으로 맞출까요?', allowsOther: true, isSecret: false,
        options: [{ label: '첫째 통장', description: '거래 212건' }, { label: '둘째 통장', description: '거래 87건' }] }] }] } },
    { id: 'contract', title: '신규 계약서 검토', said: [['user', '계약서에서 걸리는 조항 짚어 줘', 80], ['assistant', '자동 갱신 조항의 해지 통보 기한이 60일로 깁니다.', 61]] },
    { id: 'website', title: '홈페이지 문구', said: [['user', '첫 화면 문구 세 개만 뽑아 줘', 300], ['assistant', '세 가지를 짧은 것부터 적었습니다.', 298]] },
  ],
  interrupted: [{ id: 'moving', title: '이사 업체 견주기', said: [['user', '이사 업체 세 곳을 견줘 줘', 3]], run: { ago: 3 } }],
}

// 계정 상태는 격리한 모의 서버에서 받는다. 여기서는 대화와 진행 중인 일만 차린다.
function showTalks(rooms) {
  const { agenda, codexBridge, state: { codex } } = window.__egdesk, now = Date.now(), at = ago => now - ago * 60000, boards = agenda.list({ filter: 'all', query: '' })
  codex.threads = rooms.map(({ id, title, board, said }) => ({ id, type: 'dm', title, subtitle: '', participants: ['나', 'Codex'], participantRoles: { 나: 'owner', Codex: 'member' }, profileEnabled: false,
    agentProfileId: null, toolMode: null, systemPrompt: null, pinned: false, conversationId: 'talk-' + id, unreadCount: 0, createdAt: at(3000), updatedAt: at(said.at(-1)[2]),
    messages: said.map(([role, content, ago], i) => ({ id: `said-${id}-${i}`, role, content, ts: at(ago), createdAt: at(ago), ...(role === 'assistant' ? { engineId: 'codex', author: 'Codex' } : {}) })),
    ...(board ? { boardId: boards.find(row => row.title === board).id } : {}) }))
  codex.activeThreadId = rooms.at(-1).id
  codex.chatProtocol.connection = 'online'
  codex.chatProtocol.runs = Object.fromEntries(rooms.filter(room => room.run).map(({ id, run: { ago, ...more } }) => ['run-' + id, { runId: 'run-' + id, conversationId: 'talk-' + id, localThreadId: id, clientThreadId: id,
    status: 'running', engineId: 'codex', startedAt: at(ago), createdAt: at(ago), updatedAt: now, activities: [], items: [], pendingApprovals: [], ...more }]))
  // 두 번 누르면 접힌 모양은 그대로이고, 새로 받은 소식으로 다시 그린다.
  for (let i = 0; i < 2; i++) codexBridge.toggleTaskBoard()
  return true
}

// 앱이 승인 요청을 받았을 때 하는 대로 그 대화에 더하고, 다시 그리고, 위쪽에 알린다.
function askApproval(reason) {
  const { codexBridge, state } = window.__egdesk, [run] = Object.values(state.codex.chatProtocol.runs)
  run.pendingApprovals.push({ id: 'approve', approvalId: 'approve', kind: 'commandExecution', status: 'pending', scope: 'request', choices: ['accept', 'decline'], reason })
  for (let i = 0; i < 2; i++) codexBridge.toggleTaskBoard()
  state.noteChatAttention({ event: 'approval.required', runId: run.runId }, run)
  return true
}

// 지금까지 저장된 책상을 어제 저녁 것으로 만든다. 임시 책상의 자료에만 쓴다.
export function backdateDesk(dataDir, now = new Date()) {
  const folder = path.join(dataDir, 'desk'), file = fs.readdirSync(folder).find(name => /^desk-.*\.sqlite$/.test(name))
  const evening = new Date(now)
  evening.setDate(evening.getDate() - 1)
  evening.setHours(18, 20, 0, 0)
  const db = new DatabaseSync(path.join(folder, file))
  try {
    db.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
    const locks = db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('desk_generations_immutable', 'board_revisions_immutable')").all()
    for (const { name } of locks) db.exec('DROP TRIGGER ' + name)
    const rows = db.prepare('SELECT generation FROM desk_generations ORDER BY generation').all()
    const move = db.prepare('UPDATE desk_generations SET created = ?, window_start = ? WHERE generation = ?')
    rows.forEach(({ generation }, i) => { const at = evening.getTime() - (rows.length - 1 - i) * 60000; move.run(at, at, generation) })
    db.prepare('UPDATE board_revisions SET created = ?').run(evening.getTime())
    db.prepare('UPDATE boards SET created = ?, updated = ?').run(evening.getTime(), evening.getTime())
    for (const { sql } of locks) db.exec(sql)
    db.exec('COMMIT')
    return rows.length
  } finally { db.close() }
}

/** 책상 하나를 차린다. midway가 있으면 사람이 글을 쓰는 중에 AI가 돌아오는 책상이다. */
export async function seedBlindDesk(stack, scene, width, height) {
  const { firefox, bridge, dataDir } = stack
  const call = await deskCalls(bridge)
  const layout = (x, y, w, h) => ({
    x: Math.round(x * width), y: Math.round(y * height),
    width: Math.round(w * width), height: Math.round(h * height),
  })
  let web = null, midway = null
  const stop = async () => { await web?.stop() }
  // 새로 놓인 카드의 id를 돌려준다. person이면 사람이 둔 것이라 AI가 놓았다는 표시를 남기지 않는다.
  const lay = async (open, { person = false } = {}) => {
    const before = await firefox.callChrome(cardIds)
    await open()
    const ids = (await firefox.callChrome(cardIds)).filter(id => !before.includes(id))
    if (person) await firefox.callChrome(cards => {
      for (const id of cards) {
        const card = document.getElementById(id)
        delete card._agentMark
        card.querySelector('.egd-card-origin')?.remove()
      }
    }, ids)
    return ids
  }
  const arrange = (cards, who) => lay(() => call('desk_arrange', { openCards: cards }), who)
  const widget = (spec, geometry, who) => lay(() => call('desk_annotate', { kind: 'widget', spec, geometry }), who)
  const openPage = async (name, placement) => {
    const [title, body] = PAGES[name], dir = path.join(dataDir, 'web-example')
    fs.mkdirSync(dir, { mode: 0o700 })
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><html lang="ko"><meta charset="utf-8"><title>' + title + '</title><h1>' + title + '</h1>' + body, { mode: 0o600 })
    web = await startFixtureServer({ dir, port: 0 })
    const url = 'http://127.0.0.1:' + web.port + '/index.html'
    const id = await firefox.callChrome((address, at) => window.__egdesk.cardRuntime.openBrowserCard(address, { openMode: 'new', background: true, placement: at }).id, url, placement)
    await waitUntil(() => firefox.callChrome((card, address) => document.getElementById(card)?._xulBrowser?.currentURI?.spec === address, id, url), { label: 'fictional web page' })
    return id
  }
  const board = (title, memberIds) => firefox.callChrome((name, ids) => { window.__egdesk.agenda.create({ title: name, memberIds: ids }) }, title, memberIds)
  const fold = title => firefox.callChrome(name => {
    const { agenda, boards, state } = window.__egdesk
    const { id } = agenda.list({ filter: 'all', query: '' }).find(row => row.title === name)
    return boards.close(Object.values(state.boards.projections).find(item => item.boardId === id).id, { force: true, saveFirst: true })
  }, title)
  const saved = async count => {
    await firefox.callChrome(() => { window.__egdesk.deskSession.persist({ reason: 'explicit' }) })
    await waitUntil(async () => {
      const reply = await fetch(bridge.baseUrl + '/v1/desk/current', { headers: { Origin: bridge.baseUrl, 'Sec-Fetch-Site': 'same-origin' }, redirect: 'error', signal: AbortSignal.timeout(3000) })
      return reply.ok && (await reply.json()).state?.cards.length === count
    }, { label: 'saved desk' })
  }
  try {
    if (scene === 'review') {
      const spec = {
        id: 'fixture-reference', widgetType: 'compare', variant: 'matrix', title: '표본 기록 확인',
        columns: ['확인 대상', '상태'], rows: [
          { label: '카드', cells: ['책상에서 열린 카드', '확인 완료'] },
          { label: '원본 참조', cells: ['카드의 원본', '연결 확인'] },
        ],
      }
      await call('desk_annotate', { kind: 'widget', spec, geometry: layout(0.09, 0.21, 0.31, 0.26) })
      await call('desk_arrange', { openCards: [{ kind: 'ontology', subjectId: 'egdesk.card', relatedId: 'source.ref' }] })
    } else if (scene === 'boards') {
      // 보드 여섯. 첫 화면에는 하나만 보이고, 하나는 일이 돌고 하나는 사람의 답을 기다리며 하나는 접혀 있고 하나는 비어 있다.
      const person = { person: true }
      await board('공방 방문', await arrange([memo('견본 상자 두 개 챙기기', 150, 170, 240, 160), memo('시연은 금요일\n시각은 다시 확인', 430, 170, 240, 160), memo('앞치마는 공방에서 빌림', 710, 170, 240, 160)], person))
      await board('창고 이전 견적', [...await widget(ESTIMATES, { x: 1560, y: 150, width: 520, height: 300 }), ...await arrange([memo('보험을 넣으면 나래 이사가 더 쌈', 2110, 150, 240, 160), memo('엘리베이터는 화요일에 비어 있음', 2110, 340, 240, 160)], person)])
      await board('12월 정산', await arrange([memo('세금계산서 두 장 빠짐', 1560, 980, 240, 160), memo('카드값은 따로 적기', 1830, 980, 240, 160)], person))
      await board('채용 면접', await arrange([memo('첫째 지원자\n화요일 두 시', 150, 980, 240, 160), memo('둘째 지원자\n수요일 열 시', 420, 980, 240, 160), memo('셋째 지원자\n미정', 690, 980, 240, 160)], person))
      await board('지난달 회의', await arrange([memo('회의에서 정한 것\n상자 주문은 600개부터', 150, 1420, 240, 160)], person))
      await fold('지난달 회의')
      await board('새로 시작할 일', [])
      await firefox.callChrome(() => { const e = window.__egdesk; e.agenda.switchTo(e.agenda.list({ filter: 'all', query: '' }).find(row => row.title === '공방 방문').id) })
      await firefox.callChrome(showTalks, TALKS.boards)
      await firefox.callChrome(() => window.__egdesk.state.setCanvasViewportTarget({ pan: { x: 0, y: 0 }, zoom: 1 }, { immediate: true }) ?? true)
      // 앞사람이 두고 간 카드들이다. 방금 AI가 화면 밖에 놓았다는 알림은 닫아 둔다.
      await firefox.callChrome(() => { document.querySelector('#egd-board-notice [aria-label="안내 닫기"]')?.click() })
    } else if (scene === 'laid') {
      // 사람이 둔 페이지와 메모 옆에 AI가 네 장을 놓고, 그 가운데 셋을 근거와 결론으로 이어 두었다. 모두 첫 화면 안에 있다.
      const note = (text, x) => memo(text, ...Object.values(layout(x, 0.55, 0.17, 0.19)))
      const page = await openPage('moving', layout(0.07, 0.13, 0.3, 0.36))
      await arrange([note('이번 주에 정할 것\n이사 업체, 옮기는 날', 0.07)], { person: true })
      const [table] = await widget(ESTIMATES, layout(0.42, 0.13, 0.29, 0.32))
      const [insured] = await arrange([note('보험을 넣으면 나래 이사가 더 쌈', 0.42)])
      await arrange([note('엘리베이터 예약\n관리실에 전화', 0.62)])
      await widget({ id: 'fixture-storage', widgetType: 'chart', variant: 'bar', title: '한 달 보관료', items: [{ label: '작은 칸', value: 18 }, { label: '중간 칸', value: 27 }, { label: '큰 칸', value: 41 }] }, layout(0.745, 0.13, 0.225, 0.32))
      await call('desk_connect', { from: page, to: table, label: '금액을 옮긴 곳', kind: 'reference' })
      await call('desk_connect', { from: table, to: insured, label: '견준 결과', kind: 'causal' })
    } else if (scene === 'yesterday') {
      // 어제 저녁까지 펼쳐 두었던 넷은 접혀 있고, 오늘 적은 메모 하나만 놓여 있다.
      const person = { person: true }
      const page = await openPage('moving', layout(0.08, 0.13, 0.33, 0.36))
      await board('창고 이전 견적', [page, ...await widget(ESTIMATES, layout(0.46, 0.13, 0.32, 0.32), person),
        ...await arrange([memo('보험을 넣으면 나래 이사가 더 쌈', ...Object.values(layout(0.46, 0.55, 0.17, 0.19))), memo('엘리베이터는 화요일에 비어 있음', ...Object.values(layout(0.65, 0.55, 0.17, 0.19)))], person)])
      await saved(4)
      await fold('창고 이전 견적')
      await saved(0)
      backdateDesk(dataDir)
      await arrange([memo('오늘 할 일\n견본 상자 포장하기', ...Object.values(layout(0.14, 0.2, 0.2, 0.2)))], person)
      await saved(1)
    } else if (scene === 'interrupted') {
      // 맡겨 둔 일을 기다리며 메모를 적는 중이다. 첫 문장을 반쯤 쳤을 때 AI가 표를 놓고 승인을 묻는다.
      await openPage('moving', layout(0.07, 0.13, 0.3, 0.36))
      await arrange([memo('오늘 할 일\n견본 상자 포장하기', ...Object.values(layout(0.42, 0.13, 0.2, 0.24))), memo('이번 주에 정할 것\n이사 업체, 옮기는 날', ...Object.values(layout(0.07, 0.55, 0.17, 0.19)))], { person: true })
      await firefox.callChrome(showTalks, TALKS.interrupted)
      midway = { by: 'AI가 표를 놓고 승인을 물음', run: async () => { await widget(ESTIMATES); await firefox.callChrome(askApproval, '나래 이사에 방문 견적을 부탁하는 메일을 보내려고 합니다.') } }
    } else {
      assert.equal(scene, 'messy')
      const files = path.join(dataDir, 'sample-documents')
      fs.mkdirSync(files, { mode: 0o700 })
      fs.writeFileSync(path.join(files, '방문 준비.txt'), '공방 방문 준비\n견본 상자 두 개와 안내문을 가져갑니다.\n', { mode: 0o600 })
      await arrange([
        memo('공방 방문\n견본 상자를 준비해 주세요.', ...Object.values(layout(0.12, 0.17, 0.25, 0.25))),
        memo('일정 메모\n시연 시간을 다시 확인해 주세요.', ...Object.values(layout(0.29, 0.25, 0.25, 0.25))),
      ], { person: true })
      await openPage('visit', layout(0.51, 0.28, 0.39, 0.51))
      await openSyntheticFile(firefox, await registerFixtureFolder(bridge.baseUrl, files), layout(0.14, 0.55, 0.38, 0.30))
    }
    return { stop, midway, web: web?.port ?? null }
  } catch (error) {
    await stop()
    throw error
  }
}
