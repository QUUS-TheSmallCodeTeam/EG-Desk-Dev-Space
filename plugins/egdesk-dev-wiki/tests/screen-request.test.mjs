// 누가 되어 하루를 써 보라는 말과 새 화면을 그려 달라는 말에 그 안내가 오고, 화면 일을 맡은 AI도 받는지 본다.
import assert from 'node:assert/strict'
import test from 'node:test'
import { indexRepo } from '../src/indexer.mjs'
import { asksForDrawing, asksForTryout, screenGuides } from '../src/screen-request.mjs'
import { selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { REPO_ROOT, fixtureRepo, isolatedEnv } from './helpers.mjs'

const TRYOUT = 'protocol/first-use-tryout', DRAWING = 'protocol/day-before-drawing', SKILLS = 'protocol/design-skill'
const TRY = ['시뮬 한번 돌려봐', '직원 입장에서 하루 써 보고 불편한 거 찾아', '고객 입장에서 한번 써 봐', '페르소나별로 하루 돌려 봐', '하루 동선대로 검수하는 거 만들어', '현장에서 쓰는 것처럼 시뮬레이션 해봐',
  '사용자별 하루 사이클로 확인해 줘', '처음 쓰는 사람 눈으로 한번 훑어봐 줘', '경리 담당자 입장에서 써 보면 어디서 헤맬까? 직접 해 봐', '주문 담당자가 돼서 직접 해 보고 어디가 막히는지 적어 줘', '실제 업무처럼 메일 열고 카드 옮기고 하면서 써 봐', '매장 직원 관점으로 점검 한번 해 줘', '매장 점장 입장에서 써 보고 알려 줘']
const DRAW = ['고객 관리 페이지 하나 만들어 줘', '할 일 관리 화면 만들어 줘', '이 화면 완전히 갈아엎자', '대시보드 디자인 새로 잡아 줘', '결제 화면 목업 만들어', 'UI 새로 디자인해', '메인 페이지 레이아웃 새로 짜줘', '일정 보는 화면이 필요해, 하나 만들어 줘',
  '검색 결과 화면을 카드형으로 새로 만들어 줘', '온보딩 화면 몇 가지 안으로 보여 줘', '이 화면 구조가 별로야. 다시 짜 줘', '손님용 주문 화면이 하나 있으면 좋겠어', '우측 패널 싹 바꾸자', '홈 화면 전면 개편하자']
// 같은 이름이 나오지만 다른 부탁이거나 작은 고침이다.
const OTHER = ['흐름도 그려 줘', '하루 매출 얼마야?', '시뮬레이터에서 앱이 안 켜져', '이 화면 글자 크기 좀 키워 줘', '버튼 사이 여백 조금 줄여 줘', '사용자 계정 하나 만들어 줘', '이 함수 처음부터 다시 짜 줘', '디자인 원칙이 뭐야?', '화면이 안 깨지게 만들어 줘',
  '하루에 한 번 시험 돌려 줘', '출근 기록 시험 돌려 봐', '고객 입장에서 답장 써 줘', '사용자 기준으로 정렬해 봐 줘', '보안 관점에서 코드 확인해 줘', '화면에 버튼 하나 만들어 줘', '메모 카드 하나 만들어 줘', '페이지 새로 고쳐 줘', '화면 설명서 만들어 줘', '새 창 하나 띄워 줘', '화면 캡처 다시 만들어 줘', '법무 입장에서 계약서 써 봐', '화면 색 싹 바꿔 줘', '설정 창 위치 다시 잡아 줘', '화면 만드는 데 얼마나 걸려?']

test('누가 되어 써 보라는 말에는 써 보는 방법이, 새 화면을 그려 달라는 말에는 그리기 전에 볼 쪽이 온다', async t => {
  const store = openDevWikiStore({ env: isolatedEnv() })
  t.after(() => store.close())
  indexRepo(store, REPO_ROOT)
  const pages = store.listPages(), searchText = terms => store.searchText(terms)
  const picked = async (query, more) => (await selectPages({ pages, query, limit: 5, searchText, ...more })).pages.map(page => page.id)
  for (const query of TRY) assert.equal((await picked(query)).includes(TRYOUT), true, query)
  for (const query of DRAW) assert.equal((await picked(query)).includes(DRAWING), true, query)
  for (const query of OTHER) assert.deepEqual((await picked(query)).filter(id => [TRYOUT, DRAWING].includes(id)), [], query)
  for (const query of ['화면은 건드리지 않는다. 시험 파일만 보기 좋게 나눈다', '보드 동기화 요청 간격을 줄인다. 서버 코드만 고친다', '카드 저장 모듈의 중복 함수를 깔끔하게 합친다']) {
    assert.deepEqual((await picked(query, { assigned: true })).filter(id => [TRYOUT, DRAWING, SKILLS].includes(id)), [], query)
  }
  // 결정 모델이 고른 쪽도 그대로 두고 앞에 하나만 더한다.
  assert.deepEqual(await picked('고객 관리 페이지 하나 만들어 줘', { decide: async () => ['protocol/live-qa', DRAWING] }), [DRAWING, 'protocol/live-qa'])
  assert.deepEqual(await picked('고객 관리 페이지 하나 만들어 줘', { decide: async () => ['protocol/live-qa'] }), [DRAWING, 'protocol/live-qa'])
  assert.deepEqual(await picked('흐름도 그려 줘', { decide: async () => [] }), [])
})

test('이름만 나온 말과 작은 고침은 써 보기나 그리기 부탁이 아니다', () => {
  for (const text of TRY.filter(text => !text.includes('만들어'))) assert.deepEqual([asksForTryout(text), asksForDrawing(text)], [true, false], text)
  for (const text of DRAW) assert.deepEqual([asksForTryout(text), asksForDrawing(text)], [false, true], text)
  for (const text of OTHER) assert.deepEqual(screenGuides(text), [], text)
  const work = text => screenGuides(text, { assigned: true })
  for (const text of ['오늘 할 일을 모아 보는 패널을 새로 만든다.', '처음 온 사람을 맞이하는 첫 화면을 만든다.']) assert.deepEqual(work(text), [DRAWING, SKILLS, TRYOUT], text)
  for (const text of ['메모 카드 머리의 단추 모양을 다시 디자인하고 짝 시험을 돌린다.', '대화 카드의 색과 간격을 다듬어 줘.', '디자인을 새로 해 줘.', '카드 목록의 배치를 바꾸고 화면으로 확인한다.', '메모 카드의 글자 크기를 키운다.', '카드 그림자를 부드럽게 한다.',
    '보드 목록이 답답해 보인다고 한다. 묶음 사이를 띄우고 보기 좋게 정리해 줘.', '브라우저 카드의 주소창이 너무 두꺼워서 얇게 하고 아이콘 크기를 맞춘다.', '대화창 말풍선이 촌스럽다는 말을 들었다. 세련되게 바꾼다.']) assert.deepEqual(work(text), [SKILLS, TRYOUT], text)
  for (const text of ['훅이 응답 모양이 다를 때 조용히 비켜서게 고쳐 줘.', '배치 작업이 두 번 도는 까닭을 찾아 고쳐 줘.', '5분 간격으로 도는 점검이 겹치지 않게 해 줘.', '커밋 메시지 모양을 저장소 관례에 맞춘다.', '화면의 색과 간격은 바꾸지 않는다.',
    '화면 캡처 파일 크기를 줄인다.', '카드 기록을 저장하는 서버의 응답 크기를 줄인다.', '카드 끌기가 끊기는 까닭을 찾아 고친다.', '보고서 목록을 보기 좋게 표로 정리해 줘.',
    '책상 서버 코드를 깔끔하게 정리한다. 화면은 바꾸지 않는다.', '화면은 건드리지 않는다. 시험 파일만 보기 좋게 나눈다.', '카드 저장 모듈의 중복 함수를 깔끔하게 합친다.',
    '보드 API 응답을 가늘게 나눈다.', '메모 카드 내보내기가 실패한다. 오류 처리를 깔끔하게 고친다.', '카드 데이터의 배치 쓰기를 줄인다.',
    '화면 코드의 함수 배치를 정리한다.', '화면을 고치지 말고 색인의 배치 크기만 줄인다.', '카드 id의 모양을 정한다.', '보드 스키마 모양을 하나로 맞춘다.',
    '메뉴 배치 파일을 고친다.', '창이 열릴 때 색인을 만든다. 색인 시간을 줄인다.', '카드의 검색 색인을 줄인다.',
    '화면 시험의 시간 간격을 줄인다.', '카드 저장 간격을 줄인다.', '화면에 보낼 이벤트 간격을 키운다.', '보드 동기화 요청 간격을 줄인다. 서버 코드만 고친다.']) assert.deepEqual(work(text), [], text)
})

test('하루를 때로 말한 것과, 하루를 처음부터 끝까지 써 보자는 말을 가른다', () => {
  for (const text of ['하루를 처음부터 끝까지 돌려 봐', '출근부터 퇴근까지 돌려 봐', '출근해서 퇴근할 때까지 쭉 돌려 봐', '하루 일과대로 한번 확인해 줘', '하루 흐름대로 쭉 돌려 봐', '아침에 출근해서 저녁까지 한번 돌려 봐',
    '신입 직원처럼 하루 종일 돌려 봐', '고객처럼 종일 돌려 보고 막히는 데 적어 줘', '신입 직원처럼 앱을 종일 돌려 보고 불편한 데 알려 줘', '오전부터 오후까지 한번 돌려 줘']) assert.equal(asksForTryout(text), true, text)
  for (const text of ['퇴근할 때까지 계속 돌려', '아침부터 저녁까지 계속 돌려', '내일 하루 쉴 건데 돌려 둔 작업은 어떻게 돼?', '하루 지났는데 돌려 놓은 거 끝났어?', '아침부터 돌려 놓은 시험 결과 확인해 줘', '출근 전에 빌드 한번 확인해 줘', '퇴근 전에 어디까지 됐는지 한번 봐 줘',
    '하루 동안 돌려 보고 결과 알려 줘', '일과 끝나고 한번 봐', '하루치 로그 한번 봐 줘']) assert.equal(asksForTryout(text), false, text)
})

const PREFACE = '[받는 쪽] 화면을 쓰는 사람과, 결과를 이어받는 메인 작업자\n[말하기] 받는 쪽이 이미 쓰는 이름으로 쓴다. 바로 알아볼 변화로 시작한다.\n[참고] 만든 쪽이 만든 구분은 뒤에 한두 줄로 둔다.\n\n'
const assigned = work => `[T3 Code: the agent in T3 thread "mcp:fixture" sent this message, not the user.]\n\nAct as the implementation sub-agent for this task.\n\n${PREFACE}${work}`
const SKILL = /디자인 스킬|`frontend-design`/, ORDER = /써 보기와 코드 검토를 함께/

for (const engine of ENGINES) {
  test(engine + '에서 화면 일을 맡은 AI는 머리말 세 줄이 앞에 있어도 디자인 스킬과 만든 뒤의 차례를 받는다', async () => {
    const repo = fixtureRepo()
    const [screen, look, other] = await Promise.all(['설정 화면을 새로 그리고 짝 시험을 돌린다.', '대화 카드의 색과 간격을 다듬어 줘.', '커밋 메시지 모양을 저장소 관례에 맞춘다.']
      .map((work, i) => engineTalk(repo, engine, { id: 'assigned-' + i }).ask(assigned(work))))
    for (const text of [screen, look]) for (const line of [SKILL, ORDER]) assert.match(text, line)
    for (const line of [SKILL, ORDER]) assert.doesNotMatch(other, line)
  })
}

for (const engine of ['Claude', 'Codex']) {
  test(engine + ' 안에서 띄운 작업자에게 화면 일을 맡겨도 같은 글이 간다', async () => {
    const repo = fixtureRepo(), talk = engineTalk(repo, engine)
    await talk.ask('이어서 해 줘')
    const { start } = await talk.entrust(PREFACE + '대화 카드의 색과 간격을 다듬어 줘.', 'apps/firefox-ui-demo/README.md')
    for (const line of [SKILL, ORDER]) assert.match(start, line)
  })
}
