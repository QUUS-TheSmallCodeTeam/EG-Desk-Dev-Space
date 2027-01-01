// 격리된 Firefox 시험에서 나온 동작과 화면을 따로 센다. 사용자 배치에는 점수를 매기지 않는다.
// 동작 한 줄의 형식과 식은 EG-Desk PR #6 §2, §3, §7을 따른다. 못 잰 값은 null이다.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const finite = Number.isFinite
const positive = n => finite(n) && n > 0
const rect = r => r && finite(r.x) && finite(r.y) && positive(r.w) && positive(r.h)
const center = ({ x, y, w, h }) => ({ x: x + w / 2, y: y + h / 2 })
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
const shortSide = r => Math.min(r.w, r.h)
const round = x => Math.round(x * 1000) / 1000

// 가로·세로 경계 사이의 폭을 보존한다. 각 행에서 연속으로 비어 있는 높이의
// 히스토그램을 스택으로 훑어 가장 큰 사각형을 찾는다. 같은 넓이면 먼저 나온 자리다.
function largestRectangle(xs, ys, free) {
  const cols = xs.length - 1
  const heights = new Float64Array(cols + 1)
  let best = null
  let area = 0
  for (let y = 0; y < ys.length - 1; y++) {
    const stack = []
    for (let x = 0; x <= cols; x++) {
      const height = heights[x] = x < cols && free(x, y) ? heights[x] + (ys[y + 1] - ys[y]) : 0
      let left = x
      while (stack.length && stack.at(-1).height > height) {
        const prior = stack.pop()
        left = prior.left
        const w = xs[x] - xs[left]
        if (w * prior.height > area) {
          area = w * prior.height
          best = { x: xs[left], y: ys[y + 1] - prior.height, w, h: prior.height }
        }
      }
      if (height && (!stack.length || stack.at(-1).height < height)) stack.push({ left, height })
    }
  }
  return best
}

// 눌러서 일이 되는 것. 카드를 옮기는 여섯 점과, 단추 모양이 아니어도 눌리는 위쪽 알림과 표의 줄도 든다. 카드 몸통과 책상 바탕은 세지 않는다.
export const CONTROLS = 'button, a[href], input:not([type="hidden"]), textarea, select, [contenteditable="true"], [role="button"], [role="tab"], [role="treeitem"], [role="link"], [role="option"], [data-clickable="true"], #egd-attention-notice, .egd-window-grip, .egd-card-chrome-grip'

// 버튼의 경계 사각형 대신 실제로 마우스를 받는 CSS 픽셀 안에서 잰다.
// callChrome에 넘길 때는 DOM이나 카드 본문을 내보내지 않고 한 행씩 0/1로 돌려준다.
export function hitMap(selector, point = null, actionable = '') {
  const pressed = point && document.elementFromPoint(point.x, point.y)
  // 카드 머리줄은 통째로 끄는 손잡이다. 그 안의 단추나 여섯 점을 짚지 않았을 때만 머리줄로 본다.
  const element = point ? pressed?.closest(actionable) ?? pressed?.closest('.egd-card-header, .egd-chat-card-header') : document.querySelector(selector)
  if (!element) return null
  const read = el => {
    const box = el.getBoundingClientRect()
    const x = Math.max(0, Math.ceil(box.left)), y = Math.max(0, Math.ceil(box.top))
    const w = Math.min(innerWidth, Math.floor(box.right)) - x
    const h = Math.min(innerHeight, Math.floor(box.bottom)) - y
    if (w <= 0 || h <= 0) return { mask: null, measured: true }
    if (w * h > 256 * 1024) return { mask: null, measured: false }
    const rows = []
    for (let j = 0; j < h; j++) {
      let row = ''
      for (let i = 0; i < w; i++) {
        const node = document.elementFromPoint(x + i + 0.5, y + j + 0.5)
        row += node && el.contains(node) ? '1' : '0'
      }
      rows.push(row)
    }
    return { mask: { x, y, rows }, measured: true }
  }
  const target = read(element).mask
  if (!point || !target) return target
  const label = element.matches('.egd-window-grip, .egd-card-chrome-grip') ? '카드 이동'
    : element.matches('.egd-card-header, .egd-chat-card-header') ? '카드 머리줄'
      : (element.getAttribute('aria-label') || element.title || element.textContent || element.localName).trim().slice(0, 80)
  const r = element.getBoundingClientRect()
  const neighbors = [...document.querySelectorAll(actionable)].filter(node => {
    if (node === element || element.contains(node) || node.contains(element)) return false
    const other = node.getBoundingClientRect()
    return other.left <= r.right + 24 && other.top <= r.bottom + 24 &&
      other.right >= r.left - 24 && other.bottom >= r.top - 24
  }).map(read)
  return { ...target, label, neighbors: neighbors.every(item => item.measured) ? neighbors.map(item => item.mask) : null }
}

