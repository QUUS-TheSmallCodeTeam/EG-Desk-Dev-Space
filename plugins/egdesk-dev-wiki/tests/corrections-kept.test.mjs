// 바로잡은 말이 위키에 남고 다음 대화와 다른 엔진에 붙는지 본다. 문장은 모두 지어냈고, 훅은 엔진마다 실제 명령으로 부른다.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { correctionCue } from '../src/feedback-tracker.mjs'
import { labelOf } from '../src/formatter.mjs'
import { indexRepo } from '../src/indexer.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { WRAPPER, bytesContain, decisionAnswers, decisionBridge, fixtureRepo, hookRunner, mcpClient, t3Citation, t3Envelope, t3Handoff, tempDir, transcript } from './helpers.mjs'

const KEEP = /이번 말에는 바로잡음이나 앞으로도 지킬 것/
const REMIND = /앞서 바로잡아 주신 말이 아직 위키에 남지 않았어요/
const PLAIN = 'semantic zoom 문턱값을 알려 줘'
const FIX = '아니, 영수증은 날짜가 아니라 가게별로 묶어 줘야지'

/** 세 엔진이 실제로 부르는 명령과 받는 모양. 하나의 위키를 함께 쓴다. */
const ENGINES = {
  Codex: ({ env, root }) => common(root, { ...env, CODEX_THREAD_ID: 'fixture' }),
  'Claude Code': ({ env, root }) => common(root, { ...env, CLAUDE_PROJECT_DIR: root }),
  Antigravity: ({ env, root }) => {
    const run = (event, id, fields) => {
      const input = JSON.stringify({ conversationId: id, hookEventName: event, cwd: root, workspacePaths: [root], modelName: 'auto', lastUserInput: '', ...fields })
      const out = spawnSync(WRAPPER, ['hook-agy', event], { cwd: root, env, input, encoding: 'utf8' })
      assert.deepEqual([out.status, out.stderr], [0, ''])
      const reply = out.stdout && JSON.parse(out.stdout)
      if (reply) assert.deepEqual([Object.keys(reply), Object.keys(reply.injectSteps[0])], [['injectSteps'], ['systemMessage']])
      return reply ? reply.injectSteps[0].systemMessage.systemMessage : ''
    }
    return { start: id => run('SessionStart', id), ask: (id, prompt) => run('PreInvocation', id, { invocationNum: 0, lastUserInput: prompt }) }
  },
}
function common(root, env) {
  const run = (event, id, fields) => {
    const out = spawnSync(WRAPPER, ['hook', event], { cwd: root, env, input: JSON.stringify({ session_id: id, cwd: root, hook_event_name: event, ...fields }), encoding: 'utf8' })
    assert.deepEqual([out.status, out.stderr], [0, ''])
    const reply = out.stdout && JSON.parse(out.stdout)
    // 막는 답이 섞이지 않고, 사용자 화면에 뜨는 systemMessage에는 위키 이야기가 없다.
    if (reply) assert.deepEqual(Object.keys(reply).filter(key => key !== 'systemMessage'), ['hookSpecificOutput'])
    assert.doesNotMatch(reply?.systemMessage ?? '', /위키|wiki/)
    return reply ? reply.hookSpecificOutput.additionalContext : ''
  }
  return { start: (id, source = 'startup') => run('SessionStart', id, { source }), ask: (id, prompt, more) => run('UserPromptSubmit', id, { prompt, ...more }),
    worker: id => run('SubagentStart', id, { agent_id: 'reader', agent_type: 'reviewer' }) }
}

const inStore = ({ env, root }, action) => {
  const store = openDevWikiStore({ env })
  try { indexRepo(store, root); return action(store) } finally { store.close() }
}
const correction = (over = {}) => ({
  area: 'design', kind: 'decision', title: '영수증 표는 가게별 묶음', readWhen: '영수증 표를 만들거나 고칠 때', note: '영수증 표의 기본 묶음 기준은 가게다.',
  why: '날짜 묶음을 바로잡음', evidence: { kind: 'said', quote: '가게별로 묶어 줘야지' }, userMessage: FIX, ...over,
})
const tally = repo => inStore(repo, store => store.feedback.summary().corrections)

test('바로잡는 말과 앞으로 지킬 것을 정하는 말만 알아보고, 같은 말을 다시 한다는 표현을 가린다', () => {
  const again = ['단추는 오른쪽에 두라니까', '표 제목은 굵게 하라고 했잖아.', '이미 말했지만 색은 하나로 통일해 줘', '확인부터 하라고 몇 번 말했는데 또 빠졌어']
  const said = [FIX, '그건 합계가 아니라 평균이잖아', '왜 자꾸 표를 지우는 거야', '이 표는 가로로 두는 거 아니야?', '앞으로 보고서는 세 줄로 써 줘',
    '표는 그대로 두고 진행해.\n이제부터 시험 기록은 한글로 남겨 주세요', '견적서에는 항상 쪽 번호를 붙여 주세요', '메모 이름은 날짜로 하는 걸로 하자', '"번역" 단추는 맨 끝에 있어야지', t3Envelope('앞으로 보고서는 세 줄로 써 줘')]
  for (const text of again) assert.deepEqual(correctionCue(text), { again: true }, text)
  for (const text of said) assert.deepEqual(correctionCue(text), { again: false }, text)
  for (const text of [PLAIN, '고마워, 잘됐네', '이 표는 왜 비어 있나요?', '왜 이렇게 느려?', '방금 뭐라고 했어', '아까 말했던 게 뭐였지?', '앞으로 남은 일이 뭐야?', '앞으로 어떻게 진행할 거야?', '절대 경로로 바꿔 줘',
    '이번만 세로로 보여 줘야지', '오늘만 파란색으로 하자', '일단 앞으로는 파란색으로 해 줘', '이 단추는 항상 보여', '항상 켜 두는 창을 찾아 줘',
    '만약 앞으로 표를 지우라고 하면 어떻게 돼?', '클로드가 앞으로는 표를 지우지 말라고 하던데', '다른 작업자가 그건 평균이 아니라고 했어',
    '"앞으로 표를 지우지 마"를 영어로 번역해 줘', '"그게 아니야. 앞으로 표를 지우지 마." 이 글을 요약해 줘', '> 앞으로 표를 지우지 마\n이 문장을 요약해 줘', '```\n앞으로 표를 지우지 마\n```\n이 글을 요약해 줘', '', null, `${'가 '.repeat(2100)}앞으로 표를 지우지 마`,
  ]) assert.equal(correctionCue(text), null, String(text).slice(0, 60))
})

