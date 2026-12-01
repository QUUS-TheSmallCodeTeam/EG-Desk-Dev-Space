// SCROLLFIX: after a send, the Chat log must end at the newest message, whatever order
// the redraws, the person's first gesture and the animation frame come in.
// The real functions' source text is cut out of the surface and run against fake logs
// with a controllable requestAnimationFrame queue.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ChatHistoryView from '../overlay/resources/EGDeskChatHistoryView.sys.mjs'

const surface = readFileSync(process.env.EGD_SURFACE_SRC || new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const mount = surface.match(/  function mountCodexHUD\(body, codexBridge, options = \{\}\) \{([\s\S]*?)\n  \}/)[1]
const gestureSrc = mount.match(/    const onMessageScrollGesture = \(ev\) => \{[\s\S]*?\n    \};(?=\n    const onComposerViewportGesture)/)[0]
const sampleSrc = mount.match(/      const messageState = pendingMessageScroll\?\.element[\s\S]*?\n      pendingMessageScroll = [^\n]*\n/)[0]
const restoreSrc = mount.match(/      const msgEl = body\.querySelector\("\.egd-codex-messages"\);[\s\S]*?(?=\n      const newInput = body\.querySelector)/)[0]

class FakeElement { }
class Log extends FakeElement {
  constructor({ thread = 'A', last, answer = 'a1', height = 3000, viewport = 300 }) {
    super()
    this.dataset = { threadId: thread, lastUserMessageId: last, lastAnswerId: answer }
    this.scrollHeight = height; this.clientHeight = viewport; this._top = 0; this.isConnected = true; this.docks = []
  }
  get scrollTop() { return this._top }
  set scrollTop(v) { this._top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)) }
  getBoundingClientRect() { return { top: 0, bottom: this.clientHeight } }
  querySelectorAll() { return [] }
  appendChild(node) { this.docks.push(node) }
  addEventListener() {}
  closest(sel) { return sel === '.egd-codex-messages' ? this : null }
}

// One Chat card: render() is the real "sample the old log, draw a new log, schedule the restore",
// gesture() is the real scroll-gesture handler, frame() runs the queued animation frames.
function makeCard() {
  const card = { log: null, frames: [], notice: null }
  const body = { querySelector: () => card.log, contains: (n) => n === card.log }
  const make = new Function('body', 'ChatHistoryView', 'buildCodexNewMessageButton', 'requestAnimationFrame', 'state', 'revealRequestedMessage', 'Element', 'ctx',
    `let pendingMessageScroll = null, newMessageNotice = null, askRevealThreadId = null;
     ${gestureSrc}
     const render = (data) => {
       const oldMessages = body.querySelector('.egd-codex-messages');
       const activeThread = { id: data.thread };
       ${sampleSrc}
       const taskScroll = null;
       const newLog = new ctx.Log(data);
       ctx.card.log = newLog;
       if (data.dieBeforeRestore) throw new Error('draw stopped half way');
       ${restoreSrc}
       ctx.card.notice = newMessageNotice;
     };
     return { render, gesture: onMessageScrollGesture, pending: () => pendingMessageScroll };`)
  const api = make(body, ChatHistoryView, () => ({ remove() {}, pill: true }), fn => card.frames.push(fn), { codex: {} }, () => {}, FakeElement, { Log, card })
  card.render = (data) => { try { api.render({ thread: 'A', ...data }) } catch (e) { if (!data.dieBeforeRestore) throw e } }
  card.gesture = (type = 'wheel') => api.gesture({ type, target: card.log, deltaY: 40, ctrlKey: false })
  card.frame = () => { const f = card.frames.splice(0); for (const fn of f) fn() }
  card.pill = () => card.log.docks.some(n => n.pill)
  card.top = () => card.log.scrollTop
  card.bottom = () => ChatHistoryView.atLogBottom(card.log)
  return card
}
// the person sits at the newest message of a long DM
function atNewest() {
  const card = makeCard()
  card.render({ last: 'u1', answer: 'a1' }); card.frame()
  assert.ok(card.bottom(), 'start: at the newest message')
  return card
}

