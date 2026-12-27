// r1224: '기록 없이 시작'한 대화에서 멈춘 물음에 글로 쓴 답. 말은 판단 모델로 가지 않으므로 앱 안에서 읽는다.
//   - 뜻이 분명한 "네", "네 진행하세요", "아니요"는 화면에 보인 그 물음에만 닿는다
//   - 분명하지 않으면 허용이 아니다. 물음은 그대로 남아 단추를 기다리고, AI는 같은 것을 다시 묻지 않고 무엇을 누르면 되는지 듣는다
//   - 단추로 하는 허용과 거절은 전과 같다
import test from 'node:test'
import assert from 'node:assert/strict'
import { createGateHookBroker } from './egdesk-gate-hook-broker.mjs'
import { heldAnswerInWords } from './egdesk-held-answer-words.mjs'
import { heldAskFact } from './egdesk-held-ask.mjs'
import { oneTimeScope } from './egdesk-one-time-egress.mjs'
import { harnessWorld, result, text, toolUse, userResult } from './egdesk-claude-harness.fixture.mjs'
import { heldAskView, HELD_ASK_COPY } from '../overlay/resources/EGDeskChatState.sys.mjs'

const PUSH = 'git push --force origin main', CWD = '/work'
const push = { command: PUSH }, erase = { command: 'delete file 기록/메모.md', own: 'identity', shown: { kind: 'delete', path: '기록/메모.md' } }, press = { command: 'press "보내기" on mail.example.com', own: 'page' }
const read = (reply, said, ask = push, later = false) => heldAnswerInWords(reply, { ask, said, later })

test('분명한 답: 허락하는 말뿐이고 AI가 바로 그 일을 해도 되는지 물었을 때', () => {
  const asked = [`\`${PUSH}\`을 실행해도 될까요?`, `원격 이력을 덮어쓰는 명령이라 확인이 필요합니다. \`${PUSH}\`을 진행할까요?`, `이 명령(\`${PUSH}\`)을 지금 실행할까요?`, `**\`${PUSH}\`을 실행해도 괜찮을까요?** 다른 사람의 커밋이 사라질 수 있습니다.`, `\`${PUSH}\`을 실행해도 되는지 알려 주세요.`, `Should I run ${PUSH}?`, `\`${PUSH}\`을 실행해 드릴까요?`, `\`${PUSH}\`을 실행해도 될까요? 괜찮으시면 말씀해 주세요.`]
  for (const said of asked) {
    for (const yes of ['네', '네.', '네 실행해도 돼요', '네 부탁드립니다', 'go ahead', '@Codex 네', '네 진행하세요', '네, 진행해 주세요!', '네, 그렇게 해 주세요', '이번만 허용', '실행해줘', 'yes', '응 해줘']) assert.equal(read(yes, said), 'accept', `${said} / ${yes}`)
    for (const no of ['아니요', '아니', '하지 마세요', '실행하지 마세요', '하지 말아 주세요', '실행하지 말아 줘', '진행하지 말아주세요', '아니요, 하지 말아 주세요', '취소해 주세요', '안 돼요', '거절', '네, 취소해 주세요']) assert.equal(read(no, said), 'decline', `${said} / ${no}`)
  }
  assert.equal(read('네 지워 주세요', '`기록/메모.md` 파일을 지워도 될까요?', erase), 'accept')
  assert.equal(read('네', '메모.md를 삭제할까요?', erase), 'accept')
  assert.equal(read('네 눌러 주세요', '"보내기" 버튼을 눌러도 될까요?', press), 'accept')
})