test('짧은 기준, 조건에 따른 전환, 역할 분담, 이미 빠뜨린 일도 기록 후보로 살핀다', () => {
  for (const text of [
    '마감 기준 = 남은 시간이 10분이 되는 때', '비용은 남은 예산으로 보고해', '검토 책임자 = 개발팀으로', 'review a = review qa 로',
    '공간이 부족하면 저장 위치를 외장으로 바꾸도록 해 줘', '이제는 교정 담당도 검토에 참여시켜.',
    '초안은 편집부가 하고, 검수는 제작팀으로.', '저장은 이쪽에서 해야 하고. 배포는 저쪽에서 처리하고',
    '계속해서 검토를 변경 내역을 이용해서 진행하자', '시간을 다 쓰면 일반 모드로 돌리고', '그때는 저속으로 전환하고',
    '설치한 곳에서 직접 확인해 봐야지.', '문서도 안 읽고 왜 안 나눠 주냐?', '이 두 개는 사실 같은 거여야 하는데?',
    '방금 준 표도 있는데 안 봤지?', '이전 결정이 있는데 왜 또 새로 묻고 있냐?',
    '총괄이 순서를 정하고 하위는 외주로 해 줘', '인쇄는 두 도 로 해야함. 해상도가 아니라. 해상도도 높이고', '가격이 아니라.',
    '표지는 두꺼운 종이로 해야 함', '목표는 초안을 돌려 보고 그 다음에는 인쇄까지 이어 줘야함.', '원본을 덮어쓰면 안 됨',
  ]) assert.deepEqual(correctionCue(text), { again: false }, text)
  assert.deepEqual(correctionCue('비교하라니깐.'), { again: true })
  for (const text of [
    '완료 기준 = 뭐야?', '면적 = 가로 곱하기 세로', '남은 예산을 알려 줘', '내가 표를 확인해 봐야지',
    '이번만 비용은 잔액으로 보고해', '공간이 부족하면 옮길까?', '내일 회의에 참석시켜', '계속해서 진행해',
    '다른 사람이 회의에 참여하라고 했어', '현재 담당은 누구야?', '시험 결과 아직도 기다리고 있어?',
    '지금 왜 안 되지?', '잘했으니까 좀 쉬자', '일단 설치해서 시험해 봐', '그냥 해', '상태 안 봤지?',
    '채팅에 넣을 글을 번역해 줘. "검토 기준 = 다음 날까지"', '대표가 보고하라고 했대',
    '목표는 뭐야?', '표가 겹치기도 하고 합계는 따로 해 줘', '내일까지 파일로 해야 함', '이번 표지는 두꺼운 종이로 해야 함', '이게 문제가 아니라?', '글이 짧고 제목은 새로 해 줘',
  ]) assert.equal(correctionCue(text), null, text)
})

test('앞으로 지킬 것은 언제부터 얼마나 자주인지와 시키는 말이 함께 있을 때 알아본다', () => {
  for (const text of ['앞으로 보고는 세 줄로', '매번 시험 돌리고 올려', '커밋할 때마다 시험 결과 붙여 줘', '기본은 어두운 화면으로 해 줘', '그렇게 하지 마. 물어보지 말고 바로 해',
    '다음부터는 표부터 보여 줘', '지금부터 답은 존댓말로만', '언제나 원본은 남겨 두고 고쳐', '사진 넣을 때는 설명도 꼭 달아 줘', '이제는 새 창 말고 옆 칸에 열어 줘',
    '큰 사진은 기본으로 접어 둬', '표지는 초록으로 하고 속지는 흰색으로 하자', '한 문단은 다섯 줄 이내로 써', '제목은 열 글자 넘기지 마', '완료 기준은 시험까지 통과한 상태야',
    '매번 묻지 않아도 돼', '색 이름은 우리말로 통일하자', '전에 하기로 한 주간 요약은 그만해도 돼', '지난번에 정한 색 규칙은 취소할게', '아니. 바닥글은 오른쪽 끝이 맞겠어',
    '결과가 아니라 과정을 보여 달라는 거였어', '왜 자꾸 허락 없이 파일을 지워?']) assert.deepEqual(correctionCue(text), { again: false }, text)
})

test('한 번짜리 부탁, 칭찬과 사양, 까닭을 묻는 말에는 바로잡음의 말끝이 있어도 붙이지 않는다', () => {
  for (const text of ['이제 배포하자', '이제 커밋하고 올려 줘', '2번으로 하자', 'A안으로 가자', '첫 번째는 빼고 두 번째로 하자', '깃푸시 해야지', '잘했잖아', '아니, 고마워', '왜 자꾸 멈춰?',
    '왜 자꾸 연결이 끊겨?', '아니야 괜찮아', '아니, 아직 안 끝났어', '아냐 이미 봤어', '아니야, 네 말이 맞아', '이제는 좀 쉬자', '앞으로 두 시간 남았어', '맨 앞으로 가져와 줘', '앞으로 잘 부탁해',
    '항상 켜져 있는 거 맞아?', '매번 새로 받는 파일이 뭐야?', '기본 카드 색이 뭐였지?', '완료 기준은 뭐야', '예시 세 개까지만 보여 줘', '이번 표는 가로로 두는 걸로 하자', '오늘 보고는 짧게 해 줘',
    '열 때마다 멈추는데 고쳐 줘', '볼 때마다 좋네', '서두를 거 아니야', '제가 잘못 봤네요']) assert.equal(correctionCue(text), null, text)
})

