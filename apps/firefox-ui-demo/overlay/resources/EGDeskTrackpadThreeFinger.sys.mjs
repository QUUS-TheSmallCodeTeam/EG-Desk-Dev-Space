// 임시 이름 (round 20261215 lane WHEEL3F): window side of trackpad 3-finger drag -> element scroll.
// Bridge frames { type: 'trackpad.three-finger', phase: 'start'|'move'|'end', dx, dy } arrive on the window's /events stream
// (helper/egdesk-trackpad-three-finger.mjs). dx/dy are thousandths of the trackpad (+dy = fingers moved down).
// Only in the desk view (no Focus / maximize / 2-split card fullscreen). Target (pickThreeFingerScrollTarget, injectable so the WHEELDEV
// lane's picker can replace it at merge time):
//   pointer (last mousemove) over a desk card -> the nearest ancestor of the element under the pointer, inside that card, that can still
//   scroll in the move's direction; else that card's primary scroll box (findPrimaryScrollableElement, the rail's own finder);
//   a Browser card -> its page through the rail's actor path (EGDeskCardScroll:Scroll, vertical only);
//   pointer not over any card -> the active card's primary scroll box (Browser: actor path);
//   pointer over a card that is not a desk card (Side Dock, fullscreen) -> nothing.
// Moves are summed and applied once per animation frame. Content follows the fingers (like macOS natural scrolling): fingers up -> scrollTop grows.
export const TRACKPAD_THREE_FINGER_EVENT = 'trackpad.three-finger' // 임시 이름
export const TRACKPAD_THREE_FINGER_WINDOW_PATH = '/v1/trackpad-three-finger/window' // 임시 이름
export const THREE_FINGER_SCROLL_GAIN = 2 // 임시 값: CSS px per 1/1000 of the pad (full pad height ~ 2000 px)
export const SCROLL_EDGE_EPSILON = 1
const CARD_SELECTOR = '.egd-canvas-card'
const BROWSER_CARD_CLASS = 'egd-browser-card'

/** Finger movement -> scroll vector in CSS px (natural: content follows the fingers). */
export function scrollVectorFromMove({ dx = 0, dy = 0 } = {}, gain = THREE_FINGER_SCROLL_GAIN, natural = true) {
  const s = natural ? -1 : 1
  return { x: (Number(dx) || 0) * gain * s, y: (Number(dy) || 0) * gain * s }
}

const OVERFLOW_SCROLLS = new Set(['auto', 'scroll', 'overlay'])
/** Can node scroll by (vx, vy) at least a little? A node whose overflow on that axis is not auto/scroll/overlay does not count. */
export function canScrollToward(node, vx, vy, styleOf = null) {
  if (!node || node.nodeType !== 1) return false
  let st = null
  if (typeof styleOf === 'function') { try { st = styleOf(node) } catch { st = null } }
  if (st && (st.display === 'none' || st.visibility === 'hidden')) return false
  const axisOk = (prop, ov) => (st ? OVERFLOW_SCROLLS.has(String(st[ov] || st.overflow || '')) || node.localName === 'textarea' : true)
  if (vy) {
    const max = (Number(node.scrollHeight) || 0) - (Number(node.clientHeight) || 0)
    const top = Number(node.scrollTop) || 0
    if (max > SCROLL_EDGE_EPSILON && axisOk('y', 'overflowY') && (vy > 0 ? top < max - SCROLL_EDGE_EPSILON : top > SCROLL_EDGE_EPSILON)) return true
  }
  if (vx) {
    const max = (Number(node.scrollWidth) || 0) - (Number(node.clientWidth) || 0)
    const left = Number(node.scrollLeft) || 0
    if (max > SCROLL_EDGE_EPSILON && axisOk('x', 'overflowX') && (vx > 0 ? left < max - SCROLL_EDGE_EPSILON : left > SCROLL_EDGE_EPSILON)) return true
  }
  return false
}

const defaultCardFromElement = el => (el && typeof el.closest === 'function' ? el.closest(CARD_SELECTOR) : null)
const defaultIsDeskCard = card => Boolean(card?.isConnected !== false && card.parentElement?.id === 'egd-canvas-layer'
  && !card.classList?.contains?.('egd-side-dock-card') && !card.classList?.contains?.('egd-card-fullscreen'))

