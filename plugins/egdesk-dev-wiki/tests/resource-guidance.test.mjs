import test from 'node:test'
import assert from 'node:assert/strict'
import { fixtureRepo, hookRunner, bytesContain, fakeSecrets, mcpClient } from './helpers.mjs'
import { runAntigravityHook } from '../src/hooks.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { beforeActionGuidance, directFeedbackGuidance, feedbackCue, questionGuidance,
  resourceInstruction, resourcePointer, RESOURCE_PAGE, workingPrinciple } from '../src/resource-guidance.mjs'

const generalAdvice = /최신 지시|예고한 검사|예고와 적용|가설을 재검토|되돌릴 비용|기다림과 재작업/

test('대화를 열 때 다음 행동을 고르는 기준이 어디 있는지 한 번만 알린다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner(env, root)
  const start = run('SessionStart')
  assert.ok(start.includes(resourcePointer) && start.length <= 4500)
  assert.equal(run('SessionStart', { source: 'resume' }), '')
  const child = { agent_id: 'w', agent_type: 'review' }
  const assigned = run('SubagentStart', child)
  assert.ok(assigned.includes(resourcePointer) && assigned.length <= 6000)
  assert.equal(run('SubagentStart', child), '')
  for (const text of [start, assigned]) assert.doesNotMatch(text, generalAdvice)
  assert.ok(run('SessionStart', { source: 'compact' }).includes(resourcePointer))
  assert.equal(hookRunner({ ...env, EGDESK_DEV_WIKI_HOOKS: 'off' }, root)('SessionStart'), '')
  // 알려 준 자리에는 실제로 그 기준이 있다.
  const store = openDevWikiStore({ env })
  try { assert.match(store.getPage(RESOURCE_PAGE).body, /조사·구현·검증 중 고른다/) } finally { store.close() }
})

test('시험, 커밋, 올리기 앞에는 일반 충고를 붙이지 않고 동시 실행 수가 빠진 시험 명령만 한 번 짚는다', async () => {
  const { env, root } = fixtureRepo()
  const form = '이 저장소의 시험은 이렇게 돌려요: node --test --test-concurrency=2 <시험 파일>'
  for (const extra of [{}, { CLAUDE_PROJECT_DIR: root }]) {
    const run = hookRunner({ ...env, ...extra }, root), session_id = 'plain' + Object.keys(extra).length
    run('SessionStart', { session_id })
    const before = command => run.tool('Bash', { command }, { session_id })
    for (const command of ['node --test --test-concurrency=2 a.test.mjs', 'npm test', 'npm run build', 'git commit -m x', 'git push', 'gh pr create']) {
      assert.equal(before(command), '', command)
    }
    assert.equal(before('echo "node --test a.test.mjs"'), '')
    assert.equal(before('node --test a.test.mjs'), form)
    assert.equal(before('node --test b.test.mjs'), '')
    // 시작 글을 받지 않은 대화에는 규칙 전문이 온다.
    const fresh = run.tool('Bash', { command: 'git commit -m x' }, { session_id: session_id + '-fresh' })
    assert.match(fresh, /\[rule\/hygiene-tests, 1판\]/)
    assert.doesNotMatch(fresh, generalAdvice)
  }
  const agy = async (event, fields) => {
    const raw = await runAntigravityHook(event, JSON.stringify({ conversationId: 'plain-agy', workspacePaths: [root], ...fields }), { env })
    return raw ? JSON.parse(raw).injectSteps?.[0].systemMessage.systemMessage ?? '' : ''
  }
  assert.doesNotMatch(await agy('SessionStart'), generalAdvice)
  for (const [n, CommandLine] of ['npm test', 'git commit -m x', 'git push'].entries()) {
    await agy('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine, Cwd: root } } })
    assert.equal(await agy('PreInvocation', { invocationNum: n + 1 }), '', CommandLine)
  }
})

test('같은 판단이 반복되면 한 번만 짚고 다른 유형의 질문으로 바뀌면 다시 판단한다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner(env, root)
  const marker = 'opaque-prompt-not-for-storage-3692'
  const ask = prompt => run('UserPromptSubmit', { prompt })
  const repeated = '구현이 멈추고 테스트만 계속 도는데 ' + marker
  const direction = ask(repeated)
  assert.match(direction, /장애물/)
  assert.ok(!direction.includes(marker) && direction.length <= 8000)
  assert.equal(ask(repeated), '')
  assert.match(ask('기능 구현이 100% 끝났어?'), /직접 확인한 동작/)
  assert.match(ask(repeated), /장애물/)
  assert.match(ask('할당량 리셋 전에 여유를 쓰려면?'), /초기화까지 남은 시간/)
  assert.match(ask('빠르게 바꿀지 어디부터 조사해야 할까?'), /결정이 달라질까요/)
  assert.match(ask('LLM 행동 제어의 철학은?'), /조사·구현·검증/)
  const store = openDevWikiStore({ env })
  try {
    const ids = store.deliveries('s1', 'main').map(row => row.key).filter(key => key.startsWith('choice:'))
    assert.equal(ids.length, 6)
    assert.ok(ids.every(id => /^choice:[a-f0-9]{64}$/.test(id)))
  } finally { store.close() }
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, marker), false)
})

test('직접 받은 지적은 반복돼도 해당 턴에서 짚고 위임·인용·원문은 남기지 않는다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner({ ...env, EGDESK_DEV_WIKI_DECISION:'off' }, root)
  const marker = 'opaque-direct-7691'
  const prompt = marker + '.\n내 나중 지시가 더 우선이지 않나?'
  const ask = (props={}) => run('UserPromptSubmit', { prompt, ...props })
  const guidance = directFeedbackGuidance(prompt)
  assert.ok(guidance.includes('출처'))
  for (let i=0; i<2; i++) {
    const text = ask()
    assert.ok(text.includes(guidance))
    assert.ok(!text.includes(marker))
  }
  for (const change of [
    {agent_id:'worker'}, {source:'automation'}, {is_meta:true}, {parent_agent_id:'p'},
    {prompt:'> 내 나중 지시가 더 우선이지 않나?'}, {prompt:'고마워'},
  ]) assert.ok(!ask(change).includes(guidance))
  const store = openDevWikiStore({ env })
  try {
    assert.equal(store.deliveries('s1', 'main').some(r => r.key.startsWith('choice:')),false)
    assert.equal(store.feedback.summary().measuredTurns,0)
  } finally { store.close() }
  assert.equal(bytesContain(env.EGDESK_DATA_DIR, marker),false)
  const mixed=ask({prompt:'왜 계속 확인만 하고 있어?\n구독 리셋이 오늘 맞아?'})
  assert.match(mixed,/장애물/)
  assert.match(mixed,/초기화 시각/)
  assert.doesNotMatch(ask({prompt:'확인만 하고 수정하지 마'}),/작게 구현/)
})

test('연속된 지시에서 상한이 하한으로 바뀌면 새 안내를 전달하고 같은 취지의 반복은 생략한다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner(env, root)
  const ask = prompt => run('UserPromptSubmit', { prompt })
  assert.match(ask('3개까지만'), /상한까지 채울 의무는 없습니다/)
  assert.match(ask('적어도 3개'), /하한.*상한으로 삼지/)
  assert.equal(ask('적어도 3개'), '')
  assert.match(ask('세 명 이하'), /상한까지 채울 의무는 없습니다/)
})

