import assert from 'node:assert/strict'
import test from 'node:test'
import { createSpaceLog, insideSpace, readInsides, spaceTable } from './egdesk-tryout-space.mjs'

const box = (x, y, w, h) => ({ x, y, w, h })
const inside = (shown, view = box(0, 0, 400, 300)) => ({ view, shown, line: 20, reach: shown.length ? shown.reduce((a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return box(x, y, Math.max(a.x + a.w, b.x + b.w) - x, Math.max(a.y + a.h, b.y + b.h) - y)
}) : null })
const card = (key, more = {}) => ({ key, name: key, kind: 'card', moving: false, agent: false, web: false, paper: false, away: false, inside: inside([box(20, 20, 200, 100)]), ...more })
const screen = (places, more = {}) => ({ zoom: 1, browserZoom: 1, places, desk: { view: box(0, 0, 1000, 800), bars: [], cards: [] }, ...more })

// 화면을 읽을 때마다 정해 둔 모습을 차례로 돌려준다. 이미 잰 것은 화면 쪽에서 표시만 돌려준다.
async function run(...looks) {
  const log = createSpaceLog({ wait: async () => {} })
  for (const [i, seen] of looks.entries()) {
    const frames = [seen].flat()
    await log.look({ callChrome: async (fn, done) => {
      assert.equal(fn, readInsides)
      const now = frames.length > 1 ? frames.shift() : frames[0]
      if (now instanceof Error) throw now
      return { ...now, places: now.places.map(place => done.includes(place.key) ? { key: place.key, done: true } : place) }
    } }, String(i + 1).padStart(3, '0') + '.png')
  }
  return log.result()
}

test('빈자리는 글이 실제로 있는 곳만 빼고 재며, 글 두 줄도 못 들어가는 틈은 묶음 사이 간격으로 본다', () => {
  // 위쪽에 표 하나만 있는 카드: 아래가 통째로 빈다. 두 방향 쓰임은 내용이 실제로 닿은 만큼이다.
  assert.deepEqual(insideSpace(inside([box(20, 20, 360, 100)])), { horizontal: 0.9, vertical: 0.33, empty: box(0, 120, 400, 180), emptyFraction: 0.6 })
  // 아래로 굴려야 보이는 것은 두 방향 쓰임에만 든다.
  assert.deepEqual(insideSpace({ ...inside([box(0, 0, 400, 300)]), reach: box(0, 0, 400, 900) }), { horizontal: 1, vertical: 3, empty: null, emptyFraction: 0 })
  assert.deepEqual(insideSpace(inside([box(0, 0, 400, 135), box(0, 165, 400, 135)])), { horizontal: 1, vertical: 1, empty: null, emptyFraction: 0 })
  assert.deepEqual(insideSpace(inside([])), { horizontal: 0, vertical: 0, empty: box(0, 0, 400, 300), emptyFraction: 1 })
})

test('사람이 놓은 카드는 재지 않고, 앱이나 AI가 놓은 것은 처음 보일 때 한 번만 재며 재지 않은 까닭을 남긴다', async () => {
  const mine = card('메모'), table = card('표', { agent: true }), page = card('페이지', { web: true, inside: null, agent: true })
  const list = card('보드 목록', { kind: 'window' }), note = card('새 메모', { paper: true })
  const { places, skipped } = await run(screen([mine, table, page]), screen([mine, table, page, list, note]), screen([mine, table, list, note]))
  assert.deepEqual(places.map(({ name, by, shot }) => [name, by, shot]), [['표', 'agent', '001.png'], ['보드 목록', 'app', '002.png']])
  assert.deepEqual(skipped.map(({ name, why }) => [name, why]), [['메모', '사람이 놓았다'], ['페이지', '웹 페이지 안쪽은 우리가 그린 화면이 아니다'], ['새 메모', '글을 쓰라고 비워 둔 종이다']])
})

test('화면 밖에 있거나 접혔거나 배율이 다른 것은 제대로 보일 때 재고, 끝까지 못 보면 그 까닭이 남는다', async () => {
  const table = card('표', { agent: true }), away = { ...table, away: true, inside: null }, folded = { ...table, inside: null }
  assert.deepEqual((await run(screen([away]), screen([folded]), screen([table], { zoom: 0.5 }), screen([table]))).places.map(place => place.shot), ['004.png'])
  assert.deepEqual((await run(screen([away]))).skipped.map(item => item.why), ['화면 밖에 있다'])
  assert.deepEqual((await run(screen([table], { browserZoom: null }))).skipped.map(item => item.why), ['배율이 100%가 아니다'])
  // 나중에 화면 안으로 들어온 사람의 카드를 앱이 놓은 것으로 잘못 세지 않는다.
  const mine = card('메모')
  assert.deepEqual((await run(screen([{ ...mine, away: true, inside: null }]), screen([mine]))).places, [])
})

test('다 그려져 멈춘 뒤의 모습을 재고, 한 번 재지 못해도 써 보기를 멈추지 않는다', async () => {
  const early = card('목록', { kind: 'window', moving: true, inside: inside([box(0, 0, 400, 30)]) }), full = { ...early, moving: false, inside: inside([box(0, 0, 400, 290)]) }
  assert.deepEqual((await run([screen([early]), screen([early]), screen([full]), screen([full])])).places[0].emptyFraction, 0)
  const { places, skipped } = await run(new Error('창이 바뀌는 중'), screen([card('표', { agent: true })]))
  assert.deepEqual([places.map(place => place.name), skipped.map(item => item.why)], [['표'], ['재지 못했다: 창이 바뀌는 중']])
})

test('AI가 카드를 여럿 펼쳐 두었으면 책상 전체를 한 줄로 재고, 사람이 펼친 책상은 재지 않는다', async () => {
  const cards = agent => [{ key: 'a', agent, ...box(0, 0, 400, 400) }, { key: 'b', agent, ...box(500, 0, 400, 400) }]
  const desk = agent => screen([], { desk: { view: box(0, 0, 1000, 800), bars: [box(0, 700, 1000, 100)], cards: cards(agent) } })
  const { places: [whole, ...rest] } = await run(desk(true), desk(true))
  assert.deepEqual([whole.name, whole.by, whole.horizontal, whole.vertical, whole.empty, rest.length], ['AI가 펼친 카드 2장', 'agent', 0.9, 0.5, box(0, 400, 1000, 300), 0])
  assert.deepEqual((await run(desk(false))).places, [])
})

test('회차마다 곳마다 한 줄씩 나오고, 이 셈이 없던 때의 기록은 0이 아니라 못 잼이다', async () => {
  const files = { now: JSON.stringify(await run(screen([card('표', { agent: true })]))), empty: '{"places":[],"skipped":[]}' }
  const lines = spaceTable([{ name: '지금', run: 'now' }, { name: '빈 회차', run: 'empty' }, { name: '옛 기록', run: 'old' }], run => { if (!files[run]) throw new Error('없음'); return files[run] }).split('\n')
  assert.equal(lines[2], '| 지금 | 표 | AI | 50% × 33% | 400×180 (0, 120) | 60% |')
  assert.deepEqual(lines.slice(3), ['| 빈 회차 | 잴 것 없음 |  |  |  |  |', '| 옛 기록 | 못 잼 |  |  |  |  |'])
})
