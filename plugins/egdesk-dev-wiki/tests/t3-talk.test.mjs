// T3 대화에서 앞말과 직전 답을 찾고, 답의 한 대목을 인용해 단 말에도 글을 고르는 시험.
// 엔진의 기록 파일에 도구 출력이 쌓여도 T3의 기록에서 찾아야 한다.
// 자료는 모두 지어낸 말이고 실제 T3 기록과 실제 API는 쓰지 않는다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { KEEP_NOTE } from '../src/feedback-tracker.mjs'
import { runAntigravityHook, runHook } from '../src/hooks.mjs'
import { loadCatalog } from '../src/indexer.mjs'
import { selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { conversationAround, recentSpeech, speechBehind, t3Talk } from '../src/t3-talk.mjs'
import { citedLink, decisionAnswers, decisionBridge, fakeSecrets, fixtureRepo, NATIVE, optionFor, t3Citation, t3Envelope, t3Record, tempDir, transcript, WRAPPER } from './helpers.mjs'

const ENGINES = [['codex', undefined], ['claudeAgent', 'claude'], ['antigravity', 'antigravity']]

const around = (env, channel, prompt, more) => conversationAround({ env, channel, payload: { prompt }, delivery: { recording: true, sessionId: NATIVE } }, more)
const said = talk => talk.rows.map(({ role, text, relay }) => (relay ? '사람이 아닌 글' : `${role === 'user' ? '사람' : 'AI'}: ${text}`))

test('알림, 예약, 다른 대화가 보낸 글과 거둔 말은 앞말로 세지 않고 사람이 한 말과 화면에 보인 답만 읽는다', t => {
  for (const [driver, channel] of ENGINES) {
    const t3 = t3Record(t, tempDir(), driver)
    t3.person('미니맵을 눌렀을 때 카메라가 어디로 가는지 봐 줘')
    t3.answer('누른 자리의 카드가 화면 가운데로 와요.')
    t3.person('[T3 Code: the scheduled task sent this message, not the user.]', { scheduledTaskId: 'routine' })
    t3.person('작업이 끝났어요', { notification: { source: { kind: 'background_task' } } })
    t3.person('다른 대화가 맡긴 일', { senderThreadId: 'thread-two' })
    t3.person('되감아서 없앤 말', { status: 'rolled_back' })
    t3.person(t3Envelope('배율이 바뀔 때도 확인해 줘'))
    t3.answer('쓰다 만 답', { streaming: 1 })
    t3.answer('배율이 바뀌어도 같은 카드가 가운데에 남아요.')
    t3.person('그럼 그렇게 하자')
    t3.person('줄 서 있는 다음 말', { status: 'queued' })
    const talk = t3Talk(t3.env, NATIVE, channel ?? 'common', '그럼 그렇게 하자')
    assert.deepEqual(said(talk), [
      '사람: 미니맵을 눌렀을 때 카메라가 어디로 가는지 봐 줘',
      'AI: 누른 자리의 카드가 화면 가운데로 와요.',
      '사람이 아닌 글',
      '사람: 배율이 바뀔 때도 확인해 줘',
      'AI: 배율이 바뀌어도 같은 카드가 가운데에 남아요.',
    ], driver)
    // 다른 엔진의 같은 번호나 모르는 번호는 이 대화가 아니다.
    assert.equal(t3Talk(t3.env, 'someone-else', channel ?? 'common', '그럼 그렇게 하자'), null)
    assert.equal(t3Talk(t3.env, NATIVE, ENGINES.find(([, other]) => other !== channel)[1] ?? 'common', '그럼 그렇게 하자'), null)
  }
})

test('T3 대화면 T3의 기록에서, 아니면 엔진의 기록 파일을 거슬러 읽어 직전 답과 앞말을 찾는다', t => {
  const dir = tempDir()
  const t3 = t3Record(t, dir, 'claudeAgent')
  const talk = [['user', '위키 목차는 어디서 만들어?'], ['assistant', '앱의 중계로 보내기 전에 훅이 만들어요.']]
  t3.person(talk[0][1])
  t3.answer(talk[1][1])
  const own = [['user', '목차는 누가 만들어?'], ['assistant', '훅이 만들어요.']]
  const short = transcript(dir, own)
  const long = path.join(dir, 'long.jsonl')
  fs.writeFileSync(long, fs.readFileSync(short, 'utf8') + JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: '가'.repeat(700_000) }] } }) + '\n')
  const prompt = '그 답이 맞아?'
  const read = (env, transcriptPath) => {
    const { previousAnswer, lastAnswer, earlierMessages, topicMessages } = around(env, 'claude', prompt, { transcriptPath, topics: true })
    assert.deepEqual([lastAnswer, topicMessages], [previousAnswer, earlierMessages])
    return [['user', earlierMessages[0]], ['assistant', previousAnswer]]
  }
  for (const file of [short, long]) {
    assert.deepEqual(read(t3.env, file), talk)
    for (const env of [{ EGDESK_DEV_WIKI_T3_STATE: path.join(dir, 'missing.sqlite') }, { EGDESK_DEV_WIKI_T3_STATE: short }]) assert.deepEqual(read(env, file), own)
  }
  // 비밀값이 든 앞말과 답은 T3의 기록에서 읽어도 내보내지 않는다.
  const { openai } = fakeSecrets()
  t3.person('열쇠는 ' + openai)
  t3.answer('받은 열쇠 ' + openai + '를 넣었어요.')
  const guarded = around(t3.env, 'claude', prompt, { topics: true })
  assert.ok(!JSON.stringify(guarded).includes(openai))
  assert.deepEqual([guarded.previousAnswer, guarded.topicMessages], ['', [talk[0][1]]])
})

