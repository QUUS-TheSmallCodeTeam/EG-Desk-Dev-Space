import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { clickableRegion, compareFacts, compareRuns, contentSpace, CONTROLS, hitMap, keystrokes, measureActions, targetSize, targetSpacing, visibleControls } from './egdesk-agent-uiux-metrics.mjs'

const box = (x, y, w, h) => ({ x, y, w, h })
const button = (seq, x = 0, fields = {}) => ({
  seq, kind: 'click', target: 'open', ...box(x, 0, 32, 32), zoom: 1, browserZoom: 1,
  missed: false, back: false, match: 'same', ...fields,
})
const keys = (seq, length) => ({ seq, kind: 'key', keys: length })

test('가려진 픽셀을 제외한 가장 넓은 사각형을 재고, 완전 가림과 측정 불가를 구별한다', () => {
  const result = clickableRegion({ x: 2, y: 3, rows: ['11111', '00111', '00111'] })
  assert.deepEqual(result.box, box(4, 3, 3, 3))
  assert.equal(result.fraction, 11 / 15)
  assert.deepEqual(clickableRegion({ x: 0, y: 0, rows: ['00', '00'] }), { box: null, fraction: 0 })
  assert.equal(clickableRegion(null), null)
  assert.throws(() => clickableRegion({ x: 0, y: 0, rows: ['10', '1'] }))
})

test('모든 3×3 가림 모양에서 전수조사와 최대 넓이가 같다', () => {
  for (let bits = 0; bits < 512; bits++) {
    const rows = bits.toString(2).padStart(9, '0').match(/.../g)
    const { box: found } = clickableRegion({ rows, x: 0, y: 0 })
    const open = (x, y, w, h) => rows.slice(y, y + h).every(line => !line.slice(x, x + w).includes('0'))
    let best = 0
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) {
      for (let w = 1; w <= 3 - x; w++) for (let h = 1; h <= 3 - y; h++) {
        if (open(x, y, w, h)) best = Math.max(best, w * h)
      }
    }
    if (found) assert.ok(open(found.x, found.y, found.w, found.h))
    assert.equal(found ? found.w * found.h : 0, best)
  }
})

test('화면에 넘기는 함수는 바깥 이름 없이 돌고, 여섯 점과 머리줄을 손잡이로 보며 가려진 단추는 보인 것으로 세지 않는다', () => {
  const all = []
  const add = (localName, rect, { cls, title = '', parent = null } = {}) => {
    const el = { localName, title, textContent: '', parent, getAttribute: () => null,
      getBoundingClientRect: () => ({ left: rect.x, top: rect.y, right: rect.x + rect.w, bottom: rect.y + rect.h, width: rect.w, height: rect.h }),
      matches: selector => selector.split(',').some(part => part.trim() === (cls ? '.' + cls : localName)),
      closest: selector => { for (let node = el; node; node = node.parent) if (node.matches(selector)) return node; return null },
      contains: node => { for (; node; node = node.parent) if (node === el) return true; return false } }
    all.push(el)
    return el
  }
  // 나중에 놓은 것이 위에 있다. 두 번째 단추는 덮개에 거의 가려졌다.
  const header = add('header', box(0, 0, 200, 40), { cls: 'egd-card-header' })
  add('span', box(0, 0, 20, 40), { cls: 'egd-window-grip', parent: header })
  add('button', box(170, 5, 30, 30), { title: '닫기', parent: header })
  add('button', box(0, 100, 40, 40), { title: '가려진 단추' })
  add('div', box(0, 100, 36, 40))
  const document = {
    querySelectorAll: selector => all.filter(el => el.matches(selector)),
    elementFromPoint: (x, y) => all.findLast(el => {
      const r = el.getBoundingClientRect()
      return x >= r.left && x < r.right && y >= r.top && y < r.bottom
    }) ?? null,
  }
  const inChrome = fn => vm.runInNewContext('(' + String(fn) + ')', { document, innerWidth: 400, innerHeight: 300 })
  const pressed = (x, y) => inChrome(hitMap)(null, { x, y }, CONTROLS)
  assert.deepEqual([pressed(10, 20), pressed(100, 20), pressed(180, 20)].map(hit => [hit.label, hit.x, hit.rows[0].length]),
    [['카드 이동', 0, 20], ['카드 머리줄', 0, 200], ['닫기', 170, 30]])
  assert.equal(pressed(300, 200), null)
  assert.deepEqual([...inChrome(visibleControls)(CONTROLS)], ['카드 이동', '닫기'])
})

test('작은 목표의 이웃과 간격은 단위 배율에서만 쓰며 재지 않은 이웃을 통과로 세지 않는다', () => {
  const target = { ...box(0, 0, 20, 20), zoom: 1, browserZoom: 1 }
  const size = items => targetSize({ ...target, ...targetSpacing(target, items) })
  assert.equal(size(null).atLeast24OrSpaced, null)
  assert.equal(size([box(22, 0, 24, 44)]).atLeast24OrSpaced, true)
  assert.equal(size([box(21, 0, 24, 44)]).atLeast24OrSpaced, false)
  assert.equal(size([null, box(23, 0, 20, 20)]).atLeast24OrSpaced, false)
  assert.equal(size([null, box(24, 0, 20, 20)]).atLeast24OrSpaced, true)
  assert.equal(size([null]).atLeast44, false)
  assert.equal(targetSize({ ...target, w: 44, h: 44 }).atLeast44, true)
  assert.equal(targetSize({ ...target, zoom: 0.8 }), null)
  assert.equal(targetSize({ ...target, browserZoom: null }), null)
})