for (const [name, engine] of Object.entries(ENGINES)) {
  test(`${name}: 이번 말에 안내가 붙으면 앞의 재알림은 겹치지 않고 다음 말로 미룬다`, () => {
    const { ask } = engine(fixtureRepo())
    assert.match(ask('a', FIX), KEEP)
    const next = ask('a', '앞으로 보고는 세 줄로')
    assert.match(next, KEEP)
    assert.doesNotMatch(next, REMIND)
    assert.match(ask('a', PLAIN), REMIND)
    assert.doesNotMatch(ask('a', PLAIN), REMIND)
  })

  test(`${name}: 답을 인용해 단 댓글과 엔진을 바꾼 직후의 첫 말은 사용자가 쓴 부분만 보고 남길 수 있다`, () => {
    const repo = fixtureRepo()
    const { ask } = engine(repo)
    const answer = '앞으로 영수증은 날짜별로 묶겠습니다.'
    for (const [id, prompt] of [['c', t3Citation([{ text: answer, comment: FIX }])], ['h', t3Handoff(FIX)], ['hc', t3Handoff(t3Citation([{ text: answer, comment: FIX }]))]]) {
      const text = ask(id, prompt)
      assert.match(text, KEEP, id)
      assert.doesNotMatch(text, /assistant_citations|영수증|Context handoff/, id)
    }
    // 인용한 답이나 앞 대화 요약에만 있는 말로는 붙지 않는다.
    for (const prompt of [t3Citation([{ text: answer, comment: '이 줄은 무슨 뜻이야?' }]), t3Citation([{ text: answer }], '[assistant-quote-1] 자세히 알려 줘'), t3Handoff(PLAIN, `[Historical user; user_message; thread=t1; x]\n${FIX}`),
      t3Citation([{ text: answer, comment: FIX }]).slice(0, -3), t3Handoff(`앞말\n\nUser message:\n${FIX}`)]) assert.doesNotMatch(ask('quiet', prompt), /wiki_record_correction/, prompt.slice(0, 60))
    const { id } = inStore(repo, store => store.recordCorrection(correction({ userMessage: t3Citation([{ text: answer, comment: FIX }]) })))
    assert.match(id, /^note\//)
    assert.equal(tally(repo).kept, 1, '댓글로 남긴 것을 그 말이 남은 것으로 센다')
    assert.throws(() => inStore(repo, store => store.recordCorrection(correction({ userMessage: t3Citation([{ text: answer, comment: FIX }]), evidence: { kind: 'said', quote: '날짜별로 묶겠습니다' }, separate: true }))), { code: 'QUOTE_NOT_IN_OWN' })
    for (const part of [FIX, answer]) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, part), false, part)
  })

  test(`${name}: 바로잡으면 그 차례에 남기게 하고, 남기지 않으면 다음 말에서 다시 알린 뒤 쉰다`, () => {
    const repo = fixtureRepo()
    const { ask } = engine(repo)
    const quiet = ask('plain', PLAIN)
    assert.doesNotMatch(quiet, /wiki_record_correction/)
    const first = ask('a', FIX)
    assert.match(first, KEEP)
    assert.doesNotMatch(first, REMIND)
    for (const need of ['wiki_record_correction', 'userMessage', 'said', '이번 한 번만', '묻거나 알리지']) assert.ok(first.includes(need), need)
    const changed = ask('a', PLAIN)
    assert.equal(changed.replace(/^앞서 바로잡아 주신 말이.*\n- \d+\/\d+ \d\d:\d\d에 하신 말 \(turn "[0-9a-f]{16}:\d+"\)\n다음 대화에서도.*\n\n/, ''), quiet)
    assert.equal(ask('a', PLAIN), ask('plain', PLAIN), '그 뒤로는 신호가 없던 대화와 한 글자도 다르지 않다')
    assert.equal(ask('b', PLAIN), quiet, '다른 대화에는 재촉하지 않는다')
    const { said, kept, again } = tally(repo)
    assert.deepEqual([said, kept, again], [1, 0, 0])
    for (const part of [FIX, '가게별로', PLAIN]) assert.equal(bytesContain(repo.env.EGDESK_DATA_DIR, part), false, part)
  })

  test(`${name}: 그 차례에 남겼으면 다시 알리지 않고, 봉투째 온 말도 같은 말로 센다`, () => {
    const repo = fixtureRepo()
    const { ask } = engine(repo)
    assert.match(ask('a', t3Envelope(FIX)), KEEP)
    const { id } = inStore(repo, store => store.recordCorrection(correction()))
    assert.match(id, /^note\//)
    assert.doesNotMatch(ask('a', PLAIN), REMIND)
    const { said, kept, again, byDay } = tally(repo)
    assert.deepEqual([said, kept, again, byDay.length, byDay[0].kept], [1, 1, 0, 1, 1])
  })

  test(`${name}: 다른 엔진에서 남긴 결정이 새 대화의 시작과 이어지는 질문에 사람이 정한 것으로 붙는다`, () => {
    const repo = fixtureRepo()
    const { start, ask } = engine(repo)
    const before = start('empty')
    assert.doesNotMatch(before, /사람이 정한 것/)
    const { id } = inStore(repo, store => store.recordCorrection(correction()))
    const text = start('fresh')
    const expanded = name !== 'Codex'
    assert.ok(text.length <= (expanded ? 9400 : 4900))
    const heading = new RegExp(`## 사람이 정한 것 \\(\\d+/\\d+\\): 영수증 표는 가게별 묶음 \\[${id}, 1판\\]`)
    if (expanded) {
      assert.match(text, heading)
      assert.match(text, /영수증 표의 기본 묶음 기준은 가게다./)
      assert.match(text, /근거: 사람이 한 말/)
    } else {
      assert.match(text, /^사람이 정한 것/m)
      assert.ok(text.includes(`- 영수증 표는 가게별 묶음: 영수증 표의 기본 묶음 기준은 가게다. [${id}]`))
    }
    assert.ok(text.startsWith(before.slice(0, before.indexOf('## '))) && [...before.matchAll(/\[rule\/[\w-]+, /g)].every(([rule]) => text.includes(rule)), '늘 붙는 기준은 빠지지 않는다')
    const page = ask('fresh', '영수증 표 묶음을 고쳐 줘')
    if (expanded) assert.doesNotMatch(page, heading)
    else assert.match(page, heading)
    assert.doesNotMatch(page, /AI 작성 참고 자료|wiki_record_correction/)
  })

  test(`${name}: 늘 지키라고 정한 말은 새 결정이 쌓여도 대화와 하위 작업자의 시작에 전문으로 붙는다`, () => {
    const repo = fixtureRepo()
    const { start, worker } = engine(repo)
    const days = count => new Date(Date.now() - count * 86_400_000).toISOString()
    const userMessage = '확인한 것과 짐작한 것은 항상 나눠서 말해 줘. 달력은 월요일부터 시작하게 해 줘.'
    const topics = ['달력 첫 칸', '지도 축척', '메모 색', '표 여백', '시계 눈금', '글자 굵기', '목록 차례', '창 크기', '그림 설명', '선 굵기']
    const [rule, ...rest] = inStore(repo, store => [
      store.recordCorrection(correction({ kind: 'rule', title: '확인과 짐작을 가른다', readWhen: '무엇이든 답할 때', note: '직접 본 사실과 미루어 여긴 것을 섞지 않는다.', body: '- 보지 못한 것은 보지 못했다고 적는다.',
        userMessage, evidence: { kind: 'said', quote: '항상 나눠서 말해 줘' }, saidAt: days(20) })),
      ...topics.map((title, i) => store.recordCorrection(correction({ title, readWhen: `${title}을 고칠 때`, note: `${title}에 관해 정한 내용을 여기에 길게 풀어 적는다. `.repeat(3).trim(), userMessage, evidence: { kind: 'said', quote: '월요일부터 시작하게' }, saidAt: days(10 - i), separate: true }))),
    ].map(({ id }) => id))
    const full = new RegExp(`## 사람이 정한 것 \\(\\d+/\\d+\\): 확인과 짐작을 가른다 \\[${rule}, 1판\\][^#]*보지 못한 것은 보지 못했다고 적는다`)
    const text = start('fresh')
    assert.match(text, full)
    assert.equal(text.split(rule).length, 2, '목록에 한 번 더 적지 않는다')
    assert.ok(text.includes(rest.at(-1)) && !text.includes(rest[0]), '한 주제의 결정은 최근 것부터 붙는다')
    if (worker) assert.match(worker('fresh'), full)
  })
}

test('인용 댓글로 바로잡아도 중단과 읽기 전용은 그대로이고, 풀린 뒤에 다시 알린다', () => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  ask('p', '작업을 잠시 중단해')
  const held = ask('p', t3Citation([{ text: '앞의 답', comment: `재개해. ${FIX}` }]))
  assert.match(held, /중단/)
  assert.doesNotMatch(held, /wiki_record_correction/)
  assert.match(ask('p', '작업을 재개해'), REMIND)
  for (const more of [{ scheduled: true }, { agent_id: 'child-1' }]) assert.doesNotMatch(ask('q', t3Citation([{ text: '앞의 답', comment: FIX }]), more), /wiki_record_correction/)
})