test('알림, 예약, 다른 대화의 글에 이어진 답은 읽던 답으로 함께 보내지만 네라고 동의한 물음으로는 쓰지 않는다', t => {
  const asked = '[위키 기록 확인] 표의 여백은 넓게 둔다'
  const relays = [{ notification: { source: { kind: 'background_task' } } }, { scheduledTaskId: 'routine' }, { senderThreadId: 'thread-two' }, { createdBy: 'agent' }]
  for (const [driver, channel] of ENGINES) for (const relay of relays) {
    const t3 = t3Record(t, tempDir(), driver)
    const read = () => { const { previousAnswer, lastAnswer } = around(t3.env, channel, '네'); return [previousAnswer, lastAnswer] }
    t3.person('표를 손봐 줘')
    t3.answer('표를 고쳤어요.')
    t3.person('사람이 쓰지 않은 글', relay)
    t3.answer(asked)
    assert.deepEqual(read(), ['', asked], `${driver} ${Object.keys(relay)}`)
    t3.person('여백은 어떻게 할까?')
    t3.answer(asked)
    assert.deepEqual(read(), [asked, asked], driver)
  }
})

test('인용해 단 말은 인용과 댓글로 되돌려 읽고, 그림을 붙인 말과 밀려서 한 번에 온 말도 이번 말로 알아본다', t => {
  const t3 = t3Record(t, tempDir(), 'codex')
  const quote = '카드를 끌면\n격자에 맞춰 붙어요. ' + '긴 설명 '.repeat(60)
  t3.person('카드를 끌면 어떻게 돼?')
  t3.answer(quote)
  t3.person(citedLink(quote, '격자에 맞추지 말고 놓은 자리에 그대로 둬'))
  t3.answer('놓은 자리에 그대로 두게 고쳤어요.')
  t3.person('이 화면을 봐 줘', { attachments: [{ name: 'desk.png' }] })
  const pictured = around(t3.env, undefined, '이 화면을 봐 줘\n\n[Attached file: desk.png]')
  assert.deepEqual(pictured.earlierMessages.map(text => text.replace(/^> .*$/m, line => `> ${line.length}자`)), ['카드를 끌면 어떻게 돼?', '> 202자\n격자에 맞추지 말고 놓은 자리에 그대로 둬'])
  assert.equal(pictured.previousAnswer, '놓은 자리에 그대로 두게 고쳤어요.')
  t3.answer('그림의 카드가 겹쳐 있어요.')
  t3.person('겹친 카드는 그대로 두고')
  t3.person('제목만 크게 해 줘')
  const together = around(t3.env, undefined, '겹친 카드는 그대로 두고\n\n제목만 크게 해 줘')
  assert.deepEqual([together.previousAnswer, together.earlierMessages.at(-1)], ['그림의 카드가 겹쳐 있어요.', '이 화면을 봐 줘'])
})

test('다음 차례에 앞말이 되었을 때 같은 말로 알아보게 이번 말도 같은 모양으로 줄인다', t => {
  const t3 = t3Record(t, tempDir(), 'claudeAgent')
  const answer = '미니맵은 누른 자리로 카메라를 옮겨요.'
  const long = '배율 문턱값을 표로 정리해 줘. ' + '낱말 '.repeat(300)
  const messages = [
    ['미니맵을 누르면 어떻게 돼?', '미니맵을 누르면 어떻게 돼?'],
    [`> ${answer}\n배율도 함께 바꿔 줘`, `> ${answer}\n배율도 함께 바꿔 줘`],
    [citedLink(answer, '카메라 말고 카드를 옮겨 줘'), t3Citation([{ text: answer, comment: '카메라 말고 카드를 옮겨 줘' }])],
    [long, long],
  ]
  const now = []
  for (const [recorded, prompt] of messages) {
    t3.person(recorded)
    // 인용해 단 말은 훅이 인용과 댓글로 갈라 넘긴다.
    const spoken = prompt.includes('<assistant_citations>') ? `> ${answer}\n카메라 말고 카드를 옮겨 줘` : prompt
    now.push(around(t3.env, 'claude', spoken, { topics: true }).topicText)
    t3.answer(answer)
  }
  t3.person('이제 됐어')
  assert.deepEqual(around(t3.env, 'claude', '이제 됐어', { topics: true }).topicMessages, now)
})

