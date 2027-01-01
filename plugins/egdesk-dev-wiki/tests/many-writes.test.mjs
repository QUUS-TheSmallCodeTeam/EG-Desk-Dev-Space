// 대화의 AI가 위키에 글을 되풀이해 적으면 그 대화와 다른 대화가 아는지 본다. 거절하지 않으므로 사람이 정한 말은 그대로 남는다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { MANY_AN_HOUR, manyWritesLine, manyWritesNote } from '../src/many-writes.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fixtureRepo, hookRunner, installed, mcpClient } from './helpers.mjs'

const MINUTE = 60_000
const LINE = /^- 지난 한 시간에 AI들이 개발 위키에 글을 30번 넘게 직접 적음/mu
const memo = i => ({ area: 'tools', kind: 'decision', title: `되풀이해 적은 메모 ${i}`, readWhen: '이 메모를 다시 볼 때', note: `같은 일을 두고 ${i}번째로 적은 글`,
  evidence: { kind: 'repo_doc', path: 'AGENTS.md' }, why: '한 대화가 멈추지 않고 적었다' })

test('한 시간에 서른 번이 되면 저장하면서 알리고, 정리 담당이 적은 것과 한 시간이 지난 것은 세지 않는다', () => {
  const { env } = fixtureRepo()
  let now = Date.parse('2026-12-30T01:00:00.000Z')
  const store = openDevWikiStore({ env, now: () => now })
  try {
    for (let i = 1; i < MANY_AN_HOUR; i += 1) { now += MINUTE; store.recordCorrection(memo(i)) }
    store.recordCorrection({ ...memo('정리'), requestId: 'editor-save:0001' })
    store.saveEditorPages('editor-commit:0001', [{ id: 'commit/one', title: '커밋에서 옮긴 쪽', summary: '요지', area: 'tools', readWhen: '볼 때', aliases: [], fileGlobs: ['src/one.mjs'], pairedTests: [], links: [],
      pinned: false, rankTier: 4, provenance: { kind: 'commit_reference', files: [{ commit: 'a'.repeat(40), path: 'src/one.mjs' }] }, body: '요지\n\n읽을 때: 볼 때' }])
    assert.deepEqual([manyWritesNote(store), manyWritesLine(store)], [{}, []])
    assert.equal(store.recordCorrection(memo(MANY_AN_HOUR)).status, 'saved')
    assert.match(manyWritesNote(store).lately, /저장은 됐어요.*30번.*같은 글을 되풀이해 적고 있으면 멈추고 사용자에게 알려/u)
    const [line] = manyWritesLine(store)
    store.recordCorrection(memo('하나 더'))
    assert.match(manyWritesNote(store).lately, /31번/u)
    assert.deepEqual(manyWritesLine(store), [line], '수가 늘어도 줄은 그대로라 대화에 되풀이되지 않는다')
    now += 61 * MINUTE
    assert.deepEqual([manyWritesNote(store), manyWritesLine(store)], [{}, []])
  } finally { store.close() }
})

test('되풀이해 적은 대화는 도구의 답에서, 다른 대화는 지금 상태에서 안다', async t => {
  const { env, root, plugin } = installed(), command = path.join(plugin, 'bin/egdesk-dev-wiki')
  const app = path.join(root, 'apps/firefox-ui-demo/helper')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(path.join(app, 'egdesk-ontology-dev-space.mjs'), `export const refreshDevSpace = async () => ({ view: { measuredAt: '2026-12-30T00:00:00.000Z', parts: [], open: [] } })
export const describeDevSpace = view => ['이지데스크 지금 상태', ...view.open.map(text => '- ' + text)].join('\\n')\n`)
  const start = session_id => hookRunner(env, root, command).async('SessionStart', { session_id, source: 'startup' })
  const mcp = mcpClient(t, { env, cwd: root, command })
  const write = async i => (await mcp.call('wiki_record_correction', memo(i))).data

  assert.doesNotMatch(await start('before'), LINE)
  for (let i = 1; i < MANY_AN_HOUR; i += 1) assert.equal('lately' in await write(i), false, `${i}번째`)
  const last = await write(MANY_AN_HOUR)
  assert.equal(last.ok && last.status, 'saved')
  assert.match(last.lately, /되풀이해 적고 있으면/u)
  assert.match(await start('after'), LINE)
  assert.match((await mcp.call('wiki_sync', {})).data.now, LINE)
  assert.equal('lately' in (await mcp.call('wiki_get', { id: last.id })).data, false, '읽기에는 덧붙이지 않는다')
})
