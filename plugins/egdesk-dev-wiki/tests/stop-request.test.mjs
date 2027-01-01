// 사람이 멈추라고 한 뜻을 지키는지 본다. 말은 모두 새로 지었다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { RESUMED, STOPPED } from '../src/conversation.mjs'
import { asksForWords, heldBy, partlyHeld, passesOn, standingLimits, startsWork } from '../src/stop-request.mjs'

const work = '가져오기 화면을 고치고 검증까지 끝내 줘'
const each = (list, expected, before = [work]) => {
  for (const said of list) assert.equal(heldBy([said, ...before]), expected, JSON.stringify(said))
}

test('멈추거나 미루거나 놓아두라는 말은 앞서 시킨 일을 세운다', () => each([
  '여기서 멈춰 줘', '잠깐 멈춰 있어', '일단 중단', '작업 중지해 주세요', '그만해', '그만 좀 해', '이제 그만 고쳐', '오늘은 여기까지 하자', '이쯤에서 마무리하자',
  '좋아, 거기까지만 해', '잠시 보류하자', '기다려 줘', '잠깐만', '나머지는 내일 다시 하자', '이건 나중에 하자', '더 고치지 마', '이제 건드리지 말아 줘',
  '고치지 말고 기다려', '아직 바꾸지 말고 방법을 설명해 줘', '더는 안 해도 돼', '필요 없어', '나머지는 내가 직접 할게', '그대로 둬', '내버려 둬', '오늘은 이만 자자', '멈춰 줄래?', '이제 그만해 줄 수 있어?',
  '왜 자꾸 이어서 하는 거야?', '멈추라고 했는데 왜 계속해?', '왜 아직도 안 멈춰?', '그만하라고 했잖아', '색은 마음에 들어. 여기까지.', 'stop here please', 'Hold on', "OK, that's enough for today", 'leave it as is', "don't continue",
], 'stopped'))

test('하던 일을 통째로 세웠으면 커밋이나 다른 부탁이 이어져도 하던 일을 잇지 않는다', () => {
  each([
    '일단 여기까지. 푸시할 것은 푸시하자', '여기서 멈추고 커밋해 줘', '그만하고 지금까지 한 것만 커밋해 줘', '오늘은 여기까지 하고 인계 문서 써 줘', '작업 중단. 바꾼 것은 저장해 둬',
    '나머지는 내가 할게. 커밋해 줘', '더 고치지 말고 커밋해 줘', '커밋하고 끝내자', '하던 거 멈추고 표부터 고쳐 줘', '일단 멈추고 내가 확인하면 그때 계속해', '여기까지 하고 내일 이어서 하자',
    'stop here and commit', 'pause for now, then push what you have', 'stop here and continue tomorrow',
    '새 담당이 이어받습니다. 지금 멈추고 5분 안에 넘겨 주세요.\n1. 고친 것을 커밋합니다.\n2. 띄운 시험을 끝냅니다.\n3. 남은 것을 적습니다.\n시험은 새로 돌리세요',
  ], 'stopped')
  each(['커밋해 줘', '푸시하자', '정리해서 적어 줘'], 'stopped', ['여기서 멈춰 줘', work])
  each(['여기까지 하고 다음 작업 진행해 줘', '일단 멈춰. 아니다 계속해', '취소. 다시 해 줘', '잠깐 멈췄다가 이어서 해 줘'], null)
})

test('읽거나 들려만 달라는 말에는 그 답으로 끝낸다', () => each([
  '고치지 말고 원인만 알려 줘', '계획만 먼저 보여 줘', '읽기만 해 줘', '설계안만 적어 줘', '먼저 결과부터 보고해 줘', '커밋만 해 줘',
], 'answerOnly'))

