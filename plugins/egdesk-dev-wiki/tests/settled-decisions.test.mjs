// 사람이 말로 정한 쪽은 사람의 말로만 바뀐다. AI가 본 코드나 옮겨 적은 인용으로는 원래 결정이 덮이지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixtureRepo, mcpClient } from './helpers.mjs'

test('사람이 정한 쪽은 사람의 말로 확인된 글만 바로 고치고, 나머지는 원래 결정 옆에 대기 정정으로 남는다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const record = async over => (await mcp.call('wiki_record_correction', { area: 'desk', kind: 'decision', title: '카드 바탕색', note: '카드 바탕은 회색으로 둔다.',
    readWhen: '카드 색을 고를 때', why: '사람이 정했다', ...over })).data
  const page = async id => (await mcp.call('wiki_get', { ids: [id] })).data.pages[0]
  const said = text => ({ evidence: { kind: 'said', quote: text }, userMessage: text })
  const first = await record(said('카드는 회색으로 하자'))
  const settled = await page(first.id)
  assert.match(settled.label, /^사람이 정한 것/)

  const guesses = { '사람의 말 없이 적은 인용': { kind: 'said', quote: '파란색이 낫다' }, '코드에서 본 것': { kind: 'code', path: 'apps/firefox-ui-demo/README.md' } }
  for (const [name, evidence] of Object.entries(guesses)) {
    const saved = await record({ targetId: first.id, baseRev: 1, note: '카드 바탕은 파란색으로 둔다.', why: 'AI가 보기에 낫다', evidence })
    assert.deepEqual([saved.status, saved.corrects], ['pending', first.id], name)
    assert.match(saved.note, /사람이 정한 결정은 그대로예요.*userMessage/)
    const now = await page(first.id)
    assert.deepEqual([now.label, now.rev, now.body], [settled.label, 1, settled.body], name)
  }

  const fix = await record({ ...said('내가 둔 자리는 건드리지 말자'), kind: 'rule', title: '배치', readWhen: '자리를 옮길 때', note: '사람이 둔 자리는 그대로 둔다.', targetId: 'rule/desk-experience', separate: true })
  const waiting = await page(fix.id)
  const beside = await record({ targetId: fix.id, baseRev: 1, kind: 'rule', title: '배치', note: '자동으로 줄을 맞춘다.', why: 'AI가 보기에 낫다', evidence: guesses['코드에서 본 것'] })
  assert.deepEqual([beside.status, beside.corrects], ['pending', 'rule/desk-experience'])
  assert.equal((await page(fix.id)).body, waiting.body)

  const changed = await record({ ...said('카드는 파란색으로 바꾸자'), targetId: first.id, baseRev: 1, note: '카드 바탕은 파란색으로 둔다.' })
  assert.deepEqual([changed.status, changed.id, changed.rev], ['updated', first.id, 2])
  assert.match((await page(first.id)).label, /^사람이 정한 것/)
})