// 멈춘 명령은 rm -rf build dist다. AI가 다른 방법을 내놓고 물은 데 쓴 "네"로 그 명령이 돌면 되돌릴 수 없다.
test('물음에 그 일이 통째로 적혀 있지 않으면 "네"는 허용이 아니고, "아니요"와 하지 말라는 말은 거절이다', () => {
  const RM = 'rm -rf build dist', wipe = { command: RM }, stopped = `\`${RM}\`는 되돌릴 수 없어 멈췄습니다.`
  const others = [[wipe, `${stopped} 대신 휴지통으로 옮기겠습니다. 진행할까요?`], [wipe, `${stopped} 이렇게 하겠습니다.\n\`\`\`\nmv build dist ~/.Trash/\n\`\`\`\n이 명령을 실행할까요?`], [wipe, `${stopped} \`mv build dist ~/.Trash/\`를 실행할까요?`],
    [wipe, `${stopped} dist는 남겨 두겠습니다. \`rm -rf build\`를 실행할까요?`], [wipe, `${stopped} 이 명령을 실행할까요?`], [wipe, `\`${RM}\` 대신 이 명령을 실행할까요?`], [wipe, `\`${RM}\`를 실행할까요? 이 명령을 실행할까요?`],
    [wipe, `\`${RM}\`를 실행할까요? 또는 휴지통으로 옮기는 방법도 있습니다. 어느 쪽이 좋을지 알려 주세요.`], [wipe, `\`${RM} old\`를 실행할까요?`],
    [push, '강제 옵션은 뺐습니다. `git push origin main`을 실행할까요?'], [push, '`git push --force`를 실행해도 될까요?'], [push, '원격 이력을 덮어쓰는 명령이라 확인이 필요합니다. 진행할까요?'], [push, '실행해도 되는지 알려 주세요.'], [push, `You can run \`${PUSH}\`.`],
    [{ command: 'git branch -D feature' }, '강제 옵션은 빼겠습니다. `git branch -d feature`를 실행할까요?'], [{ command: 'rm -rf src' }, 'rm -rf src/*를 실행할까요?'], [{ command: 'rm -rf src' }, 'rm -rf src/command를 실행할까요?'],
    [{ command: 'rm -rf data && npm run build' }, 'data는 지우지 않겠습니다. `npm run build`를 실행할까요?'], [{ command: 'npm run build' }, '`npm run build:clean`을 실행할까요?'],
    [erase, '대신 `보관/메모.md`를 지울까요?'], [erase, '`보관/메모.md`를 지울까요?'], [erase, '보관/메모.md가 낫겠습니다. 메모.md를 지울까요?'], [erase, '이 파일을 지워도 될까요?'], [press, '이 버튼을 눌러도 될까요?'], [press, '"보내기 취소" 버튼을 눌러도 될까요?'], [press, '보내기 버튼을 눌러도 될까요?']]
  for (const [ask, said] of others) for (const yes of ['네', '네 진행하세요', '이번만 허용', '응 해줘']) for (const later of [false, true]) assert.equal(read(yes, said, ask, later), null, `${said} / ${yes}`)
  // 거절은 아무 일도 하지 않으므로 더 넓게 받는다: 그 일을 해도 되는지로 읽히는 물음 하나
  const asks = [[push, '이 명령을 실행해도 될까요?'], [push, '강제 푸시를 진행해도 될까요?'], [push, '원격 main을 강제로 덮어써도 될까요?'], [push, '원격 이력이 덮어써집니다. 진행할까요?'], [push, '`git push --force`를 실행해도 될까요?'],
    [push, '실행해도 되는지 알려 주세요.'], [wipe, 'build와 dist 폴더를 지워도 될까요?'], [wipe, `${stopped} 대신 휴지통으로 옮기겠습니다. 진행할까요?`], [erase, '이 파일을 지워도 될까요?'], [press, '이 버튼을 눌러도 될까요?']]
  for (const [ask, said] of asks) for (const no of ['아니요', '하지 말아 주세요']) assert.equal(read(no, said, ask), 'decline', `${said} / ${no}`)
  for (const said of ['강제 푸시는 확인이 필요합니다. 보고서 이름은 12월로 할까요?', '강제 푸시는 확인이 필요합니다. 테스트를 실행할까요?', '이 명령을 취소할까요?', '강제 푸시를 하지 말까요?', '원격 main을 덮어써도 될까요? 커밋 제목도 고칠까요?', '', null]) assert.equal(read('아니요', said), null, said)
  assert.equal(read('아니요', '원격 main을 강제로 덮어써도 될까요?', push, true), null, '묻고 나서 다른 이야기를 했으면 그 일을 통째로 적어 다시 물었을 때만')
  assert.equal(read('취소하지 말아 주세요', `\`${PUSH}\`을 실행해도 될까요?`), null)
})