/** 결정 모델을 켠 T3 대화 하나. ask는 T3가 적어 둔 말을 그 엔진의 훅에 넘기고 붙은 글을 돌려준다. */
async function t3Conversation(t, driver, channel, answer, start) {
  const repo = fixtureRepo()
  const t3 = t3Record(t, repo.dir, driver, { start })
  const bridge = await decisionBridge(t, answer && { answer })
  const env = { ...repo.env, ...t3.env, EGDESK_BRIDGE_URL: bridge.env.EGDESK_BRIDGE_URL }
  const on = spawnSync(WRAPPER, ['decision', 'on'], { cwd: repo.root, env, encoding: 'utf8' })
  assert.equal(on.status, 0, on.stderr)
  const run = async (event, fields) => {
    if (channel === 'antigravity') {
      const name = event === 'UserPromptSubmit' ? 'PreInvocation' : event
      const out = await runAntigravityHook(name, JSON.stringify({ cwd: repo.root, conversationId: NATIVE, hookEventName: name, invocationNum: 0, lastUserInput: fields.prompt ?? '', ...fields }), { env })
      return out ? JSON.parse(out).injectSteps[0].systemMessage.systemMessage : ''
    }
    const out = await runHook(event, JSON.stringify({ cwd: repo.root, session_id: NATIVE, hook_event_name: event, ...fields }), { env: { ...env, ...(channel && { CLAUDE_PROJECT_DIR: repo.root }) } })
    return out ? JSON.parse(out).hookSpecificOutput.additionalContext : ''
  }
  const ask = (prompt, recorded = prompt) => {
    t3.person(recorded, { status: 'running' })
    return run('UserPromptSubmit', { prompt })
  }
  return { repo, env, t3, bridge, ask, run, start: () => run('SessionStart', { source: 'startup' }) }
}

test('세 엔진의 훅은 도구를 많이 쓴 T3 대화에서도 직전 답과 앞말을 결정 모델에 함께 보낸다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { t3, bridge, ask } = await t3Conversation(t, driver, channel)
    t3.person('semantic zoom 문턱값을 확인해 줘')
    t3.answer('문턱값은 세 단계로 나뉘어요.')
    await ask('그 문턱값에서 미니맵은 어떻게 보여?')
    const inputs = bridge.asked.map(body => JSON.parse(body.input))
    assert.equal(inputs.length, 3, driver)
    for (const input of inputs) assert.equal(input.previousAnswer, '문턱값은 세 단계로 나뉘어요.', driver)
    assert.ok(inputs.some(input => JSON.stringify(input).includes('semantic zoom 문턱값을 확인해 줘')), driver)
  }
})

const ZOOM = loadCatalog().pages.find(page => page.id === 'protocol/semantic-zoom')
const ANSWER = '문턱값은 세 단계로 나뉘어요. 미니맵은 단계마다 다르게 그려요.'
const QUOTE = '미니맵은 단계마다 다르게 그려요.'
/** 확대 글 하나를 고르고, 바로잡음일 확률을 fix로 답하는 결정 모델. */
const picking = fix => body => decisionAnswers(body, { weights: { ask_0: { [optionFor(body, ZOOM.title)]: 0.9 }, pick_0: { [optionFor(body, ZOOM.title)]: 0.8 },
  fix_turn: { yes: fix }, topic: { n0: 1 }, react_kind: { correction: fix, none: 1 - fix }, react_strength: { mild: 1 } } })
const cite = (ask, comment) => ask(t3Citation([{ text: QUOTE, comment }]), citedLink(QUOTE, comment))

test('세 엔진에서 답의 한 대목을 인용해 단 말에도 맞는 위키 글과 바로잡음 안내가 붙는다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { t3, bridge, ask } = await t3Conversation(t, driver, channel, picking(0.9))
    t3.person('semantic zoom 문턱값을 확인해 줘')
    t3.answer(ANSWER)
    t3.answer('다른 것도 이어서 볼게요.')
    const comment = '여기는 한 가지로만 그리는 걸로 정했었는데'
    const text = await cite(ask, comment)
    assert.ok(text.includes(`${ZOOM.title} [${ZOOM.id}, `), driver)
    assert.ok(text.startsWith(KEEP_NOTE), driver)
    assert.match(text, /wiki_record_feedback에 turn "[0-9a-f]{16}:1"/, driver)
    const inputs = bridge.asked.map(body => JSON.parse(body.input))
    assert.equal(inputs.length, 3, driver)
    // 인용한 대목이 든 답을 직전 답으로 읽고, 인용은 AI의 말로, 댓글만 이번 말로 보낸다.
    for (const input of inputs) assert.deepEqual([input.previousAnswer, input.replyingTo], [ANSWER, QUOTE], driver)
    assert.deepEqual(inputs.map(input => input.latestMessage).filter(Boolean), [comment, comment], driver)
    assert.deepEqual(inputs.find(input => input.fresh).fresh.pieces, [{ kind: 'quote', text: `> ${QUOTE}` }, { kind: 'own', text: comment }], driver)
    assert.doesNotMatch(JSON.stringify(bridge.asked), /assistant.quote|citation|mcp:fixture|message:fixture/, driver)
    // 같은 주제의 다음 말에는 방금 붙인 글을 되풀이하지 않는다.
    assert.ok(!(await cite(ask, '그럼 문턱값은 그대로 둬도 돼?')).includes(ZOOM.id), driver)
  }
})