test('질문 카드의 답은 기록에 남은 물음과 갈라 답만 본다', () => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  const file = path.join(tempDir(), 'rollout.jsonl')
  const card = (...titles) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', arguments: JSON.stringify({ questions: titles.map(title => ({ title, options: ['가', '나'] })) }) } })
  const filler = JSON.stringify({ type: 'event_msg', payload: { text: '가'.repeat(400) } })
  fs.writeFileSync(file, [card('앞으로 보고는 세 줄로 할까요? 정해 주세요.', '표는 항상 가로로 둘게요. 괜찮으세요?'), ...Array(9000).fill(filler), card('다른 물음')].join('\n'))
  assert.ok(fs.statSync(file).size > 9 * 1024 * 1024, '한참 앞에서 물은 카드도 찾는다')
  const asked = (id, prompt) => ask(id, prompt, { transcript_path: file })
  assert.doesNotMatch(asked('q1', '앞으로 보고는 세 줄로 할까요? 정해 주세요.\n네\n\n표는 항상 가로로 둘게요. 괜찮으세요?\n아직 모르겠어요'), KEEP)
  const said = '앞으로 보고는 한 줄로 해 줘'
  assert.match(asked('q2', `앞으로 보고는 세 줄로 할까요? 정해 주세요.\n${said}\n\n표는 항상 가로로 둘게요. 괜찮으세요?\n네`), KEEP)
  inStore(repo, store => store.recordCorrection(correction({ title: '보고 길이', readWhen: '보고할 때', note: '보고는 짧게 한 줄이다.', userMessage: said, evidence: { kind: 'said', quote: '한 줄로 해 줘' } })))
  assert.deepEqual((({ said, kept }) => [said, kept])(tally(repo)), [1, 1])
})

test('화를 내거나 부탁하듯 물어서 거둬도 거두고, 물음과 제안, 남의 말로는 거두지 않으며 무엇을 고쳐 보낼지 알려 준다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const record = async args => { const { data } = await mcp.call('wiki_record_correction', args); return data }
  const kept = correction({ kind: 'rule' })
  let { id } = await record(kept)
  const drop = (userMessage, quote = userMessage) => record(correction({ title: '영수증 묶음 규칙을 거둠', note: '가게별 묶음은 더 지키지 않는다.', why: '사용자가 거두었다',
    userMessage, evidence: { kind: 'said', quote }, directive: { source: 'user', action: 'withdraw', previousId: id } }))
  for (const text of ['영수증 규칙은 이제 없앨까?', '제안: 영수증 규칙을 없애자', '영수증 규칙은 왜 있는 거냐', '“영수증 규칙 없애 줄래?”라고 하던데', '영수증 규칙은 뭐 하는 거냐니까']) {
    const refused = await drop(text)
    assert.deepEqual([refused.ok, refused.code], [false, 'EVIDENCE_REQUIRED'], text)
    assert.match(refused.message, /물음이나 제안.*evidence\.quote/, text)
  }
  // 물은 문장까지 통째로 인용하면 거절하고, 시킨 문장만 고르면 받는다.
  const both = '영수증 규칙이 아직도 있어? 없애'
  assert.equal((await drop(both)).code, 'EVIDENCE_REQUIRED')
  let round = 0
  for (const [text, quote] of [[both, '없애'], ['그 규칙 빼라니까'], ['이제 날짜로 묶어도 된다니까!'], ['영수증 규칙은 지우라니깐?'], ['그 규칙 없애 줄래?'], ['영수증 규칙은 취소해 주시겠어요?'], ['그 규칙 좀 빼 줄 수 있어?'], ['그 규칙은 지워 주면 안 될까요?']]) {
    const gone = await drop(text, quote)
    assert.deepEqual([gone.ok, gone.status, gone.supersedes], [true, 'withdrawn', id], text + JSON.stringify(gone))
    ;({ id } = await record({ ...kept, requestId: `again-${round += 1}` }))
  }
  // "네"만으로는 거두지 못한다. 고칠 것은 인용이 아니라 받은 말이다.
  const agreed = await record(correction({ note: '표의 묶음을 없앤다', userMessage: '네', previousAnswer: '[위키 기록 확인] 표의 묶음을 없앤다', evidence: { kind: 'said', quote: '네' }, directive: { source: 'user', action: 'withdraw', previousId: id } }))
  assert.deepEqual([agreed.ok, agreed.code], [false, 'EVIDENCE_REQUIRED'])
  assert.match(agreed.message, /동의/)
})

test('정한 것을 거두면 그 쪽이 닫혀 다음 대화에 붙지 않고, 뒤에 한 말이 있으면 거두지 못한다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const record = async args => { const { data } = await mcp.call('wiki_record_correction', args); return data }
  const drop = (previousId, over = {}) => correction({ title: '영수증 묶음 규칙을 거둠', note: '가게별 묶음은 더 지키지 않는다.', why: '사용자가 거두었다',
    userMessage: '아까 정한 영수증 묶음은 취소할게', evidence: { kind: 'said', quote: '묶음은 취소할게' }, directive: { source: 'user', action: 'withdraw', previousId }, ...over })
  const first = await record(correction())
  const { start, ask } = ENGINES.Codex(repo)
  assert.ok(start('before').includes(first.id))
  assert.match(ask('w', '아까 정한 영수증 묶음은 취소할게'), KEEP)

  assert.equal((await record(drop(first.id, { userMessage: '아까 정한 영수증 묶음은 취소할까?', evidence: { kind: 'said', quote: '묶음은 취소할까' } }))).code, 'EVIDENCE_REQUIRED', '물음으로는 거두지 못한다')
  assert.equal((await record(drop(first.id, { userMessage: undefined }))).code, 'EVIDENCE_REQUIRED')
  assert.deepEqual((({ code, details }) => [code, details.id])(await record(drop(first.id, { saidAt: '2020-01-01T00:00:00Z' }))), ['CONFLICT', first.id])

  const gone = await record(drop(first.id))
  assert.deepEqual([gone.ok, gone.status, gone.supersedes], [true, 'withdrawn', first.id], JSON.stringify(gone))
  assert.deepEqual((({ status, id }) => [status, id])(await record(drop(first.id))), ['withdrawn', gone.id], '같은 요청을 다시 보내도 한 번이다')
  assert.equal((await record(drop(first.id, { why: '다시 거둠' }))).code, 'CONFLICT')
  const after = start('after')
  for (const id of [first.id, gone.id]) assert.equal(after.includes(id), false, id)
  assert.doesNotMatch(ask('after', '영수증 표 묶음을 고쳐 줘'), /영수증 표는 가게별 묶음/)
  assert.equal(tally(repo).kept, 2)

  // 쪽에 걸린 정정도 거둘 수 있고, 식별자가 있는 지시와 말로 확인되지 않은 메모는 이 길로 거두지 못한다.
  ask('w', correction().userMessage)
  const fix = await record(correction({ targetId: 'concept/ontology', separate: true }))
  assert.deepEqual((({ status, supersedes, corrects }) => [status, supersedes, corrects])(await record(drop(fix.id, { targetId: 'concept/ontology' }))), ['withdrawn', fix.id, 'concept/ontology'])
  assert.deepEqual(inStore(repo, store => store.pendingFor('concept/ontology')), [])
  const memo = await record({ ...correction({ title: '메모', evidence: { kind: 'code', path: 'AGENTS.md' } }), userMessage: undefined })
  assert.equal((await record(drop(memo.id, { saidAt: new Date().toISOString() }))).code, 'INVALID_INPUT')
})