test('상하한의 방향만 짚고, 섞여 있는 조건이나 인용에서 현재 지시를 대신 확정하지 않는다', () => {
  assert.equal(questionGuidance('최소 다섯 명'), questionGuidance('적어도 3개'))
  assert.equal(questionGuidance('최대 8건'), questionGuidance('3개까지만'))
  const mixed = questionGuidance('작업자 최대 7명이 아니라 최소 7명으로 바꿨어', { correction: true })
  assert.match(mixed, /최신 지시.*인용·예시.*바뀐 조건만.*중지 조건/)
  assert.doesNotMatch(mixed, /\d|배정했|차단했/)
  assert.equal(questionGuidance('예전 작업자 5명 이하 제한을 해제해'), mixed)
  const current = questionGuidance('에이전트를 적어도 12개로 나눠', { correction: true })
  assert.match(current, /하한.*독립된 일.*확인된 여력.*조율 비용/)
  assert.doesNotMatch(current, /\d/)
  assert.equal(questionGuidance('최소 두 명의 작업자를 써'), current)
})

test('검토와 구현을 어느 쪽으로 전환할지, 무엇을 확인했는지에 따라 안내가 달라진다', () => {
  assert.match(questionGuidance('계속 검토만 하네'), /허용된 범위.*작게 구현.*직접 확인/)
  assert.match(questionGuidance('구현만 계속하네'), /가정부터 재검토.*검증/)
  assert.match(questionGuidance('결과가 예상과 달라'), /재검토/)
  for (const prompt of ['관측이야 가정이야?', '예고만 했어, 적용도 했어?', '할당량 설정이 실제로 반영됐어?']) {
    assert.match(questionGuidance(prompt), /관측과 가정.*예고.*구현.*실제 적용.*직접 확인한 동작/)
  }
})

test('직접 피드백은 이번 발화의 근거에 맞는 고정 문구로만 전달한다', () => {
  for (const [first, second, pattern] of [
    ['그런 거에만 국한된 게 아닌 LLM 행동 제어의 철학 또는 마인드셋', '그 사례만 말고 모델의 행동 원칙', /한 사례.*범위.*행동 원칙.*다음 판단/],
    ['왜 계속 확인만 하고 있어？', '왜 자꾸 검토만 하는 거야?', /장애물.*판단이 같다면.*허용된 범위.*직접 확인/],
    ['내 나중 지시가 더 우선이지 않나？', '내가 나중에 내린 요청이 우선 아니야?', /출처.*권한.*범위.*시점.*바꾼 조건만.*교체.*모호하면 실행 전에 사용자에게.*알리세요/],
    ['다른 PC에는 다른 계정을 세팅해 놨는데', '다른 기기엔 다른 계정으로 설정해 뒀어.', /기기.*같은 계정.*가정.*실제로 확인한 계정.*전환하지/],
  ]) {
    const guide = directFeedbackGuidance(first)
    assert.match(guide, pattern)
    assert.equal(directFeedbackGuidance(second.normalize('NFD')), guide)
    assert.equal(directFeedbackGuidance('opaque-marker-551.\n' + first), guide)
    assert.doesNotMatch(guide, /opaque-marker|wiki_record|기록해|저장해/)
    assert.equal(questionGuidance(first), '', first)
  }
})

test('직접 교정의 방향만 다음 행동에 넘기고 질문에는 해당 안내를 한 번만 붙인다', () => {
  for (const [prompt, cue, guide] of [
    ['아니 일부 구현했는데 무슨 일을 안하고 있어. 시각 테스트만 하고...', 'refocus', /실제 장애물/],
    ['아니 코덱스 훅 자동 수신이 안 되면 되게 해야지 왜 계속 확인만 하고 있어?', 'refocus', /실제 장애물/],
    ['왜 확인만 하고 있어? 실제로 되게 만들어', 'refocus', /실제 장애물/],
    ['왜 자꾸 검토만 하는 거야？\n제대로 작동하게 해 줘.', 'refocus', /실제 장애물/],
    ['왜 계속 구현만 하고 있어?', 'reconsider', /가정부터 재검토/],
    ['수정만 하지 말고 원인부터 다시 검토해 줘.', 'reconsider', /가정부터 재검토/],
    ['내 나중 지시가 더 우선이지 않나?', 'precedence', /바꾼 조건만/],
    ['내가 방금 내린 요청이 더 우선이야.', 'precedence', /바꾼 조건만/],
    ['아니 꼭 그런거에만 국한된게 아닌 llm 행동 제어의 철학 또는 마인드셋 그런거', 'broaden', /공통으로 적용할 행동 원칙/],
    ['모델의 행동 원칙은 비용에만 국한되지 않아.', 'broaden', /공통으로 적용할 행동 원칙/],
  ]) {
    assert.equal(feedbackCue(prompt), cue, prompt)
    assert.equal(feedbackCue(prompt.normalize('NFD')), cue, prompt)
    assert.match(directFeedbackGuidance(prompt), guide)
    assert.equal(questionGuidance(prompt), '', prompt)
    assert.equal(feedbackCue('사용자: ' + prompt), null)
    assert.equal(feedbackCue(prompt + '\n잠깐 멈춰.'), null)
  }
  assert.equal(feedbackCue('구현만 계속하네'), 'reconsider')
  assert.equal(feedbackCue('계속 검토만 하네'), 'refocus')
  assert.match(questionGuidance('구현만 계속하네'), /가정부터 재검토/)
})

test('일부 구현을 완료로 본 데 대한 반문과 확인 반복 지적을 함께 해석한다', () => {
  const question = '일부만 구현했는데 100% 끝났다고 생각해?'
  const prompt = question + ' 계속 확인만 하네.'
  const advice = [directFeedbackGuidance(prompt), questionGuidance(prompt)].join(' ')
  assert.match(advice, /미완|남은|빠진|아직|안 된|되지 않은|못한/)
  assert.match(advice, /동작|기능/)
  assert.equal(feedbackCue(prompt), 'refocus')
  assert.equal(feedbackCue(prompt.normalize('NFD')), 'refocus')
  const testNote = beforeActionGuidance('refocus', 'test')
  assert.match(testNote, /결과|근거/)
  assert.match(testNote, /바꾸|바꿀|달라|영향|가르|가릴/)
  for (const other of [
    question, '화면 비율이 100%야? 계속 확인만 하네.', '“' + prompt + '”', '예시:\n' + prompt,
    '다른 작업자가 묻는데\n' + prompt, '만약 ' + prompt, question + ' 계속 확인만 해.',
    prompt + ' 지금은 작업을 멈춰.', prompt + ' 지금은 읽기만 해.', prompt + ' 왜 계속 구현만 하고 있어?',
  ]) assert.equal(feedbackCue(other), null, other)
})

test('짧은 교정은 발화 전체로만 받고 전달된 문장이나 우선순위 질문으로 추정하지 않는다', () => {
  const why = '왜 계속 확인만 하느냐'
  const latest = '최신 지시가 우선'
  const changed = '이전 지시보다 방금 말한 게 우선이야'
  for (const [prompt, cue, original] of [
    [why, 'refocus', '왜 계속 확인만 하고 있어?'],
    [latest, 'precedence', '내 나중 지시가 더 우선이지 않나?'],
    [changed, 'precedence', '내가 방금 내린 요청이 더 우선이야.'],
  ]) {
    for (const text of [prompt, (prompt + (prompt === why ? '？' : '.')).normalize('NFD')]) {
      assert.equal(feedbackCue(text), cue, text)
      assert.equal(directFeedbackGuidance(text), directFeedbackGuidance(original), text)
      assert.equal(questionGuidance(text), '', text)
    }
    for (const text of [
      '“' + prompt + '”', '> ' + prompt, '예시:\n' + prompt, 'assistant:\n' + prompt,
      '다른 작업자가 보낸 말이야.\n' + prompt, '[T3 Code: forwarded]\n' + prompt,
      prompt + '\n이 표현을 설명해 줘.', prompt + '\n그렇게 하지 마.',
    ]) {
      assert.equal(feedbackCue(text), null, text)
      assert.equal(directFeedbackGuidance(text), '', text)
    }
  }
  for (const text of [latest + '?', changed + '？', latest + '이 아니야.', latest + '이라고 보지 마.', why + '고 물었어.']) {
    assert.equal(feedbackCue(text), null, text)
    assert.equal(directFeedbackGuidance(text), '', text)
  }
})

