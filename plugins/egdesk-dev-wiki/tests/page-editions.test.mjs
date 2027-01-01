// 쪽의 지난 판과 치운 쪽을 그때의 까닭, 근거와 함께 읽고, 지금 적용할 글과 섞지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixtureRepo, mcpClient } from './helpers.mjs'
import { indexRepo } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'

const OLD = '시험은 하나씩 돌린다.', NEW = '시험은 관련된 것부터 돌린다.'
const memo = { area: 'process', kind: 'decision', title: '시험 돌리는 차례', readWhen: '시험을 돌릴 때', why: '차례를 정했다.',
  evidence: { kind: 'repo_doc', path: 'AGENTS.md', lines: '1-3' } }

async function changed(t) {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  indexRepo(store, f.root)
  const first = store.recordCorrection({ ...memo, note: OLD })
  const second = store.recordCorrection({ ...memo, note: NEW, why: '기다리는 시간이 길었다.', evidence: { kind: 'merge', pr: '#42' }, targetId: first.id, baseRev: first.rev })
  store.close()
  return { ...f, id: first.id, before: first.rev, after: second.rev, mcp: mcpClient(t, { env: f.env, cwd: f.root }) }
}

test('판 번호를 주면 그 판의 글을 그때의 근거와 함께 지난 판이라고 밝혀 준다', async t => {
  const { mcp, id, before, after } = await changed(t)
  const now = (await mcp.call('wiki_get', { ids: [id] })).data
  assert.deepEqual([now.pages[0].rev, now.pages[0].body.includes(OLD), now.retired], [after, false, undefined])
  const { data } = await mcp.call('wiki_get', { ids: [id], rev: before })
  const [page] = data.pages
  assert.match(page.label, /지난 판/)
  assert.ok(page.body.includes(OLD) && !page.body.includes(NEW))
  assert.deepEqual(page.provenance, { kind: 'repo_doc', path: 'AGENTS.md', lines: '1-3' })
  assert.deepEqual(data.now, { rev: after, live: true })
  assert.deepEqual(data.history.map(item => item.rev), [after, before])
  const missing = await mcp.call('wiki_get', { ids: [id], rev: 9 })
  assert.deepEqual([missing.isError, missing.data.code, missing.data.details.revs], [true, 'NOT_FOUND', [before, after]])
  assert.equal((await mcp.call('wiki_get', { ids: [id, 'rule/surface-css'], rev: 1 })).data.code, 'INVALID_INPUT')
})

test('사람의 말로 고친 판의 까닭, 말한 때, 근거가 이력에 남는다', async t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  indexRepo(store, f.root)
  const before = store.getPage('rule/surface-css')
  const fix = store.recordCorrection({ ...memo, area: 'css', kind: 'rule', title: '새 스타일 위치', note: '추가할 스타일은 맨 아래에 둔다.', readWhen: '스타일을 고칠 때',
    evidence: { kind: 'said', quote: '끝에만 적어 주세요' }, userMessage: '앞은 그대로 두고 끝에만 적어 주세요.', saidAt: '2026-01-02T03:04:05Z', targetId: before.id, baseRev: before.rev })
  const { rev } = store.applyCorrections({ targetId: before.id, baseRev: before.rev, applies: [fix.id], keep: [], note: before.summary,
    body: before.body + '\n\n추가할 스타일은 맨 아래에 둔다.', why: '앞 구간을 보존한다.' })
  store.close()
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const { data } = await mcp.call('wiki_get', { ids: [before.id], rev })
  const [page] = data.pages
  assert.deepEqual([page.label, page.why, page.decidedBy, page.saidAt], ['지금 판', '앞 구간을 보존한다.', 'user', '2026-01-02T03:04:05.000Z'])
  assert.deepEqual([page.provenance.verified, page.provenance.from], ['applied', [fix.id]])
  assert.deepEqual(data.history.map(item => [item.rev, item.why]), [[rev, '앞 구간을 보존한다.'], [before.rev, undefined]])
  const past = (await mcp.call('wiki_get', { ids: [before.id], rev: before.rev })).data.pages[0]
  assert.equal(past.body, before.body)
  assert.equal(past.sources[0].path, before.sources[0].path, '저장소 문서에서 온 판은 그때의 원문을 근거로 보인다')
  const closed = (await mcp.call('wiki_get', { ids: [fix.id] })).data.retired
  assert.deepEqual(closed.map(item => item.id), [fix.id], '옮기고 닫은 정정도 다시 읽을 수 있다')
})

test('거둔 쪽은 평소처럼 붙지 않고, 읽을 때 마지막 판 번호를 알려 준다', async t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  indexRepo(store, f.root)
  const { id } = store.recordCorrection({ ...memo, note: '한 번에 시험 하나만 실행한다.', evidence: { kind: 'said', quote: '하나씩 돌려' }, userMessage: '시험은 하나씩 돌려.' })
  store.recordCorrection({ ...memo, note: '이 결정을 거둔다.', evidence: { kind: 'said', quote: '그 결정은 거둬' }, userMessage: '시험 차례는 상관없어. 그 결정은 거둬 줘.',
    directive: { source: 'user', action: 'withdraw', previousId: id } })
  assert.equal(store.getPage(id), null)
  store.close()
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const { data } = await mcp.call('wiki_get', { ids: [id] })
  assert.deepEqual([data.pages, data.notFound, data.retired.map(item => item.id)], [[], [id], [id]])
  const past = (await mcp.call('wiki_get', { ids: [id], rev: data.retired[0].rev })).data
  assert.ok(past.pages[0].body.includes('한 번에 시험 하나만'))
  assert.equal(past.now.live, false)
})
