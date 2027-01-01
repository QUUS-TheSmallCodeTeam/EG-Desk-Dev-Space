// 글을 더 적어도 되풀이될 놓침이 대화의 AI에게 고칠 일로 넘어가고, 닫으면 그치는지 본다. 자료는 모두 지어낸 말이다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { fixNote } from '../src/fix-requests.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { indexRepo } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { fixtureRepo, mcpClient } from './helpers.mjs'

const DAY = 86_400_000
const PAGE = 'rule/hygiene-tests'
const PLAIN = 'semantic zoom 문턱값을 알려 줘'
const FIX = '아니, 영수증은 날짜가 아니라 가게별로 묶어 줘야지'
const GIVEN = /글을 더 적어도 되풀이될 수 있으니/

/** 세 엔진이 실제로 부르는 입구. 하나의 위키를 함께 쓴다. */
const ENGINES = {
  codex: ({ env, root }) => (id, prompt) => common(root, env, id, prompt),
  claude: ({ env, root }) => (id, prompt) => common(root, { ...env, CLAUDE_PROJECT_DIR: root }, id, prompt),
  antigravity: ({ env, root }) => async (id, prompt) => {
    const out = await runAntigravityHook('PreInvocation', JSON.stringify({ cwd: root, conversationId: id, hookEventName: 'PreInvocation', invocationNum: 0, lastUserInput: prompt }), { env })
    return out ? JSON.parse(out).injectSteps[0].systemMessage.systemMessage : ''
  },
}
async function common(root, env, id, prompt) {
  const out = await runHook('UserPromptSubmit', JSON.stringify({ cwd: root, session_id: id, hook_event_name: 'UserPromptSubmit', prompt }), { env })
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
}

/** 시각을 옮길 수 있는 위키 하나. miss는 쪽이 붙어 있던 차례에 사람이 바로잡은 일을 적고 까닭을 단다. */
function wiki(t) {
  const repo = fixtureRepo()
  const clock = { at: Date.now() }
  const store = openDevWikiStore({ env: repo.env, now: () => clock.at })
  t.after(() => store.close())
  indexRepo(store, repo.root)
  let serial = 0
  const miss = (cause, { pageId, strongly = false, reactionPct = 80 } = {}) => {
    const turn = store.feedback.recordTurn({ sessionId: `miss-${++serial}`, result: { reactionPct, strongly }, attached: pageId ? [pageId] : [] })
    return { turn, ...store.feedback.recordCause({ turn, cause, pageId }) }
  }
  return { repo, clock, store, miss, take: () => store.feedback.takeFix(id => store.getPage(id)), listed: () => store.feedback.summary().proposals.map(item => [item.cause, item.pageId, item.count]) }
}

test('세 엔진에서 붙어 있던 글이 두 번 지켜지지 않으면 다음 말에 고칠 일로 한 번 넘기고, 고쳤다고 적으면 그친다', async t => {
  for (const [name, engine] of Object.entries(ENGINES)) {
    const { repo, store, miss } = wiki(t)
    const ask = engine(repo)
    miss('unheeded', { pageId: PAGE })
    assert.doesNotMatch(await ask('one', PLAIN), GIVEN, name)
    const { turn } = miss('unheeded', { pageId: PAGE })
    // 이번 말에 남길 것이 있으면 그 안내가 먼저이고, 고칠 일은 다음 말로 미룬다.
    assert.doesNotMatch(await ask('fix', FIX), GIVEN, name)
    const given = await ask('two', PLAIN)
    assert.match(given, GIVEN, name)
    for (const part of [`[${PAGE}]`, '2번', `turn "${turn}"`, 'cause "unheeded"', `pageId "${PAGE}"`, '이번에 맡은 일이 먼저', '사용자에게 묻지 않아요']) assert.ok(given.includes(part), `${name} ${part}`)
    for (const id of ['two', 'three']) assert.doesNotMatch(await ask(id, PLAIN), GIVEN, name)
    const client = mcpClient(t, { env: repo.env, cwd: repo.root })
    const wrong = await client.call('wiki_record_feedback', { cwd: repo.root, turn, cause: 'machinery', fix: 'done' })
    assert.deepEqual([wrong.isError, wrong.data.error?.code ?? wrong.data.code], [true, 'INVALID_INPUT'], name)
    const closed = await client.call('wiki_record_feedback', { cwd: repo.root, turn, cause: 'unheeded', pageId: PAGE, fix: 'done' })
    assert.deepEqual([closed.isError, closed.data.fix], [false, 'done'], name)
    await client.close()
    assert.deepEqual(store.feedback.summary().proposals, [], name)
  }
})

