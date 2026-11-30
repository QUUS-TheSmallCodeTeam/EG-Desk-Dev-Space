// Round j (Main): the text attached for a place always names it, so an empty Board never reaches the engine as a bare id.
import test from 'node:test'
import assert from 'node:assert/strict'
import { placeCandidates } from './egdesk-decision-candidates.mjs'

const bodies = {
  co: { agenda: { title: 'A사' }, cards: [] },
  it: { agenda: { title: '전산', parentBoardId: 'co' }, cards: [{ type: 'note', title: '서버 현황' }] },
}
const source = {
  visibleBoardsForAgent: () => ['co', 'it'],
  board: id => (bodies[id] ? { board_id: id, title: bodies[id].agenda.title, head: { body: bodies[id] } } : null),
  boardPath: id => (id === 'it' ? [{ boardId: 'co', title: 'A사' }, { boardId: 'it', title: '전산' }] : [{ boardId: 'co', title: 'A사' }]),
}

test('the origin place is named and marked in the attached text', () => {
  const out = placeCandidates({ placeSource: source, profileId: 'a1', originBoardId: 'it' })
  assert.deepEqual(out.map(c => c.id), ['place:it', 'place:co'])
  assert.match(out[0].loadText(), /^이번 장소: A사 › 전산\n카드: /)
})

test('an empty Board still attaches its path, not a bare id', () => {
  const out = placeCandidates({ placeSource: source, profileId: 'a1', originBoardId: 'it' })
  assert.equal(out[1].loadText(), '장소: A사')
})

test('the catalog summary keeps its earlier form', () => {
  const out = placeCandidates({ placeSource: source, profileId: 'a1', originBoardId: 'it' })
  assert.equal(out[0].summary, '이번 장소') // round k (decision 3): card names and notes are not in the summary
  assert.equal(out[1].summary, '')
})