test('인용해 단 말의 말끝이 바로잡는 말 같아도 결정 모델이 아니라고 하면 남기라고 하지 않고, 중단 중에는 묻지도 붙이지도 않는다', async t => {
  const [driver, channel] = ENGINES[1]
  const { t3, bridge, ask } = await t3Conversation(t, driver, channel, picking(0.1))
  t3.answer(ANSWER)
  const comment = '앞으로는 미니맵을 한 가지로만 그려 줘'
  const text = await cite(ask, comment)
  assert.ok(text.includes(ZOOM.id))
  assert.doesNotMatch(text, /wiki_record_correction/)
  await ask('작업을 잠시 중단해')
  const before = bridge.hits.length
  const held = await cite(ask, `재개해. ${comment}`)
  assert.match(held, /중단/)
  assert.doesNotMatch(held, /wiki_record_correction|EG-Desk 개발 위키에서/)
  assert.equal(bridge.hits.length, before)
})

test('세 엔진에서 인용해 단 말에도 다른 대화가 그 사이 바꾼 사람의 결정이 온다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { repo, t3, ask, start } = await t3Conversation(t, driver, channel)
    const decide = (note, said, more) => {
      const store = openDevWikiStore({ env: repo.env })
      try {
        return store.recordCorrection({ area: 'desk', kind: 'decision', title: '카드 바탕색', note, readWhen: '카드 바탕색을 고를 때', why: '사람이 정했다',
          evidence: { kind: 'said', quote: said }, userMessage: said, separate: true, ...more })
      } finally { store.close() }
    }
    const { id } = decide('카드 바탕은 회색으로 둔다.', '카드는 회색으로 하자')
    assert.ok((await start()).includes(id), driver)
    t3.answer(ANSWER)
    decide('카드 바탕은 파란색으로 둔다.', '카드는 파란색으로 바꾸자', { targetId: id, baseRev: 1 })
    const text = await cite(ask, '여기부터 이어서 해 줘')
    assert.match(text, /앞서 받은 「카드 바탕색」 글은 그 뒤에 바뀌었어요\. 지금은 2판이에요\./, driver)
    assert.match(text, /카드 바탕은 파란색으로 둔다/, driver)
    assert.doesNotMatch(await cite(ask, '그다음도 이어서 해 줘'), /앞서 받은|파란색/, driver)
  }
})

const [GRAPH, ERASE] = ['concept/ontology', 'protocol/managed-data-erasure'].map(id => loadCatalog().pages.find(page => page.id === id))
const ENDED = /앞 주제에만 걸렸던 위키 글은 여기서 적용을 마칩니다/
/** 이번 말에 걸릴 쪽(wanted)과 이어지는 앞말(topic)을 turn에 적힌 대로 답하는 결정 모델. 비어 있으면 읽을 수 없는 답을 준다. */
const asTold = turn => body => turn.wanted && decisionAnswers(body, { weights: { topic: { [turn.topic]: 1 }, ...Object.fromEntries(['ask_0', 'pick_0'].map(name => [name,
  Object.fromEntries(turn.wanted.map(([page, p]) => [optionFor(body, page.title), p]).filter(([option]) => option))])) } })