test('닫을 때까지 하루에 한 가지만 다시 알리고, 고친 뒤에 다시 어긋난 일만 새로 센다', t => {
  const { clock, store, miss, take, listed } = wiki(t)
  assert.equal(take(), null)
  miss('unheeded', { pageId: PAGE })
  assert.equal(take(), null)
  const second = miss('unheeded', { pageId: PAGE })
  assert.deepEqual([take().turn, take()], [second.turn, null])
  // 새로 생긴 다른 일은 기다리지 않고, 이미 넘긴 일은 모두 합쳐 하루에 하나만 다시 준다.
  const tool = miss('machinery')
  assert.deepEqual([take().turn, take()], [tool.turn, null])
  clock.at += DAY - 60_000
  assert.equal(take(), null)
  clock.at += 120_000
  assert.deepEqual([take().turn, take()], [second.turn, null])
  clock.at += DAY + 60_000
  assert.deepEqual([take().turn, take()], [tool.turn, null])
  assert.deepEqual(listed(), [['unheeded', PAGE, 2], ['machinery', null, 1]])
  store.feedback.recordCause({ ...tool, fix: 'dropped' })
  store.feedback.recordCause({ turn: second.turn, cause: 'unheeded', pageId: PAGE, fix: 'done' })
  clock.at += 2 * DAY
  assert.deepEqual([take(), listed()], [null, []])
  miss('unheeded', { pageId: PAGE })
  assert.deepEqual([take(), listed()], [null, []])
  const again = miss('unheeded', { pageId: PAGE })
  assert.deepEqual([take().times, listed()], [2, [['unheeded', PAGE, 2]]])
  // 같은 쪽을 거듭 놓쳐도 한 가지 일이고, 한 번에 닫힌다.
  const strong = miss('unheeded', { pageId: PAGE, strongly: true })
  clock.at += DAY + 60_000
  const last = take()
  assert.deepEqual([last.turn, last.times], [strong.turn, 3])
  store.feedback.recordCause({ turn: last.turn, cause: 'unheeded', pageId: PAGE, fix: 'done' })
  clock.at += 2 * DAY
  assert.deepEqual([take(), listed(), again.proposed], [null, [], true])
})

test('세게 바로잡은 말이면 첫 번째부터 넘기고, 결정 모델이 답하지 못한 차례와 지금 없는 쪽은 넘기지 않는다', t => {
  const { store, miss, take } = wiki(t)
  store.feedback.recordTurn({ sessionId: 'broken', result: null, attached: [], cause: 'machinery' })
  assert.equal(take(), null)
  const { turn } = miss('unheeded', { pageId: PAGE, strongly: true })
  assert.equal(store.feedback.takeFix(() => null), null)
  const given = take()
  assert.deepEqual([given.turn, given.times], [turn, 1])
  assert.match(fixNote(given), /지켜지지 않아 사용자가 세게 바로잡았어요/)
  for (const cause of ['absent', 'unattached', 'outdated']) miss(cause, { pageId: cause === 'absent' ? undefined : PAGE, strongly: true })
  assert.equal(take(), null, '글을 고치면 되는 까닭은 정리 담당이 맡는다')
  assert.throws(() => store.feedback.recordCause({ turn, cause: 'unheeded', pageId: 'rule/active-path', fix: 'done' }), { code: 'INVALID_INPUT' })
})
