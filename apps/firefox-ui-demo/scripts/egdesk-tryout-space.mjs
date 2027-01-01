// 카드와 창의 안쪽이 얼마나 쓰였는지 잰다. 사람이 놓은 것은 채점하지 않고, 앱이나 AI가 처음 놓은 것만 잰다.
// 재는 법은 EG-Desk PR #6 §2, §3.2를 따른다. 두 방향 쓰임은 스크롤 아래까지, 빈자리는 처음 보이는 만큼만 본다.
import fs from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { contentSpace } from './egdesk-agent-uiux-metrics.mjs'

const round = n => Math.round(n * 100) / 100
const whole = ({ x, y, w, h }) => ({ x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) })

/**
 * 떠 있는 카드와 창마다 안쪽의 네모와, 그 안에 실제로 있는 글줄, 표, 입력칸, 단추, 그림의 네모를 모은다.
 * callChrome에 넘기므로 바깥 이름을 쓰지 않는다. 글 자체는 내보내지 않고 카드와 창의 이름만 내보낸다.
 */
export function readInsides(done = []) {
  const BARS = '.egd-card-header, .egd-chat-card-header, header, [role="toolbar"]'
  const WHOLE = 'table, button, select, input:not([type="hidden"]), [role="button"], [role="switch"], img, video, canvas, meter, progress'
  const FAR = 1e6, LEAST = 160
  const seen = el => el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
  const edges = r => [r.left, r.top, r.right, r.bottom]
  const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
  const join = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]
  const real = r => r[2] - r[0] > 2 && r[3] - r[1] > 2
  const box = r => ({ x: r[0], y: r[1], w: r[2] - r[0], h: r[3] - r[1] })
  const inner = el => {
    const r = el.getBoundingClientRect(), x = r.left + el.clientLeft, y = r.top + el.clientTop
    return [x, y, x + el.clientWidth, y + el.clientHeight]
  }
  // 넘친 것을 버리는 칸은 굴려도 보이지 않으니 늘 자르고, 굴리는 칸은 처음 보이는 자리에서만 자른다.
  const windowsOf = (el, root) => {
    let all = [-FAR, -FAR, FAR, FAR], first = all, rollX = false, rollY = false
    for (let at = el; at; at = at.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(at)
      const cutX = overflowX !== 'visible', cutY = overflowY !== 'visible'
      if (cutX || cutY) {
        const r = inner(at)
        const cut = [cutX ? r[0] : -FAR, cutY ? r[1] : -FAR, cutX ? r[2] : FAR, cutY ? r[3] : FAR]
        first = meet(first, cut)
        rollX ||= /auto|scroll/.test(overflowX)
        rollY ||= /auto|scroll/.test(overflowY)
        all = meet(all, [rollX ? -FAR : cut[0], rollY ? -FAR : cut[1], rollX ? FAR : cut[2], rollY ? FAR : cut[3]])
      }
      if (at === root) break
    }
    return { all, first, held: all[0] !== -FAR || all[1] !== -FAR || rollX || rollY }
  }
  // 그림은 도화지가 아니라 그려진 만큼만 친다.
  const drawn = svg => [...svg.querySelectorAll('path, line, polyline, polygon, rect, circle, ellipse, text, image')].reduce((sum, shape) => {
    const { fill, stroke } = getComputedStyle(shape)
    const clear = paint => paint === 'none' || paint === 'transparent' || /, 0\)$/.test(paint)
    const r = edges(shape.getBoundingClientRect())
    return !seen(shape) || shape.localName !== 'image' && clear(fill) && clear(stroke) ? sum : sum ? join(sum, r) : r
  }, null)
  const read = root => {
    let view = inner(root)
    // 카드 테두리에 걸친 손잡이와 이음 점은 안쪽에 놓인 것이 아니다.
    const frame = edges(root.getBoundingClientRect())
    const onEdge = r => r[0] < frame[0] - 1 && r[2] > frame[0] || r[1] < frame[1] - 1 && r[3] > frame[1] || r[0] < frame[2] && r[2] > frame[2] + 1 || r[1] < frame[3] && r[3] > frame[3] + 1
    // 가장자리에 붙은 머리줄과 도구 줄은 안쪽에서 뺀다. 가운데 낀 것은 그 자리에 있는 것으로 센다.
    const bars = [...root.querySelectorAll(BARS)].filter(bar => seen(bar) && bar.getBoundingClientRect().width >= (view[2] - view[0]) * 0.6)
      .map(bar => ({ bar, at: edges(bar.getBoundingClientRect()) })).sort((a, b) => a.at[1] - b.at[1])
    const off = new Set()
    for (const { bar, at } of bars) if (at[1] <= view[1] + 24 && at[3] > view[1]) { view[1] = at[3]; off.add(bar) }
    for (const { bar, at } of bars.reverse()) if (!off.has(bar) && at[3] >= view[3] - 24 && at[1] < view[3]) { view[3] = at[1]; off.add(bar) }
    if (!real(view)) return null
    const cuts = new Map(), lines = [], shown = []
    let reach = null
    const put = (el, r, line = false) => {
      if (!cuts.has(el)) cuts.set(el, windowsOf(el, root))
      const { all, first, held } = cuts.get(el), kept = meet(r, all)
      if (!real(kept) || !held && onEdge(r)) return
      if (line) lines.push(r[3] - r[1])
      reach = reach ? join(reach, kept) : kept
      const now = meet(meet(kept, first), view)
      if (real(now)) shown.push(box(now))
    }
    const text = (node, holder) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) put(holder, edges(r), true)
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === 3) return node.data.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
      if (off.has(node) || !seen(node)) return NodeFilter.FILTER_REJECT
      if (node.localName === 'svg') { const r = drawn(node); if (r) put(node, r) }
      else if (node.localName === 'textarea') {
        // 글을 길게 쓰는 칸은 종이와 같아서 쓰인 줄만 세고, 한두 줄짜리 입력칸은 통째로 센다.
        const paper = node.editor?.rootElement
        if (!paper || node.clientHeight < 4 * parseFloat(getComputedStyle(node).lineHeight)) put(node, edges(node.getBoundingClientRect()))
        else for (const part of paper.childNodes) if (part.nodeType === 3 && part.data.trim()) text(part, node)
      } else if (node.matches(WHOLE)) put(node, edges(node.getBoundingClientRect()))
      else return NodeFilter.FILTER_SKIP
      return NodeFilter.FILTER_REJECT
    })
    while (walker.nextNode()) text(walker.currentNode, walker.currentNode.parentElement)
    lines.sort((a, b) => a - b)
    return { view: box(view), reach: reach && box(reach), shown, line: lines[lines.length >> 1] ?? 20 }
  }
  const moving = document.getAnimations().filter(a => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime))
    .map(a => a.effect.target).filter(Boolean)
  const nameOf = el => (el.getAttribute('aria-label') || el.querySelector(':is(.egd-card-header, .egd-chat-card-header) [class$="-title"]')?.textContent ||
    el.querySelector('header, h1, h2, h3, .egd-card-header')?.innerText || el.title || '').trim().split('\n')[0].slice(0, 60)
  const place = (el, kind, more = {}) => {
    const name = nameOf(el), key = el.id || kind + ':' + name
    return done.includes(key) ? { key, done: true } : { key, name, kind, moving: moving.some(at => at.contains(el) || el.contains(at)), ...more, inside: more.web || more.away ? null : read(el) }
  }
  const screen = inner(document.getElementById('egd-canvas-viewport'))
  const cards = [...document.querySelectorAll('#egd-canvas-layer > .egd-canvas-card, .egd-side-dock-card')].filter(seen)
  const places = cards.map(card => {
    const web = [...card.querySelectorAll('browser')].some(page => { const r = page.getBoundingClientRect(); return seen(page) && r.width * r.height > card.offsetWidth * card.offsetHeight / 3 })
    return place(card, 'card', { agent: !!card._agentMark, web, paper: !!card.querySelector('.egd-memo-text'),
      away: !real(meet(edges(card.getBoundingClientRect()), screen)) })
  })
  // 책상 위에 따로 떠서 바탕을 가진 큰 것은 창이다. 가늘고 긴 도구 줄과 화면을 다 덮는 바탕은 창이 아니다.
  const bars = [], layer = document.getElementById('egd-canvas-layer')
  const floats = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT, el => {
    if (el === layer || cards.includes(el) || !seen(el)) return NodeFilter.FILTER_REJECT
    const { position, backgroundColor } = getComputedStyle(el)
    const r = el.getBoundingClientRect(), alpha = /rgba?\([^)]*, ([\d.]+)\)$/.exec(backgroundColor)?.[1]
    const surface = ['fixed', 'absolute'].includes(position) && backgroundColor !== 'transparent' && Number(alpha ?? 1) > 0.5 &&
      r.width >= 24 && r.height >= 24 && r.width * r.height < innerWidth * innerHeight * 0.9
    if (!surface) return NodeFilter.FILTER_SKIP
    if (Math.min(r.width, r.height) >= LEAST) places.push(place(el, 'window'))
    bars.push(box(edges(r)))
    return NodeFilter.FILTER_REJECT
  })
  while (floats.nextNode());
  const { zoom } = window.__egdesk.state
  return { zoom, browserZoom: window.browsingContext?.fullZoom ?? window.docShell?.browsingContext?.fullZoom ?? null, places,
    desk: { view: box(screen), bars,
      cards: cards.filter(card => !card.classList.contains('egd-side-dock-card')).map(card => ({ key: card.id, agent: !!card._agentMark, ...box(edges(card.getBoundingClientRect())) })) } }
}