test('세 엔진에서 모델이 답하지 않은 차례의 애매한 말은 하던 이야기를 잇고, 모델이 새 이야기라고 한 때만 앞 글의 적용을 마친다', async t => {
  for (const [driver, channel] of ENGINES) {
    const turn = {}
    const { t3, bridge, ask } = await t3Conversation(t, driver, channel, asTold(turn))
    assert.match(await ask('상단 바에 버튼을 새로 넣어도 돼?'), /^## .*\[protocol\/topbar-ia, \d+판\]/m, driver)
    t3.answer('자주 쓰는 것만 상단 바에 둬요.')
    const more = await ask('보드에 놓인 다른 카드도 그렇게 보이게 해 줘')
    assert.match(more, /^## /m, driver + ': 앞과 다른 쪽이 걸린다')
    assert.doesNotMatch(more, ENDED, driver)
    assert.ok(bridge.asked.length >= 2, driver + ': 물었으나 답을 쓰지 못했다')
    Object.assign(turn, { wanted: [[ERASE, 0.8]], topic: 'new' })
    assert.match(await ask('지운 기록이 복구 사본에서 다시 나오는지 봐 줘'), ENDED, driver)
  }
})

/** 이번 말마다 정한 대로 답하고, 앞서 한 말을 다시 물으면 again에 적힌 대로 답하는 결정 모델. 비어 있으면 읽을 수 없는 답을 준다. */
const asAsked = (turn, again) => body => {
  const said = JSON.parse(body.input).fresh?.pieces.find(piece => piece.kind === 'own')?.text
  return said && said !== turn.said ? again[said] && decisionAnswers(body, { weights: again[said] }) : asTold(turn)(body)
}
const asksOf = (bridge, text) => bridge.asked.filter(body => JSON.parse(body.input).fresh?.pieces.some(piece => piece.kind === 'own' && piece.text === text)).length

test('세 엔진에서 결정 모델이 답하지 못한 말은 다음 말과 나란히 다시 묻고, 바로잡는 말이었으면 그 말을 짚어 남기게 한다', async t => {
  for (const [driver, channel] of ENGINES) {
    const turn = {}, again = {}
    const { t3, bridge, ask } = await t3Conversation(t, driver, channel, asAsked(turn, again), Date.now())
    const say = (said, answer) => { Object.assign(turn, { wanted: undefined, topic: undefined }, answer, { said }); return ask(said) }
    t3.person('미니맵을 봐 줘')
    t3.answer(ANSWER)
    const missed = '여기는 한 가지로만 그리는 걸로 정했었는데', plain = '카드 그림자는 어디에서 그려?'
    assert.doesNotMatch(await say(missed), /wiki_record_correction/, driver + ': 모델도 말의 모양도 바로잡음인지 모른다')
    t3.answer('한 가지로만 그리게 고쳤어요.')
    // 다시 물은 것에도 답이 없으면 그다음 말에 또 묻는다.
    assert.doesNotMatch(await say(plain, { wanted: [[ZOOM, 0.8]], topic: 'n0' }), /아직 위키에 남지 않았어요/, driver)
    assert.equal(asksOf(bridge, missed) >= 2, true, driver)
    t3.answer('카드 스타일에서 그려요.')
    Object.assign(again, { [missed]: { fix_turn: { yes: 0.9 }, topic: { n0: 1 }, react_kind: { correction: 1 }, react_strength: { mild: 1 } } })
    const told = await say('그림자를 조금 옅게 해 줘', { wanted: [[ZOOM, 0.8]], topic: 'n2' })
    assert.match(told, /앞서 바로잡아 주신 말이 아직 위키에 남지 않았어요/, driver)
    assert.ok(told.includes(`: ${missed}`), driver)
    const asked = asksOf(bridge, missed)
    t3.answer('옅게 했어요.')
    assert.doesNotMatch(await say('좋아 다음 카드도 봐 줘', { wanted: [[ZOOM, 0.8]], topic: 'n3' }), /아직 위키에 남지 않았어요/, driver)
    assert.equal(asksOf(bridge, missed), asked, driver + ': 답을 받은 말은 더 묻지 않는다')
  }
})

test('세 엔진에서 새 주제로 잘못 나눈 말은 다음 말에서 앞 주제로 합치고, 끝났다고 알린 글을 다시 적용한다', async t => {
  for (const [driver, channel] of ENGINES) {
    const turn = {}, again = {}
    const { t3, bridge, ask } = await t3Conversation(t, driver, channel, asAsked(turn, again))
    const say = (said, topic, ...wanted) => { Object.assign(turn, { said, topic, wanted }); return ask(said) }
    const [first, split, next, last] = ['물리층과 가상층이 어떻게 이어져?', '지운 기록이 복구 사본에서 다시 나오면 어떻게 보여?', '그 표시를 조금 크게 해 줘', '색도 바꿔 줘']
    await say(first, 'new', [GRAPH, 0.8])
    t3.answer('두 층은 근거로 이어져요.')
    assert.match(await say(split, 'new', [ERASE, 0.8]), ENDED, driver)
    t3.answer('두 층을 잇는 선이 끊긴 것으로 보여요.')
    again[split] = { topic: { n0: 1 } }
    const joined = await say(next, 'n1', [ERASE, 0.8])
    assert.match(joined, /앞서 다루던 주제로 돌아왔습니다/, driver)
    assert.doesNotMatch(joined, ENDED, driver)
    const asked = bridge.asked.map(body => JSON.parse(body.input)).filter(input => input.fresh?.pieces.some(piece => piece.text === split))
    assert.deepEqual(asked.at(-1).fresh.pieces, [{ kind: 'own', text: split }, { kind: 'quote', text: '두 층을 잇는 선이 끊긴 것으로 보여요.' }], driver + ': 그 말에 한 답까지 보고 다시 정한다')
    // 한 번 합친 주제는 다시 묻지도 나누지도 않는다.
    t3.answer('크게 했어요.')
    const after = await say(last, 'n0', [GRAPH, 0.8])
    assert.doesNotMatch(after, /앞서 다루던 주제로 돌아왔습니다|적용을 마칩니다/, driver)
    assert.equal(asksOf(bridge, split), asked.length, driver)
  }
})

/** 그 쪽들의 글을 고쳐 새 판으로 만든다. */
function newEditions(env, ids, catalogVersion) {
  const store = openDevWikiStore({ env })
  store.putSeedPages(loadCatalog().pages.map(page => (ids.includes(page.id) ? { ...page, body: `${page.body}\n- 새 판 ${catalogVersion}에서 더한 줄` } : page)), { catalogVersion })
  store.close()
}

test('세 엔진에서 이어 하라는 말에는, 앞 질문에 낱말만 겹쳐 붙었던 글이 새 판이 되어도 다시 붙지 않는다', async t => {
  const version = loadCatalog().version
  for (const [driver, channel] of ENGINES) {
    const turn = {}
    const { t3, env, ask } = await t3Conversation(t, driver, channel, asTold(turn))
    // 결정 모델이 답하지 않으면 낱말로 고른다. 그 가운데 맞는 것은 대개 첫째다.
    const question = '미니맵에서 카드를 누르면 카메라가 어떻게 움직여?'
    const given = [...(await ask(question)).matchAll(/^## .*\[([a-z_]+\/[\w-]+), \d+판\]/gm)].map(([, id]) => id)
    const [{ id: top }] = (await selectPages({ pages: loadCatalog().pages, query: question })).pages
    assert.ok(given.includes(top) && given.length >= 3, driver)
    t3.answer('누른 카드가 화면 가운데로 와요.')
    newEditions(env, given, version + 1)
    const onward = await ask('이어서 해 줘')
    assert.match(onward, new RegExp(`^## .*\\[${top}, 2판\\]`, 'm'), driver + ': 첫째로 걸린 글의 새 판은 온다')
    for (const id of given.filter(id => id !== top)) assert.ok(!onward.includes(`[${id}, 2판]`), `${driver}: ${id}`)
    // 결정 모델이 고른 글은 몇째든 온다.
    Object.assign(turn, { wanted: [[ERASE, 0.5], [GRAPH, 0.3]], topic: 'new' })
    await ask('지운 기록이 복구 사본에서 다시 나오면 두 층에는 어떻게 보여?')
    t3.answer('지운 기록은 남지 않아요.')
    newEditions(env, [ERASE.id, GRAPH.id], version + 2)
    Object.assign(turn, { wanted: [], topic: 'n2' })
    const picked = await ask('이어서 해 줘')
    for (const page of [ERASE, GRAPH]) assert.match(picked, new RegExp(`^## .*\\[${page.id}, 2판\\]`, 'm'), driver)
  }
})

test('주제를 옮겨도 새 주제에 함께 걸린 위키 글은 끝난 것으로 알리지 않고 제목으로 이어 알린다', async t => {
  for (const [driver, channel] of ENGINES) {
    const turn = {}
    const { ask } = await t3Conversation(t, driver, channel, asTold(turn))
    const say = (prompt, topic, ...wanted) => { Object.assign(turn, { topic, wanted }); return ask(prompt) }
    const full = new RegExp(`^## .*\\[${GRAPH.id}, `, 'm')
    assert.match(await say('물리층과 가상층이 어떻게 이어져?', 'new', [GRAPH, 0.8]), full, driver)
    const second = await say('지운 기록이 복구 사본에서 다시 나오면 두 층에는 어떻게 보여?', 'new', [ERASE, 0.5], [GRAPH, 0.3])
    assert.ok(second.includes(`앞에서 받은 글 가운데 이번 말에도 적용되는 것: ${GRAPH.title} [${GRAPH.id}]`), driver)
    assert.doesNotMatch(second, full, driver + ': 받은 전문은 다시 싣지 않는다')
    assert.ok((await say('다시 물리층 이야기로 돌아가자', 'n0', [GRAPH, 0.8])).includes(`앞서 다루던 주제로 돌아왔습니다. 앞에서 받은 글을 다시 적용합니다: ${GRAPH.title} [${GRAPH.id}]`), driver)
  }
})

const WANTED = '확대 배율마다 미니맵이 어떻게 보이는지 표로 정해 줘'
const WORK = '정한 표대로 화면을 만든다'
const LATELY = '\n\nWhat the user said lately in the conversation that hands out this work, oldest first:\n'
/** 맡긴 글에는 없고 사람의 앞말에만 있는 뜻으로 확대 글을 고르는 결정 모델. */
const byTalk = body => decisionAnswers(body, { weights: { ask_0: body.questions.ask_0?.instructions.includes(WANTED) ? { [optionFor(body, ZOOM.title)]: 0.9 } : {} } })

test('세 엔진에서 일을 맡길 때 그 대화에서 사람이 최근에 한 말도 함께 보내 작업자에게 줄 글을 고른다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { t3, bridge, run } = await t3Conversation(t, driver, channel, byTalk)
    t3.person(WANTED)
    t3.answer('세 단계로 나눈 표를 만들었어요.')
    t3.person('그 표대로 만들어 줘', { status: 'running' })
    await run('PreToolUse', channel === 'antigravity' ? { toolCall: { name: 'invoke_subagent', args: { Prompt: WORK } } }
      : { tool_name: channel ? 'Agent' : 'spawn_agent', tool_input: { prompt: WORK } })
    assert.equal(bridge.asked.length, 1, driver)
    assert.ok(bridge.asked[0].questions.ask_0.instructions.endsWith(`Work: ${WORK}${LATELY}- ${WANTED}\n- 그 표대로 만들어 줘`), driver)
    // 작업자는 대화를 못 본다. 직전 답은 맡긴 일의 뜻이 아니므로 보내지 않는다.
    assert.ok(!JSON.stringify(bridge.asked[0]).includes('세 단계로 나눈 표'), driver)
    const text = channel === 'antigravity' ? await run('SessionStart', { conversationId: 'worker', rootConversationId: NATIVE, source: 'startup' })
      : await run('SubagentStart', { agent_id: 'worker' })
    assert.ok(text.includes(`[${ZOOM.id}, `), driver)
  }
})

test('T3가 새로 만든 작업자의 대화에서는 일을 맡긴 대화의 말을 함께 보내고, 비밀값이 든 말은 뺀다', async t => {
  const { openai } = fakeSecrets()
  for (const [driver, channel] of ENGINES) {
    const { t3, bridge, run } = await t3Conversation(t, driver, channel, byTalk)
    t3.person(WANTED)
    t3.person('열쇠는 ' + openai)
    t3.db.prepare('INSERT INTO orchestration_v2_projection_threads VALUES (?, NULL, ?)').run('thread-worker', JSON.stringify({ lineage: { parentThreadId: 'thread-one', relationshipToParent: 'subagent' } }))
    t3.db.prepare('INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?)')
      .run('provider-worker', 'thread-worker', driver, JSON.stringify({ nativeThreadRef: { nativeId: 'worker' } }))
    const prompt = `[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n${WORK}`
    const text = await run('UserPromptSubmit', channel === 'antigravity' ? { conversationId: 'worker', prompt } : { session_id: 'worker', prompt })
    assert.equal(bridge.asked.length, 1, driver)
    assert.ok(bridge.asked[0].questions.ask_0.instructions.endsWith(`${LATELY}- ${WANTED}`), driver)
    assert.ok(text.includes(`[${ZOOM.id}, `), driver)
  }
})

test('세 엔진에서 결정 모델이 꺼져 있어도, 정한 것의 이름을 부르며 일을 시키면 그 결정이 붙는다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { env, ask } = await t3Conversation(t, driver, channel)
    env.EGDESK_DEV_WIKI_DECISION = 'off'
    const store = openDevWikiStore({ env })
    store.putSeedPages(loadCatalog().pages, { catalogVersion: loadCatalog().version })
    const decide = (title, readWhen, said) => store.recordCorrection({ separate: true, area: 'design', kind: 'decision', title, readWhen, note: title, why: '직접 정했다', userMessage: said, evidence: { kind: 'said', quote: said } }).id
    const spot = decide('미니맵의 자리', '미니맵을 옮기거나 그릴 때', '미니맵은 앞으로 오른쪽 위에 둬')
    const others = ['기다리지 말고 나란히 맡긴다', '묻지 말고 이어서 한다', '미루지 말고 바로 적는다', '줄이지 말고 전부 싣는다', '숨기지 말고 먼저 알린다'].map(title => decide(title, '일을 나눌 때', `앞으로 ${title}`))
    // 제목에 든 이름이 아니라 "말고" 같은 말만 겹치면 고르지 않는다.
    const { pages } = await selectPages({ pages: store.listPages(), query: '목록 말고 빨리 합쳐' })
    assert.deepEqual(pages.filter(page => others.includes(page.id)), [], driver)
    store.close()
    assert.ok((await ask('미니맵을 옮기는 코드를 고쳐 줘')).includes(`[${spot}, `), driver)
  }
})