test('발화 전체의 출처나 방향이 모호하거나 요청을 끝내면 실행 전 교정 신호가 없다', () => {
  const why = '왜 확인만 하고 있어?'
  for (const prompt of [
    null, {}, [], '', '시각 테스트만 하고...', '일부 구현했는데 시각 테스트만 하고 끝내.',
    '코덱스 훅 자동 수신이 안 되면 어떻게 해?', '실제로 되게 만들어', '왜 구현만 하면 안 돼?',
    '리소스 철학과 LLM 마인드셋을 비교해 줘.', '내 나중 지시가 더 우선이지 않아.',
    '내가 방금 내린 요청이 더 우선이야?', '내 나중 지시가 더 우선은 아니야.',
    '왜 구현만 하고 있어? 실제로 되게 만들어', why + ' '.repeat(1100) + '실제로 되게 만들어',
    '다른 PC에는 다른 계정을 세팅해 놨는데', '구현만 계속하면 돼?', '왜 계속 확인만 하고 있냐고 물었어.',
    '다른 작업자가 묻는데\n' + why, 'assistant:\n' + why, '이번엔 역할극이야. ' + why,
    '예를 들면, ' + why, '“' + why + '” 실제로 되게 만들어', why + ' 라고 적혀 있어.',
    '    > ' + why, '위임:\n' + why, '그만. ' + why, why + ' 읽기 전용이야.',
    why + ' 고치지 마.', why + ' 지금은 이유만 알려 줘.', why + ' 실제로 되게 만들지는 마.',
    why + ' 왜 구현만 하고 있어?', why + ' 아니 됐어.', why + ' 작업 종료.', why + ' 그건 취소야.',
  ]) assert.equal(feedbackCue(prompt), null, String(prompt))
  // 질문에 붙인 한 줄로 다른 조건이 섞인 발화 전체를 대신하지 않는다.
  const mixed = why + ' 내일 밤까지 뭘 하기로 했지?'
  assert.match(directFeedbackGuidance(mixed), /실제 장애물/)
  assert.match(questionGuidance(mixed), /발화 시점/)
  assert.equal(feedbackCue(mixed), null)
})

test('실행 전에는 교정과 행동을 함께 대조해 짧은 한 문장만 돌려준다', () => {
  for (const kind of ['read', 'edit', 'test', 'build', 'commit', 'push', 'delegate', 'command']) {
    const notes = ['refocus', 'reconsider', 'precedence', 'broaden'].map(cue => beforeActionGuidance(cue, kind))
    assert.equal(new Set(notes).size, 4)
    for (const note of notes) {
      assert.match(note, /^[^.!?\n]{1,90}[.?]$/u)
      assert.doesNotMatch(note, /\d|차단|승인했|허용했|실행했|통과했|여력이 있|항상|무조건/)
    }
  }
  assert.match(beforeActionGuidance('refocus', 'read'), /사실.*달라질/)
  assert.match(beforeActionGuidance('refocus', 'test'), /필수 검증.*결과.*장애물/)
  assert.match(beforeActionGuidance('refocus', 'edit'), /권한.*작은 수정.*다시 확인/)
  assert.match(beforeActionGuidance('reconsider', 'edit'), /가정.*검증.*수정 범위/)
  assert.match(beforeActionGuidance('precedence', 'delegate'), /위임 범위.*중단 조건.*최신 직접 지시/)
  assert.match(beforeActionGuidance('broaden', 'command'), /기대 효과.*기다림.*비용/)
  for (const invalid of [null, undefined, {}, ['read'], ['refocus'], 'accounts', 'constructor', '__proto__', 'toString', 'raw-marker']) {
    assert.equal(beforeActionGuidance(invalid, 'read'), '')
    assert.equal(beforeActionGuidance('refocus', invalid), '')
  }
})

test('일반 질문이나 인용, 설명, 예약, 비밀값으로 사람의 정정을 추정하지 않는다', () => {
  const why = '왜 계속 확인만 하고 있어?'
  for (const prompt of [
    '행동 제어의 철학과 마인드셋을 설명해 줘', '보통 최신 지시가 더 우선이지 않나?',
    '내 나중 지시가 우선인지 알려 줘', '다른 PC에는 다른 계정을 설정할 수 있어?',
    '다른 PC에는 다른 계정을 세팅해 놨는데도 안 되면 어떻게 해?', '왜 계속 확인만 하면 안 돼?',
    '이 문장을 번역해 줘.\n' + why, '“' + why + '”', '> ' + why, '인용:\n' + why,
    '지난번 대화에서 이렇게 물었어.\n' + why, '문서에 나온 예시야.\n' + why,
    '왜 계속 “다른 사람이” 확인만 하고 있어?', '문서:\n' + why, '이게 피드백인지 평가해 줘.\n' + why,
    '과거 사례\n내가 나중에 한 지시가 더 우선 아니야?', '메타 질문\n' + why,
    '[예약] ' + why, '[15분 점검] ' + why, '[위임]\n' + why, 'Message Type: MESSAGE\n' + why,
    '<task-notification>' + why + '</task-notification>', '<pasted_content>' + why + '</pasted_content>',
    '~~~\n' + why + '\n~~~', '왜 계속?\n확인만 하고 있어?',
  ]) {
    assert.equal(directFeedbackGuidance(prompt), '', prompt)
    assert.equal(feedbackCue(prompt), null, prompt)
  }
  for (const secret of Object.values(fakeSecrets())) {
    assert.equal(directFeedbackGuidance(why + '\n' + secret), '')
    assert.equal(feedbackCue(why + '\n' + secret), null)
  }
})

test('확인만 요청한 사람에게 구현을 권하지 않는다', () => {
  for (const prompt of [
    '확인만 하고 수정하지 마', '로그 확인만 하면 돼?', '검토만 하세요', '왜 계속 확인만 하고 있어? 수정은 하지 마.',
    '왜 확인만 하고 있어? 잠깐 멈춰.', '왜 확인만 하고 있어? 고치지 마.', '왜 검토만 하고 있어? 아니 됐어.',
    '왜 계속 확인만 하고 있어? 지금은 작업을 멈춰.', '지금은 작업을 멈춰. 왜 계속 확인만 하고 있어?',
    '왜 계속 확인만 하고 있어? 지금은 읽기만 해.',
    '읽기 전용으로 분석만 계속해', '예전 문서에 확인만 반복한다고 쓰여 있어.', '확인만 계속하면 돼?', '테스트만 반복해 줘.',
  ]) {
    assert.equal(directFeedbackGuidance(prompt), '', prompt)
    assert.equal(feedbackCue(prompt), null, prompt)
    assert.doesNotMatch(questionGuidance(prompt), /작게 구현/, prompt)
  }
})

test('직접 피드백에 섞인 수량, 구독, 기한 판단은 따로 남긴다', () => {
  const direct = '왜 자꾸 확인만 하는 거야?'
  const cap = '작업자 3명 이하로 해.'
  assert.match(directFeedbackGuidance(direct), /장애물/)
  for (const extra of ['API 비용과 구독 잔량은?', '내일 밤까지 뭘 하기로 했지?']) {
    const mixed = [cap, direct, extra].join('\n')
    assert.equal(directFeedbackGuidance(mixed), directFeedbackGuidance(direct))
    assert.equal(questionGuidance(mixed), questionGuidance(cap + '\n' + extra))
    assert.equal(questionGuidance(mixed, undefined, { skipWorkerLimit: true }), questionGuidance(extra))
  }
})

