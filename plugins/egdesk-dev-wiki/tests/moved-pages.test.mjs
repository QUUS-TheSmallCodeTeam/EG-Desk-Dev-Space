// 글을 고르는 몇 초 사이에 그 쪽이 거둬지거나 고쳐지면, 붙는 글이 지금 판인지 본다.
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { runHook } from '../src/hooks.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, optionFor } from './helpers.mjs'

const TITLE = '사이드 독 카드의 폭', OLD = '사이드 독에 고정한 카드의 폭은 480px이다.', NEW = '사이드 독에 고정한 카드의 폭은 520px이다.'
const ASK = '사이드 독에 카드를 고정하면 크기가 이상해요. 폭을 어떻게 해야 하나요?'

/** 위키에 결정 하나를 남기고, 결정 모델이 본문까지 읽고 답하는 바로 그 사이에 change를 부른다. */
async function askWhile(t, change) {
  const repo = fixtureRepo()
  let store, saved, changed = false
  const bridge = await decisionBridge(t, { answer(body) {
    const name = ['ask_0', 'pick_0'].find(name => body.questions[name]), option = name && optionFor(body, TITLE)
    if (name === 'pick_0' && !changed) { changed = true; change(store, saved, repo.env) }
    return decisionAnswers(body, { weights: option ? { [name]: { [option]: 0.95 } } : {} })
  } })
  const env = { ...repo.env, ...bridge.env }
  const hook = async (event, input) => {
    const out = await runHook(event, JSON.stringify({ session_id: 's1', cwd: repo.root, hook_event_name: event, ...input }), { env })
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
  }
  await hook('SessionStart', { source: 'startup' })
  store = openDevWikiStore({ env })
  t.after(() => store.close())
  saved = store.recordCorrection({ area: 'canvas', kind: 'decision', title: TITLE, readWhen: '사이드 독에 카드를 고정할 때', note: OLD, why: '사람이 정했다.',
    evidence: { kind: 'said', quote: '사이드 독 카드는 폭을 480px로 해 줘' }, userMessage: '사이드 독 카드는 폭을 480px로 해 줘', saidAt: new Date(Date.now() - 60_000).toISOString(), requestId: 'first' })
  const text = await hook('UserPromptSubmit', { prompt: ASK })
  assert.equal(changed, true)
  return { text, id: saved.id, store, repo }
}

const edit = (env, id, body) => {
  const db = new DatabaseSync(storagePaths(env).mainPath)
  try { db.prepare('UPDATE agent_wiki_pages SET revision = revision + 1, summary = ?, body = ? WHERE id = ?').run(body, body, id) } finally { db.close() }
}

test('고르는 사이 사람이 거둔 결정은 붙지 않는다', async t => {
  const kept = await askWhile(t, () => {})
  assert.ok(kept.text.includes(OLD), kept.text.slice(0, 300))
  const said = '사이드 독 폭 결정은 취소해 줘'
  const { text, id } = await askWhile(t, (store, saved) => store.recordCorrection({ area: 'canvas', kind: 'decision', title: TITLE, readWhen: '사이드 독에 카드를 고정할 때', note: '취소했다.', why: '사람이 거뒀다.',
    evidence: { kind: 'said', quote: said }, userMessage: said, saidAt: new Date().toISOString(), requestId: 'second', directive: { source: 'user', action: 'withdraw', previousId: saved.id } }))
  assert.ok(!text.includes(OLD) && !text.includes(id), text.slice(0, 300))
})

test('고르는 사이 고쳐진 쪽은 지금 판의 글로 붙고, 다음에 다시 붙지 않는다', async t => {
  const { text, id, store } = await askWhile(t, (_, saved, env) => edit(env, saved.id, NEW))
  assert.ok(text.includes(NEW) && !text.includes(OLD), text.slice(0, 300))
  assert.equal(store.deliveries('s1').find(row => row.key === id).rev, store.getPage(id).rev)
})

test('다른 쪽으로 이어진 글은 이어진 쪽을 한 번만 주고, 읽기 전용은 거둬진 것만 뺀다', t => {
  const { env } = fixtureRepo()
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  const save = (requestId, note, quote) => store.getPage(store.recordCorrection({ area: 'canvas', kind: 'decision', title: TITLE + requestId, readWhen: '카드를 고정할 때', note, why: '정한 것.',
    evidence: { kind: 'said', quote }, userMessage: quote, saidAt: new Date().toISOString(), requestId, separate: true }).id)
  const [first, second] = [save('one', OLD, '독에 붙인 카드는 좁게 해 줘'), save('two', NEW, '독에 붙인 카드는 조금 넓혀 줘')]
  assert.deepEqual(store.currentSelection([first, second]), [first, second], '바뀐 것이 없으면 그대로다')
  const copy = openDevWikiStore({ env, readOnly: true })
  t.after(() => copy.close())
  const db = new DatabaseSync(storagePaths(env).mainPath)
  t.after(() => db.close())
  db.prepare("UPDATE agent_wiki_pages SET status = 'superseded', superseded_by = ?, revision = revision + 1 WHERE id = ?").run(second.id, first.id)
  assert.deepEqual(store.currentSelection([first, second]).map(page => page.id), [second.id])
  assert.deepEqual(store.currentSelection([{ key: first.id, rev: first.rev, page: first }], item => item.page).map(({ key, rev }) => [key, rev]), [[second.id, second.rev]])
  assert.deepEqual(copy.currentSelection([first, second]), [second])
})