const ASSIGNING = '작은 일은 작업자 셋에게 나란히 맡긴다', RECEIPT = '영수증 사진은 원본도 둔다'
test('세 엔진에서 다시 맡기지 말라고 한 일을 받은 대화에는 작업자를 부리는 쪽의 글이 붙지 않고, 맡길 수 있는 대화에는 온다', async t => {
  const brief = path.join(tempDir(), 'brief.md')
  fs.writeFileSync(brief, '# 할 일\n미니맵을 만든다.\n하위 작업자는 띄우지 않는다.\n')
  for (const [driver, channel] of ENGINES) for (const [rule, alone] of [['하위 작업자를 만들지 않는다.', true], [`지시문은 이 파일에 있다: ${brief}`, true], ['하위 작업자에게 나눠 맡겨도 된다.', false]]) {
    const { env, t3, bridge, run, start } = await t3Conversation(t, driver, channel)
    const store = openDevWikiStore({ env })
    store.putSeedPages(loadCatalog().pages, { catalogVersion: loadCatalog().version })
    const { id } = store.recordCorrection({ area: 'design', kind: 'decision', title: ASSIGNING, readWhen: '작업자에게 일을 맡기거나 나눌 때', note: '기다리지 않고 한꺼번에 맡긴다.', why: '직접 정했다',
      userMessage: '작은 일은 앞으로 셋한테 나란히 맡겨', evidence: { kind: 'said', quote: '셋한테 나란히 맡겨' } })
    const other = store.recordCorrection({ area: 'design', kind: 'decision', title: RECEIPT, readWhen: '영수증 사진을 다룰 때', note: '줄인 사진만 남기지 않는다.', why: '직접 정했다',
      userMessage: '영수증 사진은 앞으로 원본도 함께 보관해 줘', evidence: { kind: 'said', quote: '원본도 함께 보관해 줘' } })
    store.close()
    t3.db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json = ?').run(JSON.stringify({ lineage: { parentThreadId: 'thread-above' } }))
    const prompt = `[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n미니맵을 만든다. ${rule}`
    t3.person(prompt, { createdBy: 'agent', status: 'running' })
    const opened = await start()
    assert.equal(opened.includes(id), !alone, `${driver}, 여는 글: ${rule}`)
    assert.ok(!opened.includes(other.id) && !opened.includes(RECEIPT), `${driver}: 다른 일의 결정은 여는 글에 두지 않는다`)
    await run('UserPromptSubmit', { prompt })
    assert.equal(bridge.asked.length, 1, driver)
    assert.equal(JSON.stringify(bridge.asked[0]).includes(ASSIGNING), !alone, `${driver}, 고를 글: ${rule}`)
    assert.ok(JSON.stringify(bridge.asked[0]).includes(RECEIPT), `${driver}: 맡은 일에 맞는지는 맡은 글을 보고 고른다`)
  }
})