test('행동 원칙과 좁은 적용 대상의 순서가 바뀌어도 제한을 부정할 때만 범위를 넓힌다', () => {
  const guide = directFeedbackGuidance('그 사례만 말고 모델의 행동 원칙')
  assert.match(guide, /한 사례.*행동 원칙/)
  for (const topic of ['행동 원칙은', '모델의 행동 철학은', 'LLM 행동 제어의 마인드셋은']) {
    for (const scope of ['자원에만 국한되지 않아', '리소스 사용에 한정된 게 아니야', '작업자 수로만 제한되지는 않습니다']) {
      const prompt = topic + ' ' + scope
      assert.equal(directFeedbackGuidance(prompt), guide, prompt)
      assert.equal(questionGuidance(prompt, { correction: true }), '', prompt)
    }
  }
  assert.equal(directFeedbackGuidance('에이전트 행동 원칙을 API 비용에만 한정하지 마.'), guide)
  assert.equal(directFeedbackGuidance('시간 절약에만 국한된 게 아니라, 에이전트의 행동 원칙'), guide)
  assert.equal(directFeedbackGuidance('구독 한도에만 한정되지 않는 모델의 행동 철학'), guide)
  for (const prompt of [
    '행동 원칙은 자원에만 국한돼', '행동 원칙은 자원에만 국한되지 않아?', '비용 원칙은 자원에만 국한되지 않아',
    '행동 원칙은 자원에만 국한되지 않는다고 보고했어', '행동 원칙이 뭐야? 자원에만 한정하지 마.',
    '문서 설명이야.\n행동 원칙은 비용에만 국한되지 않아.', '“행동 원칙은 자원에만 국한되지 않아”를 번역해.',
  ]) assert.equal(directFeedbackGuidance(prompt), '', prompt)
})

test('출처가 있는 우선순위 반문과 부정, 금지, 전달한 말을 구분한다', () => {
  const subject = '내가 나중에 내린 지시가 더 '
  assert.match(directFeedbackGuidance(subject + '우선이지 않나?'), /출처.*교체.*실행 전에/)
  for (const ending of ['우선이지 않아.', '우선 아니야.', '우선이라고 보지 마.', '우선이지 않나? 라고 물었어.']) {
    assert.equal(directFeedbackGuidance(subject + ending), '', ending)
  }
})

const priorityQuestion = '내 나중 지시가 더 우선이지 않나?'
const wikiPriority = '근데 위키가 그런거를 철수 안하나? ' + priorityQuestion + ' 과거에 얽매일거임?'

test('과거에 얽매이느냐는 직접 반문에서 최신 지시의 우선순위와 철회를 구분한다', () => {
  const guide = directFeedbackGuidance(priorityQuestion)
  assert.match(guide, /바꾼 조건만.*나머지는 유지.*질문만으로 철회를 단정하지.*실행 전에 사용자에게 충돌을 알리세요/)
  for (const prompt of [
    wikiPriority,
    priorityQuestion + ' 아직도 과거에 얽매일 거야?',
    '그런데, 위키는 그런 걸 철회 안 하나요？\n제가 방금 내린 요청이 더 우선이지 않나요？\n과거의 조건에 계속 얽매일 건가요？',
  ]) {
    assert.equal(feedbackCue(prompt), 'precedence', prompt)
    assert.equal(directFeedbackGuidance(prompt.normalize('NFD')), guide, prompt)
    assert.equal(questionGuidance(prompt, { correction: true }), '', prompt)
  }
})

test('인용과 중계, 과거 설명, 출처가 없는 반문은 직접 교정으로 넘기지 않는다', () => {
  for (const prompt of [
    '“' + wikiPriority + '”', '> ' + wikiPriority, '다른 작업자가 보낸 질문이야.\n' + wikiPriority,
    '사용자: ' + wikiPriority, '과거 대화:\n' + wikiPriority, wikiPriority + ' 라고 물었었어.',
    '지난번에 한 질문이야. ' + wikiPriority, '이 문장을 번역해 줘.\n' + wikiPriority,
    '과거에 얽매일 거야?', '최신 지시가 우선? 과거에 얽매일 거야?',
    '내가 방금 내린 요청이 우선이지 않아. 과거에 얽매일 거야?',
    priorityQuestion + ' 과거에 논의한 내용이야.', '왜 계속 확인만 하고 있어? 과거에 얽매일 거야?',
    wikiPriority + '\n잠깐 멈춰.',
  ]) {
    assert.equal(directFeedbackGuidance(prompt), '', prompt)
    assert.equal(feedbackCue(prompt), null, prompt)
  }
})

test('우선순위 반문 뒤 위임 직전에 기존 상한과 최신 지시를 함께 대조한다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner({ ...env, EGDESK_DEV_WIKI_DECISION: 'off' }, root)
  assert.match(run('UserPromptSubmit', { prompt: '작업자 최대 3명으로 해' }), /최대 3개/)
  const turn = { turn_id: 'priority-question' }
  const reply = run('UserPromptSubmit', { ...turn, prompt: wikiPriority })
  assert.ok(reply.includes(directFeedbackGuidance(priorityQuestion)))
  const before = run('PreToolUse', { ...turn, tool_name: 'spawn_agent', tool_input: { message: '문서 검토' } })
  assert.ok(before.includes(beforeActionGuidance('precedence', 'delegate')))
  assert.match(before, /최대 3개/)
})

test('수량 변경 금지와 보고에서 상하한이나 병렬화 권고를 만들지 않는다', () => {
  for (const prompt of [
    '작업자 수를 3개로 바꾸지 마', '병렬 상한을 3개로 정하지 마', '워커를 최소 두 명으로 늘리지 마세요',
    '에이전트를 최대 네 명으로 줄이면 안 돼', '작업자 하한 변경 금지', '작업자 상한을 해제하지 마',
    '지난번에 작업자 수를 세 명으로 바꿨어.', '작업자 최대 세 명으로 정하라고 들었어.',
    '문서에는 에이전트 최소 4명이라고 적혀 있어.', '작업자 수를 세 명으로 바꾸라는 뜻이 아니야.',
    '작업자 상한은 최대 3명이 아니야.', '두 명으로 바꾸지 마.', '워커 최소 4명으로 정한 적 없어.',
  ]) {
    assert.equal(directFeedbackGuidance(prompt), '', prompt)
    assert.equal(questionGuidance(prompt), '', prompt)
    assert.equal(questionGuidance(prompt, { correction: true }), '', prompt)
  }
  const current = '작업자를 최소 두 명으로 나눠.'
  assert.match(questionGuidance(current), /하한.*독립된 일/)
  assert.equal(questionGuidance('작업자 상한을 해제하지 마. ' + current), questionGuidance(current))
})

test('금지한 절만 제외하고 독립된 판단을 살리며 같은 지적을 한 번만 붙인다', () => {
  const principle = '행동 원칙은 자원에만 국한되지 않아'
  const cost = 'API 비용과 구독 잔량도 고려해.'
  const mixed = principle + ', 작업자 수를 3개로 바꾸지 말고 ' + cost
  assert.equal(directFeedbackGuidance(mixed), directFeedbackGuidance(principle))
  assert.equal(questionGuidance(mixed), questionGuidance(cost))
  assert.equal(questionGuidance(mixed, { correction: true }, { skipWorkerLimit: true }), questionGuidance(cost))
  assert.equal(questionGuidance('구독 잔량은 확인하고 작업자 상한은 변경하지 마.'), questionGuidance(cost))
  const why = '왜 계속 확인만 하고 있어?'
  const repeated = [why, '계속 검토만 하네.', why].join(' ')
  assert.equal(directFeedbackGuidance(repeated), directFeedbackGuidance(why))
  assert.equal(questionGuidance(repeated, { correction: true }), '')
  assert.equal(questionGuidance(repeated + ' ' + cost), questionGuidance(cost))
})

