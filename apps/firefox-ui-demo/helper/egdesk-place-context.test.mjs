import test from 'node:test'
import assert from 'node:assert/strict'
import { CodexChatRuntime } from './codex-chat-runtime.mjs'
import { placeCandidates } from './egdesk-decision-candidates.mjs'

const USAGE = Object.freeze({ inputTokens: 1, cachedTokens: 0, cacheWriteTokens: 0, outputTokens: 0, totalTokens: 1 })
const BOARDS = {
  co: { id: 'co', title: 'A사', head: { body: { cards: [{ type: 'browser', title: '매출 표', runtimeState: { uri: 'https://x.test/secret?token=1', title: '매출 표' } }], memos: [{ text: '분기 목표 메모' }] } } },
  it: { id: 'it', title: '전산', head: { body: { cards: [{ type: 'browser', title: '서버 현황' }], memos: [] } } },
  other: { id: 'other', title: '다른 Board', head: { body: { cards: [{ type: 'browser', title: '숨김' }] } } },
}
const fakeSource = (agents = { a1: ['co', 'it'] }) => ({
  visibleBoardsForAgent: p => agents[p] ?? [],
  board: id => BOARDS[id] ?? null,
  boardPath: id => id === 'it' ? [{ boardId: 'co', title: 'A사' }, { boardId: 'it', title: '전산' }] : [{ boardId: id, title: BOARDS[id].title }],
})

function rig({ flag = true, source = fakeSource() } = {}) {
  const requests = []
  const client = { async decide(request) {
    requests.push(request)
    const answers = Object.create(null)
    for (const q of request.questions) answers[q.name] = q.name === 'answer_type' || q.name === 'time_intent'
      ? { type: 'choice', choice: q.name === 'answer_type' ? 'answer' : 'present', confidence: 0.9, probabilities: [{ value: 'answer', probability: 0.9 }] }
      : { type: 'predicate', probability: 0.1 }
    return { answers, model: 'fake', usage: USAGE, latencyMs: 1 }
  } }
  const setup = { client, mode: () => 'advisory', configured: () => true, budgetMs: 2000, collect: async () => [],
    ...(flag === null ? {} : { placeContext: () => flag, placeSource: () => source }) }
  const chat = new CodexChatRuntime({ request: async () => ({}), respond() {}, decisionContext: setup })
  return { chat, requests }
}
const catalog = request => request.input[1].content[0].text.split('\n').slice(1)
const ctx = profileId => ({ clientThreadId: 't1', profileRun: { binding: { profileId } } })

test('flag on: visible Boards become candidates the model sees, origin first, no page text', async () => {
  const { chat, requests } = rig()
  const out = await chat.prepareDecisionContext({ message: '매출 알려줘', boardId: 'it' }, ctx('a1'))
  assert.ok(['ready', 'empty'].includes(out.result.status)) // nothing picked here (p=0.1); what the model sees is asserted below
  const lines = catalog(requests[0])
  assert.equal(lines.length, 2)
  assert.match(lines[0], /\| board \| time=present \| A사 › 전산 \| 이번 장소$/) // round k (decision 3): no card names or notes in the summary
  assert.match(lines[1], /\| board \| time=present \| A사$/)
  assert.ok(!requests[0].input[1].content[0].text.includes('token=1'))
  assert.ok(!requests[0].input[1].content[0].text.includes('숨김'))
})

test('flag on: a DM turn (no Board) still gets the Boards the Agent may see', async () => {
  const { chat, requests } = rig()
  await chat.prepareDecisionContext({ message: '매출 알려줘' }, ctx('a1'))
  assert.equal(catalog(requests[0]).length, 2)
})

test('Agent on no Board: the place layer is empty and the request is the same as without the layer', async () => {
  const on = rig({ source: fakeSource({}) }), off = rig({ flag: null })
  const a = await on.chat.prepareDecisionContext({ message: '질문' }, ctx('a1'))
  const b = await off.chat.prepareDecisionContext({ message: '질문' }, ctx('a1'))
  assert.equal(on.requests.length, 0); assert.equal(off.requests.length, 0)
  assert.deepEqual(a.result, b.result)
})

test('flag off: nothing changes even with a source that has Boards', async () => {
  const off = rig({ flag: false }), plain = rig({ flag: null })
  const a = await off.chat.prepareDecisionContext({ message: '질문', boardId: 'it' }, ctx('a1'))
  const b = await plain.chat.prepareDecisionContext({ message: '질문', boardId: 'it' }, ctx('a1'))
  assert.equal(off.requests.length, plain.requests.length)
  assert.deepEqual(a.result, b.result)
})

test('placeCandidates: no source, no profile, or a broken source gives []', () => {
  assert.deepEqual(placeCandidates({}), [])
  assert.deepEqual(placeCandidates({ placeSource: fakeSource(), profileId: null }), [])
  assert.deepEqual(placeCandidates({ placeSource: { visibleBoardsForAgent() { throw new Error('x') }, board() {} }, profileId: 'a1' }), [])
  const c = placeCandidates({ placeSource: fakeSource(), profileId: 'a1', originBoardId: 'other' })
  assert.deepEqual(c.map(x => x.id), ['place:co', 'place:it'])
  assert.equal(c[1].loadText(), '장소: A사 › 전산\n카드: 서버 현황') // round j: the attached text names the place
})