/** 한 곳의 두 방향 쓰임과 가장 큰 빈자리. 글 두 줄도 못 들어가는 틈은 묶음 사이 간격이라 빈자리로 적지 않는다. */
export function insideSpace({ view, reach, shown, line = 20 }) {
  const use = reach && contentSpace(view, [reach])
  const { empty = { ...view }, emptyFraction = 1 } = shown.length ? contentSpace(view, shown) : {}
  const gap = !empty || Math.min(empty.w, empty.h) < 2 * line
  return { horizontal: use ? round(use.horizontal) : 0, vertical: use ? round(use.vertical) : 0,
    empty: gap ? null : whole(empty), emptyFraction: gap ? 0 : round(emptyFraction) }
}

/** 써 보는 동안 처음 보인 카드와 창을 한 번씩 재어 둔다. 어디를 쟀는지와 왜 재지 않았는지를 함께 남긴다. */
export function createSpaceLog({ wait = sleep } = {}) {
  const places = [], skipped = [], done = new Set()
  let people = null
  const settle = async call => {
    let read = await call()
    // 처음 보는 것이 있으면 다 그려져 멈출 때까지만 기다렸다가 잰다.
    for (let i = 0; i < 6 && read.places.some(place => place.inside); i++) {
      await wait(250)
      const next = await call()
      const still = next.places.every(place => !place.moving) && JSON.stringify(next.places) === JSON.stringify(read.places)
      read = next
      if (still) break
    }
    return read
  }
  // 사람이 놓은 것, 웹 페이지, 쓰라고 비워 둔 종이는 앞으로도 재지 않는다. 화면 밖에 있거나 접혔거나 배율이 다른 것은 제대로 보일 때 잰다.
  const reason = ({ web, paper, away, inside }, by, unity) => by === 'person' ? ['사람이 놓았다', true]
    : web ? ['웹 페이지 안쪽은 우리가 그린 화면이 아니다', true] : paper && by === 'app' ? ['글을 쓰라고 비워 둔 종이다', true]
      : away ? ['화면 밖에 있다'] : !inside ? ['접혀 있다'] : unity ? [] : ['배율이 100%가 아니다']
  return {
    async look(firefox, shot) {
      let read
      // 재지 못했다고 써 보기를 멈추지는 않는다. 까닭을 남기고 다음 그림에서 다시 잰다.
      try { read = await settle(() => firefox.callChrome(readInsides, [...done])) }
      catch (error) { skipped.push({ key: shot, name: '그림 ' + shot, kind: 'shot', why: '재지 못했다: ' + error.message, shot }); return }
      const { zoom, browserZoom, places: found, desk } = read
      const unity = zoom === 1 && browserZoom === 1, first = !people
      // 처음부터 책상에 있던 카드 가운데 AI가 놓았다는 표시가 없는 것은 사람의 배치다.
      people ??= new Set(found.filter(item => item.kind === 'card' && !item.agent).map(item => item.key))
      for (const item of found) {
        if (done.has(item.key)) continue
        const { key, name, kind, inside } = item
        const by = item.agent ? 'agent' : people.has(key) ? 'person' : 'app'
        const [why, final] = reason(item, by, unity)
        if (!why) places.push({ key, name, kind, by, shot, view: whole(inside.view), ...insideSpace(inside) })
        else if (!skipped.some(other => other.key === key)) skipped.push({ key, name, kind, why, shot })
        if (!why || final) done.add(key)
      }
      const laid = desk.cards.filter(card => card.agent)
      if (first && laid.length > 1 && unity) {
        const [x, y] = [Math.min(...laid.map(c => c.x)), Math.min(...laid.map(c => c.y))]
        const reach = { x, y, w: Math.max(...laid.map(c => c.x + c.w)) - x, h: Math.max(...laid.map(c => c.y + c.h)) - y }
        places.push({ key: 'desk', name: 'AI가 펼친 카드 ' + laid.length + '장', kind: 'desk', by: 'agent', shot, view: whole(desk.view),
          ...insideSpace({ view: desk.view, reach, shown: [...desk.cards, ...desk.bars] }) })
      }
    },
    result: () => ({ places, skipped: skipped.filter(item => !places.some(place => place.key === item.key)) }),
  }
}