test('스크롤 아래의 본문도 폭·높이에 넣고 빈자리는 화면 안에서만 잰다', () => {
  const view = box(10, 5, 100, 50)
  const items = [box(10, 5, 20, 50), box(10, 5, 75, 10), box(12, 6, 10, 10), box(10, 80, 30, 25)]
  assert.deepEqual(contentSpace(view, items), { horizontal: 0.75, vertical: 2, empty: box(30, 15, 80, 40), emptyFraction: 0.64 })
  assert.equal(contentSpace(view, [box(0, 0, 500, 500)]).emptyFraction, 0)
  assert.equal(contentSpace(view, items, { userPlaced: true }), null)
  assert.equal(contentSpace(view, []), null)
})

test('두 누름 사이는 중심으로 잰다. 첫 누름에는 출발 위치를 만들지 않는다', () => {
  const one = measureActions([button(1)]).motion
  assert.deepEqual([one.distancePx, one.meanPx, one.totalId, one.maxId], [null, null, null, null])
  const { motion } = measureActions([button(1), button(2, 240), button(3, 720)])
  assert.deepEqual([motion.distancePx, motion.meanPx, motion.totalId, motion.maxId], [720, 360, 7.087, { seq: 3, id: 4 }])
  assert.equal(measureActions([button(1), button(2)], { userPlaced: true }).motion.totalId, null)
  assert.equal(measureActions([button(1), button(2, 120, { zoom: 0.7 })]).motion.distancePx, null)
})

test('끌기 뒤 거리는 놓은 점부터 재고, 놓을 목표 상자가 없으면 그 구간의 난이도를 만들지 않는다', () => {
  const drag = button(1, 0, { kind: 'drag', toX: 48, toY: 16 })
  const after = button(2, 64)
  const { motion } = measureActions([drag, after])
  assert.deepEqual([motion.distancePx, motion.totalId, motion.klmSeconds], [64, 1, 3.7])
  assert.equal(measureActions([{ ...drag, drop: box(32, 0, 32, 32) }, after]).motion.totalId, 2)
})

test('빈 책상이나 웹 페이지의 글을 누른 걸음은 거리에만 들고 난이도에서는 빠지며, 빠진 수를 따로 적는다', () => {
  const blank = { x: null, y: null, w: null, h: null, atX: 256, atY: 16 }
  const { motion } = measureActions([button(1), button(2, 0, blank), button(3, 480)])
  assert.deepEqual([motion.distancePx, motion.totalId, motion.unboxed], [480, 3.087, 1])
  assert.deepEqual([motion.targets[1].size, motion.klmSeconds], [null, 3.9])
  const lost = measureActions([button(1), button(2, 0, { ...blank, atX: undefined }), button(3, 480)]).motion
  assert.deepEqual([lost.distancePx, lost.unboxed], [null, null])
})

test('글자를 친 수는 자판을 누른 수로 센다', () => {
  assert.deepEqual(['내일', '가', '왜', '값', '까', '있', '의', '2시', 'Ab', 'a b!'].map(keystrokes), [5, 2, 3, 4, 3, 4, 3, 3, 3, 5])
})

test('본 결과를 적으며 표시하지 않은 빗나감과 되돌아감은 없던 것이고, 답하지 않은 걸음이 있으면 못 잰 값이다', () => {
  const asked = { missed: null, back: null, candidates: ['open'], actual: '목록이 열렸다' }
  const { outcome } = measureActions([button(1, 0, asked), button(2, 40, { ...asked, back: true, stuck: '이름이 비슷하다' })])
  assert.deepEqual([outcome.missed, outcome.back, outcome.stuck], [0, 1, 1])
  const silent = measureActions([button(1, 0, asked), button(2, 40, { ...asked, actual: null, candidates: null })]).outcome
  assert.deepEqual([silent.missed, silent.back, silent.stuck], [null, null, null])
})

test('정말 모르겠던 걸음과 본 것을 적지 않은 걸음을 갈라 센다', () => {
  const seen = '구석에 알림이 잠깐 떴다'
  const { matches } = measureActions([
    button(1, 0, { match: 'unknown', actual: seen }), // 보았지만 됐는지 모르겠다
    button(2, 40, { match: 'unknown', actual: null }), // 앞선 도구가 저절로 적은 '모르겠음'
    button(3, 80, { match: null, actual: null }), button(4, 120, { match: null, actual: seen }), // 답이 없거나 고르지 않았다
    button(5, 160, { match: 'different', actual: seen }),
    { seq: 6, kind: 'interrupt', kept: ['글'] }, // 다녀온 것은 걸음이 아니다
  ]).outcome
  assert.deepEqual(matches, { same: 0, different: 1, unknown: 1, unanswered: 3 })
})

