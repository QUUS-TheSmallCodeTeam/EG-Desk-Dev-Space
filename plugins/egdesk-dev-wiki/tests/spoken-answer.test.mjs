// 사람이 편하게 한 말에서 AI가 묻는 것의 답을 결정 모델 없이 찾는지. 놓치는 것은 괜찮고, 없는 답을 있다고 하면 안 된다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { localReviewIssues } from '../src/completion-review.mjs'
import { namesTarget, questionsIn, spokenAnswer } from '../src/spoken-answer.mjs'

/** said는 나중에 한 말부터 적는다. */
const answer = (question, said, more = {}) => spokenAnswer({ question, ...more }, said.map(one => (typeof one === 'string' ? { text: one } : one)))?.value ?? null
const COLORS = { options: ['파란색', '회색'] }

test('편하게 한 말에서 고를 것, 때, 개수, 자리를 찾는다', () => {
  const blue = ['카드 색은 파란색으로 고쳐 줘']
  assert.equal(answer('파란색과 회색 가운데 어느 쪽으로 할까요?', blue), '파란색')
  assert.equal(answer('파란색과 회색 가운데 어느 쪽으로 할까요?', blue, { before: '카드 색을 고칠 준비가 됐습니다.' }), '파란색')
  assert.equal(answer('카드 색은 무엇으로 할까요?', blue), '파란색')
  assert.equal(answer('카드 색은 어느 쪽으로 할까요?', ['카드 색은 파란색 말고 회색으로 해 줘'], COLORS), '회색')
  assert.equal(answer('배포를 언제 할까요?', ['배포는 내일 아침 9시에 해 줘']), '내일 아침 9시')
  assert.equal(answer('언제 배포할까요?', ['배포 전에 시험도 돌려 줘', '배포는 내일 아침 9시에 해 줘']), '내일 아침 9시')
  assert.equal(answer('회의록은 몇 줄로 쓸까요?', ['회의록은 세 줄로 써 줘']), '세 줄')
  assert.equal(answer('보고서는 어디에 둘까요?', ['보고서는 바탕화면에 저장해 줘']), '바탕화면')
  assert.equal(answer('결과는 표로 보여 드릴까요, 그림으로 보여 드릴까요?', ['결과는 표로 해 줘']), '표')
})

test('가장 나중에 한 말이 이기고, 거두거나 망설이거나 두 가지로 읽히면 답이 없다고 본다', () => {
  const blue = '카드 색은 파란색으로 해 줘', nine = '배포는 내일 아침 9시에 해 줘'
  assert.equal(answer('카드 색은 어느 쪽으로 할까요?', ['카드 색은 역시 회색이 좋겠어', blue], COLORS), '회색')
  assert.equal(answer('배포를 언제 할까요?', ['배포는 모레 오후 2시로 하자', nine]), '모레 오후 2시')
  for (const later of ['색은 회색이 나을까?', '카드 색은 다시 생각해 보자', '아까 말한 건 취소', '카드 색은 파란색으로 하지 마', '카드 색이 파란색이라 좀 진하네']) {
    assert.equal(answer('카드 색은 어느 쪽으로 할까요?', [later, blue], COLORS), null, later)
  }
  for (const later of ['배포는 일단 보류하자', '배포 시간은 아직 모르겠어', '배포는 내일 9시나 10시']) assert.equal(answer('배포를 언제 할까요?', [later, nine]), null, later)
})

test('다른 것을 두고 한 말이나 예, 아니요로 묻는 말에는 답이 있다고 하지 않는다', () => {
  const blue = ['카드 색은 파란색으로 고쳐 줘']
  assert.equal(answer('단추 색은 파란색과 회색 가운데 어느 쪽으로 할까요?', blue), null)
  assert.equal(answer('파란색과 회색 가운데 어느 쪽으로 할까요?', blue, { before: '단추 색도 정해야 합니다.' }), null)
  assert.equal(answer('배포를 언제 할까요?', ['설치는 내일 아침 9시에 해 줘']), null)
  assert.equal(answer('지금 배포할까요?', ['배포는 내일 아침 9시에 해 줘']), null)
  assert.equal(answer('카드 색은 어느 쪽으로 할까요?', ['> 카드 색은 파란색으로 해 줘\n\n이 글은 왜 있어?'], COLORS), null, '인용한 글은 이번에 한 말이 아니다')
})