function targetInCard(card, startEl, vector, { styleOf, findPrimaryScrollableElement }) {
  if (card.classList?.contains?.(BROWSER_CARD_CLASS)) return { kind: 'browser', card, via: startEl ? 'pointer' : 'active' }
  if (startEl && card.contains?.(startEl)) {
    for (let node = startEl; node; node = node.parentElement) {
      if (canScrollToward(node, vector.x, vector.y, styleOf)) return { kind: 'element', element: node, card, via: 'ancestor' }
      if (node === card) break
    }
  }
  const primary = typeof findPrimaryScrollableElement === 'function' ? findPrimaryScrollableElement(card, styleOf) : null
  return primary ? { kind: 'element', element: primary, card, via: 'primary' } : null
}

/**
 * The one target picker (injectable). -> { kind: 'element', element, card, via } | { kind: 'browser', card, via } | null
 * args: { doc, pointer: {x, y} | null, vector: {x, y}, activeCard, isDeskMode(), styleOf, findPrimaryScrollableElement, cardFromElement, isDeskCard }
 */
export function pickThreeFingerScrollTarget({ doc, pointer = null, vector = { x: 0, y: 0 }, activeCard = null, isDeskMode = () => true, styleOf = null,
  findPrimaryScrollableElement = null, cardFromElement = defaultCardFromElement, isDeskCard = defaultIsDeskCard } = {}) {
  if (!isDeskMode()) return null
  if (!vector.x && !vector.y) return null
  const deps = { styleOf, findPrimaryScrollableElement }
  let el = null
  if (pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y) && typeof doc?.elementFromPoint === 'function') {
    try { el = doc.elementFromPoint(pointer.x, pointer.y) } catch { el = null }
  }
  const hovered = el ? cardFromElement(el) : null
  if (hovered) return isDeskCard(hovered) ? targetInCard(hovered, el, vector, deps) : null
  if (activeCard && isDeskCard(activeCard)) return targetInCard(activeCard, null, vector, deps)
  return null
}

// 임시 이름 (레인 WHEELINT, 2026-12-15): 두 플래그(EGDESK_WHEEL_BY_INPUT + EGDESK_TRACKPAD_THREE_FINGER_SCROLL) 모두 켬일 때의 고르기.
// 규칙은 여기 없다: 범위와 대상은 uc.js 가 줄 휠에 쓰는 pickDeskTarget(el, axis, sign)(→ EGDeskWheelByInput.pickWheelScrollTarget)을 그대로 부른다.
// 여기서는 (1) 마지막 포인터 아래 요소 (2) 큰 쪽 축(같으면 세로, 줄 휠 wheelScrollAxis 와 같음)과 그 방향 (3) 결과 모양 바꾸기만 한다.
// 한쪽 플래그만 켬이면 쓰지 않는다(3손가락만 켬 = 위 pickThreeFingerScrollTarget 그대로).
export function pickThreeFingerTargetByWheelRule({ doc, pointer = null, vector = { x: 0, y: 0 }, pickDeskTarget = null } = {}) {
  if (typeof pickDeskTarget !== 'function') return null
  const vx = Number(vector?.x) || 0, vy = Number(vector?.y) || 0
  if (!vx && !vy) return null
  let el = null
  if (pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y) && typeof doc?.elementFromPoint === 'function') {
    try { el = doc.elementFromPoint(pointer.x, pointer.y) } catch { el = null }
  }
  const axis = Math.abs(vx) > Math.abs(vy) ? 'x' : 'y'
  const raw = axis === 'x' ? vx : vy
  let pick = null
  try { pick = pickDeskTarget(el, axis, raw > 0 ? 1 : -1) } catch { pick = null }
  if (pick?.kind === 'element' && pick.node) return { kind: 'element', element: pick.node, card: pick.card || null, via: pick.nearest ? 'ancestor' : 'primary' }
  if (pick?.kind === 'browser-actor' && pick.card) return { kind: 'browser', card: pick.card, via: pick.hovered ? 'pointer' : 'active' }
  return null
}

/**
 * -> { handleBridgeEvent(event) -> boolean, notePointer(x, y), dispose(), stats() }
 * deps: win, doc, isEnabled(), isDeskMode(), getActiveCard(), driveBrowserScroll(card, payload) -> Promise, findPrimaryScrollableElement,
 * cardFromElement, isDeskCard, pickTarget (default pickThreeFingerScrollTarget), gain, natural, requestFrame, styleOf.
 */