const BY = { agent: 'AI', app: '앱' }
const percent = n => Math.round(n * 100) + '%'
/** 회차마다, 곳마다 한 줄. 좋고 나쁨의 선은 없다. 같은 장면의 앞뒤 화면을 견줄 때만 읽는다. */
export function spaceTable(sheet, read = run => fs.readFileSync(path.join(run, 'observations', 'space.json'), 'utf8')) {
  const line = cells => '| ' + cells.join(' | ') + ' |'
  const rows = sheet.flatMap(({ name, run }) => {
    let space = null
    try { space = JSON.parse(read(run)) } catch { /* 이 셈이 생기기 전의 기록이다. */ }
    if (!space) return [line([name, '못 잼', '', '', '', ''])]
    const cell = ({ x, y, w, h }) => `${w}×${h} (${x}, ${y})`
    return space.places.length ? space.places.map(p => line([name, p.name || '이름 없음', BY[p.by] ?? p.by, percent(p.horizontal) + ' × ' + percent(p.vertical),
      p.empty ? cell(p.empty) : '없음', p.empty ? percent(p.emptyFraction) : '']))
      : [line([name, '잴 것 없음', '', '', '', ''])]
  })
  return [line(['회차', '곳', '놓은 쪽', '두 방향 쓰임(가로 × 세로)', '가장 큰 빈자리(자리)', '안쪽 대비']), line(Array(6).fill('---')), ...rows].join('\n')
}