// 누르기 직전에 절반 넘게 보이던 누를 것의 이름. 가려진 것은 빼고, 아홉 자리를 짚어 절반을 가른다.
export function visibleControls(actionable) {
  return [...new Set([...document.querySelectorAll(actionable)].filter(el => {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height) return false
    let hits = 0
    for (const i of [1, 3, 5]) for (const j of [1, 3, 5]) {
      const node = document.elementFromPoint(r.left + r.width * i / 6, r.top + r.height * j / 6)
      if (node && el.contains(node)) hits++
    }
    return hits > 4
  }).map(el => el.matches('.egd-window-grip, .egd-card-chrome-grip') ? '카드 이동'
    : (el.getAttribute('aria-label') || el.title || el.textContent || el.localName).trim().slice(0, 80)))]
}

// 두벌식 자판을 누르는 수. "내일"은 5다. 겹모음과 겹받침은 둘이고, 된소리와 대문자는 Shift까지 둘이다. 한/영 전환은 세지 않는다.
const INITIAL = [1, 2, 1, 1, 2, 1, 1, 1, 2, 1, 2, 1, 1, 2, 1, 1, 1, 1, 1]
const VOWEL = [1, 1, 1, 2, 1, 1, 1, 2, 1, 2, 2, 2, 1, 1, 2, 2, 2, 1, 1, 2, 1]
const FINAL = [0, 1, 2, 2, 1, 2, 2, 1, 1, 2, 2, 2, 2, 2, 2, 2, 1, 1, 2, 1, 2, 1, 1, 1, 1, 1, 1, 1]
export const keystrokes = text => [...text.normalize('NFC')].reduce((sum, char) => {
  const syllable = char.codePointAt(0) - 0xAC00
  if (syllable >= 0 && syllable < 11172) {
    return sum + INITIAL[Math.floor(syllable / 588)] + VOWEL[Math.floor(syllable / 28) % 21] + FINAL[syllable % 28]
  }
  return sum + (/[A-Z~!@#$%^&*()_+{}|:"<>?ㄲㄸㅃㅆㅉㅒㅖ]/u.test(char) ? 2 : 1)
}, 0)

export function clickableRegion(mask) {
  if (!mask) return null
  const { x, y, rows } = mask
  const w = rows[0]?.length
  if (!w || !finite(x) || !finite(y) || !rows.every(s => s.length === w && /^[01]+$/.test(s))) throw new Error('잘못된 클릭 영역')
  const edges = (at, count) => Array.from({ length: count + 1 }, (_, i) => at + i)
  let hits = 0
  const box = largestRectangle(edges(x, w), edges(y, rows.length), (i, j) => {
    if (rows[j][i] === '0') return false
    hits++
    return true
  })
  return { box, fraction: hits / (w * rows.length) }
}

// 요소가 전부 가려졌으면 이웃으로 세지 않는다. 전체 이웃을 확인하지 못하면
// 간격을 안다고 추정하지 않는다. 24/44는 치수 관찰값이며 접근성 판정은 별도다.
export function targetSpacing(box, neighbors) {
  if (!rect(box) || !Array.isArray(neighbors)) return { nearBox: null, nearCenter: null }
  const p = center(box)
  let nearBox = Infinity
  let nearCenter = Infinity
  for (const other of neighbors) {
    if (other === null) continue
    if (!rect(other)) throw new Error('이웃 상자의 좌표가 필요합니다')
    const dx = Math.max(0, other.x - p.x, p.x - other.x - other.w)
    const dy = Math.max(0, other.y - p.y, p.y - other.y - other.h)
    nearBox = Math.min(nearBox, Math.hypot(dx, dy))
    if (shortSide(other) < 24) nearCenter = Math.min(nearCenter, distance(p, center(other)))
  }
  return { nearBox: finite(nearBox) ? nearBox : 'none', nearCenter: finite(nearCenter) ? nearCenter : 'none' }
}

export function targetSize(event) {
  if (!rect(event) || event.zoom !== 1 || event.browserZoom !== 1) return null
  const size = shortSide(event)
  const clearance = (n, min) => n === 'none' || (finite(n) && n >= min)
  const spacing = event.nearBox == null || event.nearCenter == null ? null :
    clearance(event.nearBox, 12) && clearance(event.nearCenter, 24)
  return { shortSide: size, atLeast24OrSpaced: size >= 24 || spacing, atLeast44: size >= 44 }
}

// 본문 전체의 범위에는 스크롤 아래도 포함한다. 빈 곳은 첫 화면에 잘라서 센다.
// 입력은 실제 내용이 차지하는 글줄·표·그림·조작부만 포함하며 바깥 틀은 제외한다.
export function contentSpace(view, items, { userPlaced = false } = {}) {
  if (userPlaced || !rect(view) || !Array.isArray(items) || !items.length || !items.every(rect)) return null
  const bounds = (key, extent) => {
    const min = view[key], max = min + view[extent]
    const starts = items.map(item => item[key])
    const ends = items.map(item => item[key] + item[extent])
    const edges = [...new Set([min, max, ...[...starts, ...ends].filter(v => v > min && v < max)])].sort((a, b) => a - b)
    return { edges, ratio: (Math.max(...ends) - Math.min(...starts)) / view[extent] }
  }
  const { edges: xs, ratio: horizontal } = bounds('x', 'w')
  const { edges: ys, ratio: vertical } = bounds('y', 'h')
  const blocks = new Int32Array(xs.length)
  const rows = new Map(ys.map(y => [y, []]))
  const index = new Map(xs.map((x, i) => [x, i]))
  for (const r of items) {
    const left = Math.max(view.x, r.x), right = Math.min(view.x + view.w, r.x + r.w)
    const top = Math.max(view.y, r.y), bottom = Math.min(view.y + view.h, r.y + r.h)
    if (right <= left || bottom <= top) continue
    rows.get(top).push([index.get(left), index.get(right), 1])
    rows.get(bottom).push([index.get(left), index.get(right), -1])
  }
  let depth = 0
  const empty = largestRectangle(xs, ys, (i, j) => {
    if (!i) {
      depth = 0
      for (const [left, right, delta] of rows.get(ys[j])) {
        blocks[left] += delta
        blocks[right] -= delta
      }
    }
    depth += blocks[i]
    return !depth
  })
  return { horizontal, vertical, empty, emptyFraction: empty ? empty.w * empty.h / (view.w * view.h) : 0 }
}

// 원자료, 같은 시각의 두 화면 또는 끼어들기 직전과 복귀 뒤의 값을 견준다.
// 결과에 본문을 담지 않는다. 양쪽의 값이 없으면 같음으로 세지 않는다.
export function compareFacts(before, after) {
  const same = [], changed = [], unknown = []
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!Object.hasOwn(before, key) || !Object.hasOwn(after, key) || before[key] == null || after[key] == null) unknown.push(key)
    else (isDeepStrictEqual(before[key], after[key]) ? same : changed).push(key)
  }
  return { same, changed, unknown }
}