test('카드에서 고른 답은 같은 물음일 때만 쓰고, 그때그때 묻는 물음에는 쓰지 않는다', () => {
  const asked = '카드 색은 파란색과 회색 가운데 어느 쪽으로 할까요?'
  assert.equal(answer(asked, [{ text: '파란색', asked }]), '파란색')
  assert.equal(answer(asked, [{ text: '나중에 정할게', asked }]), null)
  assert.equal(answer(asked, [{ text: '파란색', asked: '단추 색은 파란색과 회색 가운데 어느 쪽으로 할까요?' }]), null)
  const round = '이번 회차는 몇 시까지 진행할까요?'
  assert.equal(answer(round, [{ text: '7시까지', asked: round }]), null)
})

test('답을 끝낼 때 이름 없이 되묻는 말도 앞말과 견준다', () => {
  const again = (reply, said) => localReviewIssues(reply, { prompt: said }).filter(({ kind }) => kind === 'repeated_question').map(({ paragraph, position, detail }) => [paragraph, position, detail])
  const blue = '카드 색은 파란색으로 고쳐 줘'
  assert.deepEqual(again('카드 색을 고칠 자리를 찾았습니다.\n\n파란색과 회색 가운데 어느 쪽으로 할까요?', blue), [[2, 1, '파란색과 회색 가운데 어느 쪽으로 할까요?']])
  assert.deepEqual(again('자리를 찾았습니다. 카드 색은 무엇으로 할까요?', blue), [[1, 2, '카드 색은 무엇으로 할까요?']])
  assert.deepEqual(again('카드 색을 고쳤습니다. 단추 색은 파란색과 회색 가운데 어느 쪽으로 할까요?', blue), [])
  assert.deepEqual(again('카드 색을 파란색으로 고쳤습니다.', blue), [])
})

test('무엇이 좋은지, 어떤 걸로 할지, 어떻게 할지, 그대로 둘지 되묻는 말도 앞말과 견주되 답한 적 없는 것은 짚지 않는다', () => {
  const again = (reply, said) => localReviewIssues(reply, { prompt: said }).some(({ kind }) => kind === 'repeated_question')
  for (const [said, question] of [
    ['상단 바는 한 줄로 줄여', '한 줄과 두 줄 가운데 무엇이 좋으세요?'], ['글자는 좀 더 크게', '글자를 키울까요, 그대로 둘까요?'],
    ['검은 배경 말고 흰 배경으로 가자', '배경은 검은색과 흰색 중 어떤 걸로 할까요?'], ['단추는 둥글게 해줘', '모서리는 어떻게 할까요?'],
    ['상단 바를 한 줄로 해 줘', '상단 바는 한 줄과 두 줄 중 뭐가 나을까요?'], ['글자 좀 키워 줘', '글자를 키울까요, 지금처럼 둘까요?'], ['여백은 그대로 둬', '여백을 줄일까요, 그대로 둘까요?'],
    ['제목은 굵게 해 줘', '제목 굵기는 어떻게 할까요?'], ['글자 색은 파란색으로 해 줘', '글자 색은 어떻게 할까요?'], ['글자는 그대로 두고 여백만 줄여 줘', '글자를 키울까요, 그대로 둘까요?'], ['목록 간격은 좁게 가자', '목록 간격은 어떻게 할까요?'], ['그림자는 빼 줘', '그림자를 뺄까요, 그대로 둘까요?'],
  ]) {
    assert.ok(again(question, said), question)
    assert.ok(again('자리를 찾았습니다.\n\n' + question, said), question)
    // 앞에 한 일을 적은 문장이 붙어도 물음 문장만 견준다.
    for (const done of ['화면을 고쳤습니다.', '말씀하신 화면을 살펴봤습니다.', '상단 바를 살펴봤습니다.', '화면을 고쳤습니다. 시험도 모두 통과했습니다.']) assert.ok(again(`${done} ${question}`, said), `${done} ${question}`)
  }
  // 앞 문장이 다른 것의 같은 성질을 말했으면 그것을 두고 묻는 말이다.
  for (const [said, before] of [['카드 색은 파란색으로 고쳐 줘', '단추 색을 고쳤습니다.'], ['카드 색은 파란색으로 고쳐 줘', '단추 색도 정해야 합니다.'], ['상단 바는 파란색으로 칠해 줘', '새 메뉴가 남아 있습니다.']]) {
    assert.ok(!again(`${before} 파란색과 회색 가운데 어느 쪽으로 할까요?`, said), before)
  }
  for (const [said, question] of [
    ['단추는 둥글게 해줘', '글자 색은 어떻게 할까요?'], ['단추는 둥글게 해줘', '테두리는 어떻게 할까요?'], ['단추는 둥글게 해줘', '카드 모서리는 어떻게 할까요?'],
    ['글자는 좀 더 크게', '글자 색은 어떻게 할까요?'], ['글자는 파란색으로 해 줘', '글자를 키울까요, 그대로 둘까요?'], ['글자는 좀 더 크게', '제목을 키울까요, 그대로 둘까요?'],
    ['글자는 좀 더 크게', '글자를 굵게 할까요, 그대로 둘까요?'], ['검은 배경 말고 흰 배경으로 가자', '글자는 검은색과 흰색 중 어떤 걸로 할까요?'], ['검은 배경은 어때?', '배경은 검은색과 흰색 중 어떤 걸로 할까요?'],
    ['상단 바는 한 줄로 줄여', '하단 바는 한 줄과 두 줄 가운데 무엇이 좋으세요?'], ['상단 바를 고쳐 줘', '한 줄과 두 줄 가운데 무엇이 좋으세요?'], ['단추를 고쳐 줘', '모서리는 어떻게 할까요?'],
    ['글자를 크게 하면 어떨까?', '글자를 키울까요, 그대로 둘까요?'], ['글자는 크게 하지 마', '글자 크기는 어떻게 할까요?'], ['단추는 둥글게 해줘', '이제 어떻게 할까요?'], ['단추는 둥글게 해줘', '다음은 무엇이 좋으세요?'],
    // 고쳐 달라고만 하고 어떻게인지 적지 않았거나, 같은 대상의 다른 성질을 정한 말이다.
    ['글자 색을 고쳐 줘', '글자 색은 어떻게 할까요?'], ['글자 색 고르는 자리를 만들어 줘', '글자 색은 어떻게 할까요?'], ['모서리 문제를 고쳐 줘', '모서리는 어떻게 할까요?'], ['크기 순으로 정렬해 줘', '크기는 어떻게 할까요?'],
    ['버튼 간격은 넓게 해 줘', '버튼 너비는 어떻게 할까요?'], ['색은 진하게 해 줘', '밝기는 어떻게 할까요?'], ['파일 이름을 넣어 줘', '파일 크기를 넣을까요, 그대로 둘까요?'],
  ]) assert.ok(!again(question, said), said + ' / ' + question)
})