test('이번만, 질문, 인용, 다른 AI의 말, 예약과 알림, 하위 작업자의 말에는 남기라는 글을 붙이지 않는다', () => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  const other = '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\n' + FIX
  for (const [text, more] of [['이번만 가게별로 묶어 줘야지'], ['앞으로 할 일이 뭐야?'], [`"${FIX}"`], [`> ${FIX}`], [other], [`[15분 점검 예약] ${FIX}`], [`다른 작업자: ${FIX}`],
    [`[T3 Code: scheduled task "점검" sent this prompt, not the user typing in this chat.]\n${FIX}`], [FIX, { agent_id: 'child-1' }], [FIX, { scheduled: true }]]) {
    assert.doesNotMatch(ask('quiet', text, more), /wiki_record_correction/, text)
  }
  assert.doesNotMatch(ask('quiet', PLAIN), REMIND)
  assert.equal(tally(repo).said, 0)
})

test('작업을 멈췄거나 읽기 전용이면 재촉하지 않고, 풀린 뒤 다음 말에서 알린다', () => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  ask('p', '작업을 잠시 중단해')
  assert.doesNotMatch(ask('p', FIX), /wiki_record_correction/)
  assert.match(ask('p', '작업을 재개해'), REMIND)
  assert.equal(tally(repo).said, 1)
})

test('결정 모델이 켜져 있으면 그 판정을 그대로 쓰고, 남지 않은 말은 똑같이 한 번 다시 알린다', async t => {
  const repo = fixtureRepo()
  const bridge = await decisionBridge(t, { answer: body => decisionAnswers(body, { weights: { fix_turn: { yes: 0.9 } } }) })
  const ask = (prompt, on = true) => hookRunner({ ...repo.env, ...(on ? bridge.env : {}) }, repo.root).async('UserPromptSubmit', {
    session_id: 'm', prompt, transcript_path: transcript(tempDir(), [['user', PLAIN], ['assistant', '날짜로 묶었습니다.']]) })
  const text = await ask('묶음은 가게 쪽이 맞겠어요')
  assert.match(text, /이 말은 바로잡음이거나 앞으로도 지킬 말로 보여요/)
  assert.doesNotMatch(text, KEEP)
  assert.match(await ask(PLAIN, false), REMIND)
  assert.equal(tally(repo).said, 1)
})

test('같은 뜻은 쌓지 않고 확인하거나 그 쪽을 고치며, 다른 이야기만 새로 남긴다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const record = args => mcp.call('wiki_record_correction', args)
  const first = (await record(correction())).data
  const retold = '영수증은 가게별로 보여 달라니까'
  const same = correction({ title: '영수증을 가게별로 묶기', note: '영수증은 가게를 기준으로 나눈다.', userMessage: retold, evidence: { kind: 'said', quote: '보여 달라니까' } })
  ENGINES.Codex(repo).ask('later', retold)

  const refused = await record(same)
  assert.deepEqual([refused.isError, refused.data.code], [true, 'SIMILAR_EXISTS'])
  assert.deepEqual(refused.data.details.similar.map(({ id, rev, title }) => [id, rev, title]), [[first.id, 1, '영수증 표는 가게별 묶음']])
  for (const way of ['sameAs', 'targetId', 'separate']) assert.ok(refused.data.message.includes(way), way)

  const confirmed = await record({ ...same, sameAs: first.id })
  assert.deepEqual([confirmed.isError, confirmed.data.status, confirmed.data.id, confirmed.data.rev], [false, 'confirmed', first.id, 1])
  assert.deepEqual((({ said, kept, again }) => [said, kept, again])(tally(repo)), [2, 2, 1])
  assert.equal((await record({ ...same, sameAs: 'rule/surface-css' })).data.code, 'INVALID_INPUT', '사람이 말로 정한 쪽만 확인한다')
  assert.equal((await record({ ...same, sameAs: first.id, userMessage: '다른 말' })).data.code, 'QUOTE_NOT_IN_OWN', '확인도 원문을 대조한다')

  const edited = await record(correction({ targetId: first.id, baseRev: 1, note: '영수증 표는 가게별로 묶고 그 안에서 날짜순으로 둔다.', userMessage: '묶은 다음에는 날짜순이 맞아', evidence: { kind: 'said', quote: '날짜순이 맞아' } }))
  assert.deepEqual([edited.data.status, edited.data.id, edited.data.rev], ['updated', first.id, 2])
  const apart = await record({ ...same, separate: true })
  assert.deepEqual([apart.data.status, apart.data.id === first.id], ['saved', false])
  assert.equal(inStore(repo, store => store.listPages().filter(page => page.id.startsWith('note/')).length), 2)
})