test('화면에 적혀 있지 않은 단축키로 간 걸음만 세고, 그 칸이 없던 기록은 0이 아니라 못 잰 값이다', () => {
  const press = (seq, shortcut) => ({ ...keys(seq, 1), shortcut })
  const count = (...rows) => measureActions(rows).outcome.offScreen
  assert.equal(count(press(1, { keys: 'Cmd+z', shown: false }), press(2, { keys: 'Cmd+k', shown: true }), press(3, null), { ...keys(4, 5), input: 'webdriver-text' }), 1)
  assert.equal(count(press(1, { keys: 'Cmd+z', shown: false }), keys(2, 1)), null)
  assert.equal(count({ ...keys(1, 5), input: 'webdriver-text' }), 0)
})

test('회차를 한 줄씩 나란히 놓고, 재지 못한 값은 0이 아니라 못 잼으로 적는다', () => {
  const runs = {
    now: [button(1, 0, { target: 'save' }), button(2, 240)],
    next: [button(1, 0, { browserZoom: null })],
  }
  const table = compareRuns([
    { name: '지금 1회', run: 'now', correctFirst: ['open'], completed: false, reported: true }, { name: '새 1회', run: 'next' },
  ], run => runs[run].map(row => JSON.stringify(row)).join('\n') + '\n').split('\n')
  const cells = line => line.replace(/^\| | \|$/g, '').split(' | ')
  const cell = (row, name) => cells(table[row])[cells(table[0]).indexOf(name)]
  assert.equal(table.length, 4)
  assert.deepEqual(['과제 완료', '끝냈다고 함', '첫 누름', '이동 거리(px)', '평균 이동(px)', '난이도 최댓값'].map(name => cell(2, name)), ['아니오', '예', '틀림', '240', '240', '3.087'])
  assert.deepEqual([cell(2, '24px 미달/잰 수'), cell(3, '24px 미달/잰 수')], ['0/2', '못 잼'])
  assert.deepEqual(['과제 완료', '첫 누름', '이동 거리(px)', '누름'].map(name => cell(3, name)), ['못 잼', '못 잼', '못 잼', '1'])
})

test('PR의 두 예에서 물리 키 수와 손 옮김으로 셈한 값이 일치한다. 말로 시킨 과제에는 KLM을 쓰지 않는다', () => {
  assert.equal(measureActions([1, 2, 3, 4].map(i => button(i))).motion.klmSeconds, 5.2)
  const steps = [button(1), keys(2, 32), button(3)]
  const { motion } = measureActions(steps)
  assert.deepEqual([motion.counts.key, motion.switches, motion.klmSeconds], [32, 2, 12.36])
  assert.equal(measureActions(steps, { method: 'speech' }).motion.klmSeconds, null)
  assert.equal(measureActions([keys(1, 5)]).motion.switches, 1)
  assert.throws(() => measureActions([keys(1, null)]))
  assert.throws(() => measureActions([button(1), button(1)]))
  assert.throws(() => measureActions([button(1), button(2, 10, { run: 2 })]))
})

test('완료 주장, 첫 빗나감, 되돌아감, 막힘, 보임과 사용, 복귀를 한 점수로 합치지 않는다', () => {
  const trace = [
    button(1, 0, { missed: true, back: true, candidates: ['open', 'save'], match: 'unknown', actual: '달라진 것이 안 보인다', visible: ['open', 'save'], stuck: '비슷한 이름' }),
    button(2, 6, { back: true, candidates: ['open'], visible: ['open', 'save'], stuck: null }),
    { seq: 3, kind: 'interrupt', kept: ['text'], lost: ['focus'], returnSteps: 2, covered: false },
  ]
  const { outcome, usage, interruptions } = measureActions(trace, { correctFirst: ['open'], completed: false, reported: true })
  assert.deepEqual(outcome, { completed: false, reported: true, first: 'missed', matches: { same: 1, different: 0, unknown: 1, unanswered: 0 },
    missed: 1, back: 1, ambiguous: 1, stuck: 1, offScreen: 0 })
  assert.deepEqual(usage, [{ id: 'open', seen: 2, used: 1 }, { id: 'save', seen: 2, used: 0 }])
  // 말로 답하는 과제처럼 맞는 첫 누름이 없으면 틀림으로 세지 않는다.
  assert.equal(measureActions([button(1)], { correctFirst: [] }).outcome.first, null)
  assert.deepEqual(interruptions, [{ by: null, kept: ['text'], lost: ['focus'], returnSteps: 2, covered: false }])
})

test('값이 서로 없으면 미확인으로 두고 불일치한 본문 자체는 내보내지 않는다', () => {
  const result = compareFacts({ amount: 42, selected: false, memo: '내용', scroll: null }, { amount: 42, selected: false, memo: '수정', scroll: null, x: 0 })
  assert.deepEqual(result, { same: ['amount', 'selected'], changed: ['memo'], unknown: ['scroll', 'x'] })
})
