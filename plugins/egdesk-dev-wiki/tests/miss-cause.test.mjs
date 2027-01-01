// 되묻거나 바로잡은 말마다 까닭이 적히는지 본다. 가를 수 없으면 비워 두지 않고 모름으로 적는다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { WikiError } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { messageHash } from '../src/t3-decision-source.mjs'
import { reviewReaction } from '../src/wiki-editor-work.mjs'
import { fixtureRepo } from './helpers.mjs'

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE
const NARROW = '아니, 표는 넓게 그리지 말고 좁게 그려야지', BOLD = '앞으로 표의 첫 줄은 늘 굵게 해 줘', LOST = '아니, 그림이 아니라 표로 달라고 했잖아'

function fixture(t) {
  const { env, root } = fixtureRepo(), clock = { now: Date.UTC(2026, 11, 20, 3) }
  const store = openDevWikiStore({ env, now: () => clock.now })
  t.after(() => store.close())
  const template = loadCatalog().pages.find(item => item.kind === 'ref' && !item.pinned)
  const write = (version, body) => indexRepo(store, root, { catalog: { version, pages: [{ ...template, id: 'ref/table', title: '표의 폭', summary: body, body, sources: [] }] } })
  write(1, '표는 좁게 그린다.')
  const rows = [], history = { context: () => '표를 넓게 그렸습니다.', get: id => rows.find(row => row.id === id) }
  return {
    store, root, clock, write, feedback: store.feedback,
    say(text) {
      clock.now += MINUTE
      const row = { id: `m${rows.length}`, native: 'talk', at: new Date(clock.now).toISOString(), digest: messageHash(text), text }
      rows.push(row)
      return row
    },
    review: ask => reviewReaction(store, history, rows, ask, clock.now),
    counts() { const { byCause, uncheckedTurns } = store.feedback.summary(); return { ...Object.fromEntries(Object.entries(byCause).filter(([, n]) => n)), unchecked: uncheckedTurns } },
  }
}
const heard = (feedback, prompt, over = {}) => feedback.recordTurn({ sessionId: 'talk', result: null, cue: { again: false }, prompt, ...over })

test('바로잡거나 앞으로 지킬 것을 정한 말마다 까닭이 적히고, 모르면 비지 않고 모름으로 적힌다', async t => {
  const { store, clock, feedback, say, review, counts } = fixture(t)
  const table = store.getPage('ref/table'), asked = []
  const ask = (_, { text, attached }) => { asked.push([text, attached]); return text === NARROW ? { cause: 'unheeded', pageId: table.id } : { cause: 'unknown', pageId: null } }
  store.deliver({ sessionId: 'talk', items: [{ key: table.id, rev: table.rev, page: table }] })
  say(NARROW)
  heard(feedback, NARROW, { attached: [table.id] })
  // 훅이 알아보지 못해 며칠 뒤 위키에 남길 때 센 말. 그때 무엇이 붙어 있었는지는 전달 기록에서 찾는다.
  say(BOLD)
  clock.now += 3 * DAY
  feedback.keep(BOLD)
  const lost = heard(feedback, LOST, { sessionId: 'elsewhere' })
  assert.deepEqual(counts(), { unchecked: 3 })

  assert.equal((await review(ask)).status, 'classified')
  assert.deepEqual(await review(ask), { action: 'reactionCause', status: 'unknown', turns: 1 })
  assert.deepEqual(counts(), { unheeded: 1, unknown: 1, unchecked: 1 })
  assert.equal(await review(ask), null, '방금 한 말은 T3의 기록에 보일 때까지 기다린다')
  clock.now += 61 * MINUTE
  assert.deepEqual(await review(ask), { action: 'reactionCause', status: 'unknown', turns: 1 })
  assert.deepEqual(counts(), { unheeded: 1, unknown: 2, unchecked: 0 })
  assert.equal(await review(ask), null)
  assert.deepEqual(asked, [[NARROW, [table.id]], [BOLD, [table.id]]], 'T3에 없는 말은 묻지 않는다')
  feedback.recordCause({ turn: lost, cause: 'absent' })
  assert.deepEqual(counts(), { absent: 1, unheeded: 1, unknown: 1, unchecked: 0 }, '나중에 까닭을 알면 모름이 바뀐다')
})

