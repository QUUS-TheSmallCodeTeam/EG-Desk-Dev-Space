// Antigravity는 대화가 요약되어도 훅으로 알리지 않는다. 대화 기록에 남은 요약 줄로 알고 늘 붙는 글을 다시 붙이는지 본다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { runAntigravityHook } from '../src/hooks.mjs'
import { rootKeyOf } from '../src/indexer.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { decisionBridge, fixtureRepo } from './helpers.mjs'

const TOPIC = 'semantic zoom 문턱값을 알려줘'
const PINNED = /활성 구현 경로/
// 글쓰기 안내의 요지 한 줄도 늘 붙는 쪽과 함께 다시 온다.
const gist = text => text.split('사람이 읽을 글을 쓸 때: ').length - 1
const seconds = ms => new Date(ms).toISOString().slice(0, 19) + 'Z'

/** T3가 두는 자리에 줄인 기록과 전체 기록을 함께 둔다. 엔진은 줄인 쪽의 이름을 준다. */
function conversation(t, id = 'agy-compaction', extraEnv = {}) {
  let now = Date.parse('2026-12-29T08:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now })
  const { env, root } = fixtureRepo({ extraEnv })
  const logs = path.join(env.HOME, '.t3', 'userdata', 'providers', 'antigravity', 'a1'.repeat(32), 'antigravity-acp', 'brain', id, '.system_generated', 'logs')
  fs.mkdirSync(logs, { recursive: true })
  const files = ['transcript.jsonl', 'transcript_full.jsonl'].map(name => path.join(logs, name))
  for (const file of files) fs.writeFileSync(file, '')
  let step = 0
  const add = row => { for (const file of files) fs.appendFileSync(file, JSON.stringify({ step_index: step, status: 'DONE', created_at: seconds(now), ...row }) + '\n'); step += 1 }
  return {
    env, root,
    pass(ms) { now += ms; t.mock.timers.tick(ms) },
    user: text => add({ type: 'USER_INPUT', source: 'USER_EXPLICIT', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` }),
    answer: text => add({ type: 'PLANNER_RESPONSE', source: 'MODEL', content: text }),
    quoted: () => add({ type: 'GENERIC', source: 'MODEL', content: '찾은 줄: {"type":"CHECKPOINT","source":"SYSTEM"}' }),
    compact: () => add({ type: 'CHECKPOINT', source: 'SYSTEM', content: '# Resuming from a compaction\n앞에서 한 일을 줄인 글' }),
    async hook(event, fields = {}) {
      const out = await runAntigravityHook(event, JSON.stringify({ conversationId: id, hookEventName: event, cwd: root, workspacePaths: [root],
        transcriptPath: files[0], modelName: 'auto', lastUserInput: '', ...fields }), { env })
      return out ? JSON.parse(out).injectSteps[0].systemMessage.systemMessage : ''
    },
    inStore(run) {
      const store = openDevWikiStore({ env })
      try { store.rootKey = rootKeyOf(root); return run(store) } finally { store.close() }
    },
  }
}

test('요약된 뒤 다음 모델 호출 앞에서 늘 붙는 글과 다루던 글을 한 번 다시 붙인다', async t => {
  const talk = conversation(t)
  const opened = await talk.hook('SessionStart')
  assert.match(opened, PINNED)
  assert.equal(gist(opened), 1)
  talk.pass(5000)
  talk.user(TOPIC)
  assert.match(await talk.hook('PreInvocation', { invocationNum: 0, lastUserInput: TOPIC }), /protocol\/semantic-zoom/)
  talk.pass(5000)
  talk.quoted()
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 1, lastUserInput: TOPIC }), '', '글에 인용된 요약 줄은 요약이 아니다')
  talk.pass(5000)
  talk.compact()
  talk.pass(60_000)
  talk.answer('이어서 할게요.')
  const again = await talk.hook('PreInvocation', { invocationNum: 2, lastUserInput: TOPIC })
  assert.match(again, PINNED)
  assert.equal(gist(again), 1)
  assert.match(again, /protocol\/semantic-zoom/)
  assert.ok(again.length <= 9400, String(again.length))
  talk.pass(5000)
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 3, lastUserInput: TOPIC }), '', '같은 요약으로 두 번 붙이지 않는다')
  talk.pass(60_000)
  talk.compact()
  talk.pass(60_000)
  assert.match(await talk.hook('PreInvocation', { invocationNum: 4, lastUserInput: TOPIC }), PINNED, '다음 요약에서는 다시 붙인다')
})

test('요약 뒤 첫 말에는 늘 붙는 글과 질문에 맞는 글을 한 번에 보내는 한도 안에 함께 붙인다', async t => {
  const talk = conversation(t)
  await talk.hook('SessionStart')
  talk.pass(5000)
  talk.compact()
  talk.pass(60_000)
  const text = await talk.hook('PreInvocation', { invocationNum: 0, lastUserInput: TOPIC })
  assert.match(text, PINNED)
  assert.match(text, /protocol\/semantic-zoom/)
  assert.ok(text.length <= 9400, String(text.length))
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 1, lastUserInput: TOPIC }), '')
})

test('요약 뒤 되붙이는 글에 방금 연 파일의 글이 겹쳐도 둘 다 온다', async t => {
  const talk = conversation(t)
  await talk.hook('SessionStart')
  talk.pass(5000)
  talk.compact()
  talk.pass(60_000)
  const Path = path.join(talk.root, 'apps/firefox-ui-demo/overlay/CSS/eg-desk-surface.uc.css')
  assert.equal(await talk.hook('PreToolUse', { toolCall: { name: 'read_file', args: { Path }, id: 'one' } }), '')
  const text = await talk.hook('PreInvocation', { invocationNum: 1 })
  assert.match(text, PINNED)
  assert.match(text, /rule\/surface-css/)
  assert.ok(text.length <= 9400, String(text.length))
})

test('다른 대화의 기록이나 요약 전에 연 대화가 아니면 되붙이지 않는다', async t => {
  const talk = conversation(t)
  talk.compact()
  talk.pass(60_000)
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 1 }), '', '받은 글이 없으면 사라질 글도 없다')
  assert.match(await talk.hook('SessionStart'), PINNED)
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 2 }), '', '여는 글보다 앞선 요약이다')
  talk.pass(5000)
  talk.compact()
  talk.pass(60_000)
  const other = path.join(talk.env.HOME, 'transcript.jsonl')
  fs.writeFileSync(other, JSON.stringify({ type: 'CHECKPOINT', source: 'SYSTEM', created_at: seconds(Date.now()) }) + '\n')
  assert.equal(await talk.hook('PreInvocation', { invocationNum: 3, transcriptPath: other }), '')
  assert.match(await talk.hook('PreInvocation', { invocationNum: 4, transcriptPath: undefined }), PINNED)
})

test('공용 설정으로 결정 모델을 켠 위키에서 엔진이 줄인 기록의 이름을 줘도 앞말과 직전 답이 고르기에 간다', async t => {
  const bridge = await decisionBridge(t)
  const talk = conversation(t, 'agy-earlier', { EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL })
  talk.inStore(store => store.decisionRouting('on'))
  await talk.hook('SessionStart')
  talk.user('카드 배치를 살펴봐 줘')
  talk.answer('배치를 어지르는 원인은 문턱값이에요.')
  talk.user('그 문턱값은 어떻게 정해?')
  await talk.hook('PreInvocation', { invocationNum: 0, lastUserInput: '그 문턱값은 어떻게 정해?' })
  const input = JSON.parse(bridge.asked.find(body => body.questions.ask_0).input)
  assert.equal(input.previousAnswer, '배치를 어지르는 원인은 문턱값이에요.')
  assert.ok(JSON.stringify(input.earlierMessages).includes('카드 배치를 살펴봐 줘'))
})