test('같은 화면이나 작업을 가리킬 뿐인 새 결정은 한 번에 남고, 앞서 정한 것을 바꾸는 말은 제목이 달라도 그 쪽을 알려 준다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const say = async (userMessage, title, readWhen, note, more) => (await mcp.call('wiki_record_correction', correction({ title, readWhen, note, userMessage, evidence: { kind: 'said', quote: userMessage }, ...more }))).data
  const look = await say('화면은 네가 직접 눌러 보고 확인해', '화면은 AI가 직접 써 보고 확인한다', '화면, 카드, 단추, 글자, 여백, 색을 고친 뒤 확인하거나 UI/UX 시험을 짤 때', '자동 시험 통과로 끝내지 않고 AI가 직접 화면을 띄워 눌러 보고 눈으로 본다.')
  const work = await say('하위 작업은 클로드로 넓게 돌려', '메인 세션이 지휘하고 하위 작업은 클로드로', '작업을 맡길 모델이나 작업자를 고를 때', '메인 세션이 지휘를 맡고, 하위 작업은 클로드로 넓게 돌린다.')
  const key = await say('API 열쇠는 이지데스크에만 둬', 'API 열쇠는 이지데스크, 구독은 T3', 'T3와 이지데스크를 잇거나, 모델을 부르는 길과 로그인을 정할 때', 'API 열쇠는 이지데스크에만 두고, 구독은 T3 Code가 맡는다.')
  assert.deepEqual([look, work, key].map(item => item.status), ['saved', 'saved', 'saved'])

  for (const [userMessage, title, readWhen, note] of [
    ['카드 상단 바 단추는 셋까지', '카드 상단 바의 단추 수', '카드 상단 바에 단추를 더하거나 뺄 때', '카드 상단 바에 두는 단추는 세 개까지다.'],
    ['카드를 지울 때 되돌리기를 꼭 보여 줘', '카드를 지운 뒤의 되돌리기', '카드를 지우는 단추를 만들거나 고칠 때', '카드를 지우면 되돌리는 길을 보인다.'],
    ['작업자 이름은 과일로 지어', '작업자의 이름', '새 작업자를 띄울 때', '작업자의 이름은 과일 이름으로 짓는다.'],
  ]) assert.equal((await say(userMessage, title, readWhen, note)).status, 'saved', userMessage)

  for (const [id, userMessage, title, readWhen, note] of [
    [look.id, '화면 확인은 내가 할게', '화면 확인은 사용자가 한다', '화면을 고친 뒤 확인할 때', '화면은 사용자가 직접 본다.'],
    [work.id, '하위 작업은 이제 코덱스로 맡겨', '작업을 맡길 엔진', '하위 작업을 맡길 때', 'Codex에게 맡긴다.'],
    [key.id, 'API 키는 이제 환경변수에 둬', 'API 키를 두는 자리', 'API 키를 다룰 때', '환경변수에 둔다.'],
  ]) {
    const { code, message, details } = await say(userMessage, title, readWhen, note)
    assert.deepEqual([code, details?.similar.some(page => page.id === id)], ['SIMILAR_EXISTS', true], userMessage)
    assert.match(message, /^아직 남지 않았어요\. 다른 이야기면 [^.]*separate/, '첫마디만 읽어도 말이 사라지지 않는 길을 안다')
  }
})

test('여러 가지를 정한 결정에서 하나만 바꾸면 나머지 줄이 말없이 사라지지 않고, 안내만 보고 두 번 만에 고쳐진다', async t => {
  const repo = fixtureRepo()
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  const record = args => mcp.call('wiki_record_correction', args)
  const body = async id => (await mcp.call('wiki_get', { ids: [id] })).data.pages[0].body
  const kept = '- 합계는 맨 아래에 둔다.\n- 날짜는 늦은 것부터 놓는다.'
  const first = (await record(correction({ body: kept }))).data
  const change = correction({ title: '영수증 표는 지점별 묶음', note: '영수증 표의 기본 묶음 기준은 지점이다.', userMessage: '영수증은 이제 가게 말고 지점별로 묶어 줘', evidence: { kind: 'said', quote: '지점별로 묶어 줘' } })

  const similar = (await record(change)).data
  assert.equal(similar.code, 'SIMILAR_EXISTS')
  assert.deepEqual(similar.details.similar.map(page => [page.id, page.body]), [[first.id, kept]], '요지 말고 더 적힌 것도 보인다')
  assert.match(similar.message, /그대로인 것.*body/)

  const short = (await record({ ...change, targetId: first.id, baseRev: 1 })).data
  assert.deepEqual([short.code, short.details.id, short.details.currentRev], ['UNEXPLAINED_OMISSION', first.id, 1])
  assert.ok(short.details.currentBody.includes(kept))
  assert.match(short.message, /body/)
  assert.ok((await body(first.id)).includes(kept), '거절된 글은 원래 결정을 건드리지 않는다')

  const edited = (await record({ ...change, targetId: first.id, baseRev: 1, body: kept })).data
  assert.deepEqual([edited.status, edited.rev], ['updated', 2])
  assert.match(await body(first.id), /지점이다\.\n\n- 합계는 맨 아래에 둔다\.\n- 날짜는 늦은 것부터 놓는다\./)

  const only = { ...change, targetId: first.id, baseRev: 2, note: '영수증 표는 묶지 않는다.', userMessage: '영수증은 묶지 말고 다 풀어서 보여 줘', evidence: { kind: 'said', quote: '다 풀어서 보여 줘' } }
  assert.equal((await record({ ...only, body: only.note })).data.status, 'updated', '남길 것이 없다고 밝히면 그대로 고친다')
  assert.doesNotMatch(await body(first.id), /합계는|날짜는/)

  // 정리 담당이 고친 쪽은 요지와 본문을 따로 쓴다. 본문에 까닭 줄이 없어도 똑같이 지킨다.
  inStore(repo, store => {
    const said = { ...only, baseRev: 3, saidAt: new Date().toISOString() }
    const staged = store.recordCorrection(said, { fromT3: true, staged: true })
    store.applyCorrections({ targetId: first.id, baseRev: 3, applies: [staged.id], note: '영수증은 풀어서 보인다.', body: `- 영수증은 하나씩 보인다.\n${kept}`, why: '말한 대로 고침' }, { fromT3: true })
    assert.throws(() => store.recordCorrection({ ...only, baseRev: 4 }), error => error.code === 'UNEXPLAINED_OMISSION' && error.details.currentBody.includes(kept))
  })
})

