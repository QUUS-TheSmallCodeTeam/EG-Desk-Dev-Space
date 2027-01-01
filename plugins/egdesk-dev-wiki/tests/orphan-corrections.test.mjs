// 쪽이 더는 보이지 않게 됐을 때 그 쪽에 단 정정이 어떻게 되는지 본다. 문장은 모두 지어냈다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { labelOf } from '../src/formatter.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fixtureRepo } from './helpers.mjs'

const DAY = 86_400_000
const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
const seed = (id, title, more) => ({ ...template, id, title, summary: `${title}의 요지`, body: `${title}의 본문`, aliases: [], links: [], sources: [], ...more })

function wiki(t) {
  const { env, root } = fixtureRepo(), clock = { now: Date.UTC(2026, 11, 20, 3) }
  const store = openDevWikiStore({ env, now: () => clock.now })
  t.after(() => store.close())
  const fix = (targetId, over = {}) => store.recordCorrection({ targetId, area: 'design', kind: 'decision', title: '표의 첫 칸', readWhen: '표를 그릴 때', note: '첫 칸의 폭을 여유 있게 둔다.',
    why: '글자가 잘렸다.', userMessage: '앞으로 표의 첫 칸은 넓게 잡아 줘', evidence: { kind: 'said', quote: '첫 칸은 넓게' }, ...over })
  return { store, clock, fix, write: (version, ...pages) => indexRepo(store, root, { catalog: { version, pages } }),
    memo: targetId => fix(targetId, { title: '코드에서 본 것', note: '코드에는 다르게 적혀 있다.', userMessage: undefined, evidence: { kind: 'code', path: 'AGENTS.md' } }) }
}

test('원래 쪽이 씨앗에서 빠지면 사람의 말로 단 정정은 홀로 선 결정으로 남고, AI의 메모는 함께 사라진다', t => {
  const { store, fix, memo, write } = wiki(t)
  const other = seed('ref/other', '그림의 크기')
  write(1, seed('ref/table', '표의 폭'), other)
  const said = fix('ref/table'), note = memo('ref/table')
  assert.deepEqual(store.pendingFor('ref/table').map(page => page.id).sort(), [said.id, note.id].sort())
  write(2, other)
  assert.equal(store.getPage('ref/table'), null)
  assert.equal(store.getPage(note.id), null)
  const alone = store.getPage(said.id)
  assert.deepEqual([alone.corrects, alone.correctionState], [null, null])
  assert.match(labelOf(alone), /사람이 정한 것/)
  // 홀로 선 결정은 여느 결정처럼 사람의 말로 바로 고친다.
  const next = fix(said.id, { baseRev: alone.rev, note: '첫 칸과 끝 칸의 폭을 여유 있게 둔다.', userMessage: '표는 끝 칸도 넓게 잡아 줘', evidence: { kind: 'said', quote: '끝 칸도 넓게' } })
  assert.deepEqual([next.status, next.id], ['updated', said.id])
  assert.match(store.getPage(said.id).body, /끝 칸의 폭/)
})

test('씨앗에서 빠졌던 쪽이 돌아오면 그 쪽에 단 정정과 메모도 다시 그 쪽에 달린다', t => {
  const { store, fix, memo, write } = wiki(t)
  const table = seed('ref/table', '표의 폭'), other = seed('ref/other', '그림의 크기')
  write(1, table, other)
  const ids = [fix('ref/table').id, memo('ref/table').id].sort()
  write(2, other)
  assert.deepEqual(store.pendingFor('ref/table'), [])
  write(3, table, other)
  assert.deepEqual(store.pendingFor('ref/table').map(page => page.id).sort(), ids)
})

test('기한이 지나 끝난 쪽에 단 정정은 그 쪽과 함께 보이지 않는다', t => {
  const { store, clock, fix, memo, write } = wiki(t)
  write(1, seed('ref/sale', '연말 배너', { until: { kind: 'date', at: new Date(clock.now + 2 * DAY).toISOString() } }))
  const ids = [fix('ref/sale').id, memo('ref/sale').id]
  assert.deepEqual(ids.map(id => store.getPage(id).corrects), ['ref/sale', 'ref/sale'])
  clock.now += 3 * DAY
  assert.deepEqual(['ref/sale', ...ids].map(id => store.getPage(id)), [null, null, null])
})
