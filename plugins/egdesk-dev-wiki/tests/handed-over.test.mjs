import assert from 'node:assert/strict'
import test from 'node:test'
import { localReviewIssues } from '../src/completion-review.mjs'
import { ENGINES, engineTalk } from './engine-talk.mjs'
import { fixtureRepo } from './helpers.mjs'

const prompt = '연결이 자꾸 끊기는 것을 고쳐 줘'
const handed = (answer, asked = prompt) => localReviewIssues(answer, { prompt: asked }).filter(({ kind }) => kind === 'handoff').map(({ detail }) => detail)

test('화면을 누르거나 명령을 돌려 달라고 끝낸 답을 모델 없이 짚는다', () => {
  for (const line of [
    '설정 메뉴를 열고 연결을 누른 뒤 다시 시작 버튼을 눌러 주세요.',
    '1. 설정 메뉴에서 [연결]을 클릭하세요.',
    '오른쪽 위 톱니 아이콘을 클릭해 주시면 이어서 확인하겠습니다.',
    '설정에서 자동 연결 스위치를 켜 주세요.',
    '터미널에서 서버를 한 번 더 실행해 주세요.',
    '연결하려면 설정 메뉴에서 다시 시작을 눌러 주세요.',
  ]) assert.deepEqual(handed('원인을 찾았습니다.\n\n' + line).length, 1, line)
})

test('로그인, 약관, 허락, 결제, 기기 앞에서만 되는 일과 쓰는 법을 알려 준 말은 지나간다', () => {
  for (const answer of [
    '로그인 창이 열렸습니다. 확인 버튼을 눌러 주세요.',
    '구글 계정으로 들어가는 창입니다.\n\n다음 버튼을 눌러 주세요.',
    '약관 창이 떴습니다. 읽어 보시고 아래 버튼을 눌러 주세요.',
    '마이크 허용을 묻는 창이 떴습니다. 허용을 눌러 주세요.',
    '결제 창이 열렸습니다. 금액을 보시고 버튼을 눌러 주세요.',
    '맥의 전원 버튼을 길게 눌러 주세요.',
    '이 창은 macOS가 막아 제가 누를 수 없습니다.\n\n버튼을 한 번 눌러 주세요.',
    '메모를 닫지 않게 고쳤습니다. 되돌리려면 활동에서 되돌리기를 눌러 주세요.',
    '상단 바에 단추를 하나 더했습니다. 다음에 쓸 때는 그 단추를 눌러 주세요.',
    '안내 문구를 바꿨습니다.\n- 고친 뒤: 설정에서 연결을 눌러 주세요',
    '버튼에 “다시 시작을 눌러 주세요”라고 적었습니다.',
    '단추 색을 둘 만들었습니다. 어느 쪽으로 할지 골라 주세요.',
    '이 버튼은 이제 한 번만 눌러도 됩니다.',
  ]) assert.deepEqual(handed(answer), [], answer)
  assert.deepEqual(handed('설정 메뉴를 열고 연결을 눌러 주세요.', '연결이 끊겼을 때 보일 안내 문구를 고쳐 줘'), [], '써 달라고 한 글이 답에 실린 것')
})

for (const engine of ENGINES) {
  test(engine + '에서 누르는 법만 알려 주고 끝내면 직접 하라고 한 번 돌려주고, 사람만 할 수 있는 일은 그대로 끝낸다', async () => {
    const talk = engineTalk(fixtureRepo(), engine)
    await talk.ask(prompt)
    const note = await talk.stop('원인을 찾았습니다.\n\n설정 메뉴를 열고 연결을 누른 뒤 다시 시작 버튼을 눌러 주세요.')
    assert.match(note, /2문단 1번째 문장 “설정 메뉴를 열고 .*눌러 주세요\.” · .*직접 하고, 정말 사용자만 할 수 있으면/)
    await talk.ask('그럼 그 연결을 켜 줘')
    assert.equal(await talk.stop('로그인 창이 열렸습니다. 확인 버튼을 눌러 주세요.'), '')
    await talk.ask('연결은 어디에서 켜?')
    assert.equal(await talk.stop('설정 메뉴를 열고 연결을 눌러 주세요.'), '', '누르는 법을 물었으면 그 답이다')
  })
}
