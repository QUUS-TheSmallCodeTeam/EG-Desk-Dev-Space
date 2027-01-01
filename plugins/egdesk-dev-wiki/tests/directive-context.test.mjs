import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveWorkerDirective, workerDelegationCheck, workerNotice } from '../src/directive-context.mjs'
import { resourceInstruction } from '../src/resource-guidance.mjs'

const workerDelegationNotice = (state, task) => workerDelegationCheck(state, task).notice

const state = (mode, min, max, scope = 'agents') => ({ mode, min, max, scope })
const cap = Object.freeze(state('max', null, 3))
const floor = Object.freeze(state('min', 3, null))
const range = Object.freeze(state('range', 2, 6))
const clarify = Object.freeze(state('clarify', null, null))
const parallelQuestion = '아니 작업자 기다리는게 아니라 병렬로 해야 하는거 아니냐?'
const rejectThree = '적어도 3개 라고 했더니 3개만 맞추는게 어딧냐'
const parallelCorrection = parallelQuestion + ' ' + rejectThree

function expect(prompt, previous, expected) {
  const result = resolveWorkerDirective(prompt, previous)
  assert.deepEqual(result, { next: expected, notice: workerNotice(expected) }, prompt)
  assert.ok(result.notice && !result.notice.includes('\n'), prompt)
  return Object.freeze(result.next)
}

test('대상을 좁혀 되물었을 때 실행을 유보하고 상한 해석을 직접 바로잡으면 하한만 남긴다', () => {
  const initial = expect('동시 에이전트 3개까지만 해봐. 램 터질까봐 그런거임?', null, cap)
  assert.match(workerNotice(initial), /최대 3개.*상한/)
  const pending = expect('지금 그럼 뭐하냐? 코덱스 에이전트가 적어도 3개는 돌아야 하는거 아니냐?',
    initial, state('clarify', null, null, 'codex'))
  assert.match(workerNotice(pending), /Codex.*실행 전.*확인/)
  assert.doesNotMatch(workerNotice(pending), /최대 3개/)
  const corrected = expect(parallelCorrection, pending, state('min', 3, null, 'codex'))
  assert.match(workerNotice(corrected), /Codex.*최소 3개.*하한.*상한으로 삼지/)
  assert.doesNotMatch(workerNotice(corrected), /최대|까지만/)
  assert.equal(resolveWorkerDirective('계속 진행해', corrected), null)
  assert.deepEqual(initial, cap)
})

test('한 발화에서 병렬 대상과 잘못 적용한 상한을 함께 짚으면 새 대화에서도 하한을 정한다', () => {
  assert.equal(resolveWorkerDirective('적어도 3개'), null)
  assert.equal(resolveWorkerDirective(rejectThree), null)
  for (const previous of [null, cap, state('max', null, 2), state('range', 1, 2), state('range', 2, 3)]) {
    const current = expect(parallelCorrection, previous, floor)
    assert.equal(workerDelegationCheck(current, '작업자 최대 두 명으로 해.').conflict, true)
    assert.equal(workerDelegationCheck(current, '작업자 네 명 이상 써.').conflict, false)
  }
  expect(parallelCorrection, range, state('range', 3, 6))
  expect(parallelCorrection, state('max', null, 2, 'codex'), state('min', 3, null, 'codex'))
  expect('코덱스 워커를 기다리지 말고 동시에 돌려야 하는 거 아니야？\n최소 다섯 명이라고 했는데 왜 딱 5명만 돌리냐?'.normalize('NFD'),
    null, state('min', 5, null, 'codex'))
  expect('에이전트는 병렬로 진행해야 하지 않나? 네 개 이상 쓰라고 했더니 4개만 쓰는 게 어딨냐?',
    null, state('min', 4, null))
  expect('코덱스 병렬 워커는 돌아야 하지 않아? Codex 작업자 ' + rejectThree, null, state('min', 3, null, 'codex'))
  assert.equal(workerDelegationCheck(state('max', null, 1), parallelCorrection).conflict, false)
})

test('반문에 작업자와 병렬 실행이 분명하지 않거나 같은 수의 상한 정정이 아니면 적용하지 않는다', () => {
  for (const prompt of [
    parallelQuestion, '작업자가 지금 병렬로 돌고 있어? ' + rejectThree, '작업자를 기다려야 하는 거 아니야? ' + rejectThree,
    '파일을 병렬로 처리해야 하는 거 아니냐? ' + rejectThree, '하위 작업자를 병렬로 써야 하지 않아? ' + rejectThree,
    '작업자에게 파일을 병렬로 맡겨야 하는 거 아니냐? ' + rejectThree, '이번엔 ' + parallelCorrection,
    '전체 작업자를 병렬로 써야 하지 않아? Codex 작업자 ' + rejectThree,
    '전달: ' + parallelCorrection, '작업자: ' + parallelCorrection, '다른 작업자: ' + parallelCorrection,
    '번역해 줘. ' + parallelCorrection, '“' + parallelCorrection + '”', '> ' + parallelCorrection,
    '[T3 Code: scheduled task] ' + parallelCorrection, parallelCorrection + '. 이대로 전달해.',
    parallelQuestion + ' 적어도 3개라고 했더니 2개만 쓰냐?', parallelQuestion + ' 최소 세 명이라고 했는데 왜 3개만 돌리냐?',
    parallelQuestion + ' 적어도 3개라고 했더니 3개만 맞췄어.', parallelQuestion + ' 파일은 ' + rejectThree,
  ]) {
    for (const previous of [null, cap]) assert.equal(resolveWorkerDirective(prompt, previous), null, prompt)
  }
  assert.equal(resolveWorkerDirective('전체 작업자를 병렬로 써야 하지 않아? ' + rejectThree, state('max', null, 2, 'codex')), null)
})

test('무거운 시험을 하나씩 하라는 별도 지시와 함께 준 인원 하한은 이전 상한을 대체한다', () => {
  const initial = expect('에이전트 최대 세 명.', null, cap)
  assert.equal(resolveWorkerDirective('무거운 시험은 하나씩 해.', initial), null)
  for (const prompt of [
    '에이전트 세 명 이상 병렬로 돌려. 무거운 시험은 하나씩 해.',
    '무거운 시험은 하나씩 해. 에이전트 세 명 이상 병렬로 돌려.',
  ]) {
    const current = expect(prompt, initial, floor)
    assert.equal(workerDelegationCheck(current, '작업자 최대 두 명으로 해.').conflict, true, prompt)
    assert.equal(workerDelegationCheck(current, '작업자 최소 네 명으로 해.').conflict, false, prompt)
  }
})

