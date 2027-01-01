// 결정 모델이 결제나 열쇠에 막히면 사람과 AI가 지금 상태에서 그 까닭을 보는지 본다. 열쇠는 어디에도 남지 않는다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { decisionTrouble } from '../src/decision-trouble.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { bytesContain, decisionBridge, fixtureRepo, hookRunner, installed, mcpClient } from './helpers.mjs'

const ASK = 'CSS 동결 구간이 어디까지야?'
const LINE = /^- 결정 모델이 \d+\/\d+ \d\d:\d\d부터 답하지 않음: Gemini가 이지데스크에 저장된 열쇠를 받지 않음\. 그동안 대화에 붙는 위키 글은 이 맥에서 낱말로만 고름$/mu

test('마지막으로 답을 받은 뒤 결제나 열쇠로 거절된 까닭만 처음 거절된 때와 함께 적는다', () => {
  const { env } = fixtureRepo(), on = { ...env, EGDESK_DEV_WIKI_DECISION: 'on' }
  let now = new Date(2026, 11, 30, 1, 20).getTime()
  const store = openDevWikiStore({ env, now: () => now })
  const ask = code => { now += 60_000; const { id } = store.ledger.reserve({ kind: 'pick_s1', estimate: 10 }); store.ledger.settle(id, code ? { code, dispatched: code !== 'not_configured' } : { inputTokens: 10 }) }
  try {
    assert.deepEqual(decisionTrouble(store, on), [])
    for (const [code, why] of Object.entries({
      invalid_key: '이지데스크에 저장된 열쇠를 받지 않음', no_credit: '크레딧이 남지 않음', spend_limit_reached: '지출이나 사용 한도에 닿음', not_configured: '저장된 Gemini 열쇠가 없음',
    })) {
      ask(); ask('timeout'); ask(code)
      const [line] = decisionTrouble(store, on)
      assert.ok(line.includes(why), line)
      for (const later of [code, 'timeout', 'rate_limited']) ask(later)
      assert.deepEqual(decisionTrouble(store, on), [line], '거듭 거절돼도 줄은 그대로라 대화에 되풀이되지 않는다')
      assert.deepEqual(decisionTrouble(store, env), [], '결정 모델을 쓰지 않는 곳에는 적지 않는다')
    }
    // 열쇠를 바꿔 넣었더니 이번에는 크레딧이 없으면 지금 까닭을 적는다. 다시 답하면 줄이 사라진다.
    ask('no_credit')
    assert.match(decisionTrouble(store, on)[0], /^결정 모델이 12\/30 \d\d:\d\d부터 답하지 않음: Gemini 크레딧이 남지 않음\./u)
    ask()
    for (const code of ['timeout', 'rate_limited', 'server_error', 'unreachable', 'format']) ask(code)
    assert.deepEqual(decisionTrouble(store, on), [], '저절로 풀리는 것은 말하지 않는다')
  } finally { store.close() }
})

test('열쇠가 거절되면 새로 연 대화, 도구, 명령이 같은 까닭을 적고, 다시 답하면 사라진다', async t => {
  const { env, root, plugin } = installed(), command = path.join(plugin, 'bin/egdesk-dev-wiki')
  const app = path.join(root, 'apps/firefox-ui-demo/helper')
  fs.mkdirSync(app, { recursive: true })
  fs.writeFileSync(path.join(app, 'egdesk-ontology-dev-space.mjs'), `export const refreshDevSpace = async () => ({ view: { measuredAt: '2026-12-30T00:00:00.000Z', parts: [], open: ['앞서 있던 문제'] } })
export const describeDevSpace = view => ['이지데스크 지금 상태', ...view.open.map(text => '- ' + text)].join('\\n')\n`)
  const refused = await decisionBridge(t, { status: 401 }), good = await decisionBridge(t)
  const on = { ...env, ...refused.env }, hook = bridge => hookRunner({ ...env, ...bridge.env }, root, command).async
  const start = session_id => hook(refused)('SessionStart', { session_id, source: 'startup' })
  const now = () => { const { status, stdout, stderr } = spawnSync(command, ['now', '--no-record'], { cwd: root, env: on, encoding: 'utf8' }); assert.equal(status, 0, stderr); return stdout }

  assert.doesNotMatch(await start('before'), /답하지 않음/)
  assert.ok((await hook(refused)('UserPromptSubmit', { session_id: 'before', prompt: ASK })).includes('rule/surface-css'), '거절돼도 이 맥에서 고른 글은 붙는다')
  assert.ok(refused.asked.length > 0)

  const mcp = mcpClient(t, { env: on, cwd: root, command })
  const seen = [await start('after'), now(), (await mcp.call('wiki_sync', {})).data.now, (await mcp.call('wiki_bootstrap', { topic: '미니맵' })).data.now]
  for (const text of seen) assert.match(text, LINE)
  assert.ok(seen[0].indexOf('결정 모델이') < seen[0].indexOf('앞서 있던 문제'), '맨 앞에 보인다')
  assert.equal(await hook(refused)('UserPromptSubmit', { session_id: 'after', prompt: '온톨로지 서버 지금 돌아가고 있어?' }).then(text => LINE.test(text)), false, '같은 대화에서 되풀이하지 않는다')
  assert.ok(seen.every(text => !text.includes(refused.key)) && !bytesContain(env.EGDESK_DATA_DIR, refused.key), '열쇠는 어디에도 적지 않는다')

  await hook(good)('UserPromptSubmit', { session_id: 'fixed', prompt: ASK })
  assert.doesNotMatch(await start('later'), /답하지 않음/)
  assert.doesNotMatch(now(), /답하지 않음/)
})