// 한 과제의 한 회차만 입력한다. 적지 않은 사실을 성공이나 실패로 추정하지 않는다.
export function measureActions(actions, { correctFirst, completed = null, reported = null, method = 'controls', userPlaced = false } = {}) {
  if (!Array.isArray(actions) || !actions.length) throw new Error('동작 기록이 비어 있습니다')
  const counts = { click: 0, key: 0, drag: 0, scroll: 0, pan: 0, zoom: 0, interrupt: 0 }
  let device = 'mouse', switches = 0, movement = 0, known = true, moves = 0, unboxed = 0
  let last, first = null, largest = null, firstSeen = false, totalId = 0
  const targets = [], interruptions = [], usage = new Map()
  const step = (point, width, seq) => {
    if (last) {
      moves++
      const d = distance(last, point)
      movement += d
      if (width) {
        const id = Math.log2(d / width + 1)
        totalId += id
        if (!largest || id > largest.id) largest = { seq, id }
      }
    }
    last = point
  }
  const matches = { same: 0, different: 0, unknown: 0, unanswered: 0 }
  for (const [i, e] of actions.entries()) {
    if (!Object.hasOwn(counts, e.kind) || !Number.isSafeInteger(e.seq) || e.seq <= 0 || (i && actions[i - 1].seq >= e.seq) ||
        ['screen', 'task', 'run', 'agent'].some(k => e[k] !== actions[0][k])) throw new Error('다른 회차 또는 잘못된 동작 순서')
    if (e.kind === 'key' && (!Number.isSafeInteger(e.keys) || e.keys < 1)) throw new Error('실제로 누른 키 수가 필요합니다')
    const repeats = e.kind === 'click' && e.clicks === 2 ? 2 : 1
    counts[e.kind] += e.kind === 'key' ? e.keys : repeats
    if (e.kind === 'interrupt') {
      interruptions.push({ by: e.by ?? null, kept: e.kept ?? null, lost: e.lost ?? null, returnSteps: e.returnSteps ?? null, covered: e.covered ?? null })
      continue
    }
    const next = e.kind === 'key' ? 'keyboard' : 'mouse'
    if (device !== next) switches++
    device = next
    // 본 것 없이 '모르겠음'만 남은 걸음은 앞선 도구가 저절로 적은 것이라, 답하지 않은 걸음으로 센다.
    const answered = ['same', 'different', 'unknown'].includes(e.match) && (e.match !== 'unknown' || e.actual != null)
    matches[answered ? e.match : 'unanswered']++
    if (e.kind !== 'click' && e.kind !== 'drag') continue
    if (e.kind === 'click' && !firstSeen) {
      firstSeen = true
      if (e.missed) first = 'missed'
      else if (correctFirst?.length && e.target != null) first = correctFirst.includes(e.target) ? 'right' : 'wrong'
    }
    for (const id of new Set([...(e.visible ?? []), e.target].filter(id => id != null))) {
      const row = usage.get(id) ?? { id, seen: 0, used: 0 }
      if (e.visible?.includes(id)) row.seen++
      if (id === e.target && !e.missed) row.used += repeats
      usage.set(id, row)
    }
    targets.push({ seq: e.seq, size: targetSize(e) })
    // 빈 책상이나 웹 페이지의 글처럼 상자가 없는 곳을 누르면 누른 점까지의 거리만 잰다. 크기가 없으니 난이도에는 넣지 않고 그 수를 적는다.
    const spot = rect(e) ? center(e) : finite(e.atX) && finite(e.atY) ? { x: e.atX, y: e.atY } : null
    if (!spot || e.zoom !== 1 || e.browserZoom !== 1 || userPlaced) known = false
    if (!known) continue
    if (!rect(e)) unboxed++
    step(spot, rect(e) ? shortSide(e) : null, e.seq)
    if (e.kind === 'drag') {
      if (!finite(e.toX) || !finite(e.toY)) known = false
      else step({ x: e.toX, y: e.toY }, rect(e.drop) ? shortSide(e.drop) : null, e.seq)
    }
  }
  const klm = 1.3 * counts.click + 2.4 * counts.drag + 0.28 * counts.key + 0.4 * switches
  const pointers = actions.filter(e => e.kind === 'click' || e.kind === 'drag')
  // 글을 친 것이 아니라 키를 누른 걸음. 단축키인지 적지 않은 기록이 섞였으면 못 잰 값이다.
  const pressed = actions.filter(e => e.kind === 'key' && e.input !== 'webdriver-text')
  const tally = f => pointers.length && pointers.every(e => f(e) != null) ? pointers.filter(f).length : null
  // 본 결과를 적으면서 빗나감과 되돌아감을 표시하지 않았으면 없었던 것이고, 후보를 적으면서 막힐 곳을 적지 않았어도 그렇다.
  // 묻지 않았거나 답하지 않은 동작이 하나라도 있으면 그대로 못 잰 값이다.
  const marked = (e, key) => e[key] ?? (e.actual == null ? null : false)
  return {
    outcome: { completed, reported, first, matches, missed: tally(e => marked(e, 'missed')),
      back: tally(e => e.missed ? false : marked(e, 'back')), ambiguous: tally(e => e.candidates && e.candidates.length > 1),
      stuck: tally(e => e.stuck === undefined ? (e.candidates ? false : null) : !!e.stuck),
      offScreen: pressed.every(e => e.shortcut !== undefined) ? pressed.filter(e => e.shortcut && !e.shortcut.shown).length : null },
    motion: { counts, switches, klmSeconds: method === 'controls' ? round(klm) : null,
      distancePx: known && moves ? round(movement) : null, meanPx: known && moves ? round(movement / moves) : null, totalId: known && largest ? round(totalId) : null,
      maxId: known && largest ? { seq: largest.seq, id: round(largest.id) } : null, unboxed: known ? unboxed : null, targets },
    usage: pointers.length && pointers.every(e => Array.isArray(e.visible)) ? [...usage.values()] : null,
    interruptions,
  }
}