test('send, two redraws before the first frame: bottom (the carried intent)', () => {
  const card = atNewest()
  card.render({ last: 'u2', answer: 'a1' })
  card.render({ last: 'u2', answer: 'a1' })
  card.frame()
  assert.ok(card.bottom())
  card.render({ last: 'u2', answer: 'a2' }); card.frame()
  assert.ok(card.bottom(), 'the answer arrives: still following')
})

test('send, the first wheel/click on the log arrives before the frame: the log is already at the newest, not at 0', () => {
  for (const type of ['wheel', 'pointerdown', 'mousedown']) {
    const card = atNewest()
    card.render({ last: 'u2', answer: 'a1' })
    assert.equal(card.top(), 0, 'the new log starts at 0 until it is placed')
    card.gesture(type)
    assert.ok(card.bottom(), `${type}: placed where the person was`)
    card.frame()
    // the SSE redraw ~150 ms after Enter samples this log: it must still count as at the bottom
    card.render({ last: 'u2', answer: 'a1' }); card.frame()
    assert.ok(card.bottom(), `${type}: the redraw after it keeps the newest message`)
    assert.equal(card.pill(), false, 'no new-message pill for someone at the bottom')
  }
})

test('send, a redraw dies before it schedules its restore: the next redraw still ends at the bottom', () => {
  const card = atNewest()
  card.render({ last: 'u2', answer: 'a1', dieBeforeRestore: true })
  assert.equal(card.top(), 0)
  card.render({ last: 'u2', answer: 'a1' }); card.frame()
  assert.ok(card.bottom(), 'the half-drawn log at 0 was not read as "reading above"')
  card.render({ last: 'u2', answer: 'a2' }); card.frame()
  assert.ok(card.bottom())
})

test('a person who scrolled up keeps the place, and the answer shows the new-message pill', () => {
  const card = atNewest()
  card.log.scrollTop = 400
  card.render({ last: 'u1', answer: 'a2' }); card.frame()
  assert.equal(card.top(), 400)
  assert.equal(card.pill(), true)
  card.render({ last: 'u1', answer: 'a2' }); card.frame()
  assert.equal(card.top(), 400, 'a further redraw keeps it too')
})

test('reading above, then the first wheel arrives before the frame: the place is put back first, not 0', () => {
  const card = atNewest()
  card.log.scrollTop = 400
  card.render({ last: 'u1', answer: 'a2' })
  assert.equal(card.top(), 0)
  card.gesture('wheel')
  assert.equal(card.top(), 400)
  card.frame()
  card.render({ last: 'u1', answer: 'a2' }); card.frame()
  assert.equal(card.top(), 400)
})

test('reading above, a redraw dies half way: the place and the pill survive the next redraw', () => {
  const card = atNewest()
  card.log.scrollTop = 400
  card.render({ last: 'u1', answer: 'a1', dieBeforeRestore: true })
  card.render({ last: 'u1', answer: 'a2' }); card.frame()
  assert.equal(card.top(), 400)
  assert.equal(card.pill(), true)
})

test('a send while reading above still goes to the newest message', () => {
  const card = atNewest()
  card.log.scrollTop = 400
  card.render({ last: 'u2', answer: 'a1' }); card.frame()
  assert.ok(card.bottom())
})

test('source: the gesture places the intent before dropping it; an orphan intent is carried; no log drawn clears it', () => {
  assert.match(gestureSrc, /pendingMessageScroll\?\.element === log\) pendingMessageScroll\.place\?\.\(\);\s*\n\s*pendingMessageScroll = null;/)
  assert.match(sampleSrc, /pendingMessageScroll\?\.orphan/)
  assert.match(mount, /else pendingMessageScroll = null; \/\/ no log drawn/)
})