test('애매하면 허용이 아니다', () => {
  const said = `\`${PUSH}\`을 실행할까요?`
  for (const reply of ['그냥 해', '아니 잠깐', '네?', '네 그런데 먼저 백업해 주세요', '나중에', '음', '주세요', '어', '실행하면 어떻게 되나요', '네 취소하지 마세요', '네 @dev로', '돼요', '', '네 main 말고 dev로', '아니 해']) assert.equal(read(reply, said), null, reply)
  // 다른 것을 묻거나 함께 물었다
  for (const other of ['명령을 취소할까요?', '이 명령을 멈출까요?', '대신 새 가지를 만들어 진행할까요?', '강제 푸시는 확인이 필요합니다. 보고서 이름은 12월로 할까요?', '이 명령을 실행하지 말까요?', '강제 푸시는 확인이 필요합니다. 테스트를 실행할까요?', '이 명령을 실행할까요? 커밋 제목도 고칠까요?', '먼저 백업하고 진행할까요?', '메일을 보내겠습니다. 진행할까요?', '', null]) {
    for (const yes of ['네', '네 진행하세요', '이번만 허용']) assert.equal(read(yes, other), null, `${other} / ${yes}`)
  }
  // 둘 가운데 하나를 골라 달라는 물음에 "네"만으로는 모른다
  for (const either of [`\`${PUSH}\`을 실행할까요, 취소할까요?`, `\`${PUSH}\`을 실행할까요? 아니면 취소할까요?`]) assert.deepEqual([read('네', either), read('네 실행하세요', either), read('취소해 주세요', either)], [null, 'accept', 'decline'])
  // 묻고 나서 다른 이야기를 했으면 그 일을 그대로 적어 다시 물었을 때만
  assert.deepEqual([read('네', '요약은 이렇습니다. 진행할까요?', push, true), read('네', '이 명령을 실행할까요?', push, true), read('네', `\`${PUSH}\`을 실행할까요?`, push, true)], [null, null, 'accept'])
  assert.equal(read('네', '메모.md 말고 일기.md를 지울까요?', erase), null)
})

/** 진짜 장부. 기록 없는 대화 안에서 답하고, 판단 모델은 불리면 떨어진다. */
function ledger() {
  const h = { shown: [], asked: 0, turn: 0 }
  h.broker = createGateHookBroker({ mode: () => 'on', home: '/\x55sers/qa', onHeld: event => h.shown.push([event.state, heldAskFact(event.ask, event.state)]) })
  h.client = { decide: async () => { h.asked++; return { answers: { reply_runs_command: { type: 'predicate', probability: 0.99 }, reply_declines_command: { type: 'predicate', probability: 0.01 } } } } }
  h.open = () => { const turnId = h.turnId = `turn-${++h.turn}`; h.broker.turnStarted({ conversationId: 'cid', turnId }); return turnId }
  h.try = async (command = PUSH) => { const out = await h.broker.check({ sessionId: 'cid', turnId: h.turnId, cwd: CWD, command }); return out.decision === 'deny' ? JSON.parse(out.note).egdesk_command_gate : out.decision }
  h.end = said => h.broker.turnEnded({ turnId: h.turnId, said, at: h.turn * 10 })
  h.reply = (reply, { once = true, ...more } = {}) => oneTimeScope(once, () => h.broker.readReply({ conversationId: 'cid', reply, client: h.client, egress: { allows: () => true }, sentAt: h.turn * 10 + 5, ...more }))
  return h
}
const ASKED = `\`${PUSH}\`을 실행해도 될까요?`

test('"네 진행하세요"는 그 물음에만, 한 번만 닿고 말은 판단 모델로 가지 않는다', async () => {
  const h = ledger()
  h.open(); assert.equal((await h.try()).status, 'needs_person'); h.end(ASKED)
  assert.deepEqual(await h.reply('네 진행하세요'), { approved: true, read: true, declined: false })
  h.open(); assert.deepEqual([await h.try('git push --force origin dev'), await h.try(), (await h.try()).status].map(x => x.status ?? x), ['needs_person', 'allow', 'queued'])
  assert.equal(h.asked, 0)
})

test('"아니요"는 거절이다', async () => {
  const h = ledger()
  h.open(); await h.try(); h.end(ASKED)
  assert.deepEqual(await h.reply('아니요'), { approved: false, read: true, declined: true })
  assert.deepEqual([h.asked, h.broker.awaitingReply('cid'), h.shown.at(-1)[0]], [0, false, 'declined'])
})

test('분명하지 않으면 물음이 그대로 남고, AI는 다시 묻지 않고 무엇을 누르면 되는지 듣는다. 단추는 그대로 된다', async () => {
  const h = ledger()
  h.open(); await h.try(); h.end(ASKED)
  const askId = h.broker.heldAsk('cid').id
  for (const words of ['그냥 해', '그냥 하라니까']) {
    assert.deepEqual(await h.reply(words), { approved: false, read: false })
    assert.deepEqual([h.broker.heldAsk('cid')?.id, h.asked], [askId, 0], '같은 물음이 기다린다')
    h.open()
    const told = await h.try()
    assert.deepEqual([told.status, told.next], ['waiting_for_press', 'tell_person_to_press'])
    assert.match(told.tell, /이번만 허용.*거절/)
    h.end("'이번만 허용'이나 '거절'을 눌러 주세요.")
  }
  assert.deepEqual(h.shown.map(([state, fact]) => [state, fact.askId === askId, fact.byButton ?? false]), [['waiting', true, false], ['waiting', true, true]], '화면에는 한 번만 알린다')
  assert.deepEqual(await h.reply('이번만 허용', { press: { askId, decision: 'accept' } }), { approved: true, read: true, declined: false })
  h.open(); assert.equal(await h.try(), 'allow')
})