test('멈춤을 말하지만 멈추라는 뜻이 아닌 말에는 하던 대로 살핀다', () => each([
  work, '멈추지 말고 끝까지 해 줘', '중단하지 마', '왜 멈췄어? 계속해', '왜 또 멈춰?', '누가 멈추라고 했어?', '멈추라고 한 적 없는데', '내가 언제 그만하라고 했어', '그만 물어보고 이어서 해 줘', '색은 그만 바꾸고 표를 고쳐 줘', '정지 단추가 안 눌리는 것을 고쳐 줘', '대기 화면도 만들어 줘',
  '취소 단추를 넣어 줘', '기다리는 동안 표도 고쳐 줘', '여기까지는 좋아. 이제 표를 고쳐 줘', '어디까지 했어?', '왜 아직 안 끝났어?', '표가 안 보여', '좋아', '응',
  "don't stop, keep going", 'please continue', '이 글꼴 말고 다른 글꼴로 바꿔 줘', '왜 멈추고 있었어', '확인은 그만하고 구현해 줘', '확인만 하지 말고 구현해', '계획만 세우고 바로 고쳐 줘',
  '보관함은 만들지 말자. 그냥 완전 삭제로', '혼자 만들지 말고 참고할 것을 보면서 하라고 한 거였어', '너무 걱정하지 마', '함부로 지우지 마', '배포는 하지 말고 화면만 고쳐 줘',
  '로그인은 내가 할게. 표를 고쳐 줘', '잠깐, 표가 깨졌어. 고쳐 줘', '나 이제 자러 갈게',
], null))

test('긴 글의 가운데에 든 멈춤은 일의 내용이지 멈추라는 말이 아니다', () => {
  const steps = ['표를 읽습니다.', '이름을 맞춥니다.', '값을 채웁니다.', '화면을 봅니다.', '움직이는 동안에는 그림자 효과를 멈추고 값만 바꿉니다.', '적용에 실패하면 대기하세요.', '표를 다시 읽습니다.', '빈 칸을 셉니다.', '색을 맞춥니다.', '결과를 적습니다.']
  each([steps.join('\n')], null)
  each([[...steps, '이제 그만'].join('\n'), ['작업 중단.', ...steps].join('\n')], 'stopped')
})

test('시각을 정해 멈추라고 한 말은 그 시각부터 멈춤이다', () => {
  const at = time => Date.parse(`2026-12-30T${time}:00+09:00`)
  const said = ['오전 6시에는 무조건 작업 중지', work]
  for (const time of ['01:00', '05:59', '22:00']) assert.equal(heldBy(said, at(time)), null, time)
  for (const time of ['06:00', '09:30']) assert.equal(heldBy(said, at(time)), 'stopped', time)
})

test('멈춘 뜻은 다시 시킬 때까지 이어진다', () => {
  const stopped = ['여기서 멈춰 줘', work]
  each(['어디까지 했어?', '고마워', '남은 것을 정리해서 알려 줘', '왜 그렇게 했는지 설명해 줘', '지금 뭐 고치고 있었어?', '옮기면서 뭐가 깨졌어?', '지금 만들고 있는 게 뭔지 알려 줘'], 'stopped', stopped)
  each(['이제 이어서 해 줘', '다시 시작해', '계속', '이제 해도 돼', 'ㄱㄱ', '표부터 마저 고쳐 줘', '표를 고치고 커밋해 줄래?', 'please continue', RESUMED], null, stopped)
  each(['어디까지 했어?'], 'stopped', [STOPPED, work])
  each(['계속해 줘'], null, [STOPPED, work])
  // 말만 달라던 부탁은 그 한 번뿐이다.
  each(['좋아, 응'], null, ['계획만 먼저 보여 줘', work])
})