test('무엇을 두고 묻는지 적히지 않은 물음을 가려낸다', () => {
  const names = (question, options = []) => namesTarget({ question, options })
  for (const question of ['어느 쪽으로 할까요?', '이대로 계속할까요?', '이대로 진행해도 될까요?', '아래에서 하나를 골라 주세요', '여기서 끝낼까요?', '누구에게 맡길까요?', '어느 안으로 확정할까요?', '이름은 무엇으로 할까요?', '색은 무엇으로 할까요?', '파일 이름은 무엇으로 할까요?', '몇 번으로 할까요?', '어떤 걸로 갈까요?', '어느 것이 마음에 드세요?',
    '둘 중 뭐가 더 나아 보이세요?', '무엇을 먼저 할까요?', '이 방향으로 가도 될까요?', '어떻게 할까요?', '이렇게 할까요, 그대로 둘까요?', '제목을 정해 주세요', '글자 크기는 얼마로 할까요?', '위치는 어디로 할까요?', '크기를 골라 주세요.', '언제까지 마치면 될까요?', '언제까지 마쳐야 할까요?', '어디에 놓으면 좋을까요?', '파란색과 회색 가운데 어느 쪽으로 할까요?',
    'Which one should we use?', 'What color do you want?', 'Should I continue?']) assert.ok(!names(question), question)
  assert.ok(!names('왼쪽 정렬과 오른쪽 정렬 중 어느 쪽이 좋으세요?', ['왼쪽 정렬', '오른쪽 정렬']))
  for (const question of ['카드 색은 무엇으로 할까요?', '목록의 글자 크기는 얼마로 할까요?', '로컬 서버 포트는 몇 번으로 열까요?', '상단 바는 몇 줄로 할까요?', '회의록 파일 이름은 무엇으로 할까요?', '화면 시험을 평소 책상과 전용 책상 중 어디에서 할까요?',
    '검증 포트는 무엇인가요?', 'Which port should the local server use?']) assert.ok(names(question), question)
})

test("'돌아가요', '끝나요'처럼 말끝만 비슷한 풀이말은 묻는 말로 보지 않는다", () => {
  const asked = sentences => questionsIn(sentences).map(({ question }) => question)
  assert.deepEqual(asked(['접었다 펴면 맨 위로 돌아가요.', '전체 시험은 거의 끝나 가요.', '곧 끝나요.', '주소가 틀리면 오류가 나요.', '다음 묶음에 들어가요.']), [])
  const asks = ['이대로 이어서 할까요.', '자료는 어디에 있나요', '이 순서가 맞는가요', '어느 쪽이 나은가요', '포트 번호를 알려 주세요.', '표로 드릴까요, 글로 드릴까요?']
  assert.deepEqual(asked(asks), asks)
})