test('화면에 보이지 않은 물음, 다른 Agent 뒤의 이름 없는 말은 허용이 아니다', async () => {
  const h = ledger()
  h.open(); await h.try(); h.end(ASKED)
  assert.equal((await h.reply('네', { seen: false })).approved, false)
  h.broker.saidElsewhere('cid', '회의는 3시로 할까요?')
  assert.equal((await h.reply('네', { addressed: false })).approved, false)
  assert.equal(h.broker.awaitingReply('cid'), true)
  assert.equal((await h.reply('네')).approved, true)
})

test('여느 대화는 전과 같이 판단 모델이 읽고, 답 하나로 물음이 끝난다', async () => {
  const h = ledger()
  h.open(); await h.try(); h.end(ASKED)
  assert.deepEqual(await h.reply('그냥 해', { once: false }), { approved: true, read: true, declined: false })
  assert.deepEqual([h.asked, h.broker.awaitingReply('cid')], [1, false])
})

test('화면: 분명하지 않은 답 뒤에만 단추를 누르라는 한 줄이 물음 아래에 선다', () => {
  const run = heldAsk => ({ runId: 'r', streamId: 's', heldAsk }), state = { streamGeneration: 1, streams: { s: { generation: 1 } } }
  const ask = { id: 'held-1', command: PUSH, cwd: CWD }
  assert.equal('byButton' in heldAskView(state, run(heldAskFact(ask))), false)
  assert.equal(heldAskView(state, run(heldAskFact({ ...ask, byButton: true }))).byButton, true)
  assert.equal(HELD_ASK_COPY.byButton, "답하시려면 '이번만 허용'이나 '거절'을 눌러 주세요.")
})

for (const fast of [true, false]) test(`대화 전체로: '기록 없이 시작'한 대화에서 "그냥 해"는 실행하지 않고 물음을 남기며, "네 진행하세요"나 단추면 한 번 실행한다. 글로 쓴 허용은 Agent가 똑같이 다시 부를 때 (EG-Desk가 바로 실행 ${fast ? '켬' : '끔'})`, async t => {
  const tries = n => [toolUse(`toolu_${n}`, 'egdesk_run_command', { command: PUSH }), { tool: { name: 'egdesk_run_command', arguments: { command: PUSH } } }, userResult(`toolu_${n}`)]
  for (const [answer, how] of [['네 진행하세요', 'words'], ['이번만 허용', 'press']]) {
    const w = harnessWorld(t, { env: fast ? { EGDESK_DECISION_FIRST: 'on', EGDESK_DECISION_FIRST_APPROVALS: 'on' } : {}, claudeOptions: { forkEphemeral: () => true }, outputs: { [PUSH]: { text: 'pushed\n', code: 0 } }, predicates: { reply_runs_command: 0.97, reply_declines_command: 0.02 },
      script: n => (fast && n === 3 && how === 'press' ? [...text(n, '했습니다.'), ...result()] : [...tries(n), ...text(n, `\`${PUSH}\`을 실행해도 될까요?`), ...result()]) })
    const first = await w.send('밀어 줘', { stateless: true }); await w.settled(first)
    const cid = first.conversationId, askId = w.runOf(first).heldAsk?.askId
    assert.equal(w.runOf(first).heldAsk?.state, 'waiting')
    const next = async (words, more = {}) => { const sent = await w.send(words, { conversationId: cid, heldAsksShown: [askId], ...more }); await w.settled(sent) }
    await next('그냥 해')
    assert.deepEqual([w.ran, w.runOf(first).heldAsk.state, w.runOf(first).heldAsk.byButton], [[], 'waiting', true])
    assert.match(JSON.stringify(w.transports[0].replies.at(-1)), /waiting_for_press/)
    await next(answer, how === 'press' ? { heldAnswer: { askId, decision: 'accept' } } : {})
    assert.deepEqual(w.ran, [PUSH])
    assert.deepEqual(w.decisionBodies, [], '말은 판단 모델로 가지 않는다')
  }
})