export function createThreeFingerScrollController({ win = null, doc = null, isEnabled = () => true, isDeskMode = () => true, getActiveCard = () => null,
  driveBrowserScroll = null, findPrimaryScrollableElement = null, cardFromElement, isDeskCard, pickTarget = pickThreeFingerScrollTarget,
  gain = THREE_FINGER_SCROLL_GAIN, natural = true, requestFrame = null, styleOf = null } = {}) {
  const pointer = { x: NaN, y: NaN, known: false }
  const pending = { x: 0, y: 0, scheduled: false }
  const browserSlots = new WeakMap()
  const counts = { start: 0, move: 0, end: 0, applied: 0, browser: 0, none: 0 }
  let last = null
  let disposed = false
  const raf = typeof requestFrame === 'function' ? requestFrame
    : (typeof win?.requestAnimationFrame === 'function' ? cb => win.requestAnimationFrame(cb) : cb => cb())
  const styleFn = styleOf || (typeof win?.getComputedStyle === 'function' ? node => win.getComputedStyle(node) : null)

  const onMouseMove = ev => { pointer.x = ev.clientX; pointer.y = ev.clientY; pointer.known = true }
  try { win?.addEventListener?.('mousemove', onMouseMove, { capture: true, passive: true }) } catch {}

  function flushBrowser(card) {
    const slot = browserSlots.get(card)
    if (!slot || slot.inFlight || !slot.delta || typeof driveBrowserScroll !== 'function') return
    const value = slot.delta
    slot.delta = 0; slot.inFlight = true
    let sent
    try { sent = driveBrowserScroll(card, { mode: 'by', value }) } catch { sent = null }
    Promise.resolve(sent).catch(() => null).then(() => { slot.inFlight = false; if (slot.delta && card?.isConnected !== false) flushBrowser(card) })
  }

  function apply() {
    pending.scheduled = false
    const vector = { x: pending.x, y: pending.y }
    pending.x = 0; pending.y = 0
    if (disposed || !isEnabled()) return
    let target = null
    try {
      target = pickTarget({ doc, pointer: pointer.known ? { x: pointer.x, y: pointer.y } : null, vector, activeCard: getActiveCard(), isDeskMode,
        styleOf: styleFn, findPrimaryScrollableElement, ...(cardFromElement ? { cardFromElement } : {}), ...(isDeskCard ? { isDeskCard } : {}) })
    } catch { target = null }
    last = target ? { kind: target.kind, via: target.via, cardId: target.card?.id || null, vector } : { kind: 'none', vector }
    if (!target) { counts.none++; return }
    if (target.kind === 'browser') {
      const dy = Math.round(vector.y)
      if (!dy) return
      const slot = browserSlots.get(target.card) || { delta: 0, inFlight: false }
      browserSlots.set(target.card, slot)
      slot.delta += dy
      counts.browser++
      flushBrowser(target.card)
      return
    }
    const el = target.element
    const left = Math.round(vector.x), top = Math.round(vector.y)
    if (typeof el.scrollBy === 'function') { try { el.scrollBy({ left, top, behavior: 'instant' }) } catch { el.scrollTop += top; el.scrollLeft += left } }
    else { el.scrollTop = (Number(el.scrollTop) || 0) + top; el.scrollLeft = (Number(el.scrollLeft) || 0) + left }
    counts.applied++
  }

  function handleBridgeEvent(event) {
    if (disposed || event?.type !== TRACKPAD_THREE_FINGER_EVENT) return false
    if (!isEnabled()) return true
    if (event.phase === 'start') { counts.start++; return true }
    if (event.phase === 'end') { counts.end++; return true }
    if (event.phase !== 'move') return true
    counts.move++
    const v = scrollVectorFromMove(event, gain, natural)
    pending.x += v.x; pending.y += v.y
    if (!pending.scheduled) { pending.scheduled = true; raf(apply) }
    return true
  }

  return {
    handleBridgeEvent,
    notePointer: (x, y) => onMouseMove({ clientX: x, clientY: y }),
    stats: () => ({ ...counts, last, pointer: pointer.known ? { x: pointer.x, y: pointer.y } : null }),
    dispose() { disposed = true; try { win?.removeEventListener?.('mousemove', onMouseMove, { capture: true }) } catch {} },
  }
}