test('그 말로 새로 생긴 쪽은 있던 쪽으로 보지 않고, 그 뒤에 고쳐진 쪽은 그때의 글로 본다', async t => {
  const { store, clock, write, feedback, say, review, counts } = fixture(t)
  const { at } = say(BOLD)
  heard(feedback, BOLD, { attached: ['ref/table'] })
  clock.now += MINUTE
  const made = store.recordCorrection({ area: 'desk', kind: 'decision', title: '표의 머리 행', readWhen: '표를 그릴 때', note: '머리 행만 두꺼운 글씨로 보인다.', why: '사람이 정했다.',
    evidence: { kind: 'said', quote: BOLD }, userMessage: BOLD, saidAt: at, requestId: 'made' })
  write(2, '표는 좁게 그리고 머리 행은 두껍게 쓴다.')
  assert.ok(store.getPage(made.id) && store.getPage('ref/table').rev === 2)
  let shown
  await review((_, input) => { shown = input; return { cause: 'absent', pageId: null } })
  assert.deepEqual(shown.pages.map(({ id, body }) => [id, body]), [['ref/table', '표는 좁게 그린다.']])
  assert.doesNotMatch(JSON.stringify(shown), /머리 행/)
  assert.deepEqual(counts(), { absent: 1, unchecked: 0 })
})

test('쪽이 많아도 그때 있던 쪽을 모두 목차로 보고 까닭이 된 쪽을 고른다', async t => {
  const { store, root, feedback, say, review, counts } = fixture(t)
  const pages = Array.from({ length: 220 }, (_, i) => ({ ...loadCatalog().pages.find(item => item.kind === 'ref' && !item.pinned), id: `ref/shelf-${i}`, title: `서가 ${i}칸`,
    summary: `서가 ${i}칸의 요지`, body: `서가 ${i}칸의 본문`, aliases: [], links: [], sources: [] }))
  indexRepo(store, root, { catalog: { version: 3, pages } })
  say(NARROW)
  heard(feedback, NARROW, { attached: [] })
  const last = store.listPages().at(-1).id
  await review((_, { catalog }) => {
    assert.equal(catalog.length, 220)
    return { cause: 'unattached', pageId: last, readWhen: '표의 폭을 정할 때', aliases: ['표 폭'] }
  })
  assert.deepEqual(counts(), { unattached: 1, unchecked: 0 })
})

test('쓸 수 없는 답이 되풀이되면 모름으로 닫고, 정리 담당에 닿지 못한 것은 닫지 않고 다시 묻는다', async t => {
  const wrong = fixture(t), away = fixture(t)
  for (const { feedback, say } of [wrong, away]) { say(NARROW); heard(feedback, NARROW) }
  let asked = 0
  for (const wait of [1, 10, 120, 0]) {
    assert.equal((await wrong.review(() => { asked += 1; return { cause: 'unattached', pageId: null } })).status, 'invalid_reply')
    wrong.clock.now += wait * MINUTE
  }
  assert.equal((await wrong.review(() => { asked += 1 })).status, 'unknown')
  assert.deepEqual([asked, wrong.counts()], [4, { unknown: 1, unchecked: 0 }])
  for (let day = 0; day < 6; day += 1) {
    await assert.rejects(away.review(() => { throw new WikiError('EDITOR_UNAVAILABLE', '정리 담당에 연결하지 못했어요') }), { code: 'EDITOR_UNAVAILABLE' })
    assert.equal(await away.review(() => assert.fail('쉬는 동안에는 묻지 않는다')), null)
    away.clock.now += DAY
  }
  assert.deepEqual(away.counts(), { unchecked: 1 })
  assert.equal((await away.review(() => ({ cause: 'unrelated', pageId: null }))).status, 'classified')
})