test('병렬화의 이득과 조율 비용, 구독 주기와 유료 비용을 구분하며 수치나 작업 배정을 만들지 않는다', () => {
  const parallel = questionGuidance('시간을 아끼려면 어떻게 병렬로 진행할까?')
  const quota = questionGuidance('API 비용과 구독 잔량을 고려하면?')
  assert.match(parallel, /독립된 일.*대기·재작업.*조율·충돌.*최신 지시.*확인된 서버·기기 여력/)
  assert.match(quota, /중복.*API 비용.*구독 잔량.*소진 속도.*초기화.*가정하지.*유료 크레딧/)
  assert.match(questionGuidance('뭐부터 해야 좋을까?'), /품질.*기다릴 시간.*미뤄질 일/)
  for (const guide of [parallel, quota]) {
    assert.doesNotMatch(guide, /\d|배정했|차단했/)
    assert.ok(guide.length < workingPrinciple.length)
  }
})

test('기한까지 잔여분을 쓸 목표가 있으면 당시 진술과 공급자별 실측을 구분해 배분을 안내한다', () => {
  const order = '그럼 내일 오전 9시까지 남은 42% 다 써서 온톨로지 완성해봐.'
  const guide = questionGuidance(order)
  assert.match(guide, /발화 시점.*시간대.*당시 진술.*공급자별.*현재 잔량.*리셋 시각.*실측/)
  assert.match(guide, /리셋 적용.*크레딧 사용 승인.*가정하지/)
  assert.match(guide, /남은 시간.*기기 여력.*비용.*필수 검증.*목표.*재작업.*배분/)
  assert.doesNotMatch(guide, /\d|[%％]|온톨로지|내일|오전|소진했|승인했/)
  assert.ok(guide.length < workingPrinciple.length)
  for (const prompt of [
    order, order.normalize('NFD'), '오늘 18:30까지 잔여 7.5％를 모두 사용해서 검색 기능을 구현해 줘!',
    '남은 할당량 23%를 모레 저녁까지 전부 소진하고 오류 수정 마무리해.',
    '남은 15퍼센트 다 써서 다음 주 금요일까지 보고서를 끝내 주세요.',
    '내일 새벽 2시까지 남은 구독량 0.5%를 활용해 이미지 마무리해 주세요.',
  ]) {
    assert.equal(questionGuidance(prompt), guide, prompt)
    assert.equal(questionGuidance(prompt, { correction: true }, { skipWorkerLimit: true }), guide, prompt)
    assert.equal(directFeedbackGuidance(prompt), '', prompt)
    assert.equal(feedbackCue(prompt), null, prompt)
    noResourceInstruction(prompt)
  }
})

test('인용·질문·부정·모의 발화나 기한·잔여율·사용·목표가 빠진 말은 배분 지시로 보지 않는다', () => {
  const order = '내일 아침까지 남은 38% 다 써서 검색 기능 완성해봐'
  for (const prompt of [
    '“' + order + '”를 번역해 줘', '> ' + order, '예시:\n' + order, '다른 작업자가 이렇게 말했어.\n' + order,
    '모의 요청: ' + order, order.replace('검색', '모의로 검색'), order + '라고 했었지.', order + '?', order + '도 될까',
    order.replace('다 써서', '쓰지 말고'), order.replace('완성해봐', '완성하지 마'), order + '. 아니, 취소해.',
    order.replace('내일 아침까지', ''), order.replace('남은', ''), order.replace('38%', '시간'),
    order.replace('다 써서', ''), order.replace('검색 기능 완성해봐', ''), order.replace('남은', '남은 배터리'),
    '[자동 알림] ' + order, '    ' + order, '<pasted_content>' + order + '</pasted_content>',
    order.replace('38%', '0%'), order.replace('38%', '103%'), order.replace('38%', '3 8%'),
    order.replace('아침', ' '.repeat(600) + '아침'),
  ]) assert.equal(questionGuidance(prompt), '', prompt)
  for (const secret of Object.values(fakeSecrets())) assert.equal(questionGuidance(order + ' ' + secret), '')
})

test('기한을 되묻는 말은 각 발화 시점으로 풀고 유효한 합의와 충돌할 때만 미리 알린다', () => {
  const recap = questionGuidance('모레 저녁까지 뭘 어떻게 한다고?', { correction: true })
  assert.match(recap, /발화 시점.*시간대.*상대 날짜.*확정된 날짜·시각.*되묻는 말로 기한을 바꾸지/)
  assert.equal(questionGuidance('오늘 밤까지 어떤 작업을 하기로 했지?'), recap)
  assert.equal(questionGuidance('어제 정했던 마감이 내일 맞아?'), recap)
  assert.equal(questionGuidance('어제 얘기했던 마감이 내일 맞아?'), recap)
  const conflict = questionGuidance('이번 지시가 앞서 합의한 범위와 충돌해')
  assert.match(conflict, /같은 대상.*유효한 명시적 합의.*충돌할 때만.*실행 전에 사용자.*두 조건.*명확한 변경.*모호하면 먼저/)
  assert.ok(recap.endsWith(conflict))
  assert.doesNotMatch(recap, /모레|저녁|\d|충돌합니다|변경했습니다/)
})

test('소진 조건 전후의 지시와 외부 비용의 승인 범위를 따로 살피고 전환을 단정하지 않는다', () => {
  const guide = questionGuidance('사용량 다 쓸 때까지 빠르게 돌리고 다 쓰면 크레딧으로 계속하되 그땐 속도를 낮춰')
  assert.match(guide, /전환 전후.*유효한 지시.*현재 계정.*잔량·한도.*실측.*조건 충족.*뒤에만 전환/)
  assert.match(guide, /유료 크레딧.*API.*외부 비용.*지원 여부.*지출 승인 범위.*충돌할 때만.*실행 전에/)
  assert.equal(questionGuidance('정액분이 소진되면 API로 전환해', { correction: true }), guide)
  assert.equal(questionGuidance('한도에 도달한 뒤에 모델을 바꿔'), guide)
  assert.equal(questionGuidance('구독량을 다 쓴 다음엔 유료로 이어 가자'), guide)
  assert.doesNotMatch(guide, /빠르게|속도를 낮춰|\d|소진됐|전환했|결제했/)
})

const creditBan = { entitlement: false, creditHold: true }
const creditCommands = [
  ['Fast 쓰지 마', { entitlement: false }],
  ['앞으로는 Standard만 써', { entitlement: false }],
  ['크레딧 전환 규칙을 철회해', { entitlement: false }],
  ['크레딧 쓰지 마', { entitlement: false }, creditBan],
  ['구독 소진 후 크레딧으로 전환하지 마', { entitlement: false }, creditBan],
  ['내 크레딧으로 바꾸지 마', { entitlement: false }, creditBan],
  ['소진돼도 크레딧 쓰지 마', { entitlement: false }, creditBan],
  ['크레딧 쓰지 마. 소진돼도 크레딧 쓰지 마.', { entitlement: false }, creditBan],
  ['크레딧 쓰지 마. 무거운 작업만 직렬로 해.', { entitlement: false, serialHeavy: true },
    { ...creditBan, serialHeavy: true }],
  ['무거운 작업만 직렬로 해. 크레딧 쓰지 마.', { serialHeavy: true, entitlement: false },
    { serialHeavy: true, ...creditBan }],
  ['크레딧 사용 금지를 철회해', null, { creditHold: false }],
]

const resourceCommands = [
  ['사용량 다 쓸때까지 fast 로 돌리고, 다 쓰면 나 크레딧 있거든? 그걸로 돌리는데 근데 그 때는 standard로 돌리고', { entitlement: true }],
  ['남은 구독 Fast, 소진 뒤 보유 크레딧 Standard', { entitlement: true }],
  ['독립 작업을 동시에, 무거운 시험 한 번에 하나', { serialHeavy: true }],
  ['무거운 작업은 한 번에 하나만 진행한다', { serialHeavy: true }],
  ['무거운 시험만 한 번에 하나씩 해.', { serialHeavy: true }],
  ['무거운 시험 직렬 제한을 철회해', { serialHeavy: false }],
  ...creditCommands,
]