test('세 엔진에서 병합이나 올리기 직전에는 그 일을 시킨 말과, 그 말을 할 때 읽고 있던 답까지 보고 글을 고른다', async t => {
  for (const [driver, channel] of ENGINES) {
    const { t3, bridge, run } = await t3Conversation(t, driver, channel, byTalk)
    t3.person(WANTED)
    t3.answer('세 단계로 나눈 표를 만들었어요. 이대로 합칠까요?')
    t3.person('응, 그렇게 해', { status: 'running' })
    t3.answer('합치기 전에 시험부터 돌릴게요.')
    const command = 'git merge --no-ff private-branch-name'
    await run('PreToolUse', channel === 'antigravity' ? { toolCall: { name: 'run_command', args: { CommandLine: command } } }
      : { tool_name: channel ? 'Bash' : 'exec_command', tool_input: channel ? { command } : { cmd: command } })
    assert.equal(bridge.asked.length, 1, driver)
    assert.ok(bridge.asked[0].questions.ask_0.instructions.endsWith(`${LATELY}- ${WANTED}\n- 응, 그렇게 해\n\nThe answer the user was reading when saying the last of these:\n세 단계로 나눈 표를 만들었어요. 이대로 합칠까요?`), driver)
    // 행동의 종류만 보내고 명령의 글과 도는 중에 쓴 글은 보내지 않는다.
    assert.doesNotMatch(JSON.stringify(bridge.asked[0]), /private-branch-name|시험부터/)
  }
})