test('늘 지키라고 정한 규칙을 사람이 바꾸면 그 자리에서 바뀌어, 새 대화의 시작에 옛 규칙과 함께 붙지 않는다', () => {
  const repo = fixtureRepo()
  const rule = { kind: 'rule', title: '보고의 길이', readWhen: '무엇이든 알릴 때', why: '사람이 정했다' }
  const { first, open } = inStore(repo, store => ({ open: store.listPages().filter(page => page.corrects).length,
    first: store.recordCorrection(correction({ ...rule, note: '알리는 글은 3줄 안에 쓴다.', userMessage: '앞으로 보고는 무조건 세 줄로 써', evidence: { kind: 'said', quote: '무조건 세 줄로' } })) }))
  const start = (name, when) => ENGINES[name](repo).start(`${when}-${name}`)
  for (const name of Object.keys(ENGINES)) assert.match(start(name, 'before'), /3줄 안에 쓴다/, name)

  // 바꾸는 말에는 "앞으로"가 없어 AI가 규칙이 아니라 결정으로 적기 쉽다. 그래도 늘 붙던 것은 계속 늘 붙는다.
  const changed = inStore(repo, store => store.recordCorrection(correction({ ...rule, kind: 'decision', targetId: first.id, baseRev: 1, note: '알리는 글은 5줄 안에 쓴다.', userMessage: '세 줄은 짧아. 다섯 줄로 해', evidence: { kind: 'said', quote: '다섯 줄로 해' } })))
  assert.deepEqual([changed.status, changed.id, changed.rev], ['updated', first.id, 2])
  for (const name of Object.keys(ENGINES)) {
    const text = start(name, 'after')
    assert.match(text, /## 사람이 정한 것 \([^)]*\): 보고의 길이[^\n]*2판\]\n알리는 글은 5줄 안에 쓴다/, name)
    assert.doesNotMatch(text, /3줄 안에 쓴다/, name)
  }
  inStore(repo, store => {
    assert.equal(store.getPage(first.id).kind, 'rule')
    const guess = store.recordCorrection(correction({ ...rule, targetId: first.id, baseRev: 2, note: '알리는 글은 9줄 안에 쓴다.', userMessage: undefined, evidence: { kind: 'code', path: 'src/report.mjs' } }))
    assert.deepEqual([guess.status, store.getPage(first.id).rev], ['pending', 2], '사람의 말이 아니면 규칙은 그대로다')
    assert.equal(store.listPages().filter(page => page.corrects).length, open + 1)
  })
})

test('끝을 정해 잠시 바꾼 결정은 새 대화의 시작에 지금 따를 말로 보이고, 끝나면 본래 결정으로 돌아간다고 알린다', () => {
  const told = (first, until, over) => correction({ targetId: first.id, baseRev: 1, note: '영수증 표는 지점을 기준으로 묶는다.', userMessage: `${until.toISOString().replace(/\.\d+Z$/, 'Z')}까지만 영수증은 지점별로 묶어 줘`, evidence: { kind: 'said', quote: '지점별로 묶어 줘' }, ...over })
  const open = fixtureRepo()
  const fix = inStore(open, store => {
    const first = store.recordCorrection(correction({ saidAt: new Date(Date.now() - 9 * 86_400_000).toISOString() }))
    for (let i = 1; i <= 12; i += 1) store.recordCorrection(correction({ title: `그 뒤에 정한 것 ${i}`, readWhen: `${i}번째 일을 할 때`, note: `${i}번째 일은 ${'빠짐없이 '.repeat(12)}한다.`, separate: true, saidAt: new Date(Date.now() - i * 3_600_000).toISOString() }))
    return { first, ...store.recordCorrection(told(first, new Date(Date.now() + 3_600_000))) }
  })
  assert.deepEqual([fix.status, fix.corrects], ['pending', fix.first.id])
  for (const [name, engine] of Object.entries(ENGINES)) {
    const text = engine(open).start(`limited-${name}`)
    const [now, before] = [text.indexOf('지점을 기준으로 묶는다'), text.indexOf('기본 묶음 기준은 가게다')]
    assert.ok(now >= 0, `${name}: 나중에 한 말이 글로 붙는다`)
    assert.ok(before < 0 || now < before, `${name}: 나중에 한 말이 앞에 온다`)
    assert.match(text, /KST까지/, name)
  }

  // 그 쪽에 더한 지시는 제한 하나다. 결정을 갈아 끼운 말로 읽지 않는다.
  const extra = fixtureRepo()
  inStore(extra, store => {
    const { id } = store.recordCorrection(correction())
    const said = '영수증 표에는 광고를 넣지 마'
    store.recordCorrection(correction({ targetId: id, title: '영수증 표의 광고', note: '광고 칸을 두지 않는다.', userMessage: said, evidence: { kind: 'said', quote: '광고를 넣지 마' }, saidAt: new Date(Date.now() - 1000).toISOString(),
      directive: { source: 'user', action: 'set', issuer: 'owner', authority: 'owner', subject: 'receipt-table', purpose: 'ads', scope: 'repo', constraint: 'no-ads' } }))
  })
  for (const [name, engine] of Object.entries(ENGINES)) {
    const text = engine(extra).start(`extra-${name}`)
    assert.match(text, /기본 묶음 기준은 가게다/, name)
    assert.doesNotMatch(text, /지금은 광고 칸|그 앞에는/, name)
  }

  const done = fixtureRepo()
  const past = Date.now() - 120_000
  const store = openDevWikiStore({ env: done.env, now: () => past })
  indexRepo(store, done.root)
  const first = store.recordCorrection(correction())
  const page = store.getPage(store.recordCorrection(told(first, new Date(past + 60_000))).id)
  for (const name of Object.keys(ENGINES)) store.deliver({ sessionId: `ended-${name}`, items: [{ key: page.id, rev: page.rev, page }] })
  store.close()
  for (const [name, engine] of Object.entries(ENGINES)) {
    assert.match(engine(done).ask(`ended-${name}`, '그 부분은 이어서 해 줘'), new RegExp(`적용 기간이 끝났어요\\. [^\n]*본래[^\n]*기본 묶음 기준은 가게다[^\n]*${first.id}`), name)
  }
})

test('사람이 정한 결정에 달린 정정을 사람의 말로 확인해 옮겨도, 그 결정은 사람이 정한 것으로 새 대화의 시작에 남는다', () => {
  const repo = fixtureRepo()
  const starts = when => Object.entries(ENGINES).map(([name, engine]) => engine(repo).start(`${when}-${name}`))
  const first = inStore(repo, store => store.recordCorrection(correction()))
  const told = { title: '영수증 표의 묶음', note: '영수증 표는 지점을 기준으로 묶는다.' }
  inStore(repo, store => {
    // AI가 코드에서 본 것은 정정으로만 달린다. 사람이 그렇게 바꾸라고 하면 AI는 그 정정을 확인해 옮긴다.
    const fix = store.recordCorrection(correction({ ...told, targetId: first.id, baseRev: 1, userMessage: undefined, evidence: { kind: 'code', path: 'src/receipts.mjs' } }))
    assert.equal(fix.status, 'pending')
    store.recordCorrection(correction({ ...told, targetId: fix.id, baseRev: 1, userMessage: '그래 지점별로 바꿔', evidence: { kind: 'said', quote: '지점별로 바꿔' } }))
    assert.equal(store.applyCorrections({ targetId: first.id, baseRev: 1, applies: [fix.id], note: told.note, body: `- ${told.note}`, why: '사람이 바꿨다' }).status, 'applied')
    assert.match(labelOf(store.getPage(first.id)), /^사람이 정한 것/)
  })
  for (const text of starts('applied')) assert.ok(text.includes(first.id) && /지점을 기준으로 묶는다/.test(text), text.slice(-400))
  const again = inStore(repo, store => store.recordCorrection(correction({ ...told, targetId: first.id, baseRev: 2, note: '영수증 표는 달을 기준으로 묶는다.', userMessage: '이제 달별로 묶어', evidence: { kind: 'said', quote: '달별로 묶어' } })))
  assert.deepEqual([again.status, again.rev], ['updated', 3], '다음에 사람이 또 바꾸면 그 자리에서 바뀐다')
})

test('이미 정한 것을 사람이 다시 말하면 말한 때가 새로 되어, 세 엔진의 다음 대화 시작에 다시 붙는다', () => {
  const repo = fixtureRepo()
  const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString()
  const decide = (thing, more) => correction({ title: `${thing} 표의 묶음`, readWhen: `${thing} 표를 만들 때`, note: `${thing} 표는 가게를 기준으로 나누고, 같은 가게 안에서는 날짜가 늦은 것부터 위에 놓는다.`,
    userMessage: `${thing} 표는 가게별로 묶어 줘야지`, separate: true, ...more })
  const things = ['영수증', '견적서', '송장', '계약서', '명세서', '확인서', '신청서', '보고서', '일지', '장부', '전표', '대장']
  const first = inStore(repo, store => things.map((thing, i) => store.recordCorrection(decide(thing, { saidAt: daysAgo(20 - i) })))[0])
  const starts = when => Object.entries(ENGINES).map(([name, engine]) => [name, engine(repo).start(`${when}-${name}`).includes(first.id)])
  assert.deepEqual(starts('before'), Object.keys(ENGINES).map(name => [name, false]), '나중에 정한 것에 밀려 있다')

  const again = decide('영수증', { separate: undefined, sameAs: first.id, userMessage: '영수증 표는 가게별로 묶어 달라니까', evidence: { kind: 'said', quote: '묶어 달라니까' } })
  const said = daysAgo(1)
  inStore(repo, store => {
    assert.deepEqual(store.recordCorrection({ ...again, saidAt: said }), { status: 'confirmed', id: first.id, rev: 1 })
    assert.equal(store.getPage(first.id).saidAt, said)
    store.recordCorrection({ ...again, saidAt: daysAgo(10) })
    assert.equal(store.getPage(first.id).saidAt, said, '뒤늦게 옮긴 앞의 말은 때를 되돌리지 않는다')
  })
  assert.deepEqual(starts('after'), Object.keys(ENGINES).map(name => [name, true]))

  for (const end of ['', '-wal', '-shm']) fs.rmSync(storagePaths(repo.env).indexPath + end, { force: true })
  assert.equal(inStore(repo, store => store.getPage(first.id).saidAt), said, '보조 색인을 새로 만들어도 남는다')
})

test('원래 쪽에 이미 옮겨 적은 결정도 같은 뜻이면 확인만 한다', () => {
  const repo = fixtureRepo()
  inStore(repo, store => {
    const fix = store.recordCorrection(correction({ targetId: 'concept/ontology' }))
    const { rev } = store.applyCorrections({ targetId: 'concept/ontology', baseRev: store.getPage('concept/ontology').rev, applies: [fix.id], title: '영수증 표는 가게별 묶음', note: '가게별로 묶는다.', body: '- 가게별로 묶는다.', why: '정정을 옮김' })
    const again = correction({ title: '가게별 영수증 표', note: '영수증은 가게를 기준으로 나눈다.' })
    assert.throws(() => store.recordCorrection(again), error => { assert.deepEqual([error.code, error.details.similar[0].id], ['SIMILAR_EXISTS', 'concept/ontology']); return true })
    assert.deepEqual(store.recordCorrection({ ...again, sameAs: 'concept/ontology' }), { status: 'confirmed', id: 'concept/ontology', rev })
    assert.equal(store.getPage('concept/ontology').rev, rev)
  })
})

test('확인된 정정이 걸린 쪽은 독립 T3 작업자에게도 정정과 함께 붙는다', () => {
  const repo = fixtureRepo()
  const { id } = inStore(repo, store => store.recordCorrection(correction({
    targetId: 'concept/ontology', title: '온톨로지 묶음은 가게별', readWhen: '온톨로지 문서를 고칠 때', note: '온톨로지 예시는 가게별로 묶는다.',
  })))
  const { ask } = ENGINES.Codex(repo)
  const text = ask('worker', '[T3 Code: the agent in T3 thread "mcp:test" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n온톨로지 스키마 문서를 고쳐라')
  assert.match(text, /\[concept\/ontology, \d+판\]/)
  assert.ok(text.includes(`[${id}, 1판]`))
  assert.doesNotMatch(text, /wiki_record_correction/)
})

test('남긴 말만 남은 것으로 센다. 첫마디가 같은 다른 말이나, 훅이 놓쳤지만 AI가 남긴 말도 맞게 센다', () => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  ask('a', '아니. 머리글은 왼쪽에 두는 거 아니야?')
  const later = '아니. 바닥글은 오른쪽 끝이 맞겠어'
  inStore(repo, store => {
    store.recordCorrection(correction({ title: '바닥글 자리', readWhen: '바닥글을 고칠 때', note: '바닥글은 오른쪽 끝에 둔다.', userMessage: `앞말이에요.\n${later}`, evidence: { kind: 'said', quote: '끝이 맞겠어' } }))
    store.recordCorrection(correction({ title: '바닥글 간격', readWhen: '간격을 고칠 때', note: '간격은 넓게 둔다.', userMessage: later, evidence: { kind: 'said', quote: '끝이 맞겠어' }, separate: true }))
    const { said, kept } = store.feedback.summary().corrections
    assert.deepEqual([said, kept], [2, 1])
  })
  assert.match(ask('a', PLAIN), REMIND)
})