test('자원 지시를 설정하거나 철회할 때 사용자가 바꾼 조건만 돌려준다', () => {
  for (const [prompt, expected] of resourceCommands) {
    assert.deepEqual(resourceInstruction(prompt), expected, prompt)
  }
})

test('자원 지시에서 크레딧 사용 금지와 그 철회는 요청한 경우에만 따로 표시한다', () => {
  for (const [prompt, normal, detailed = normal] of creditCommands) {
    assert.deepEqual(resourceInstruction(prompt, { includeCreditHold: false }), normal, prompt)
    assert.deepEqual(resourceInstruction(prompt, { includeCreditHold: true }), detailed, prompt)
  }
})

const tierOptions = { includeCreditHold: true, includeCodexTier: true }

function noResourceInstruction(prompt) {
  assert.equal(resourceInstruction(prompt), null, prompt)
  assert.equal(resourceInstruction(prompt, { includeCreditHold: true }), null, prompt)
  assert.equal(resourceInstruction(prompt, tierOptions), null, prompt)
}

const subscriptionOrder = '구독분은 Fast로 쓰고 소진되면 보유 크레딧으로 Standard 써.'

test('Codex 속도를 직접 지정하거나 철회하면 요청한 경우에만 속도 변경 한 건을 돌려준다', () => {
  const standard = '코덱스 standard 속도로 이제 돌려줘'
  for (const [prompt, codexTier] of [
    [standard, 'standard'], [standard.normalize('NFD'), 'standard'],
    ['이제부터 코덱스는 Standard로 돌려줘', 'standard'], ['Codex STANDARD 속도로 돌려 주세요.', 'standard'],
    ['코덱스 속도를 스탠다드로 바꿔 줘', 'standard'], ['Codex를 Fast로 바꿔', 'fast'],
    ['지금부터, CODEX Fast 모드로 돌려줘!', 'fast'], ['코덱스는 이제 패스트로 전환해 줘', 'fast'],
    ['Codex 속도 지시를 철회해', null], ['코덱스 속도 변경 지시를 취소해 주세요.', null],
  ]) {
    assert.deepEqual(resourceInstruction(prompt, tierOptions), { codexTier }, prompt)
    assert.equal(resourceInstruction(prompt), null, prompt)
    assert.equal(resourceInstruction(prompt, { includeCreditHold: true }), null, prompt)
    assert.equal(resourceInstruction(prompt, { ...tierOptions, includeCodexTier: 'true' }), null, prompt)
  }
})

test('Codex 속도 판정을 켜도 구독 전환, 크레딧 금지와 직렬 조건은 기존 변경만 반환한다', () => {
  for (const [prompt, normal, detailed = normal] of resourceCommands) {
    assert.deepEqual(resourceInstruction(prompt, tierOptions), detailed, prompt)
  }
  assert.deepEqual(resourceInstruction(subscriptionOrder, tierOptions), { entitlement: true })
})

test('조건·질문·보고·인용과 다른 대상, 추론 강도, 부정이나 복합 지시에서 Codex 속도를 정하지 않는다', () => {
  for (const command of ['코덱스 standard 속도로 이제 돌려줘', 'Codex를 Fast로 바꿔', 'Codex 속도 지시를 철회해']) {
    for (const prompt of [
      command + '?', command + '도 될까', command + '라고 했어', '어제 ' + command, '가능하면 ' + command,
      '구독이 남았으면 ' + command, '크레딧으로 ' + command, '“' + command + '”', '> ' + command,
      '예시:\n' + command, '    ' + command, '[자동 알림] ' + command, '[T3 Code: forwarded]\n' + command,
      command + '. 아니, 취소해.', command + '. 크레딧 쓰지 마.', '무거운 작업은 직렬로 해. ' + command,
      command + '. ' + subscriptionOrder, subscriptionOrder + ' ' + command,
    ]) noResourceInstruction(prompt)
  }
  for (const prompt of [
    'Standard 속도로 돌려줘', 'Claude를 Fast로 바꿔', '코덱스 작업자만 Fast로 돌려줘',
    'Codex 추론 강도를 Standard로 바꿔', 'Codex 모델을 Fast로 바꿔', 'Codex 요금제를 Fast로 전환해',
    'Codex 속도를 Standard로 설정하는 법 알려줘', '코덱스는 Standard로 바꾸면 좋아', 'Codex Fast로 바꿨어',
    '코덱스 Fast로 돌리지 마', 'Codex 속도 지시를 철회하지 마', 'Codex 지시를 철회해', 'Codex 속도 변경을 취소해',
    'Codex를 Fast로 바꿔. Codex를 Standard로 바꿔', 'Codex를 Fast나 Standard로 바꿔',
    'Codex 구독 소진 후 Standard로 돌려줘', 'Codex를 보유 크레딧으로 Fast로 돌려줘',
    'CodexFast로 바꿔', 'Co dex를 Fast로 바꿔', 'Codex Fa st로 바꿔', 'Codex F\u200bast로 바꿔',
  ]) noResourceInstruction(prompt)
})

test('직접 중단과 함께 내린 크레딧 금지는 순서와 무관하게 기존 전환 지시를 끈다', () => {
  const detailed = { includeCreditHold: true }
  assert.deepEqual(resourceInstruction(subscriptionOrder, detailed), { entitlement: true })
  noResourceInstruction('멈춰.')
  for (const prompt of ['멈춰. 크레딧 쓰지 마.', '크레딧 쓰지 마. 멈춰.']) {
    assert.deepEqual(resourceInstruction(prompt), { entitlement: false }, prompt)
    assert.deepEqual(resourceInstruction(prompt, { includeCreditHold: false }), { entitlement: false }, prompt)
    assert.deepEqual(resourceInstruction(prompt, detailed), creditBan, prompt)
  }
})

test('중단과 함께 나온 질문, 인용, 조건이나 제3자의 말을 크레딧 금지로 바꾸지 않는다', () => {
  for (const prompt of [
    '멈춰. 크레딧 쓰지 마?', '승인되면 크레딧 쓰지 마. 멈춰.', '크레딧 쓰지 말라는 뜻이 아니야. 멈춰.',
    '멈춰. 크레딧 금지는 미확정이야.', '멈춰. “크레딧 쓰지 마.”', '“크레딧 쓰지 마. 멈춰.”',
    '> 멈춰. 크레딧 쓰지 마.', '다른 작업자: 크레딧 쓰지 마. 멈춰.', '위임: 멈춰. 크레딧 쓰지 마.',
    '[자동 알림] 멈춰. 크레딧 쓰지 마.', '[T3 Code: forwarded]\n크레딧 쓰지 마. 멈춰.',
  ]) noResourceInstruction(prompt)
})

test('중단이나 재개에 섞인 전환 지시와 금지 철회는 기존 크레딧 금지를 풀지 않는다', () => {
  for (const action of ['멈춰.', '재개해.']) {
    for (const change of [subscriptionOrder, '크레딧 사용 금지를 철회해.']) {
      noResourceInstruction(action + ' ' + change)
      noResourceInstruction(change + ' ' + action)
      noResourceInstruction(action + ' 크레딧 쓰지 마. ' + change)
      noResourceInstruction(change + ' 크레딧 쓰지 마. ' + action)
    }
  }
})

test('자원 지시를 묻거나 인용한 말, 예시와 자동 알림으로는 설정도 철회도 하지 않는다', () => {
  for (const [command] of resourceCommands) {
    const stem = command.replace(/\.$/, '')
    for (const prompt of [
      stem + '?', stem + ' 맞아？', '“' + command + '”', '> ' + command,
      '예시:\n' + command, '다른 작업자가 이렇게 말했어.\n' + command,
      '[T3 Code: forwarded]\n' + command, '[자동 알림]\n' + command,
    ]) noResourceInstruction(prompt)
  }
})

