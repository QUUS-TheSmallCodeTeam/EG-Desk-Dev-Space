import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { placeBoardIdForChat, buildChatRequest } from '../overlay/resources/EGDeskChatState.sys.mjs'
import { boardTurnFields, boardSendPlan } from '../overlay/resources/EGDeskBoardThread.sys.mjs'

const here = new URL('.', import.meta.url)
const read = path => readFileSync(new URL(path, here), 'utf8')

const BOARDS = {
  co: { id: 'co', title: 'A사', head: { body: { cards: [{ type: 'browser', title: '매출 표' }], memos: [] } } },
  it: { id: 'it', title: '전산', head: { body: { cards: [{ type: 'browser', title: '서버 현황' }], memos: [] } } },
}
const source = { visibleBoardsForAgent: () => ['co', 'it'], board: id => BOARDS[id] ?? null,
  boardPath: id => [{ boardId: id, title: BOARDS[id].title }] }
const runtime = flag => new CodexChatRuntime({ request: async () => ({}), respond() {},
  decisionContext: { client: {}, mode: () => 'advisory', configured: () => true, collect: async () => [], placeContext: () => flag, placeSource: () => source } })
const ctx = { profileRun: { binding: { profileId: 'a1' } } }
const place = (chat, body, context = ctx) => chat.placeLayerCandidates(chat.decisionContext, body, context)

test('placeBoardId becomes the origin Board: its candidate is first and starts with 이번 장소', () => {
  const c = place(runtime(true), { placeBoardId: 'it' })
  assert.deepEqual(c.map(x => x.id), ['place:it', 'place:co'])
  assert.match(c[0].summary ?? c[0].loadText(), /^이번 장소$/)
})

test('placeBoardId goes before body.boardId, the project and originBoardId', () => {
  const c = place(runtime(true), { placeBoardId: 'it', boardId: 'co' }, { ...ctx, originBoardId: 'co', project: { boardId: 'co' } })
  assert.equal(c[0].id, 'place:it')
  const d = place(runtime(true), { boardId: 'co' })
  assert.equal(d[0].id, 'place:co') // as before without placeBoardId
})

test('an invalid placeBoardId is ignored; flag off ignores the field', () => {
  for (const bad of [5, '', '  ', {}, 'x'.repeat(513), 'a\0b']) assert.deepEqual(place(runtime(true), { placeBoardId: bad }).map(x => x.id), place(runtime(true), {}).map(x => x.id))
  assert.deepEqual(place(runtime(false), { placeBoardId: 'it' }), [])
})

test('placeBoardId is read only by the place layer, so the six body.boardId conditions are untouched', () => {
  const src = read('codex-chat-runtime.mjs')
  const hits = src.split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => line.includes('placeBoardId'))
  assert.ok(hits.length >= 1 && hits.every(([, line]) => /const placeBoardId|placeBoardId \?\?|typeof body\?\.placeBoardId|body\.placeBoardId|placeBoardId\.|\/\/ body\.placeBoardId/.test(line)), JSON.stringify(hits))
  const fn = src.slice(src.indexOf('  placeLayerCandidates('), src.indexOf('  // Which budget this turn'))
  assert.equal(src.replace(fn, '').includes('placeBoardId'), false, 'no other runtime code reads placeBoardId')
  // the conditions that skip on body.boardId != null are still there
  assert.ok((src.match(/body\??\.boardId != null/g) || []).length >= 8)
})

test('screen decision: only a chat on the Desk whose card sits on a Board sends placeBoardId', () => {
  const projections = { p1: { boardId: 'it' }, p2: {} }
  const view = id => ({ isConnected: true, dataset: id ? { projectionId: id } : {} })
  const ok = { on: true, dockMode: 'canvas', projections }
  assert.equal(placeBoardIdForChat({ ...ok, view: view('p1') }), 'it')
  assert.equal(placeBoardIdForChat({ ...ok, view: view('p2') }), null) // projection without a Board
  assert.equal(placeBoardIdForChat({ ...ok, view: view('zz') }), null)
  assert.equal(placeBoardIdForChat({ ...ok, view: view(null) }), null) // card on no Board
  assert.equal(placeBoardIdForChat({ ...ok, view: null }), null)
  assert.equal(placeBoardIdForChat({ ...ok, dockMode: 'hud', view: view('p1') }), null) // right panel
  assert.equal(placeBoardIdForChat({ ...ok, on: false, view: view('p1') }), null) // flag off
  assert.equal(placeBoardIdForChat({ ...ok, view: { ...view('p1'), isConnected: false } }), null)
  assert.equal(placeBoardIdForChat(), null)
})

test('request body: carried only when given; absent otherwise (wire shape unchanged)', () => {
  const thread = { id: 't1', profileEnabled: false }
  assert.equal('placeBoardId' in buildChatRequest(thread, 'hi', 'r1', {}), false)
  assert.equal('placeBoardId' in buildChatRequest(thread, 'hi', 'r1', { placeBoardId: null }), false)
  assert.equal(buildChatRequest(thread, 'hi', 'r1', { placeBoardId: 'it' }).placeBoardId, 'it')
})

test('Board Thread send carries placeBoardId to the member turns', () => {
  assert.equal(boardTurnFields({ message: 'm', placeBoardId: 'it', other: 1 }).placeBoardId, 'it')
  assert.equal('placeBoardId' in boardTurnFields({ message: 'm' }), false)
  const rt = read('codex-chat-runtime.mjs')
  const send = rt.slice(rt.indexOf('  async sendBoard('))
  assert.match(send, /const turn = boardTurnFields\(body\)/)
  assert.match(send, /const fields = \{ \.\.\.turn,/) // every member's body starts from turn, and fieldsFor never deletes placeBoardId
  const del = send.match(/for \(const key of \[[^\]]*\] of?|for \(const key of \[([^\]]*)\]\) delete fields\[key\]/)
  assert.ok(!/placeBoardId/.test(del?.[0] ?? ''))
})

test('bridge lists placeContext only with EGDESK_PLACE_CONTEXT=on; the screen reads it', () => {
  const bridge = read('codex-bridge-server.mjs')
  assert.match(bridge, /process\.env\.EGDESK_PLACE_CONTEXT === 'on' \? \{ placeContext: true \} : \{\}/)
  const surface = read('../overlay/JS/eg-desk-surface.uc.js')
  assert.match(surface, /function bridgePlaceContextField\(bridgeState\) \{\s+return \{ placeContextUi: bridgeState\?\.capabilities\?\.placeContext === true \};/)
  assert.equal(surface.split('...bridgePlaceContextField(bridgeState),').length - 1, 2)
  assert.match(surface, /function boardUnderChat\(\) \{\s+return state\.codex\.placeContextUi === true \? ChatState\.placeBoardIdForChat\(\{ on: true[\s\S]{0,260}?\}\) : null;/)
  assert.match(surface, /const placeBoardId = options\.noPlaceBoard \? null : \(pressed \? pressed\.placeBoardId : typeof boardUnderChat === 'function' \? boardUnderChat\(\) : null\);/)
  assert.match(surface, /if \(placeBoardId\) runtimeConfig\.placeBoardId = placeBoardId;/)
})