const answer = value => value === true ? '예' : value === false ? '아니오' : null
const columns = [
  ['과제 완료', m => answer(m.outcome.completed)], ['끝냈다고 함', m => answer(m.outcome.reported)],
  ['첫 누름', m => ({ right: '맞음', wrong: '틀림', missed: '빗나감' })[m.outcome.first]],
  ['빗나감', m => m.outcome.missed], ['되돌아감', m => m.outcome.back], ['막힐 곳', m => m.outcome.stuck],
  ['화면에 없는 단축키', m => m.outcome.offScreen],
  ['기대와 다름', m => m.outcome.matches.different], ['모르겠음', m => m.outcome.matches.unknown], ['안 적음', m => m.outcome.matches.unanswered],
  ['누름', m => m.motion.counts.click], ['키', m => m.motion.counts.key], ['끌기', m => m.motion.counts.drag],
  ['손 옮김', m => m.motion.switches], ['이동 거리(px)', m => m.motion.distancePx && Math.round(m.motion.distancePx)],
  ['평균 이동(px)', m => m.motion.meanPx && Math.round(m.motion.meanPx)], ['난이도 최댓값', m => m.motion.maxId?.id], ['KLM(초)', m => m.motion.klmSeconds],
  ['24px 미달/잰 수', m => {
    const sized = m.motion.targets.filter(t => t.size && t.size.atLeast24OrSpaced !== null)
    return sized.length ? sized.filter(t => !t.size.atLeast24OrSpaced).length + '/' + sized.length : null
  }],
]
/** 회차마다 한 줄. 한 점수로 합치지 않고, 못 잰 값은 0이 아니라 "못 잼"이다. */
export function compareRuns(sheet, read = run => fs.readFileSync(path.join(run, 'observations', 'actions.jsonl'), 'utf8')) {
  const line = cells => '| ' + cells.join(' | ') + ' |'
  return [line(['회차', ...columns.map(([name]) => name)]), line(Array(columns.length + 1).fill('---')),
    ...sheet.map(({ name, run, ...judged }) => {
      const actions = run && read(run).split('\n').filter(Boolean).map(text => JSON.parse(text))
      // 책상을 열지 못한 회차(run이 null)는 못 잼이고, 그림만 보고 답한 회차에는 셈할 동작이 없다.
      if (!actions?.length) return line([name, answer(judged.completed) ?? '못 잼', answer(judged.reported) ?? '못 잼', ...columns.slice(2).map(() => actions ? '동작 없음' : '못 잼')])
      const measured = measureActions(actions, judged)
      return line([name, ...columns.map(([, cell]) => cell(measured) ?? '못 잼')])
    })].join('\n')
}

// 재는 쪽이 회차를 나란히 놓을 때 쓴다. 성공 기준과 대조한 결과, 써 본 쪽이 끝냈다고 했는지는 여기서만 더한다. 판정 파일의 모양은 docs/design/EGDESK_FIRST_USE_TRYOUT.md 5절에 있다.
if (import.meta.main) {
  const [file, ...rest] = process.argv.slice(2)
  if (!file || rest.length) {
    process.stderr.write('egdesk-agent-uiux-metrics.mjs <판정.json>\n')
    process.exitCode = 2
  } else import('./egdesk-tryout-judge.mjs').then(({ sheetTables }) => process.stdout.write(sheetTables(file) + '\n'))
    .catch(error => { process.stderr.write(error.message + '\n'); process.exitCode = 1 })
}