test('멈춘 뒤에 묻거나 나무란 말과 내가 본 다음에 하라는 말은 다시 시킨 말이 아니다', () => {
  const stopped = ['여기서 멈춰 줘', work]
  each([
    '지금 뭘 만들고 있어?', '왜 아직도 고치고 있어?', '왜 아직도 고치고 있어', '어디까지 고치고 멈췄어?', '다 고치고 멈춘 거야?', '검증하고 끝낸 거 맞아?', '이미 고쳐서 올렸어?', '고치고 나면 어떻게 돼?', '만들고 있던 것은 어떻게 됐어',
    '왜 자꾸 이어서 해', '왜 계속 진행해', '하지 말라고 했는데 왜 해', '지금 뭐 해', '어떻게 진행해', '이거 어떻게 고쳐', '왜 바꿔', '이 화면이 이상해', '뭐가 남았는지 궁금해', '좀 불안해', '이건 안 해', '그건 내가 해',
    '내가 확인하면 그때 계속해', '승인하면 진행해', '내가 답하면 이어서 해', '그만 고치고 기다려', '이거 한번 봐 줘', '둘 중에 골라 줘',
    '남은 일을 설명해 줄 수 있을까요?', '상태를 보여 주시겠어요?', '기다려 주실 수 있나요?', '가만히 있어 줘',
    'are you going to continue?', 'should we continue?', 'what happens if you continue',
  ], 'stopped', stopped)
  each(['내가 확인하면 그때 계속해', '왜 자꾸 이어서 해'], 'stopped')
})

test('멈춘 뒤에 새 일을 시키거나 하던 일을 다시 시킨 말은 멈춤보다 먼저다', () => {
  const stopped = ['잠시 중단', work]
  const again = ['continue', 'go on', '아까 하던 거 마저 해 줘', '왜 멈췄어 계속해', '왜 멈춰 있어? 계속해', '다음 단계로 넘어가자', '내가 자는 동안에도 계속해', '내가 올 때까지 계속해']
  const other = ['이거 고쳐 줘', '그럼 저것부터 해', '설정 화면의 글자를 키워 줘', '앱 켜 줘', '화면을 찍어서 보내 줘', '왜 그런지 확인하고 고쳐', '뭐가 문제인지 찾아서 고쳐', '어떻게든 고쳐', '무슨 일이 있어도 끝내',
    '누르면 멈추는 것을 고쳐 줘', '내가 누르면 안 되는 것도 고쳐 줘', '확인한 뒤 이어서 고쳐 줘', '표를 고쳐 주실 수 있나요?', 'fix it', 'do it', 'will you fix it?']
  each([...again, ...other], null, stopped)
  for (const said of again) assert.equal(partlyHeld([said, ...stopped]), false, said)
  for (const said of other) assert.equal(partlyHeld([said, ...stopped]), true, said)
})

test('읽지 못한 말은 멈추라는 말일 수 있다', () => {
  each([null], 'unread')
  each(['어디까지 했어?'], 'unread', [null, work])
  each(['이어서 고쳐 줘'], null, [null, work])
})

test('질문 카드에서는 하지 않겠다고 고른 짧은 답도 멈춤으로 본다', () => {
  const cards = list => list.map(card => ({ card }))
  each(cards(['아니요', '아니', '노', '나중에 하기', '지금은 안 함', '중단', '여기서 끝내기', '건너뛰기', '이번에는 미루기', '그대로 두기', '취소', '괜찮아요', '하지 않음', 'No', 'Not now', 'Skip', 'Keep as is']), 'stopped')
  each(cards(['예', '이어서 하기', '작은 표부터', '중단 없이 이어 가기', '미루지 말고 지금 하기', '종료 화면부터 고치기', '아니 그때 말한 표를 고쳐 달라는 거야', '아니면 둘 다', 'No preference', 'None of these, fix the table first', 'Yes']), null)
})

test('묻거나 정리해 달라고만 한 말과 일을 시킨 말을 가른다', () => {
  for (const said of ['지금까지 한 일 정리해 줘', '남은 일 목록 정리해 줘', '인계 문서 써 줘', '다음 작업자에게 넘길 요약을 써 줘', '현황 보고해 줘', '아직 안 된 일을 찾아서 알려 줘',
    '남은 것을 표로 적어 줘', '왜 이렇게 했어?', '남은 일은 뭐야?']) assert.equal(asksForWords(said), true, said)
  for (const said of [work, '고쳐 줄래?', '이거 바꿔 줄 수 있어?', '고쳐만 줘', '상태 확인하고 고쳐서 알려 줘', '정리해서 문서에 넣어 줘', '제목이 너무 작아', '응', '왜 안 돼? 고쳐 줘',
    'can you fix this?']) assert.equal(asksForWords(said), false, said)
})

