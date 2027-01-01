// 사람은 방금 화면에서 읽은 답을 보고 말한다. 그 답이 알림, 예약, 다른 AI의 말에 이어진 것이어도 글을 고르고 반응을 볼 때는 그 답을 본다.
// 다만 "네" 같은 동의는 지금처럼 사람이 직접 연 차례의 답에만 붙는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { readConversation } from '../src/conversation.mjs'
import { talkBefore } from '../src/talk-before.mjs'
import { decisionAnswers, decisionBridge, fixtureRepo, hookRunner, tempDir } from './helpers.mjs'

const ENGINES = {
  Claude: { user: text => ({ type: 'user', message: { role: 'user', content: text } }),
    assistant: text => ({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } }),
    tool: content => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'look', content }] } }) },
  Codex: { user: text => ({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }),
    assistant: text => ({ type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] } }),
    tool: output => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: 'look', output } }) },
  Antigravity: { user: text => ({ type: 'USER_INPUT', source: 'USER_EXPLICIT', status: 'DONE', content: `<USER_REQUEST>${text}</USER_REQUEST>` }),
    assistant: content => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE', content }),
    tool: content => ({ type: 'VIEW_FILE', source: 'MODEL', status: 'DONE', content }) },
}
const RELAYS = {
  '예약': '[T3 Code: scheduled task "15분 점검" sent this prompt, not the user typing in this chat.]\n숨은 본문',
  '다른 AI의 말': '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n숨은 본문',
  '맡긴 일의 완료 알림': 'Delegated task worker [completed]:\n숨은 본문',
}
const ASKED = '[위키 기록 확인] 표의 여백은 넓게 둔다'
const save = (rows, name = 'talk.jsonl', dir = tempDir()) => {
  const file = path.join(dir, name)
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
  return file
}

for (const [engine, { user, assistant, tool }] of Object.entries(ENGINES)) {
  test(`${engine}: 알림이 연 차례의 답도 화면에 마지막으로 보인 답으로 읽고, 동의의 근거로는 쓰지 않는다`, () => {
    for (const [kind, relay] of Object.entries(RELAYS)) {
      const talk = readConversation({ prompt: '네', transcriptPath: save([user('표를 손봐 줘'), assistant('표를 고쳤어요.'), user(relay), assistant(ASKED)]) })
      assert.equal(talk.lastAnswer, ASKED, kind)
      assert.equal(talk.previousAnswer, '', kind)
      assert.ok(!JSON.stringify(talk).includes('숨은 본문'), kind)
    }
    const own = readConversation({ prompt: '네', transcriptPath: save([user('표를 손봐 줘'), assistant(ASKED)]) })
    assert.deepEqual([own.lastAnswer, own.previousAnswer], [ASKED, ASKED])
  })

  test(`${engine}: 도구를 오래 쓴 차례라 앞선 말이 기록의 끝부분 밖에 있어도 그 말과 답을 함께 읽는다`, () => {
    const long = [tool('가'.repeat(400_000)), tool('나'.repeat(400_000))] // 하나가 1.2MB
    const read = (...rows) => readConversation({ prompt: '네', topics: true, transcriptPath: save(rows) })
    const talk = read(user('표를 손봐 줘'), assistant('표를 고쳤어요.'), user('색도 바꿔 줘'), ...long, assistant(ASKED))
    assert.deepEqual([talk.lastAnswer, talk.previousAnswer], [ASKED, ASKED])
    assert.deepEqual([talk.earlierMessages, talk.topicMessages], [['표를 손봐 줘', '색도 바꿔 줘'], ['표를 손봐 줘', '색도 바꿔 줘']])
    assert.equal(read(user('표를 손봐 줘'), assistant('표를 고쳤어요.'), ...long).lastAnswer, '표를 고쳤어요.')
    const relayed = read(user('표를 손봐 줘'), user(RELAYS['예약']), ...long, assistant(ASKED))
    assert.deepEqual([relayed.lastAnswer, relayed.previousAnswer, relayed.earlierMessages], [ASKED, '', ['표를 손봐 줘']])
  })
}

test('알림 뒤의 답을 두고 한 말도 앞 답에 대한 반응인지 묻고, 글을 고를 때도 그 답을 함께 본다', async t => {
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body) })
  const { env, root } = fixtureRepo()
  const { user, assistant } = ENGINES.Codex
  const transcript_path = save([user('표를 손봐 줘'), user(RELAYS['맡긴 일의 완료 알림']), assistant('맡긴 일이 끝났고 표의 여백을 좁혔어요.')])
  await hookRunner({ ...env, ...bridge.env }, root).async('UserPromptSubmit', { session_id: 'open', prompt: '여백을 왜 좁혔어?', transcript_path })
  const turn = bridge.asked.find(body => body.questions.fix_turn)
  assert.ok(turn.questions.react_kind, '앞 답에 대한 반응을 묻는다')
  for (const body of [turn, bridge.asked.find(body => body.questions.ask_0)]) {
    assert.equal(JSON.parse(body.input).previousAnswer, '맡긴 일이 끝났고 표의 여백을 좁혔어요.')
  }
  assert.ok(!JSON.stringify(bridge.asked).includes('숨은 본문'))
})

test('거슬러 읽기는 필요한 만큼에서 멈추고, 시간이 다 되거나 읽지 못해도 조용히 찾은 데까지만 준다', () => {
  const { user, assistant, tool } = ENGINES.Claude
  const file = save([...Array(30).keys()].flatMap(i => [user(`말 ${i}`), tool('결과'), assistant(`답 ${i}`)]))
  const { size } = fs.statSync(file)
  const spoken = options => talkBefore(file, size, options).map(line => JSON.parse(line)).filter(row => row.type === 'user').map(row => row.message.content)
  assert.deepEqual(spoken({ most: 3 }), ['말 27', '말 28', '말 29'])
  assert.equal(spoken({}).length, 20)
  assert.ok(!talkBefore(file, size).some(line => line.includes('tool_result')))
  assert.deepEqual([talkBefore(file, size, { ms: 0 }), talkBefore(file + '.none', size)], [[], []])
})