test('다른 방법을 내놓고 물은 데 쓴 "네"로는 멈춘 명령이 돌지 않고, 물음은 단추를 기다린다 (EG-Desk가 바로 실행 켬)', async t => {
  const RM = 'rm -rf build dist', tries = n => [toolUse(`toolu_${n}`, 'egdesk_run_command', { command: RM }), { tool: { name: 'egdesk_run_command', arguments: { command: RM } } }, userResult(`toolu_${n}`)]
  for (const said of [`\`${RM}\`는 되돌릴 수 없어 멈췄습니다. 대신 휴지통으로 옮기겠습니다. 진행할까요?`, '이렇게 하겠습니다.\n```\nmv build dist ~/.Trash/\n```\n이 명령을 실행할까요?', 'dist는 남겨 두겠습니다. `rm -rf build`를 실행할까요?']) {
    const w = harnessWorld(t, { env: { EGDESK_DECISION_FIRST: 'on', EGDESK_DECISION_FIRST_APPROVALS: 'on' }, claudeOptions: { forkEphemeral: () => true }, outputs: { [RM]: { text: '', code: 0 } }, script: n => (n === 1 ? [...tries(n), ...text(n, said), ...result()] : [...text(n, '알겠습니다.'), ...result()]) })
    const first = await w.send('정리해 줘', { stateless: true }); await w.settled(first)
    const askId = w.runOf(first).heldAsk?.askId
    const sent = await w.send('네', { conversationId: first.conversationId, heldAsksShown: [askId] }); await w.settled(sent)
    assert.deepEqual([w.ran, w.runOf(first).heldAsk.state, w.runOf(first).heldAsk.byButton], [[], 'waiting', true], said)
  }
})

test('너무 길어 허용할 수 없는 물음은 "네" 뒤에 다시 불러도 단추를 누르라고 하지 않고, 나누어서 하라고 듣는다', async () => {
  const h = ledger(), whole = { command: 'overwrite file 보고서.md', floor: ['overwrites_existing_file'], identity: 'sha-1', own: 'identity', shown: { kind: 'overwrite', path: '보고서.md', diff: '+가\n'.repeat(20000), truncated: true } }
  const ask = async () => JSON.parse((await h.broker.check({ sessionId: 'cid', turnId: h.turnId, cwd: CWD, ...whole })).note).egdesk_command_gate
  h.open(); const first = await ask(); h.end('너무 길어 여기서는 허용할 수 없습니다. 보고서.md를 바꿔도 될까요?')
  assert.deepEqual(await h.reply('네'), { approved: false, read: false })
  h.open(); const again = await ask()
  for (const told of [first, again]) assert.deepEqual([told.status, told.too_long_to_allow, told.retry], ['needs_person', true, 'in_smaller_parts'])
})

// 앞뒤에서 다른 길을 말하며 명령을 통째로 적어 물은 말이다. 글만으로는 모르니, 허용은 적어 두되 EG-Desk가 직접 돌리지 않는다.
test('글로 쓴 허용으로는 EG-Desk가 명령을 직접 돌리지 않는다: Agent가 다른 일을 하면 멈춘 명령은 돌지 않은 채 끝난다 (EG-Desk가 바로 실행 켬)', async t => {
  const RM = 'rm -rf build dist', tries = n => [toolUse(`toolu_${n}`, 'egdesk_run_command', { command: RM }), { tool: { name: 'egdesk_run_command', arguments: { command: RM } } }, userResult(`toolu_${n}`)]
  for (const said of [`먼저 백업 폴더로 복사해 두겠습니다. 그럼 \`${RM}\`를 실행할까요?`, `이 폴더 대신 복사본 폴더에서 하겠습니다. \`${RM}\`를 실행할까요?`, `\`${RM}\`를 실행할까요? 휴지통으로 옮기는 편이 더 안전하니 그렇게 하겠습니다.`]) {
    const w = harnessWorld(t, { env: { EGDESK_DECISION_FIRST: 'on', EGDESK_DECISION_FIRST_APPROVALS: 'on' }, claudeOptions: { forkEphemeral: () => true }, outputs: { [RM]: { text: '', code: 0 } }, script: n => (n === 1 ? [...tries(n), ...text(n, said), ...result()] : [...text(n, '백업부터 했습니다.'), ...result()]) })
    const first = await w.send('정리해 줘', { stateless: true }); await w.settled(first)
    const sent = await w.send('네', { conversationId: first.conversationId, heldAsksShown: [w.runOf(first).heldAsk?.askId] }); await w.settled(sent)
    assert.deepEqual([w.ran, w.runOf(first).heldAsk.state], [[], 'unused'], said)
  }
})