test('맡겨진 대화가 다시 맡긴 일이면, 사람이 말한 대화까지 거슬러 그 일을 받은 때까지의 말을 찾는다', t => {
  const dir = tempDir(), at = hour => ({ start: Date.UTC(2026, 11, 20, hour) })
  const main = t3Record(t, dir, 'claudeAgent', { native: 'main', thread: 'main' })
  const middle = t3Record(t, dir, 'codex', { native: 'middle', thread: 'middle', ...at(2) })
  const worker = t3Record(t, dir, 'antigravity', { thread: 'worker', ...at(3) })
  const under = (thread, parentThreadId) => worker.db.prepare('UPDATE orchestration_v2_projection_threads SET payload_json = ? WHERE thread_id = ?').run(JSON.stringify({ lineage: { parentThreadId } }), thread)
  const context = { env: main.env, channel: 'antigravity', delivery: { recording: true, sessionId: NATIVE } }
  main.person(WANTED)
  main.answer('표를 만들었어요.')
  main.person('그 표대로 만들어 줘')
  main.person('색은 나중에 따로 정하자')
  main.db.prepare("UPDATE orchestration_v2_projection_messages SET created_at = ? WHERE thread_id = 'main' AND payload_json LIKE '%따로 정하자%'").run('2026-12-20T04:00:00.000Z')
  for (const thread of [middle, worker]) thread.person('맡긴 글', { createdBy: 'agent' })
  under('middle', 'main')
  under('worker', 'middle')
  assert.deepEqual(speechBehind(context, WORK), { said: [WANTED, '그 표대로 만들어 줘'], read: '표를 만들었어요.' })
  assert.deepEqual(recentSpeech(context, WORK, { assigned: true }), [WANTED, '그 표대로 만들어 줘'])
  // 사람이 작업자에게 바로 한 말이 있으면 그 말이 이 일을 시킨 말이다.
  worker.person('선은 얇게 그려 줘')
  assert.deepEqual(speechBehind(context, WORK), { said: ['선은 얇게 그려 줘'], read: '' })
  // 맡긴 대화를 찾지 못하거나 기록이 돌고 돌면 맡긴 일만으로 고른다.
  under('middle', 'middle')
  assert.deepEqual(recentSpeech(context, WORK, { assigned: true }), [])
})

test('T3 대화가 아니면 엔진의 기록에서 최근 말을 읽고, 맡긴 글에 이미 옮겨 적은 말은 다시 보내지 않는다', () => {
  const dir = tempDir()
  const context = { env: { EGDESK_DEV_WIKI_T3_STATE: path.join(dir, 'missing.sqlite') }, channel: 'claude', delivery: { recording: true, sessionId: NATIVE } }
  const transcriptPath = transcript(dir, [['user', WANTED], ['assistant', '정했어요.'], ['user', '그 표대로 만들어 줘']])
  assert.deepEqual(recentSpeech(context, WORK, { transcriptPath }), [WANTED, '그 표대로 만들어 줘'])
  assert.deepEqual(recentSpeech(context, `${WORK}\n사람의 말: ${WANTED}`, { transcriptPath }), ['그 표대로 만들어 줘'])
  // 기록을 못 찾거나, 작업자의 대화에서 맡긴 대화를 못 찾으면 맡긴 글만 보낸다.
  assert.deepEqual(recentSpeech(context, WORK), [])
  assert.deepEqual(recentSpeech(context, WORK, { transcriptPath, assigned: true }), [])
})
