// 대화의 AI들이 위키에 직접 적는 글이 갑자기 늘면 알린다. 거절하지는 않는다. 사람이 정한 말까지 잃을 수 있고, 잘못 적힌 글은 나중에 거둘 수 있다.
// 정리 담당에는 시간당 한도가 따로 있다(store.mjs). 그쪽은 거절돼도 다음 차례에 같은 말을 다시 다룬다.

// 2026-12-30까지 한 시간에 가장 많았던 것은 지난 말을 한꺼번에 옮긴 14번이고 보통은 한두 번이다. 그 두 배를 넘으면 되풀이를 의심한다.
export const MANY_AN_HOUR = 30

const written = store => { try { return store.writtenLastHour() } catch { return 0 } }

/** 방금 적은 대화의 답에 덧붙일 칸. */
export function manyWritesNote(store) {
  const times = written(store)
  return times < MANY_AN_HOUR ? {} : { lately: `저장은 됐어요. 그런데 지난 한 시간에 AI들이 이 위키에 글을 ${times}번 적었어요. 보통은 한두 번이에요. 이 대화가 같은 글을 되풀이해 적고 있으면 멈추고 사용자에게 알려 주세요.` }
}

/** `이지데스크 지금 상태`에 얹을 줄. 수가 바뀔 때마다 대화에 되풀이되지 않게 몇 번인지는 적지 않는다. */
export const manyWritesLine = store => written(store) < MANY_AN_HOUR ? []
  : [`지난 한 시간에 AI들이 개발 위키에 글을 ${MANY_AN_HOUR}번 넘게 직접 적음(보통 한두 번). 같은 글을 되풀이해 적는 대화가 있는지 볼 것`]