test('시험 제한 옆에서 인원 지시가 불확실하거나 상충하면 기존 상한을 풀지 않는다', () => {
  const order = '에이전트 세 명 이상 병렬로 돌려.'
  const tests = '무거운 시험은 하나씩 해.'
  for (const clause of [
    '에이전트 세 명 이상 병렬로 돌려?', '승인되면 ' + order, '에이전트 세 명 이상 병렬로 돌렸어.',
    '“' + order + '”', '다른 작업자: ' + order, '위임: ' + order, '에이전트 세 명 이상은 아직 미확정이야.',
  ]) {
    for (const prompt of [clause + ' ' + tests, tests + ' ' + clause])
      assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
  }
  for (const prompt of [
    '> ' + tests + ' ' + order, '“' + order + ' ' + tests + '”', '[자동 알림] ' + tests + ' ' + order,
    '다른 작업자에게 전달해. ' + order + ' ' + tests, order + ' ' + tests + ' 에이전트 최대 두 명으로 해.',
    tests + ' ' + order + ' 방금 인원 지시는 철회해.', order + ' 무거운 시험 직렬 제한을 철회해.',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('현재 인원 질문 뒤에 되물은 Codex 범위를 다음 하한 정정까지 유지한다', () => {
  const initial = expect('동시 에이전트 최대 3개로 해', null, cap)
  const question = '코덱스 에이전트가 적어도 3개는 돌아야 하는거 아니냐?'
  const pending = expect('지금 몇 개 돌고 있어? ' + question, initial, state('clarify', null, null, 'codex'))
  expect('지금 그럼 뭐하냐? ' + question, initial, pending)
  expect('현재 몇 명이 돌아가고 있나요？\n' + question, initial, pending)
  assert.doesNotMatch(workerNotice(pending), /최대 3개|최소 3개/)
  const corrected = expect(parallelCorrection, pending, state('min', 3, null, 'codex'))
  assert.match(workerNotice(corrected), /Codex.*최소 3개/)
})

test('현재 인원만 묻거나 첫 질문에 별도 주체, 제한, 전달 표지가 있으면 조건을 바꾸지 않는다', () => {
  const question = '코덱스 에이전트가 적어도 3개는 돌아야 하는거 아니냐?'
  const status = '지금 몇 개 돌고 있어?'
  for (const prompt of [
    status, '현재 몇 명이 돌아가고 있나요?', '지금 Codex 에이전트 몇 개 돌고 있어?',
    '전체 작업자 몇 명이 병렬로 돌고 있어? ' + question, '최대 몇 개 돌고 있어? ' + question,
    '메모리 때문에 상한을 풀면 몇 개 돌고 있어? ' + question, '이번에는 몇 개 돌고 있어? ' + question,
    '전달: ' + status + ' ' + question, '다른 작업자: ' + status + ' ' + question,
    '> ' + status + '\n' + question, '[자동 알림] ' + status + ' ' + question,
    status + ' 적어도 3개는 돌아야 하는 거 아니냐?', status + ' 코덱스 에이전트 최소 3개 가능해?',
    status + ' 이번엔 ' + question, status + ' 하위 작업자가 적어도 3명은 있어야 하지 않아?',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('직접 지정한 인원 뒤에 우선순위를 되물어도 상한을 하한으로 교체한다', () => {
  const initial = expect('동시 에이전트 3개까지만 해봐.', null, cap)
  const current = expect('동시 에이전트 적어도 3개로 해. 병렬을 왜 막느냐? 내가 나중에 내린 지시가 더 우선이지 않나?', initial, floor)
  assert.match(workerDelegationNotice(current, '동시 에이전트 최대 3개로 해'), /최소 3개.*추가 상한/)
  expect('내가 방금 내린 요청이 더 우선 아니야？\n작업자 최대 두 명으로 해.'.normalize('NFD'), current, state('max', null, 2))
  expect('작업자 최소 4명으로 해. 내 나중 지시가 더 우선이지 않나?', range, state('range', 4, 6))
})

test('우선순위 반문만으로 인원 지시를 추론하거나 다른 조건을 생략하지 않는다', () => {
  const question = '내가 나중에 내린 지시가 더 우선이지 않나?'
  const order = '동시 에이전트 적어도 3개로 해.'
  for (const text of [
    '', '병렬을 왜 막느냐?', '동시 에이전트 적어도 3개로 해?', '최소 3개 맞지?', '적어도 3개.',
    '작업자 상한을 풀어.', '작업자 최소 4명, 최대 2명으로 해.', '하위 작업자 최소 3명으로 해.',
    'Codex 에이전트 최소 4개로 해.', '이번에는 ' + order, '앞으로 ' + order,
    '“' + order + '”', '> ' + order, '다른 작업자: ' + order, '[T3 Code: scheduled task] ' + order,
    order + ' 작업자 최대 1명으로 해.', order + ' 병렬 권한도 넘겨?', order + ' 이번에만 병렬이야?',
    order + ' 다른 작업도 병렬로 해?', order + ' 중단해.', order + ' 검토를 계속해.',
  ]) {
    const prompt = (text + ' ' + question).trim()
    assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
  }
  assert.equal(resolveWorkerDirective('작업자 최소 7명으로 해. ' + question, range), null)
  assert.equal(resolveWorkerDirective(order + ' 최신 지시가 우선?', cap), null)
  assert.equal(resolveWorkerDirective(order + ' 내가 나중에 내린 지시가 더 우선이지 않아.', cap), null)
  assert.equal(workerDelegationCheck(floor, '작업자 최대 1명으로 해. ' + question).conflict, false)
})

test('수와 어순이 달라도 한쪽 기준을 직접 교체할 수 있다', () => {
  expect('동시에 세 명까지만 써 봐', null, cap)
  expect('동시 작업자는 많아야 세 명으로 해 줘.', null, cap)
  expect('최소 두 명의 작업자를 써', null, state('min', 2, null))
  expect('서브 에이전트를 적어도 12개로 나눠', null, state('min', 12, null))
  expect('Codex 워커를 다섯 명 이상 병렬로 돌려 줘', null, state('min', 5, null, 'codex'))
  expect('에이전트 3개 이하로 줄여'.normalize('NFD'), floor, cap)
  expect('아니, 적어도 세 명은 써 줘', cap, floor)
  expect('최대 3명이 아니라 최소 3명이야', cap, floor)
  expect('작업자 세 명까지만 말고 적어도 네 명으로 바꿔', cap, state('min', 4, null))
  expect('작업자는 이제부터 적어도 네 명으로 해', cap, state('min', 4, null))
  expect('적어도 다섯 개라고 했는데 왜 딱 다섯 개만 돌리냐?', cap, state('min', 5, null))
  expect('작업자 3명은 상한이 아니라 하한이야', cap, floor)
  expect('이제 최대 2명으로 해', floor, state('max', null, 2))
  expect('동시 에이전트 최대 0개로 제한해', cap, state('max', null, 0))
})

test('수사의문과 상충하는 범위는 확인 대상으로 남기고 일반 질문은 무관하게 둔다', () => {
  expect('작업자 최소 세 명은 있어야 하지 않아?', null, clarify)
  expect('최소 3개는 돌아야 되는 거 아냐?', cap, clarify)
  expect('적어도 세 명 맞지?', cap, clarify)
  expect('적어도 세 명 쓰는 게 맞아?', cap, clarify)
  expect('3개까지만?', floor, clarify)
  expect('Codex 에이전트는 최소 4개 돌려', cap, state('clarify', null, null, 'codex'))
  expect('전체 에이전트 최대 8개로 해', state('min', 3, null, 'codex'), clarify)
  expect('작업자는 최소 5명, 최대 4명으로 해', cap, clarify)
  expect('최소 5개, 최소 6개로 해', cap, clarify)
  for (const prompt of [
    '지금 작업자 몇 명이야?', '작업자 3명 이상 돌아가고 있어?', '에이전트 최대 3개까지 가능해?',
    '에이전트 최소 3개가 필요할까?', '작업자 3명만 쓰면 어때?', '왜 3개만 돌려?', '3명이면 충분해?',
    '에이전트를 3개까지만 해볼까?', '작업자 최대 3명이야?', '작업자 세 명만 써?', '최소 3명이면 얼마나 걸려?',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('직접 지정한 구간은 양 끝을 구별하고 한쪽만 바꾸거나 철회할 수 있다', () => {
  expect('에이전트 최소 2개, 최대 6개로 실행해', null, range)
  expect('작업자는 여섯 명 이하 두 명 이상으로 배정해', null, range)
  expect('병렬 워커 2~6명으로 해', null, range)
  expect('에이전트는 두 개부터 여섯 개까지 써', null, range)
  expect('하한을 3개로 바꿔', range, state('range', 3, 6))
  expect('최대 5명으로 줄여', range, state('range', 2, 5))
  expect('최소 7개로 늘려', range, clarify)
  expect('상한은 풀어 줘', range, state('min', 2, null))
  expect('하한 철회', range, state('max', null, 6))
  expect('6개 제한만 없애', range, state('min', 2, null))
  expect('7개 제한만 없애', range, clarify)
  expect('적어도 3개라고 했더니 3개만 하는 게 어딨냐', range, state('range', 3, 6))
  expect('동시 에이전트 수 제한을 철회해', range, state('withdrawn', null, null))
  expect('그 제한은 해제해', cap, state('withdrawn', null, null))
  assert.equal(resolveWorkerDirective('상한을 풀어', floor), null)
  assert.equal(resolveWorkerDirective('최소 두 명', state('withdrawn', null, null)), null)
})

test('같은 작업자 수 기준을 두 문장으로 바로잡으면 철회한 쪽은 남지 않는다', () => {
  const five = state('min', 5, null)
  expect('작업자 상한을 풀어. 최소 5명으로 해.', cap, five)
  expect('작업자 상한을 풀어. 대신 하한을 5명으로 정해.', cap, five)
  expect('상한은 철회해! 작업자는 적어도 다섯 명 써 줘.', range, five)
  expect('작업자 최소 5명으로 바꿔. 상한은 없애 줘.', range, five)
  expect('작업자 3명 제한 해제. 하한은 5명으로 정해.', cap, five)
  expect('하한을 풀어. 최대 3명으로 해.', range, cap)
  expect('코덱스 에이전트 상한을 해제해.\n최소 5개 돌려.', state('max', null, 3, 'codex'), state('min', 5, null, 'codex'))
  expect('작업자 7명 상한을 없애. 최소 5명으로 해.', cap, clarify)
  for (const prompt of [
    '작업자 상한을 풀어. 최소 5명으로 할까?', '작업자 상한 풀어? 최소 5명으로 해.',
    '작업자 상한 풀어. 파일 최소 5개로 해.', 'API 제한을 풀어. 작업자 최소 5명으로 해.',
    '전체 작업자 상한 풀어. Codex 에이전트 최소 5명으로 해.', '작업자 상한을 풀어. 최소 5명으로 하지 마.',
    '작업자 상한을 풀어. 최소 5명으로 해. 단, 검토할 때만.', '작업자 상한을 풀어. 최소 50.5명으로 해.',
    '작업자 상한을 풀어. 최소 10000명으로 해.', '“작업자 상한을 풀어. 최소 5명으로 해.”',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('한시 해제 뒤 세션의 상한과 하한을 각각 철회하면 위임에 이전 숫자가 남지 않는다', () => {
  const session = expect('에이전트 최소 2명, 최대 5명', null, state('range', 2, 5))
  const removed = state('withdrawn', null, null)
  assert.deepEqual(resolveWorkerDirective('이번엔 에이전트 제한 철회', session),
    { next: removed, notice: workerNotice(removed), temporary: true })
  // 다음 직접 요청은 저장소가 한시 조건을 제외하고 넘긴 세션 기준으로 해석한다.
  const current = expect('이제부터 에이전트 상한 철회. 에이전트 하한 철회.', session, removed)
  assert.deepEqual(workerDelegationCheck(current, '에이전트 1명만 써'), { notice: '', conflict: false })
  expect('코덱스 작업자 두 명 하한을 풀어. 그리고 여섯 명 상한을 해제해.', state('range', 2, 6, 'codex'),
    state('withdrawn', null, null, 'codex'))
  expect('상한을 철회해. 하한을 철회해. 검토를 계속해.', range, removed)
  assert.deepEqual(resolveWorkerDirective('이번엔 작업자 하한 철회. 상한 철회.', range),
    { next: removed, notice: workerNotice(removed), temporary: true })
})

test('두 철회가 같은 구간의 양 끝을 지목하지 않으면 일부만 해제하지 않는다', () => {
  for (const prompt of [
    '전체 작업자 상한 철회. Codex 에이전트 하한 철회.', '코덱스 워커 상한 철회. 하한 철회.',
    '작업자 상한 철회. 하위 작업자 하한 철회.', '서브 에이전트 상한 철회. 하한 철회.',
    '작업자 상한 철회. 파일 하한 철회.', '작업자 상한 철회. 최대 해제.', '제한 철회. 하한 철회.',
    '작업자 상한은 없어. 하한은 없음.', '상한은 철회해. 하한은 없어.', '상한 철회. 하한 철회했어.',
    '상한 철회. 하한 철회?', '상한 철회. 하한은 철회하지 마.', '“작업자 상한 철회. 하한 철회.”',
    '이번엔 작업자 상한 철회. 이제부터 하한 철회.',
  ]) assert.equal(resolveWorkerDirective(prompt, range), null, prompt)
  for (const previous of [null, cap, floor, clarify, state('withdrawn', null, null)])
    assert.equal(resolveWorkerDirective('작업자 상한 철회. 하한 철회.', previous), null)
  expect('작업자 7명 상한 철회. 2명 하한 철회.', range, clarify)
  expect('작업자 6명 상한 철회. 3명 하한 철회.', range, clarify)
})

test('끝의 단순한 진행 요청은 명시적인 상하한 변경과 철회를 가리지 않는다', () => {
  const initial = expect('작업자 최대 3명으로 해', null, cap)
  const withdrawn = expect('작업자 상한을 철회해. 검토를 계속해.', initial, state('withdrawn', null, null))
  assert.equal(resolveWorkerDirective('검토를 계속해.', withdrawn), null)
  expect('상한을 철회해. 이어서 진행해.', range, state('min', 2, null))
  expect('작업자 하한은 해제해! 그리고 작업을 계속해 줘.', range, state('max', null, 6))
  expect('작업자 하한을 3명으로 바꿔.\n검토를 이어가 주세요.', range, state('range', 3, 6))
  expect('상한을 4명으로 줄여. 계속 진행해.', range, state('range', 2, 4))
  expect('작업자 상한을 없애. 대신 최소 3명으로 해. 하던 작업을 계속해.', range, floor)
  const temporary = state('max', null, 1)
  assert.deepEqual(resolveWorkerDirective('이번엔 에이전트 1명만 써. 점검을 계속해.', initial),
    { next: temporary, notice: workerNotice(temporary), temporary: true })
})

test('진행 요청에 질문, 권한 이전, 자식 작업, 조건이나 다른 숫자가 섞이면 기준을 바꾸지 않는다', () => {
  for (const prompt of [
    '작업자 상한을 철회해? 검토를 계속해.', '작업자 상한을 철회해. 검토를 계속해?',
    '작업자 상한을 철회해. 병렬로 검토를 계속할까?', '작업자 상한을 철회해. 권한 위임 때문에 기다리는 거야?',
    '뭐해? 작업자 상한을 철회해. 검토를 계속해.', '“작업자 상한을 철회해.” 검토를 계속해.',
    '작업자 상한을 철회해. 검토를 계속하라고 전달해.', '위임받은 작업자 상한을 철회해. 계속 진행해.',
    '작업자 상한을 철회해. 승인 권한을 넘겨서 검토를 계속해.', '작업자 상한을 철회해. 파일 2개만 계속 검토해.',
    '작업자 상한을 철회해. 하위 과제는 2개만 해. 계속해.', '하위 작업자 최대 1명으로 해. 검토를 계속해.',
    '작업자 상한을 철회해. 검토가 끝나면 계속 진행해.', '필요하면 작업자 상한을 철회해. 계속해.',
    '작업자 상한을 철회하지 마. 계속해.', '작업자 상한을 철회하지 말라는 게 아니야. 검토를 계속해.',
    '작업자 상한을 철회해. 검토를 계속하지 말지 마.', '최대 1개만 해. 검토를 계속해.',
    'Codex 작업자 상한을 철회해. 계속해.', '작업자 최소 2명 맞지? 계속해.',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('위임 내용은 같은 범위에 명시한 인원 구간이 겹치지 않을 때만 수치로 경고한다', () => {
  const codex = Object.freeze(state('min', 3, null, 'codex'))
  assert.match(workerDelegationNotice(floor, '에이전트 1명만 해'), /최대 1개.*최소 3개.*충돌/)
  assert.match(workerDelegationNotice(cap, '전체 작업자는 최소 4명으로 해.'), /최소 4개.*최대 3개.*충돌/)
  assert.match(workerDelegationNotice(codex, 'Codex 에이전트 1~2개로 써.'), /최대 2개.*최소 3개.*충돌/)
  assert.match(workerDelegationNotice(range, '작업자 7~8명으로 해.'), /최소 7개.*최대 6개.*충돌/)
  const check = workerDelegationNotice(floor, '검토해')
  assert.match(check, /대조/)
  assert.doesNotMatch(check, /충돌|[0-9]/)
  for (const task of [
    '에이전트 3명만 해', '작업자 2~4명으로 해', '에이전트 최소 1명으로 해', '에이전트 1명만 해?',
    '에이전트 1명만 쓰지 마.', '“에이전트 1명만 해”', '에이전트 1명만 해. 라고 전달해.',
    '작업자마다 작업 1개만 해', '하위 작업자 1명만 써', '서브 에이전트 1명만 써', '자식의 하위 과제 1개만 해',
    '에이전트에게 파일 1개만 줘', '1명만 해', '동시에 한 명만 써', '작업자 상한을 철회해.',
    '에이전트 1명만 해. 다른 작업은 4명이 해.', 'Codex 에이전트 1명만 써', '조건부로 작업자 1명만 써',
    '이번엔 앞으로 작업자 1명만 써.', '병렬로 뭐 해? 에이전트 1명만 해.', ' '.repeat(1200) + '에이전트 1명만 해',
    '에이전트 1명만 해. 내부 문구는 비공개.', '', null, { task: '에이전트 1명만 해' },
  ]) assert.equal(workerDelegationNotice(floor, task), check, String(task))
  assert.equal(workerDelegationNotice(codex, '에이전트 1명만 해'), check)
  assert.equal(workerDelegationNotice(clarify, '작업자 1명만 써'), check)
  for (const empty of [null, {}, state('withdrawn', null, null), { ...floor, min: '원문' }])
    assert.equal(workerDelegationNotice(empty, '에이전트 1명만 해'), '')
  assert.deepEqual(floor, state('min', 3, null))
})

test('긴 위임의 독립된 동시 Codex 상한은 기존 경고만 반환하고 사용자 조건을 바꾸지 않는다', () => {
  const codex = Object.freeze(state('min', 3, null, 'codex'))
  const warning = workerDelegationCheck(codex, 'Codex 에이전트 1명만 써.')
  assert.equal(warning.conflict, true)
  assert.match(warning.notice, /최대 1개.*최소 3개.*충돌/)
  assert.deepEqual(workerDelegationCheck(codex, '입력을 검토해.\n전체 동시 Codex 에이전트는 최대 1명으로 제한하세요.'), warning)
  for (const line of [
    '전체 동시 Codex 에이전트는 최대 1명으로 제한해.',
    '전체 동시 Codex 에이전트를 1명으로 제한해.',
    '동시 Codex 에이전트 1명만 써.',
    '전체 코덱스 동시 에이전트 수 상한: 한 명.'.normalize('NFD'),
  ]) {
    const task = [
      '검토 번호 review-742. 마감 11:30 KST.', '화면 배치와 입력 동작을 확인해. '.repeat(80),
      line, '파일 2개를 읽고 원인과 재현 순서를 보고해.',
    ].join('\r\n')
    assert.ok(task.length > 1024)
    assert.deepEqual(workerDelegationCheck(codex, task), warning, line)
    assert.equal(resolveWorkerDirective(task, codex), null)
    assert.equal(workerDelegationCheck(floor, task).conflict, false)
  }
  assert.deepEqual(codex, state('min', 3, null, 'codex'))
})

test('위임의 대상과 효력이 불분명하거나 별도의 조건이 있으면 일반 안내만 준다', () => {
  const codex = state('min', 3, null, 'codex')
  const check = workerDelegationCheck(codex, '검토해')
  const limit = '전체 동시 Codex 에이전트는 최대 1명으로 제한해.'
  for (const body of [
    '이 소과제에 Codex 에이전트 1명만 배정해.', 'Codex 에이전트 1명만 써.', '전체 동시 에이전트 1명만 써.',
    '전체 동시 Claude 에이전트 1명만 써.', '이 과제에만 적용해.\n' + limit, '다른 세션에서만\n' + limit,
    '예시\n' + limit, '예:\n' + limit, '이전에 받은 요청\n' + limit, limit + '\n라고 전달했어.', '“\n' + limit + '\n”',
    '> ' + limit, '    ' + limit, '```text\n' + limit + '\n```', '~~~\n' + limit + '\n~~~',
    limit + '\n위 제한을 철회해.', limit + '\n이 제한은 적용하지 마.', '메모리가 부족하면\n' + limit,
    '가정해 보자.\n' + limit, limit.replace('제한해.', '제한하지 마.'), limit.replace('.', '?'),
    limit + ' 이어서 검토해.', limit + '\n동시 Codex 에이전트는 최소 4명으로 해.',
    limit + '\n대신 4명만 써.', limit + '\n최소 4개는 돌려.', limit + '\n' + limit, limit.replace('1명', '3명'),
    limit.replace('최대 1명', '최소 1명'), limit.replace('최대 1명으로 제한해', '1명으로 해'), limit.replace('1명', '0 1명'),
  ]) assert.deepEqual(workerDelegationCheck(codex, '마감 11:30 KST.\n' + body + '\n결과를 알려줘.'), check, body)
})

test('긴 위임은 상한 안에서 끝까지 읽고 초과분을 잘라서 판단하지 않는다', () => {
  const codex = state('min', 3, null, 'codex')
  const task = '전체 동시 Codex 에이전트는 1명만 써.\n파일을 확인해.'.padEnd(8192)
  assert.equal(workerDelegationCheck(codex, task).conflict, true)
  const check = workerDelegationCheck(codex, '검토해')
  assert.deepEqual(workerDelegationCheck(codex, task.slice(0, -8) + '\n상한 철회.'), check)
  assert.deepEqual(workerDelegationCheck(codex, task + ' '), check)
  assert.deepEqual(workerDelegationCheck(codex, '동시 Codex 에이전트 1명만 써.'.padEnd(1025)), check)
})

test('현재 하한과 같은 전체 또는 동시 인원 상한에는 충돌 없이 추가 지시를 확인한다', () => {
  const codex = Object.freeze(state('min', 3, null, 'codex'))
  const expected = {
    conflict: false, capReminder: true,
    notice: '동시 Codex 에이전트는 최소 3개입니다. 이 하한을 상한으로 삼지 마세요. 실행 전에 추가 상한이 실제 사용자 지시인지 확인하세요.',
  }
  for (const task of [
    '전체 동시 Codex 에이전트 최대 3명으로 제한해',
    '입력 검토를 위임할게.\n동시 Codex 에이전트는 3명만 써.',
    '전체 Codex 에이전트는 3명까지만 써.',
    '동시 코덱스 에이전트 세 명으로 제한해.'.normalize('NFD'),
    '검토 번호 review-742.\r\n' + '입력 흐름을 확인해. '.repeat(120) + '\r\n전체 Codex 동시 에이전트 수 상한: 3명.\r\n결과를 알려줘.',
  ]) assert.deepEqual(workerDelegationCheck(codex, task), expected, task)
  for (const task of ['동시 에이전트 3명만 써.', '검토해.\n전체 에이전트는 최대 세 명으로 제한해.']) {
    assert.deepEqual(workerDelegationCheck(floor, task), { ...expected, notice: expected.notice.replace('Codex ', '') })
  }
  const revised = Object.freeze({ ...codex, min: 5, previousMax: 3, taskId: 'review-742' })
  assert.deepEqual(workerDelegationCheck(revised, '동시 Codex 에이전트는 5명 이하로 해.'),
    { ...expected, notice: expected.notice.replace('3개', '5개') })
  assert.deepEqual(codex, state('min', 3, null, 'codex'))
})

test('하한 전용이 아니거나 위임의 범위나 효력이 모호하면 동수 상한 확인을 덧붙이지 않는다', () => {
  const codex = state('min', 3, null, 'codex')
  const task = '전체 동시 Codex 에이전트 최대 3명으로 제한해.'
  const check = workerDelegationCheck(codex, '검토해')
  for (const current of [
    floor, state('min', 2, null, 'codex'), state('max', null, 3, 'codex'),
    state('range', 3, 6, 'codex'), state('range', 3, 3, 'codex'), state('clarify', null, null, 'codex'),
  ]) assert.deepEqual(workerDelegationCheck(current, task), check)
  assert.deepEqual(workerDelegationCheck(state('withdrawn', null, null, 'codex'), task), { notice: '', conflict: false })
  assert.deepEqual(workerDelegationCheck(floor, '에이전트 3명만 해'), check)
  for (const body of [
    'Codex 에이전트 3명만 해', '전체 에이전트 3명만 해', '소과제에 Codex 에이전트 3명만 배정해.',
    '개별 배정\n' + task, '1인당\n' + task, '예를 들어\n' + task, '“' + task + '”', '    ' + task, task + '\n위 제한은 철회해.',
    '메모리가 부족하면\n' + task, '조건: 여유가 있을 때만\n' + task, '마감 11:30 KST.\n' + task,
    task + '\n오늘 3시까지', '위임 호스트 요약\n' + task, '[T3 Code: task summary]\n' + task, '[위임]\n' + task,
    task + '\n동시 Codex 에이전트 최소 4명으로 해.', task.replace('최대', '최소'), task.replace('.', '?'),
    '동시 Codex 에이전트 1~3명으로 써.', '동시 Codex 에이전트 3명으로 해.', task.replace('3명', '4명'),
  ]) assert.deepEqual(workerDelegationCheck(codex, body), check, body)
  const disjoint = workerDelegationCheck(codex, '마감 11:30 KST.\n' + task.replace('3명', '1명'))
  assert.equal(disjoint.conflict, true)
  assert.ok(!Object.hasOwn(disjoint, 'capReminder'))
})

test('구간의 재확인과 일반적인 가능 여부 질문을 구분한다', () => {
  for (const prompt of [
    '작업자 최소 4명, 최대 6명 맞지?', '에이전트 4~6개 맞아?', '작업자 네 명부터 여섯 명까지?',
    '작업자 여섯 명 이하 네 명 이상 쓰는 게 맞지?', '4명 이상 6명 이하로 해야 하는 거 아니냐?',
  ]) expect(prompt, cap, clarify)
  for (const prompt of [
    '작업자 최소 4명, 최대 6명 가능해?', '작업자 4~6명으로 할까?', '작업자 4~6명은 얼마나 걸려?',
    '작업자 4~6명 써?', '작업자 4명 이상 6개 이하 맞지?', '작업자 4~10000명 맞지?',
    '재고 최소 4개, 최대 6개 맞지?', '테스트용 워커 4~6명 맞아?', '예시. 작업자 최소 4명, 최대 6명 맞지?',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('이번 턴에 한정한 발언은 반환값에만 수명을 표시한다', () => {
  const one = state('max', null, 1)
  for (const prompt of [
    '이번엔 작업자 최대 1명으로 해', '이번에는 작업자 한 명만 써 줘', '이번 턴 에이전트 1개까지만 돌려',
    '이번 요청에만 작업자 최대 한 명으로 해', '작업자는 이번 턴에만 최대 1명으로 해', '아니, 이번엔 최대 한 명만.',
    '작업자 최대 1명으로 이번 요청에만 해',
  ]) {
    assert.deepEqual(resolveWorkerDirective(prompt, cap), { next: one, notice: workerNotice(one), temporary: true }, prompt)
  }
  const five = state('min', 5, null)
  assert.deepEqual(resolveWorkerDirective('이번엔 작업자 상한을 풀어. 최소 5명으로 해.', cap),
    { next: five, notice: workerNotice(five), temporary: true })
  assert.deepEqual(resolveWorkerDirective('이번에는 작업자 최소 4명, 최대 6명 맞지?', cap),
    { next: clarify, notice: workerNotice(clarify), temporary: true })
  expect('앞으로 작업자 최대 1명으로 해', cap, one)
  expect('이번엔 뭐 해? 작업자 최대 1명으로 해', cap, one)
  for (const prompt of [
    '이번엔 작업자 최대 1명으로 할까?', '이번 요청에만 파일 1개만 확인해', '이번 턴 작업자 1명만 쓰지 마',
    '이번에는 작업자 상한을 풀어. 앞으로 최소 5명으로 해.', '이번엔 작업자 1명만 해. 다음엔 3명만 해.',
    '이번 턴부터 작업자 1명만 써', '이번엔 작업자 최대 1명으로 해. 라고 적어 줘.',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('사용자 원문과 인용, 제안, 설명, 자동 턴, 다른 발화자의 지시를 구분한다', () => {
  const line = '작업자 최소 5명으로 바꿔'
  for (const prompt of [
    '“' + line + '”', '「' + line + '」', '`' + line + '`', '> ' + line, '인용: ' + line, '예시. ' + line,
    '예를 들어 ' + line, '그때 ' + line + ' 달라고 했다', line + ' 라고 했던 거야', line + '라고 할까?',
    '적어도 3개라고 했더니 3개만 맞췄어', '적어도 3개라고 했더니 3개만 하고 있어',
    '적어도 3개라고 했더니 4개만 맞추는 게 어딨냐',
    '과거에 뭐라고 했지? ' + line, '제안: ' + line, '다음 주에 ' + line, '예약해 줘. ' + line,
    '[15분 점검 예약] ' + line, '[scheduled check] ' + line, '자동 턴\n' + line, '[위임] ' + line,
    '[T3 Code: an agent sent this message, not the user.]\n' + line, '다른 작업자: ' + line,
    '<task-notification>' + line + '</task-notification>', '<system-reminder>알림</system-reminder>\n' + line,
    '<subagent_notification>' + line + '</subagent_notification>', '# AGENTS.md instructions\n' + line,
    'AGENTS.md에서 뭐라고 했지? ' + line, 'AGENTS 최소 5명으로 해', '위키에 다음 문장을 남겨줘. ' + line,
    line + '. 라고 했었어?', '리뷰할 때만? ' + line,
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
})

test('대상과 단위, 숫자 전체, 부정과 시간 조건을 확인하고 별도 목적에는 적용하지 않는다', () => {
  for (const prompt of [
    '작업자에게 파일 3개만 줘', '에이전트 한 명당 최대 3개씩 해', '재고는 3개 이상', '작업은 3개까지만 해봐',
    '에이전트 로그 최소 3개 확인해', '문서 3개만 읽어', '에이전트는 최대 3개 파일만 봐',
    '검토용 에이전트 최소 3개만 써', '다른 세션은 에이전트 3개까지만 해봐', '테스트할 때 작업자는 3명만 써',
    'Claude 에이전트 최소 5개로 해', '클로드는? 작업자 5명 이상 써', 'Gemini 워커 최대 2명',
    '에이전트 최소 세 팀', '워커 최소 3개씩', '최대 3개로 하지 마', '작업자 3명 이상 쓰지 마',
    '최소 3개가 아니야', '작업자 최소 3개가 아냐', '작업자 최소 3개로 안 해도 돼', '에이전트 제한 풀지 마',
    '작업자는 3시간 이상 돌려', '에이전트 최소 3개월', '작업자 3명만 10분 써', '3시까지 작업자 최대 4명',
    '워커 최대 1 3개', '워커 최대 1.3개', '에이전트 1,003개만', '에이전트 0개 이상', '작업자 03개만',
    '작업자 -3명 이상', '작업자 +3명 이상', '작업자 3e2명 이상', '작업자 A3명 이상', '작업자 ③명 이상',
    '작업자 십세 명 이상', '작업자 최소 세 명단', '작업자 3\u200b명 이상', '작업자 10000명 이상', '작업자 9007199254740993명 이상',
  ]) assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
  assert.equal(resolveWorkerDirective('적어도 3개'), null)
  assert.equal(resolveWorkerDirective('그 제한은 풀어'), null)
})

test('안전한 상태만 전달하며 입력이나 잘못된 상태 값을 안내에 내보내지 않는다', () => {
  for (const malformed of [null, undefined, {}, { ...cap, scope: 'other' }, { ...cap, max: '원문' },
    { ...range, min: 7 }, { ...floor, min: -3 }, { ...cap, mode: 'unknown' }]) {
    assert.equal(workerNotice(malformed), '')
    assert.equal(resolveWorkerDirective('적어도 3개', malformed), null)
  }
  for (const prompt of [null, undefined, {}, '', '   ']) assert.equal(resolveWorkerDirective(prompt, cap), null)
  const result = resolveWorkerDirective('에이전트 3개까지만 해봐. 기기 부하 때문이야?', { ...floor, raw: '이전 원문' })
  assert.deepEqual(result, { next: cap, notice: workerNotice(cap) })
  assert.doesNotMatch(JSON.stringify(result), /기기 부하|이전 원문/)
})

import { resolveActionDirective, resolveDeadlineDirective, resolveMissingConditions } from '../src/directive-context.mjs'

const running = Object.freeze({ paused: false, readOnly: false })
const paused = Object.freeze({ paused: true, readOnly: false })
const reading = Object.freeze({ paused: false, readOnly: true })
const pausedReading = Object.freeze({ paused: true, readOnly: true })

test('병렬 인원 정정만으로 중단, 읽기 전용, 무거운 시험의 직렬 조건을 바꾸지 않는다', () => {
  for (const previous of [reading, paused, pausedReading])
    assert.equal(resolveActionDirective(parallelCorrection, previous), null)
  assert.equal(resourceInstruction('무거운 시험은 하나씩 해.')?.serialHeavy, true)
  assert.equal(resourceInstruction(parallelCorrection, { includeCreditHold: true }), null)
})

test('상단 Markdown 인용 뒤 본인의 인원 명령만 현재 범위와 대조한다', () => {
  expect('> 작업자 최대 1명으로 해.\n작업자 최소 3명으로 해.', cap, floor)
  expect('> 이번에는 Codex 작업자 상한을 철회해.\r\n> 작업도 멈춰.\r\n\r\n하한을 3명으로 바꿔.',
    range, state('range', 3, 6))
  expect('> 작업자 하한을 없애.\n\n작업자 상한을 철회해. 검토를 계속해.', range, state('min', 2, null))
  const one = state('max', null, 1)
  const prompt = '> 작업자는 최소 네 명으로 해.\n이번엔 작업자 한 명만 써.'
  assert.deepEqual(resolveWorkerDirective(prompt, floor), { next: one, notice: workerNotice(one), temporary: true })
  assert.equal(workerDelegationCheck(floor, prompt).conflict, false)
  assert.equal(resolveWorkerDirective('> 작업자 최대 1명으로 해.\n상한을 철회해.'), null)
  assert.equal(resolveWorkerDirective('> 작업자 최대 1명으로 해.\n최소 3명 맞지?', cap), null)
})

test('인용 안의 작업자 표기는 그 아래에서 직접 정정한 상한과 하한을 가리지 않는다', () => {
  const initial = expect('작업자 최대 3명으로 해', null, cap)
  expect('> 다른 작업자: 최대 3명으로 해\n작업자 적어도 3명으로 해.', initial, floor)
  expect('> 작업자：이번엔 Codex 작업자 한 명만 써.\r\n\r\n작업자 하한을 3명으로 바꿔.',
    range, state('range', 3, 6))
  const quote = '> 작업자: 작업자 최대 1명으로 해.'
  assert.equal(resolveWorkerDirective(quote, floor), null)
  assert.equal(resolveWorkerDirective(quote + '\n알겠어.', floor), null)
  assert.equal(resolveWorkerDirective(quote + '\n상한을 철회해.'), null)
  assert.equal(workerDelegationCheck(floor, quote + '\n작업자 1명만 써.').conflict, false)
  assert.deepEqual(resolveActionDirective('> 작업자: 계속해.\n잠깐만.'), paused)
  assert.equal(resolveActionDirective('> 다른 작업자: 계속해.\n알겠어.', pausedReading), null)
})

test('인용문의 반대 동작을 섞지 않고 하단의 중단, 재개, 읽기 전용 요청을 적용한다', () => {
  assert.deepEqual(resolveActionDirective('> 계속해.\n작업 중단해.'), paused)
  assert.deepEqual(resolveActionDirective('> 작업 중단해.\n> 수정 금지.\n\n이제 다시 진행해.', pausedReading), running)
  assert.deepEqual(resolveActionDirective('  > 재개해.\r\n이번엔 검토만 해.', paused), pausedReading)
  assert.deepEqual(resolveActionDirective('> 수정해 줘.\n작업 멈춰. 수정 금지.'), pausedReading)
  assert.deepEqual(resolveActionDirective('> 멈춰.\n다시 진행해. 단, 수정하지 마.', paused), reading)
  assert.equal(resolveActionDirective('> 멈춰.\n작업자 최대 한 명만 써.', pausedReading), null)
})

test('인용 단독, 분리된 조각, 코드, 전달·자동 알림과 조건부 답글에는 지시를 적용하지 않는다', () => {
  for (const command of ['계속해.', '작업자 최소 5명으로 해.']) {
    for (const prompt of [
      '> ' + command, '> 이전 안내\n> ' + command, '>\n' + command, command + '\n> 이전 안내',
      '다른 작업이면\n> 이전 안내\n' + command, '> 이전 안내\n' + command + '\n> 다음 안내',
      '> 이전 안내\n    ' + command, '> 이전 안내\n\t' + command,
      '> 이전 안내\n```text\n' + command + '\n```', '> 이전 안내\n~~~\n' + command + '\n~~~',
      '> 이전 안내\n<pasted_content>' + command + '</pasted_content>', '> 이전 안내\n출처 2 | 본문\n' + command,
      '> 이전 안내\nchannel 2 | 본문\n' + command, '> 이전 안내\n<!-- 조건 -->\n' + command,
      '> 이전 안내\n“' + command + '”', '> 이전 안내\n인용: ' + command, '> 이전 안내\n전달: ' + command,
      '> 이전 안내\n[15분 점검 예약] ' + command, '> 이전 안내\n자동 알림：' + command,
      '> 이전 안내\n[T3 Code: the agent in T3 thread "mcp:example" sent this message, not the user.]\n' + command,
      '> [assistant-quote-1]\n' + command, '> 위임: 다른 작업자의 요청\n' + command,
      '> 작업자:\n' + command, '> 작업자: 위임: 첫 요청\n' + command,
      '> 다른 작업자: 위임 내용: 첫 요청\n' + command, '> 작업자: Act as the implementation sub-agent for this task.\n' + command,
      '> 작업자: 다른 작업자: 이전 요청\n' + command, '> 다른 작업자: [위임] 요청\n' + command,
      '> 작업자: 전달받은 말\n> 자동 알림: 예약 작업\n' + command, '> > 작업자: 이전 요청\n' + command,
      '> 작업자: 이전 요청\n> > 다음 인용\n' + command, '> 작업자: 이전 요청\n다른 작업자: ' + command,
      '> 다른 작업자: [T3 Code: the agent in T3 thread "mcp:example" sent this message, not the user.]\n' + command,
      '> 이전 안내\n<system-reminder>알림</system-reminder>\n' + command,
      '> 이전 안내\n승인되면 ' + command, '> 이전 안내\n' + command + ' 라고 전달해 줘.',
    ]) {
      assert.equal(resolveWorkerDirective(prompt, cap), null, prompt)
      assert.equal(resolveActionDirective(prompt, pausedReading), null, prompt)
    }
  }
})

test('중단은 명확한 재개까지 유지하고 명시적으로 반복한 지시는 확인 시각을 갱신할 수 있다', () => {
  for (const prompt of [
    '아니, 잠깐만!', '잠깐 잠깐', '잠시만요.', '일단 좀 멈춰 봐', '잠깐만 기다려 주세요',
    '하던 작업을 잠시 중단해 줘.', '지금 하고 있는 거 일단 멈춰', '일시정지', '지금은 아무것도 하지 마.',
    '잠시 작업 중지해 주세요'.normalize('NFD'), '멈춰! 멈춰!', '더 이상 진행하지 말아 줘.', '일단 멈추고 기다려.',
  ]) {
    assert.deepEqual(resolveActionDirective(prompt), paused, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), paused, prompt)
  }
  for (const prompt of ['지금 어디까지 했어?', '왜 멈췄어?', '응', '알겠어', '작업자 최대 2명으로 해', '수정해 줘'])
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
  for (const prompt of [
    '이제 재개해', '다시 진행해 줘.', '이어서 해', '그래, 하던 거 마저 해 봐', '이제 다시 하던 작업 계속해.',
    '작업을 재개하세요.', '계속 진행해! 계속해!', '그럼 이어 가 주세요', '계속해도 돼.',
  ]) {
    assert.deepEqual(resolveActionDirective(prompt, paused), running, prompt)
    assert.deepEqual(resolveActionDirective(prompt, running), running, prompt)
    assert.equal(resolveActionDirective(prompt), null, prompt)
  }
})

test('이번 요청의 수정 금지는 다음 직접 발화에서 끝나고 중단 여부와 독립적이다', () => {
  for (const prompt of [
    '이번 요청은 읽기 전용으로만 검토해 줘.', '이번 턴에는 읽기 전용.', '이번엔 확인만 해봐',
    '아직은 수정하지 마.', '수정은 하지 말아 줘', '파일 수정 금지', '코드는 건드리지 마세요.',
    '아무것도 바꾸지 말고, 원인만 파악해 줘.', '변경 없이 검토해', '수정하지 말고 읽기만 해.',
    '일단 읽어만 봐.', '조사만 해 줘. 수정은 하지 마.', '수정 금지! 수정 금지!', '확인만 하고 수정하지 마.',
  ]) {
    assert.deepEqual(resolveActionDirective(prompt), reading, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), pausedReading, prompt)
    assert.deepEqual(resolveActionDirective(prompt, reading), reading, prompt)
  }
  assert.deepEqual(resolveActionDirective('작업 멈춰. 수정 금지.', reading), pausedReading)
  assert.deepEqual(resolveActionDirective('지금 상황이 어때?', pausedReading), paused)
  assert.deepEqual(resolveActionDirective('진행 상황을 알려 줘', reading), running)
  assert.deepEqual(resolveActionDirective('다시 진행해. 단, 수정하지 마.', paused), reading)
  assert.deepEqual(resolveActionDirective('계속해, 수정은 하지 마.', paused), reading)
  assert.deepEqual(resolveActionDirective('읽기 전용으로 계속해.', pausedReading), reading)
  assert.deepEqual(resolveActionDirective('계속해', pausedReading), running)
  assert.deepEqual(resolveActionDirective('잠깐만', reading), paused)
})

test('크레딧 금지 앞뒤의 직접 중단은 적용하고 금지만으로는 중단 여부를 바꾸지 않는다', () => {
  for (const prompt of ['멈춰. 크레딧 쓰지 마.', '크레딧 쓰지 마. 멈춰.']) {
    assert.deepEqual(resolveActionDirective(prompt), paused, prompt)
    assert.deepEqual(resolveActionDirective(prompt, running), paused, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), paused, prompt)
  }
  assert.equal(resolveActionDirective('크레딧 쓰지 마.', running), null)
  assert.equal(resolveActionDirective('크레딧 쓰지 마.', paused), null)
})

test('크레딧 지시에서 간접적인 중단이나 섞여 나온 재개를 따로 떼어 적용하지 않는다', () => {
  for (const prompt of [
    '멈춰? 크레딧 쓰지 마.', '크레딧 쓰지 마. 승인되면 멈춰.', '아까 멈췄어. 크레딧 쓰지 마.',
    '“멈춰. 크레딧 쓰지 마.”', '> 크레딧 쓰지 마. 멈춰.', '다른 작업자: 멈춰. 크레딧 쓰지 마.',
    '위임: 크레딧 쓰지 마. 멈춰.', '[자동 알림] 멈춰. 크레딧 쓰지 마.',
    '재개해. 크레딧 쓰지 마.', '크레딧 쓰지 마. 재개해.', '재개해. 크레딧 사용 금지를 철회해.',
    '멈춰. 크레딧 쓰지 마. 재개해.', '재개해. 크레딧 쓰지 마. 멈춰.',
  ]) {
    assert.equal(resolveActionDirective(prompt, running), null, prompt)
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
  }
})

test('독립된 현황 질문이나 보고 요청은 중단과 수정 금지를 가리지 않고 자체로는 지시를 갱신하지 않는다', () => {
  for (const prompt of [
    '작업 중단. 지금까지 한 일만 알려줘.', '잠시 중단. 어디까지 했어?', '어디까지 진행했나요? 일단 멈춰 주세요.',
    '잠깐만! 지금 진행 상황이 어때？', '일단 멈춰.\n현재까지 한 작업만 간단히 보고해.', '어디까지 했어?\r\n잠깐만!',
  ]) {
    assert.deepEqual(resolveActionDirective(prompt), paused, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), paused, prompt)
  }
  for (const prompt of ['이번엔 수정하지 마. 현황만 보고해.', '읽기 전용. 어디까지 됐어?', '현황만 알려줘. 수정 금지.']) {
    assert.deepEqual(resolveActionDirective(prompt), reading, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), pausedReading, prompt)
  }
  for (const prompt of [
    '현황만 보고해.', '어디까지 했어?', '작업 중단? 어디까지 했어?', '작업 중단 사실만 보고해.',
    '설치 중단. 어디까지 했어?', '이 파일만 수정하지 마. 현황만 보고해.', '작업 중단. 설치 현황만 보고해.',
    '“작업 중단.” 지금까지 한 일만 알려줘.', '작업 중단. 이라고 보고해.', '중단한다면 어디까지 했어?',
    '아까 작업 중단했어. 현황만 보고해.', '수정하지 마? 현황만 보고해.', '수정 금지. 수정해. 어디까지 했어?',
    '잠시 중단. 어디까지 했어? 계속해.', '어디까지 했어? 멈추지 마.', '잠시 중단. 재개해도 돼?',
  ]) {
    assert.equal(resolveActionDirective(prompt), null, prompt)
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
  }
  assert.deepEqual(resolveActionDirective('어디까지 했어?', pausedReading), paused)
})

test('파일 이름을 곁들인 본인의 확인 예고는 독립된 중단을 가리지 않고 다음 직접 부탁은 읽기 전용만 끝낸다', () => {
  const first = resolveActionDirective('이번엔 읽기만')
  assert.deepEqual(first, reading)
  for (const prompt of [
    '멈춰. `foo`는 내가 볼게.', '작업 중단.\n`src/foo.test.mjs` 파일은 제가 직접 확인할게요.',
    '내가 `foo`를 살펴볼게. 잠시 멈춰.', '일단 멈춰, 그건 내가 확인해 볼게.', '잠깐만. 내가 볼게.',
  ]) {
    assert.deepEqual(resolveActionDirective(prompt, first), paused, prompt)
    assert.deepEqual(resolveActionDirective(prompt, paused), paused, prompt)
  }
  for (const prompt of ['이제 `foo` 파일을 고쳐줘', '`foo`를 수정해 주세요.', '이번엔 `src/화면.test.js`만 확인해 줘']) {
    assert.deepEqual(resolveActionDirective(prompt, first), running, prompt)
    assert.deepEqual(resolveActionDirective(prompt, pausedReading), paused, prompt)
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
  }
  assert.equal(resolveActionDirective('`foo`는 내가 볼게.', paused), null)
})

test('인용한 동사나 다른 사람의 말, 파일에 한정된 동작은 전역 중단이나 재개로 해석하지 않는다', () => {
  for (const prompt of [
    '`멈춰`', '`재개해`', '`멈춰. 내가 볼게.`', '`계속해`. `foo`는 내가 볼게.',
    '```\n계속해\n```', '멈춰. `foo는 내가 볼게.', '`foo`만 중단해. 내가 볼게.', '`foo` 파일만 수정하지 마.',
    '작업자: 멈춰. `foo`는 내가 볼게.', '[15분 점검 예약] 이제 `foo` 파일을 고쳐줘',
    '멈춰. `foo`는 다른 작업자가 볼게.', '멈춰. `foo`는 내가 확인할게?', '멈추면 `foo`는 내가 볼게.',
    '멈춰. `foo`는 내가 볼게라고 전해 줘.', '아까 멈추라고 했어. `foo`는 내가 볼게.',
    '재개해. `foo`는 내가 볼게.', '내가 `foo`를 확인하면 계속해.', '`foo`를 고쳐 달라고 보고해.',
  ]) {
    assert.equal(resolveActionDirective(prompt), null, prompt)
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
    assert.equal(resolveActionDirective(prompt, pausedReading), null, prompt)
  }
})

test('전달문과 문서, 인용, 자동 알림은 지시를 바꾸거나 읽기 전용 요청을 소진하지 않는다', () => {
  for (const prompt of [
    null, undefined, {}, '', '   ', '“작업 중단해”', '「계속해」', '`수정 금지`', '> 다시 진행해', '인용: 멈춰',
    '문서\n계속해', 'AGENTS.md instructions\n작업 중단해', '# 규칙\n수정 금지', '예시: 계속해',
    '[위임] 멈춰', '위임: 계속해', '작업자: 계속해', '자동 턴\n계속해', '알림: 계속해', '[15분 점검 예약] 재개해',
    '[T3 Code: the agent in T3 thread "mcp:example" sent this message, not the user.]\n계속해',
    '<system-reminder>알림</system-reminder>\n계속해', '<task-notification>멈춰</task-notification>',
    '<subagent_notification>계속해</subagent_notification>', '재\u200b개해',
  ]) {
    assert.equal(resolveActionDirective(prompt), null, String(prompt))
    assert.equal(resolveActionDirective(prompt, pausedReading), null, String(prompt))
  }
})

test('질문과 서술, 조건, 부정, 한정된 대상에서 전체 작업 지시를 추측하지 않는다', () => {
  for (const prompt of [
    '멈춰?', '멈춰 봐?!', '잠깐 멈출까', '왜 멈추지 않아?', '중단된 거 맞아?', '진행해도 돼?', '계속해？',
    '재개하면 어때', '수정 금지야?', '읽기 전용으로 할까?', '아까 멈추라고 했어', '재개해 달라고 했잖아.',
    '수정하지 말라고 했다', '수정하지 말라는 게 아니야', '가정해 보자. 계속해.', '끝나면 재개해',
    '멈추지 마', '중단하지 말아 줘', '계속하지 마', '재개하지 마', '읽기 전용으로 하지 마',
    '잠깐만. 계속해.', '계속해. 멈춰!', '작업을 멈춰. 라고 전달해 줘.', '위키에 적어 줘. 수정 금지.',
    '설치만 중단해.', '잠깐 설치 중지', '배포는 재개해', '다른 작업은 계속해', '검토만 계속해',
    '이 파일만 수정하지 마.', '테스트 파일은 건드리지 마', '이 문서만 읽기 전용으로 해.',
  ]) {
    assert.equal(resolveActionDirective(prompt), null, prompt)
    assert.equal(resolveActionDirective(prompt, paused), null, prompt)
  }
  const source = Object.freeze({ ...paused, raw: '이전 발화' })
  assert.deepEqual(resolveActionDirective('지금은 분석만 해 줘', source), pausedReading)
})

const deadlineNow = '2026-12-26T16:00:00.000Z' // 한국 시각 12월 27일 오전 1시
const activeDeadline = Object.freeze({
  at: '2026-12-26T15:30:00.000Z', until: '2026-12-28T00:00:00.000Z', remaining: 42, serial: 1,
})
const deadline = (prompt, current = null) => resolveDeadlineDirective(prompt, { now: deadlineNow, current })

test('작업 마감은 한국 날짜를 기준으로 해석하고 사용자가 명시한 잔량만 담는다', () => {
  for (const remaining of [0, 42, 100]) {
    const prompt = '그럼 내일 오전 9시까지 남은 ' + remaining + '% 다 써서 온톨로지 완성해봐.'
    assert.deepEqual(deadline(prompt), { kind: 'set', until: '2026-12-28T00:00:00.000Z', remaining }, prompt)
  }
  for (const prompt of ['12월 28일 오전 9시까지 온톨로지 완성해줘', '2026년 12월 28일 09:00까지 계속해']) {
    assert.deepEqual(deadline(prompt), { kind: 'set', until: '2026-12-28T00:00:00.000Z', remaining: null }, prompt)
  }
  assert.deepEqual(deadline('오늘 오후 8시 30분까지 작업해'), {
    kind: 'set', until: '2026-12-27T11:30:00.000Z', remaining: null,
  })
})

test('유효한 마감의 시각 정정은 잔량을 유지하고 철회나 만료 뒤에는 이전 잔량을 되살리지 않는다', () => {
  assert.deepEqual(deadline('마감을 내일 오전 7시로 바꿔', activeDeadline), {
    kind: 'set', until: '2026-12-27T22:00:00.000Z', remaining: 42,
  })
  assert.deepEqual(deadline('이제 7시까지만 해. 인원은 그대로.', activeDeadline), { kind: 'clarify' })
  assert.deepEqual(deadline('작업 마감은 철회해', activeDeadline), { kind: 'withdraw', until: null, remaining: null })
  for (const current of [{ ...activeDeadline, until: deadlineNow }, { ...activeDeadline, until: null, remaining: null }]) {
    assert.deepEqual(deadline('오늘 오후 8시 30분까지 작업해', current), {
      kind: 'set', until: '2026-12-27T11:30:00.000Z', remaining: null,
    })
  }
})

test('해를 넘는 내일과 정확히 30일 뒤까지 허용하고 모호하거나 범위를 벗어난 마감은 확정하지 않는다', () => {
  const now = '2026-12-31T00:00:00.000Z'
  for (const [prompt, until] of [
    ['내일 오전 9시까지 작업해', '2027-01-01T00:00:00.000Z'],
    ['2027년 1월 30일 09:00까지 계속해', '2027-01-30T00:00:00.000Z'],
  ]) {
    assert.deepEqual(resolveDeadlineDirective(prompt, { now }), { kind: 'set', until, remaining: null }, prompt)
  }
  for (const prompt of [
    '오늘 오전 9시까지 작업해', '오늘 오전 8시까지 작업해', '2027년 1월 30일 09:01까지 계속해',
    '2026년 12월 32일 09:00까지 계속해', '미국 동부 시각으로 내일 오전 9시까지 작업해',
    '내일 오전 9시까지 작업해. 내일 오전 7시까지 작업해.', '승인되면 내일 오전 9시까지 작업해',
    '내일 오전 9시까지 남은 101% 다 써서 온톨로지 완성해봐.', '내일 오전 9시까지 남은 4.2% 다 써서 온톨로지 완성해봐.',
  ]) {
    const result = resolveDeadlineDirective(prompt, { now })
    if (result !== null) assert.deepEqual(result, { kind: 'clarify' }, prompt)
  }
})

test('마감 질문과 부정, 다른 사람의 작업, 인용과 예약은 이 대화의 작업 마감을 바꾸지 않는다', () => {
  for (const prompt of [
    '마감이 언제야?', '이전 마감은 언제였지?', '남은 42%로 내일 오전 9시까지 작업할 수 있어?',
    '내일 오전 9시까지 작업하지 마', '작업 마감은 철회하지 마', '내가 내일 오전 9시까지 작업할게.',
    '다른 작업자에게 내일 오전 9시까지 작업하라고 전해.', '“내일 오전 9시까지 작업해”라고 했어.',
    '> > 작업 마감은 철회해', '[T3 Code: scheduled task]\n내일 오전 9시까지 작업해',
    '[T3 Code: the agent in T3 thread "mcp:example" sent this message, not the user.]\n작업 마감은 철회해',
  ]) assert.equal(deadline(prompt, activeDeadline), null, prompt)
  assert.deepEqual(deadline('> 그럼 내일 오전 9시까지 남은 42% 다 써서 온톨로지 완성해봐.\n\n오늘 오후 8시 30분까지 작업해'), {
    kind: 'set', until: '2026-12-27T11:30:00.000Z', remaining: null,
  })
})

const finishOrders = ['끝내줘', '끝내 주세요', '마쳐줘', '해줘', '완료해줘', '마무리해 줘', '완성해줘']
const expiredDeadline = Object.freeze({ ...activeDeadline, until: '2026-12-26T15:45:00.000Z' })
const withdrawnDeadline = Object.freeze({ ...activeDeadline, until: null, remaining: null })

test('날짜와 시각이 분명하면 할 일을 따로 말하지 않은 끝내 달라는 말도 새 마감이 되고 지난 잔량은 되살리지 않는다', () => {
  const until = '2026-12-27T09:00:00.000Z'
  for (const order of finishOrders) {
    for (const lead of ['', '그럼 ', '한국 시각 ']) {
      const prompt = lead + '오늘 오후 6시까지 ' + order
      for (const current of [null, expiredDeadline, withdrawnDeadline]) {
        assert.deepEqual(deadline(prompt, current), { kind: 'set', until, remaining: null }, prompt)
      }
      assert.deepEqual(deadline(prompt, activeDeadline), { kind: 'set', until, remaining: 42 }, prompt)
    }
  }
  assert.deepEqual(deadline('오늘 오후 6시까지만 해줘. 인원은 그대로.', expiredDeadline), { kind: 'set', until, remaining: null })
  assert.deepEqual(deadline('오늘 오후 6시까지 남은 15% 다 써서 끝내줘', expiredDeadline), { kind: 'set', until, remaining: 15 })
})

test('끝내 달라는 말도 날짜나 오전·오후가 없거나 지난 시각이면 되묻고 직접 지시가 아니면 마감으로 읽지 않는다', () => {
  for (const current of [null, expiredDeadline]) {
    for (const order of finishOrders) {
      for (const when of ['6시', '오후 6시', '오늘 6시', '내일', '오늘 저녁 6시', '오늘 오전 1시', '12월 26일 오후 6시', '같은 날 오후 6시']) {
        assert.deepEqual(deadline(when + '까지 ' + order, current), { kind: 'clarify' }, when + '까지 ' + order)
      }
    }
    assert.deepEqual(deadline('오늘 오후 6시까지 그거 끝내줘', current), { kind: 'clarify' })
    for (const prompt of [
      '오늘 오후 6시까지 끝내줘?', '오늘 오후 6시까지 끝내줄 수 있어?', '오늘 오후 6시까지 끝내지 마',
      '오늘 오후 6시까지 끝내면 알려줘', '승인되면 오늘 오후 6시까지 끝내줘', '오늘 오후 6시까지 끝내야 해',
      '내가 오늘 오후 6시까지 끝낼게.', '다른 작업자에게 오늘 오후 6시까지 끝내줘', '작업자에게 오늘 오후 6시까지 마무리해 달라고 전달해줘',
      '“오늘 오후 6시까지 끝내줘”라고 했어.', '> 오늘 오후 6시까지 끝내줘', '오늘 오후 6시까지 끝내도록 예약해줘',
      '[T3 Code: scheduled task]\n오늘 오후 6시까지 끝내줘',
    ]) assert.equal(deadline(prompt, current), null, prompt)
  }
})

// 한국 시각으로 6월 9일 밤에 마감을 정하고 10일 새벽에 복구한다.
const recoveryNow = Date.parse('2025-06-09T18:00:00.000Z')
const goalInput = Object.freeze({ at: '2025-06-09T14:40:00.000Z', text: '내일 오전 11시까지 남은 27%를 모두 써서 표본 도감 완성해 줘.' })
const standardInput = Object.freeze({ at: '2025-06-09T15:10:00.000Z', text: '코덱스는 Standard 속도로 이제 진행해 주세요.' })
const recoveredGoal = { at: goalInput.at, until: '2025-06-10T02:00:00.000Z', remaining: 27 }
const recoveredTier = { at: standardInput.at, mode: 'standard' }
const laterInput = text => ({ at: '2025-06-09T16:00:00.000Z', text })

test('누락 조건은 별도 자료 요청과 배치 지적을 건너뛰고 마감과 Standard의 각 발화 시각을 보존한다', () => {
  const inputs = [
    goalInput,
    { at: '2025-06-09T14:55:00.000Z', text: '공개된 표본집도 참고 목록에 추가해 줘.' },
    standardInput,
    laterInput('판본별 위치에 맞춰 실물과 가상 표본을 다른 층에 놓아 줘.'),
    { at: '2025-06-09T17:00:00.000Z', text: '표본 이름만 보고 모양을 정하면 안 돼.' },
  ]
  assert.deepEqual(resolveMissingConditions([goalInput], recoveryNow), { deadline: recoveredGoal })
  assert.deepEqual(resolveMissingConditions([standardInput], recoveryNow), { tier: recoveredTier })
  assert.deepEqual(resolveMissingConditions(inputs, recoveryNow), { deadline: recoveredGoal, tier: recoveredTier })
})

test('복구할 때 마감 시각만 고치면 잔량을 유지하고 새 목표와 속도 재지정은 마지막 발화를 따른다', () => {
  const correction = laterInput('마감을 같은 날 오전 10시 30분으로 정정해.')
  const repeat = { at: '2025-06-09T17:00:00.000Z', text: 'Codex 속도를 스탠다드로 설정해 줘.' }
  assert.deepEqual(resolveMissingConditions([goalInput, standardInput, correction, repeat], recoveryNow), {
    deadline: { at: correction.at, until: '2025-06-10T01:30:00.000Z', remaining: 27 },
    tier: { at: repeat.at, mode: 'standard' },
  })
  const replacement = laterInput('오늘 오후 4시까지 색인 정리해.')
  assert.deepEqual(resolveMissingConditions([goalInput, replacement], recoveryNow), {
    deadline: { at: replacement.at, until: '2025-06-10T07:00:00.000Z', remaining: null },
  })
})

test('복구할 때 앞 마감이 지난 뒤에 끝내 달라고 한 시각도 새 마감으로 읽고 앞 잔량은 옮기지 않는다', () => {
  const finish = laterInput('오늘 오후 4시까지 끝내 줘.')
  const passed = { at: '2025-06-09T15:00:00.000Z', text: '오늘 오전 1시까지 남은 27% 다 써서 색인 정리해.' }
  for (const inputs of [[finish], [passed, finish]]) {
    assert.deepEqual(resolveMissingConditions(inputs, recoveryNow), {
      deadline: { at: finish.at, until: '2025-06-10T07:00:00.000Z', remaining: null },
    })
  }
})

test('철회한 조건만 빼고 Fast와 소진 뒤 전환 지시로 이전 Standard나 사용 권한을 복구하지 않는다', () => {
  const recover = text => resolveMissingConditions([goalInput, standardInput, laterInput(text)], recoveryNow)
  const transition = '구독량은 Fast로 사용하고 소진되면 기존 크레딧으로 Standard로 전환해.'
  assert.deepEqual(recover('이번 작업의 기한을 철회해.'), { tier: recoveredTier })
  for (const text of ['코덱스 속도 지시를 해제해.', 'Codex는 Fast로 설정해.', transition]) {
    assert.deepEqual(recover(text), { deadline: recoveredGoal }, text)
    assert.equal(resolveMissingConditions([laterInput(text)], recoveryNow), null, text)
  }
  const earlier = { at: '2025-06-09T14:30:00.000Z', text: transition }
  assert.deepEqual(resolveMissingConditions([earlier, standardInput], recoveryNow), { tier: recoveredTier })
})

test('나중에 모호하게 변경하거나 서로 다른 조건을 함께 요구하면 앞선 값을 다시 채우지 않는다', () => {
  for (const text of [
    '마감을 바꿔 줘.', '마감은 저녁 무렵으로 옮겨 줘.', '이제 6시까지만 해.',
    '오늘 오전 8시까지 작업해. 오늘 오후 3시까지 작업해.',
  ]) {
    assert.equal(resolveMissingConditions([goalInput, laterInput(text)], recoveryNow), null, text)
  }
  for (const text of [
    '코덱스 속도를 변경해 줘.', 'Codex를 Fast나 Standard로 설정해.', 'Codex를 Standard로 써. Codex를 Fast로 써.',
  ]) {
    assert.equal(resolveMissingConditions([standardInput, laterInput(text)], recoveryNow), null, text)
  }
})

test('중단과 읽기 전용, 전체 작업 취소가 있으면 마감과 속도를 함께 복구하지 않는다', () => {
  for (const text of ['작업을 잠시 중단해.', '이번에는 읽기 전용으로 검토해.', '작업을 취소해.']) {
    assert.equal(resolveMissingConditions([goalInput, standardInput, laterInput(text)], recoveryNow), null, text)
  }
})

test('질문과 인용, 보고, 크레딧 제한 해제는 누락 조건을 새로 만들지 않는다', () => {
  for (const text of [
    '오늘 오후 4시까지 도감을 완성할 수 있어?', 'Codex를 Standard로 돌려도 될까?',
    '> ' + goalInput.text, '“' + standardInput.text + '”', 'Codex를 Standard로 설정했어.',
    '크레딧 사용 금지를 해제해.', '작업자 최소 5명으로 진행해.', '계속 진행해 줘.',
  ]) assert.equal(resolveMissingConditions([laterInput(text)], recoveryNow), null, text)
})

test('복구 시각에 만료된 최신 마감이 이전의 더 늦은 기한을 되살리지 않는다', () => {
  const short = laterInput('마감을 오늘 오전 3시로 앞당겨.')
  const inputs = [goalInput, short]
  assert.deepEqual(resolveMissingConditions(inputs, recoveryNow - 1), {
    deadline: { at: short.at, until: new Date(recoveryNow).toISOString(), remaining: 27 },
  })
  assert.equal(resolveMissingConditions(inputs, recoveryNow), null)
  assert.equal(resolveMissingConditions(inputs, recoveryNow + 1), null)
})

test('복구 입력은 32건까지만 받고 시각, 순서나 원문이 손상되면 일부만 골라 복구하지 않는다', () => {
  const full = [goalInput, ...Array.from({ length: 31 }, (_, i) => ({
    at: new Date(recoveryNow - 1000 + i).toISOString(), text: '표본 색상도 표시해 줘.',
  }))]
  assert.deepEqual(resolveMissingConditions(full, recoveryNow), { deadline: recoveredGoal })
  for (const inputs of [
    null, [], [...full, { ...standardInput, at: new Date(recoveryNow).toISOString() }],
    [standardInput, goalInput], [goalInput, null], [goalInput, laterInput(3)],
    [goalInput, { ...standardInput, at: '2025-06-09T15:10:00Z' }],
    [goalInput, { ...standardInput, at: new Date(recoveryNow + 1).toISOString() }],
    [{ ...standardInput, at: new Date(recoveryNow - 30 * 86400_000 - 1).toISOString() }],
  ]) assert.equal(resolveMissingConditions(inputs, recoveryNow), null)
  for (const now of [NaN, recoveryNow + 0.5, String(recoveryNow)]) {
    assert.equal(resolveMissingConditions([standardInput], now), null)
  }
})

import { splitWorkingInstructions } from '../src/directive-context.mjs'

const compoundDeadline = '마감을 내일 오전 11시로 바꿔'
const compoundSpeed = '코덱스는 Standard 속도로 이제 돌려 줘'
const compoundWorker = '작업자 최소 5명으로 해'
const compound = prompt => splitWorkingInstructions(prompt, { now: deadlineNow, current: activeDeadline })

test('복합 조건은 순서와 마침표, 줄바꿈을 바꿔도 직접 지정한 절과 제한만 돌려준다', () => {
  const pause = '잠시 중단'
  const readOnly = '이번 요청은 읽기 전용'
  const hold = '크레딧 쓰지 마'
  const serial = '무거운 시험은 하나씩 해'
  const standard = { codexTier: 'standard' }
  const cases = [
    [[pause, compoundDeadline], { action: pause, deadline: compoundDeadline }],
    [[compoundSpeed, readOnly], { resources: standard, action: readOnly }],
    [[hold, compoundSpeed], { resources: { ...standard, creditHold: true, entitlement: false } }],
    [[compoundWorker, compoundDeadline, compoundSpeed],
      { worker: compoundWorker, deadline: compoundDeadline, resources: standard }],
    [[readOnly, compoundSpeed, compoundWorker, compoundDeadline],
      { action: readOnly, resources: standard, worker: compoundWorker, deadline: compoundDeadline }],
    [[serial, compoundSpeed, hold, compoundDeadline],
      { deadline: compoundDeadline, resources: { ...standard, serialHeavy: true, creditHold: true, entitlement: false } }],
  ]
  for (const [clauses, expected] of cases) {
    for (const order of [clauses, [...clauses].reverse()]) {
      for (const prompt of [order.join('. '), order.join('\n'), '  ' + order.join('.\r\n') + '.  ']) {
        assert.deepEqual(compound(prompt), expected, prompt)
      }
    }
  }
})

test('복합 조건에서 같은 날의 기준과 한시 인원 문구를 보존하고 Fast 지정에 사용 권한을 붙이지 않는다', () => {
  const deadline = '마감은 같은 날 오전 10시로 정정해'
  const worker = '이번엔 작업자 최대 두 명으로 해'
  const prompt = deadline + '. Codex를 Fast로 설정해.\n' + worker
  assert.deepEqual(compound(prompt), { deadline, worker, resources: { codexTier: 'fast' } })
  assert.equal(splitWorkingInstructions(prompt, { now: deadlineNow }), null)
  assert.equal(splitWorkingInstructions(prompt, { now: activeDeadline.until, current: activeDeadline }), null)
})

test('복합 조건은 마감이나 Codex 속도를 포함하는 독립된 2~4개 절만 처리한다', () => {
  for (const prompt of [
    null, '', compoundDeadline, compoundSpeed + '.', '작업 중단. 크레딧 쓰지 마.',
    '에이전트 세 명 이상 병렬로 돌려. 무거운 시험은 하나씩 해.',
    [compoundDeadline, compoundWorker, compoundSpeed, '수정하지 마', '크레딧 쓰지 마'].join('\n'),
  ]) assert.equal(compound(prompt), null, prompt)
})

test('복합 조건에 재개, 제한 해제나 유료 전환이 섞이면 다른 절도 따로 적용하지 않는다', () => {
  for (const clause of [
    '다시 진행해', '이어서 해', '작업을 재개해. 수정하지 마', '작업자 상한을 풀어',
    '작업 기한을 철회해', 'Codex 속도 지시를 철회해',
    '크레딧 사용 금지를 철회해', '무거운 시험 직렬 제한을 철회해', '무거운 시험은 병렬로 해도 좋아',
    '구독분은 Fast로 쓰고 소진되면 보유 크레딧으로 Standard 써', '유료 크레딧 구입을 승인해',
  ]) {
    for (const prompt of [
      clause + '. ' + compoundDeadline, compoundSpeed + '\n' + clause,
      [compoundDeadline, compoundSpeed, clause].join('. '),
    ]) assert.equal(compound(prompt), null, prompt)
  }
})

test('복합 조건의 상충, 불명확한 수량과 시각, 미완성 절을 건너뛰지 않는다', () => {
  for (const prompt of [
    compoundDeadline + '. 마감을 내일 오후 2시로 정정해',
    compoundSpeed + '. Codex는 Fast로 전환해',
    compoundWorker + '. 작업자 최대 2명으로 해. ' + compoundSpeed,
    '작업자 최소 6명, 최대 2명으로 해. ' + compoundDeadline,
    '작업자 최소. ' + compoundSpeed, compoundSpeed + '. 마감을 바꿔 줘',
    '내일 6시까지 작업해. ' + compoundSpeed, compoundDeadline + '. 코덱스 속도를',
    [compoundSpeed, compoundDeadline, '작업자 최소'].join('\n'),
    '내일 오전 8시까지 남은 3.5%를 써서 색인 정리해. ' + compoundSpeed,
  ]) assert.equal(compound(prompt), null, prompt)
})

test('복합 조건을 질문, 인용, 과거 보고, 조건부 요청, 전달문과 자동 알림에서 추출하지 않는다', () => {
  const pair = compoundDeadline + '. ' + compoundSpeed
  for (const prompt of [
    pair + '?', '잠시 중단할까？\n' + pair, '“' + pair + '”', '> 잠시 중단\n' + pair,
    '어제 ' + compoundDeadline + '라고 했어. ' + compoundSpeed, '승인되면 ' + pair,
    '다른 작업자에게 전달해. ' + pair, '위임:\n' + pair, '[T3 Code: scheduled task]\n' + pair,
    '[자동 알림] ' + pair, '    ' + pair,
  ]) assert.equal(compound(prompt), null, prompt)
})
