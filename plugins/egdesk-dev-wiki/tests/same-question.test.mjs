// 한 대화에서 같은 물음을 두 번 보내지 않고 앞에 받은 답을 쓰는지 본다. 말은 모두 지어냈고, 결정 모델은 실제 중계 처리기 뒤에서 흉내 낸 답만 쓴다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { createDecider } from '../src/selector-decision.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, isolatedEnv, optionFor, WRAPPER } from './helpers.mjs'

const ENGINES = [['Codex', undefined], ['Claude Code', 'claude'], ['Antigravity', 'antigravity']]
const ZOOM = loadCatalog().pages.find(page => page.id === 'protocol/semantic-zoom')
const WORK = '확대한 카드의 글자가 또렷하게 보이게 그리는 자리를 고친다.'

/** 결정 모델을 켠 위키와, 한 대화에서 나온 물음을 보내는 함수. */
async function wiki(t, options) {
  const bridge = await decisionBridge(t, options)
  const env = { ...isolatedEnv(), EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL, EGDESK_DEV_WIKI_DECISION: 'on' }
  const open = () => { const store = openDevWikiStore({ env }); store.rootKey = 'fixture'; t.after(() => store.close()); return store }
  const store = open()
  store.putSeedPages(loadCatalog().pages, { catalogVersion: loadCatalog().version })
  const from = (sessionId, agentKey = 'main', of = store) => createDecider({ env, store: of, delivery: { recording: true, sessionId, agentKey } })
  const work = (decider, text = WORK) => decider.pickForWork({ pages: store.listPages(), work: text })
  return { bridge, store, open, from, work }
}
const picksZoom = body => decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ZOOM.title)]: 0.6 } } })

test('세 엔진에서 같은 부탁으로 훅이 다시 돌아도 결정 모델에 한 번만 묻고, 낱말로 고른 다른 글이 붙지 않는다', async t => {
  const repo = fixtureRepo()
  const bridge = await decisionBridge(t, { answer: picksZoom })
  const env = { ...repo.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  assert.equal(spawnSync(WRAPPER, ['decision', 'on'], { cwd: repo.root, env, encoding: 'utf8' }).status, 0)
  const prompt = `[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n${WORK}`
  for (const [engine, channel] of ENGINES) {
    const id = 'again-' + (channel ?? 'codex')
    const ask = async () => {
      if (channel === 'antigravity') return runAntigravityHook('PreInvocation', JSON.stringify({ cwd: repo.root, conversationId: id, hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: prompt }), { env })
      return runHook('UserPromptSubmit', JSON.stringify({ cwd: repo.root, session_id: id, hook_event_name: 'UserPromptSubmit', prompt }), { env: { ...env, ...(channel && { CLAUDE_PROJECT_DIR: repo.root }) } })
    }
    const before = bridge.asked.length
    assert.ok((await ask()).includes(ZOOM.id), engine)
    assert.equal(bridge.asked.length, before + 1, engine)
    const again = await ask() ?? ''
    assert.equal(bridge.asked.length, before + 1, engine)
    assert.doesNotMatch(again, /이어지는 공개 자료예요/, engine)
  }
})

test('다른 훅이 같은 것을 묻는 중이면 그 답을 기다려 함께 쓰고, 다른 대화나 다른 일은 따로 묻는다', async t => {
  const { bridge, open, from, work } = await wiki(t, { answer: picksZoom, delayMs: 120 })
  const [one, two] = await Promise.all([work(from('same')), work(from('same', 'main', open()))])
  assert.deepEqual([one, two], [[ZOOM.id], [ZOOM.id]])
  assert.equal(bridge.asked.length, 1)
  await Promise.all([work(from('other')), work(from('same', 'worker')), work(from('same'), `${WORK} 배율은 그대로 둔다.`)])
  assert.equal(bridge.asked.length, 4)
})

test('묻던 훅이 도중에 끝나 답이 오지 않으면 오래 기다리지 않고 새로 묻는다', async t => {
  let asked = 0
  const { bridge, open, from, work } = await wiki(t, { answer: async body => { if (!asked++) await new Promise(resolve => setTimeout(resolve, 5000).unref()); return picksZoom(body) } })
  const stuck = work(from('stuck')).catch(() => null)
  while (!asked) await new Promise(resolve => setTimeout(resolve, 10))
  const started = Date.now()
  assert.deepEqual(await work(from('stuck', 'main', open())), [ZOOM.id])
  assert.ok(Date.now() - started < 2800, `${Date.now() - started}ms`)
  assert.equal(bridge.asked.length, 2)
  await stuck
})

test('답을 받지 못한 물음과, 그 사이 위키 글이 바뀐 물음은 다시 묻는다', async t => {
  let broken = true
  const { bridge, store, from, work } = await wiki(t, { answer: body => { if (broken) throw new Error('down'); return picksZoom(body) } })
  await assert.rejects(work(from('retry')))
  broken = false
  assert.deepEqual(await work(from('retry')), [ZOOM.id])
  const asked = bridge.asked.length
  assert.deepEqual(await work(from('retry')), [ZOOM.id])
  assert.equal(bridge.asked.length, asked)
  store.putSeedPages(loadCatalog().pages.map(page => (page.id === ZOOM.id ? { ...page, readWhen: `${page.readWhen} 글자가 흐릴 때.` } : page)), { catalogVersion: loadCatalog().version + 1 })
  await work(from('retry'))
  assert.equal(bridge.asked.length, asked + 1)
})

test('말을 고르는 물음의 확률도 자리만 적어 두었다가 그대로 되돌리고, 적은 것에 말과 쪽의 글은 없다', async t => {
  const { bridge, store, from } = await wiki(t, { answer: body => decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ZOOM.title)]: 0.5 }, pick_0: { p0: 0.7 }, topic: { n0: 1 } }, noul: 0.7 }) })
  const talk = { speech: { pieces: [{ kind: 'own', text: WORK }], ownText: WORK, replyBlocks: [] }, latestMessage: WORK, earlierMessages: ['미니맵은 그대로 둬'], topicMessages: ['미니맵은 그대로 둬'] }
  const ask = async () => { const decider = from('talk'); return JSON.stringify(await Promise.all([decider.pick({ pages: store.listPages(), talk }), decider.readTurn({ talk })])) }
  const first = await ask(), asked = bridge.asked.length
  assert.equal(asked, 3)
  assert.equal(await ask(), first)
  assert.equal(bridge.asked.length, asked)
  const kept = ['pick_s1', 'pick_s2', 'classify_turn'].map(kind => JSON.stringify(store.routingState('talk', 'main', 'common', 'question:' + kind)))
  assert.ok(kept.every(text => text !== 'null' && !/[가-힣]/.test(text) && !text.includes(ZOOM.id)), '확률과 지문만 적는다')
})