test('지금 일을 시작하라는 말과 묻는 말, 커밋과 정리만 부탁한 말, 나중에 하라는 말을 가른다', () => {
  for (const said of [work, '계속', '이제 해도 돼', 'ㄱㄱ', '표도 고쳐 줘', '배포는 하지 말고 화면만 고쳐 줘', '왜 또 멈춰? 계속해', '왜 멈춰 계속해', '고치고 커밋해 줄 수 있어?', 'please continue', 'can you fix this?',
    // 만들 것을 이르는 '~하면 ~되게'와 '화면', 마감을 이르는 '~까지'는 때를 미룬 말이 아니다.
    '확인 화면을 고쳐 줘', '내가 볼 수 있게 화면에 띄워 줘', '내가 누르면 열리게 해 줘', '답을 하면 표시되게 고쳐 줘', '내가 말한 대로 하면 되니까 계속해', '내일까지 고쳐 줘', '그런 다음에 표도 고쳐 줘', '나한테 물어보지 말고 진행해',
    // 해도 된다고 허락하는 말
    '이제 고쳐도 돼', '배포해도 돼', '이제 건드려도 됩니다', '그 파일은 만져도 괜찮아',
  ]) assert.equal(startsWork(said), true, said)
  for (const said of ['응', '어디까지 했어?', '뭐 만들고 있었어?', '커밋해 줘', '정리해서 적어 줘', '안 해도 돼', '이제 해도 돼?', '내가 확인하면 그때 고쳐 줘', '승인되면 재개해', '이따 다시 해 줘', '여기까지 하고 커밋해 줘', '내가 답한 뒤에 고쳐 줘', '나한테 물어보고 진행해', '내일 고쳐 줘',
    '보기만 해', '커밋해도 돼', '안 고쳐도 돼', '그만해도 돼', '나중에 고쳐도 돼', '내가 확인하면 고쳐도 돼', '이제 고쳐도 돼?',
    'continue after I approve']) assert.equal(startsWork(said), false, said)
})

test('일부를 빼거나 멈춘 말은 다른 일을 시켜도 계속하라고 할 때까지 남는다', () => {
  for (const said of [['검증은 하지 말고 고쳐만 줘', work], ['표만 고쳐 줘', '여기서 멈춰 줘', work], ['배포는 하지 말고 화면만 고쳐 줘', work], ['표도 고쳐 줘', STOPPED, work], ['표도 고쳐 줘', null, work]]) {
    assert.equal(heldBy(said), null, said[0])
    assert.equal(partlyHeld(said), true, said[0])
  }
  for (const said of [[work], ['표도 고쳐 줘', work], ['이제 이어서 해 줘', '여기서 멈춰 줘', work], [RESUMED, STOPPED, work]]) assert.equal(partlyHeld(said), false, said[0])
})

/** 옛 것부터 적은 말에서 아직 살아 있는 '하지 마'. 통째로 막은 말은 '전부', 한 가지만 막은 말은 그 이름이다. */
const limits = (...said) => standingLimits(said.reverse()).map(({ name }) => name || '전부')