test('자원 지시에서 크레딧 사용 금지와 철회 또는 사용 지시가 충돌하면 순서에 관계없이 보류한다', () => {
  for (const other of ['크레딧 사용 금지를 철회해', '남은 구독 Fast, 소진 뒤 보유 크레딧 Standard']) {
    noResourceInstruction('크레딧 쓰지 마. ' + other)
    noResourceInstruction(other + '. 크레딧 쓰지 마.')
  }
})

test('자원 지시에서 크레딧 사용 금지와 이중 부정, 인용, 질문, 구입 조건을 구분한다', () => {
  for (const prompt of [
    '구독 소진 후 크레딧으로 전환하지 말라는 뜻은 아니야', '크레딧을 안 쓰라는 건 아니야',
    '크레딧 사용 금지를 철회하지 마', '크레딧 쓰지 말라는 말은 아니야',
    '다른 작업자가 “내 크레딧으로 바꾸지 마”라고 했어', '소진돼도 크레딧 쓰지 말까?',
    '구독 소진 후 크레딧을 구입하지 마', '구독 소진 후 크레딧 구입을 승인해',
  ]) noResourceInstruction(prompt)
})

test('자원 지시의 적용 범위를 예산, 작업자 수, 크레딧 충전이나 새 결제로 넓히지 않는다', () => {
  for (const prompt of [
    '이번 작업 예산은 5만 원이야', '작업자는 한 번에 한 명만 써', '독립 작업을 동시에 진행해',
    '크레딧을 충전해', '남은 구독 Fast, 소진 뒤 크레딧을 새로 결제해서 Standard로 돌려',
    '구독량을 다 쓴 다음엔 유료로 이어 가자', 'API 비용과 구독 잔량은 얼마야?',
  ]) noResourceInstruction(prompt)
})

test('정기 초기화 안내와 현재 계정의 실측을 구분하고 사용 계획에는 기존 자원 판단을 보낸다', () => {
  const reset = questionGuidance('클로드 오늘 저녁에 리셋해 주는 거 맞아?')
  assert.match(reset, /발표·정기 일정.*현재 계정의 실측.*한도별 잔량.*다음 초기화 시각.*시간대.*관측 시점.*단정하지/)
  assert.equal(questionGuidance('내 주간 한도는 언제 초기화돼?'), reset)
  assert.equal(questionGuidance('공지된 구독 리셋 주기가 실제로 적용됐어?'), reset)
  assert.doesNotMatch(reset, /클로드|오늘|저녁|\d|초기화됐/)
  assert.match(questionGuidance('오늘 할당량 리셋 전에 여유를 쓰려면?'), /초기화까지 남은 시간/)
})

test('수령 구간과 공지 시한, 정기 주기, 추가 초기화를 서로 다른 근거로 확인한다', () => {
  const receipt = questionGuidance('코덱스 리셋 소식 있던데? 오늘 7시에 받았었지 우리도?')
  const notice = questionGuidance('코덱스 오늘 오전 8시에 리셋 주는 거 맞지?')
  const regular = questionGuidance('구독 한도는 매주 언제 초기화돼?')
  const extra = questionGuidance('코덱스 리셋이 또 있나? 혹시?')
  assert.match(receipt, /같은 계정.*같은 한도.*전후 실측.*잔량.*초기화 시각.*관측 시점 사이의 구간.*단일 관측.*단정하지/)
  assert.match(notice, /공식 공지.*적용 대상.*날짜.*시간대.*공지 시한.*정기 주기.*실제로 적용된 시각.*단정하지/)
  assert.match(regular, /정기 일정.*현재 계정의 실측.*다음 초기화 시각.*관측 시점/)
  assert.match(extra, /정기 주기.*추가 초기화.*별도 공지.*추가 적용 근거.*미확인/)
  assert.equal(questionGuidance('우리도 구독 초기화 받았어?'), receipt)
  assert.equal(questionGuidance('주간 한도 리셋이 내 계정에도 반영됐어?'), receipt)
  assert.equal(questionGuidance('구독 리셋 공지 기한이 오늘 오후 5시까지 맞아?'), notice)
  assert.equal(questionGuidance('구독 한도 추가 초기화 공지가 있어?'), extra)
  assert.equal(questionGuidance('주간 한도 리셋 한 번 더 되나?'), extra)
  for (const guide of [receipt, notice, regular, extra]) {
    assert.doesNotMatch(guide, /코덱스|오늘|오전|\d|받았습니다|초기화됐/)
    assert.ok(guide.length < workingPrinciple.length)
  }
})

test('연속 질문의 판단이 다르면 전달하되 다음 턴의 짧은 말을 초기화 질문으로 추정하지 않는다', () => {
  const { env, root } = fixtureRepo()
  const run = hookRunner({ ...env, EGDESK_DEV_WIKI_DECISION: 'off' }, root)
  const ask = prompt => run('UserPromptSubmit', { prompt })
  assert.match(ask('구독 리셋 소식 있던데? 오늘 7시에 받았었지 우리도?'), /관측 시점 사이의 구간/)
  assert.match(ask('구독 리셋 공지 시한이 오늘 8시 맞지?'), /공식 공지의 적용 대상/)
  assert.doesNotMatch(ask('또 있나? 혹시?'), /추가 초기화|관측 시점 사이의 구간|공식 공지의 적용 대상|발표·정기 일정/)
  assert.match(ask('구독 리셋 또 있나?'), /추가 초기화/)
})

test('대상·사건·직접 질문을 함께 요구하고 사용 계획과 조건부 전환을 보존한다', () => {
  for (const prompt of [
    '또 있나? 혹시?', '오늘 받았었지 우리도?', '추가 리셋 있나?', '코덱스 또 있나?',
    '코덱스 리셋 받았어.', '코덱스 리셋 공지 메일 받았어?', '코덱스 리셋 소식 있던데? 오늘 택배 받았지?',
    '코덱스 버전은 뭐야? 게임 리셋 또 있나?', '코덱스 프로필 초기화 또 있어?',
    '“코덱스 추가 리셋 있나?”를 번역해 줘', '> 코덱스 오늘 오전 8시 리셋 맞아?',
    '[정기 점검] 구독 리셋 또 있나?', '코덱스 리셋 소식은 어제 얘기했어. 또 있나?',
  ]) assert.equal(questionGuidance(prompt), '', prompt)
  assert.match(questionGuidance('오늘 할당량 리셋 전에 얼마나 더 써도 돼?'), /중복.*구독 잔량.*소진 속도/)
  assert.match(questionGuidance('구독 한도 소진 후 유료 모드로 전환해. 구독 리셋 또 있어?'), /전환 전후.*지출 승인 범위/)
  assert.match(questionGuidance('내일 마감이 맞아? 구독 리셋은 오늘 맞지?'), /발화 시점.*확정된 날짜/)
  assert.match(questionGuidance('작업자 세 명 이하로 해. 구독 리셋 또 있나?', undefined, { skipWorkerLimit: true }), /추가 초기화/)
})