test('사람의 말로 확인되지 않은 메모는 여전히 AI 참고 자료이고 시작 글에 오르지 않는다', () => {
  const repo = fixtureRepo()
  inStore(repo, store => {
    const { id } = store.recordCorrection({ ...correction({ evidence: { kind: 'code', path: 'AGENTS.md' } }), userMessage: undefined })
    assert.equal(labelOf(store.getPage(id)), 'AI 작성 참고 자료')
  })
  assert.doesNotMatch(ENGINES.Codex(repo).start('x'), /사람이 정한 것|영수증/)
  assert.equal(tally(repo).said, 0)
})

test('doctor와 wiki_sync는 바로잡은 말, 남은 수, 다시 하신 수를 날짜별로 원문 없이 보인다', async t => {
  const repo = fixtureRepo()
  const { ask } = ENGINES.Codex(repo)
  ask('a', FIX)
  ask('b', '단추는 오른쪽에 두라니까')
  const mcp = mcpClient(t, { env: repo.env, cwd: repo.root })
  await mcp.call('wiki_record_correction', correction())
  const { corrections } = (await mcp.call('wiki_sync', {})).data.feedback
  assert.deepEqual([corrections.said, corrections.kept, corrections.again], [2, 1, 1])
  assert.match(corrections.byDay[0].date, /^\d{4}-\d{2}-\d{2}$/)
  assert.deepEqual(corrections.byDay.map(({ date: _, ...day }) => day), [{ said: 2, kept: 1, again: 1 }])
  const doctor = args => spawnSync(WRAPPER, ['doctor', ...args], { cwd: repo.root, env: repo.env, encoding: 'utf8' }).stdout
  assert.deepEqual(JSON.parse(doctor(['--json'])).feedback.corrections, corrections)
  const plain = doctor([])
  assert.match(plain, /바로잡거나 앞으로 지킬 것을 정한 말 \(14일\) 2번 가운데 1번 위키에 남음, 같은 말을 다시 함 1번/)
  assert.ok(plain.includes(`${corrections.byDay[0].date} · 2번, 남음 1번, 다시 함 1번`))
  for (const part of [FIX, '두라니까']) assert.equal(plain.includes(part) || bytesContain(repo.env.EGDESK_DATA_DIR, part), false)
})
