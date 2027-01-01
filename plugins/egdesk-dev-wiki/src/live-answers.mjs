// 위키에 적어 둔 쪽이 아니라 물을 때 읽어서 붙이는 글 둘: 이 대화가 맡긴 일(handed-work.mjs)과 구독에 남은 양(usage-left.mjs).
// 같은 것을 묻는 말은 낱말로 다 적을 수 없다. 말마다 이미 묻는 결정 모델의 목차 끝에 이 두 줄을 얹고, 골라지면 그 글을 붙인다. 부르는 횟수는 그대로다.
import { hasHandedWork } from './handed-work.mjs'
import { usageLine } from './usage-left.mjs'

export const HANDED = 'live/handed-work'
export const USAGE = 'live/usage-left'

// 고르는 글이 바뀌면 고르는 확률도 바뀐다. 고치면 새로 지은 말로 다시 잰다.
const PAGES = {
  [HANDED]: {
    title: '이 대화가 맡긴 일이 지금 어디까지 왔는지',
    readWhen: '맡기거나 시킨 일과 하위 작업자들이 지금 무엇을 하고 있고 무엇이 끝났고 무엇이 남았는지, 누가 하고 있는지 물을 때',
    body: 'T3 기록에서 방금 읽은 목록. 맡긴 일의 제목마다 도는 중인지, 끝났는지, 실패했는지, 사람의 답을 기다리는지와 언제 맡겼는지, 끝난 일은 마지막 답의 첫 줄이 있다. ' +
      '작업 목록과 진행 상황, 남은 일, 된 것과 안 된 것, 멈추거나 막힌 일, 결과가 왔는지를 물으면 이 글이 답이다. 화면이나 기능을 어떻게 만들지 묻는 말의 답은 아니다.',
  },
  [USAGE]: {
    title: 'Claude, Codex, Antigravity 구독에 지금 남은 양',
    readWhen: '세 AI의 구독 한도가 얼마나 남았는지, 언제 다시 차는지, 더 써도 되는지 묻거나 여유 있는 쪽에 일을 나눠 맡기라고 할 때',
    body: '이 맥에서 방금 읽은 값. 구독마다 주간 한도에서 남은 비율과 잰 때, 다시 차는 때가 있다. 얼마나 더 쓸 수 있는지, 거의 다 썼는지, 이번 주를 버틸지, 어느 쪽이 가장 많이 남았는지 물으면 이 글이 답이다. ' +
      '서버와 메모리, 저장 공간의 사용량, 글자 수나 파일 크기의 한도, 유료 크레딧에 대한 답은 아니다.',
  },
}

/** 지금 붙일 것이 있는 글만 후보로 준다. 맡긴 일이 없는 대화나 잰 값이 없는 맥에서는 고를 것도 없다. */
export const liveAnswers = context => [hasHandedWork(context) && HANDED, usageLine(context.env) && USAGE].filter(Boolean).map(id => ({ id, ...PAGES[id], aliases: [] }))