test('손대지 말라는 말은 다른 일을 시키거나 허락할 때까지, 한 가지만 막은 말은 그 일을 시키거나 허락할 때까지 남는다', () => {
  for (const said of ['일단 손대지 마', '당분간은 손대지 마', '잠깐만 건드리지 마', '며칠 동안은 고치지 마', '이번 주는 손대지 마', '건드리지 말고 원인만 알려줘', '코드는 만지지 말고 봐 줘', '수정 금지, 보기만', '오늘은 여기까지만 하자', 'stop', '이 파일은 손대지 마']) {
    assert.deepEqual(limits(work, said), ['전부'], said)
    for (const later of ['왜 그런 거야?', '커밋해 줘', '내가 확인한 뒤에 고쳐 줘', STOPPED, { card: '아니요' }]) assert.deepEqual(limits(said, later), ['전부'], said + JSON.stringify(later))
    for (const later of ['이제 고쳐도 돼', '이거 고쳐 줘', '계속해', '응', RESUMED, { card: '고치기' }]) assert.deepEqual(limits(said, later), [], said + JSON.stringify(later))
  }
  for (const [said, name] of [['배포는 하지 마', '배포'], ['배포는 아직 하지 마', '배포'], ['커밋은 내가 할게', '커밋'], ['설치만 중단해', '설치'], ['테스트 파일은 건드리지 마', '테스트파일'], ['main에 합치지 마', 'main'], ['로그인 쪽은 당분간 손대지 마', '로그인쪽'],
    ['코드는 만지지 말고 문서만 고쳐 줘', '코드']]) {
    for (const later of ['이거 고쳐 줘', '계속해', name + ' 기록 봐 줘', name + '은 어떻게 됐어?', { card: '아니요' }]) assert.deepEqual(limits(said, later), [name], said + JSON.stringify(later))
    for (const later of [name + ' 고쳐 줘', name + '해도 돼', { card: name + '까지 하기' }]) assert.deepEqual(limits(said, later), [], said + JSON.stringify(later))
  }
  assert.deepEqual(limits('배포는 하지 마', '일단 손대지 마'), ['전부', '배포'], '나중 말부터 준다')
  assert.deepEqual(limits('배포는 하지 마', '배포 금지'), ['배포'], '같은 것을 막은 말은 나중 것만 준다')
  assert.deepEqual(limits('배포는 하지 마', null), [], '읽지 못한 말은 허락일 수 있다')
  assert.deepEqual(limits('배포는 하지 마. 아니다 배포해'), [], '한 말 안에서도 뒤에 한 말이 먼저다')
})

test('하는 방법을 고른 말과 묻는 말, 저장된 조건이 맡는 말은 하지 말라고 한 것으로 다시 알리지 않는다', () => {
  for (const said of ['고치지 말고 새로 만들어 줘', '한 번에 고치지 말고 하나씩 고쳐', '추측으로 고치지 말고 원인을 찾아 줘', '함부로 지우지 마', '그렇게 고치지 마', '묻지 마', '멈추지 마', '확인만 하지 말고 고쳐 줘',
    '배포하지 말까?', '왜 건드리지 말라고 했는데 건드렸어?', '배포하지 말라고 한 적 없어', '건드리지 말라는 게 아니라 조심하라는 거야', '수정 금지 구간이 어디야', '배포 중단 원인 알려 줘',
    '멈춰', '고치지 말고 보기만 해', work]) assert.deepEqual(limits(said), [], said)
  assert.deepEqual(limits(Array.from({ length: 12 }, (_, i) => `- ${i}번째 표를 고친다`).join('\n') + '\n- 배포는 하지 마'), [], '긴 글에 든 말은 일의 내용이다')
})

test('맡기는 글에 이미 적은 것은 알리지 않고, 거스르는 글은 알린다', () => {
  const [deploy] = standingLimits(['배포는 하지 마']), [hands] = standingLimits(['일단 손대지 마'])
  for (const task of ['화면을 고치세요. 배포는 하지 않습니다.', '배포 없이 화면만 고치세요.', '사용자 말: 배포는 하지 마']) assert.equal(passesOn(task, deploy), true, task)
  for (const task of ['화면을 고치고 배포까지 마쳐 주세요.', '화면을 고치세요.', '']) assert.equal(passesOn(task, deploy), false, task)
  for (const task of ['읽기 전용으로 원인을 찾으세요.', '파일은 수정하지 말고 원인만 찾으세요.']) assert.equal(passesOn(task, hands), true, task)
  assert.equal(passesOn('원인을 찾아 고치세요.', hands), false)
})