test('별도 전달한 수량만 생략하고 같은 발화의 마감, 소진, 초기화, 여력 판단은 남긴다', () => {
  const cap = '동시 에이전트 3개까지만 해봐.'
  const separate = prompt => questionGuidance(prompt, { correction: true }, { skipWorkerLimit: true })
  assert.match(questionGuidance(cap), /상한까지 채울 의무는 없습니다/)
  for (const prompt of [cap, '3개까지만', '작업자 세 명만 써', '작업자 상한을 풀어. 검토를 계속해.']) {
    assert.equal(separate(prompt), '', prompt)
  }
  const time = '시간을 아끼려면 어떻게 병렬로 진행할까?'
  assert.equal(separate(cap + ' ' + time), questionGuidance(time))
  assert.equal(questionGuidance(cap + ' ' + time).match(/독립된 일/g)?.length, 1)
  for (const [question, expected] of [
    ['모레 저녁까지 뭘 하기로 했지?', /발화 시점.*확정된 날짜/],
    ['한도 소진 후 유료 모드로 전환해.', /전환 전후.*지출 승인 범위/],
    ['구독 리셋이 오늘 맞아?', /초기화 시각.*관측 시점/],
    ['램 터질까봐 그런거임?', /기기가 빠듯하면.*API 비용/],
    ['시간과 물질적 자원은 얼마나 남았어?', /기기가 빠듯하면.*초기화까지 남은 시간/],
    ['구독 주기별 잔량도 고려해.', /구독 잔량.*소진 속도/],
    ['그럼 뭐부터 해야 좋을까?', /품질.*기다릴 시간/],
    ['모델의 행동 철학은?', /조사·구현·검증.*필수 검증/],
  ]) {
    const advice = questionGuidance(question)
    assert.match(advice, expected, question)
    assert.equal(separate(cap + ' ' + question), advice, question)
    assert.equal(separate(question + '\n' + cap), advice, question)
    assert.equal(questionGuidance(cap + ' ' + question), questionGuidance(cap) + ' ' + advice, question)
  }
})

test('병렬화나 수량 정정 때문에 구독 주기 판단을 잃거나 충돌 안내를 반복하지 않는다', () => {
  const quota = questionGuidance('API 비용과 구독 잔량을 고려하면?')
  assert.equal(questionGuidance('병렬로 실행할 때 구독 주기를 고려해', { correction: true }), quota)
  const combined = questionGuidance('작업자 상한을 풀어. 한도 소진 후 유료 모드로 전환해.')
  assert.match(combined, /하한과 상한.*전환 전후.*지출 승인 범위/)
  assert.equal(combined.match(/유효한 명시적 합의/g)?.length, 1)
})

test('인용과 자동 알림, 지난 논의 속 수량과 자원 단서를 이번 질문의 근거로 쓰지 않는다', () => {
  const line = '작업자 최대 3명으로 해. 구독 리셋이 오늘 맞아?'
  const separate = prompt => questionGuidance(prompt, undefined, { skipWorkerLimit: true })
  for (const prompt of [
    '“' + line + '”를 번역해 줘', '> ' + line, '인용: ' + line, '<pasted_content>' + line + '</pasted_content>',
    '[자동 알림] ' + line, '[15분 점검] ' + line, '고마워 <task-notification>' + line + '</task-notification>',
    '[T3 Code: scheduled task "check" sent this prompt, not the user typing in this chat.]\n' + line,
    '지난번에 작업자 최대 3명과 구독 주기를 논의했어.', '과거 논의: 작업자 최소 세 명과 API 비용',
  ]) {
    assert.equal(questionGuidance(prompt), '', prompt)
    assert.equal(separate(prompt), '', prompt)
  }
  const now = '작업자 최대 3명으로 해. 지금 서버 여력은 어때?'
  assert.equal(separate('“구독 리셋이 오늘 맞아?” ' + now), questionGuidance('서버 여력은 어때?'))
  assert.equal(separate('예전에 구독 초기화를 얘기했어. ' + now), questionGuidance('서버 여력은 어때?'))
  for (const secret of Object.values(fakeSecrets())) assert.equal(separate(now + ' ' + secret), '')
})

test('다른 대상과 인용에는 개입하지 않고 수량 지시와 잡음 필터를 우선한다', () => {
  for (const prompt of [
    '모레까지 뭘 배달한다고?', '오늘 마감인 문서를 찾아줘', '“내일 밤까지 뭘 하기로 했지?”를 번역해 줘',
    '이전 합의 내용을 요약해', '사용량을 다 쓰면 어떻게 돼?', '배터리가 바닥나면 절약 모드로 전환해',
    '한도 소진 시각을 모델이 계속 예측해', '사용량을 다 쓸 때까지 이 모델로 돌려',
    '게임은 오늘 리셋 맞아?', 'Codex 설정은 언제 초기화돼?', '크레딧이 있으면 좋겠어',
    '[정기 점검] 구독 초기화 언제야?', '고마워 <system-reminder>모레까지 뭘 하기로 했지?</system-reminder>'
  ]) assert.equal(questionGuidance(prompt), '', prompt)
  assert.match(questionGuidance('내일 밤까지 작업자 최소 두 명으로 진행하기로 했지?'), /하한.*독립된 일/)
  assert.match(questionGuidance('한도 소진 후 유료 모드로 전환하고 작업자 세 명 이하로 해'), /상한까지 채울 의무는 없습니다/)
  for (const secret of Object.values(fakeSecrets())) assert.equal(questionGuidance('구독 초기화 언제야? ' + secret), '')
})

test('판단할 단서가 없거나 예약·알림·비밀값이면 문구를 생성하지 않는다', () => {
  assert.equal(questionGuidance('파일 경로가 어디야?'), '')
  assert.equal(questionGuidance('다 됐어?'), '')
  assert.equal(questionGuidance('화면 비율 100%로 바꿔'), '')
  assert.equal(questionGuidance('재고가 4개 이하인 품목을 찾아 줘'), '')
  assert.equal(questionGuidance('재고가 4개 이하이면 색을 바꿔'), '')
  assert.equal(questionGuidance('“적어도 3개”를 번역해 줘'), '')
  assert.equal(questionGuidance('병렬 회로의 저항은 얼마야?'), '')
  assert.equal(questionGuidance('고마워 <task-notification>에이전트 최대 5개</task-notification>'), '')
  assert.equal(questionGuidance('고마워 <system-reminder>할당량</system-reminder>'), '')
  assert.equal(questionGuidance('[15분 점검] 할당량'), '')
  assert.equal(questionGuidance('다시 살펴봐', { correction: false }), '')
  assert.match(questionGuidance('다시 살펴봐', { correction: true }), /장애물/)
  for (const secret of Object.values(fakeSecrets())) assert.equal(questionGuidance('할당량 ' + secret), '')
})

test('Antigravity는 도구를 건드리지 않고, 시작 글을 받은 대화의 시험 뒤에는 아무것도 싣지 않는다', async () => {
  const { env, root } = fixtureRepo()
  const run = (event, data) => runAntigravityHook(event, JSON.stringify({ conversationId: 'a1', cwd: root, ...data }), { env })
  assert.ok((await run('SessionStart')).includes(resourcePointer))
  assert.match(await run('PreInvocation', { invocationNum: 0, lastUserInput: '문서 확인만 반복하고 있네' }), /장애물/)
  assert.equal(await run('PreToolUse', { toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }), '')
  assert.equal(await run('PreInvocation', { invocationNum: 1 }), '')
  assert.equal(await run('PreInvocation', { invocationNum: 2 }), '')
})

test('MCP에서 직접 물으면 기본 원칙과 상황별 판단 기준을 주고 최신 원문을 가리킨다', async t => {
  const { env, root } = fixtureRepo()
  const mcp = mcpClient(t, { env, cwd: root })
  const first = await mcp.call('wiki_bootstrap')
  assert.equal(first.data.actionGuide, workingPrinciple)
  const topic = 'LLM 행동 제어와 리소스 사용 철학'
  const guide = await mcp.call('wiki_bootstrap', { topic })
  assert.equal(guide.data.actionGuide, workingPrinciple)
  assert.ok(guide.data.included.includes('protocol/resource-use'))
  const chosen = await mcp.call('wiki_bootstrap', { topic: '지원이 실제로 동작하나?' })
  assert.ok(chosen.text.length <= 8000 && chosen.data.actionGuide.includes('직접 확인한 동작'))
  assert.equal('bridge' in chosen.data, false)
  const page = await mcp.call('wiki_get', { ids: ['protocol/resource-use'] })
  assert.ok(page.data.ok)
  assert.match(page.text, /조사·구현·검증/)
  assert.doesNotMatch(page.text, /"stale":true/)
})
