// Screen review of 2026-12-22: what the Desk says about missing numbers, approvals, a missing engine and finished runs has to be true.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { describeCodexEngine } from '../helper/codex-engine-adapter.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as FirstRun from '../overlay/resources/EGDeskFirstRun.sys.mjs'
import * as Widgets from '../overlay/resources/EGDeskVisualWidgets.sys.mjs'
import * as Attention from '../overlay/resources/surface/EGDeskSurfaceAttention.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')

class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.style = {}; this.className = ''; this.own = ''; this.listeners = {} }
  get ownerDocument() { return doc }
  set textContent(v) { this.children = []; this.own = String(v) }
  get textContent() { return this.own + this.children.map(c => c.textContent).join('') }
  appendChild(c) { this.children.push(c); return c }
  append(...cs) { cs.forEach(c => this.children.push(c)) }
  setAttribute(k, v) { this.attrs[k] = String(v) }
  getAttribute(k) { return this.attrs[k] ?? null }
  removeAttribute(k) { delete this.attrs[k] }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  all(name) { return this.children.flatMap(c => [...(String(c.className).split(' ').includes(name) ? [c] : []), ...(c.all ? c.all(name) : [])]) }
}
const doc = { createElement: tag => new El(tag), createElementNS: (_, tag) => new El(tag), createTextNode: text => ({ textContent: text, className: '' }) }

const chart = items => {
  const checked = Widgets.validateVisualWidgetSpec({ widgetType: 'chart', title: '지역별 배송비', unit: '원', items })
  assert.equal(checked.ok, true)
  return { widget: checked.widget, rows: Widgets.renderVisualWidget(doc, checked.widget, {}).element.all('egd-widget-bar-row') }
}

test('a bar without a number is shown as unknown, never as zero', () => {
  const { widget, rows } = chart([{ label: '서울', value: 0 }, { label: '경기', value: null }, { label: '충북', value: '' }, { label: '강원' },
    { label: '제주', value: '미정' }, { label: '부산', value: '8000' }, { label: '대구', value: NaN }])
  assert.deepEqual(widget.items.map(i => i.value), [0, null, null, null, null, 8000, null])
  const shown = rows.map(r => r.all('egd-widget-bar-value')[0].textContent)
  assert.deepEqual(shown, ['0원', '-', '-', '-', '미정', '8,000원', '-'], 'the unit sits on the number and thousands are grouped, as in the chat tables')
  assert.deepEqual(rows.map(r => r.all('egd-widget-bar-track').length), [1, 0, 0, 0, 0, 1, 0], 'an empty track reads as zero, so only real numbers have one')
  const again = Widgets.validateVisualWidgetSpec(JSON.parse(JSON.stringify(widget)))
  assert.deepEqual(again.widget.items.map(i => [i.value, i.valueText]), widget.items.map(i => [i.value, i.valueText]), 'saving and restoring keeps unknown apart from zero')
  const size = Widgets.computeWidgetRecommendedSize(widget)
  assert.ok(size.width > 300 && size.height > 200)
})

test('an approval receipt claims the approval only: nothing on the Desk starts the work', () => {
  for (const file of ['EGDeskVisualWidgets', 'EGDeskBriefRenderer', 'EGDeskBriefSpatialCanvas']) {
    const source = read(`../overlay/resources/${file}.sys.mjs`)
    assert.doesNotMatch(source, /실행을 시작했습니다/, file)
    assert.match(source, /'승인되었습니다\.'/, file)
  }
})

const engines = (status, extra = {}) => [{ id: 'codex', label: 'Codex', status, ...extra }]
const signedOut = { isLoggedIn: false }

test('the dot beside the account agrees with the selected engine even on a live bridge', () => {
  const dot = ChatState.chatConnectionIndicator
  const missing = ChatState.chatThreadReadiness({ type: 'dm' }, {
    engines: engines('offline', { installed: false }), authStatus: signedOut, connected: true,
  })
  assert.equal(dot('online', missing, 'error', null), 'error')
  for (const engineId of ['codex', 'claude', 'antigravity']) {
    const available = { engineId, ready: true }
    assert.equal(dot('online', available, 'ok', null), 'ok')
    assert.equal(dot('online', { engineId, ready: false }, null, null), 'error')
    assert.equal(dot('online', available, 'ok', 'stopped'), 'error')
    assert.equal(dot('offline', available, 'ok', null), 'error')
    assert.equal(dot('reconnecting', available, 'ok', null), 'idle')
  }
  assert.equal(dot('online', { ready: false }, 'idle', null), 'idle')
  assert.equal(dot('online', { ready: true }, 'limit', null), 'error')
  assert.equal(dot('online', { ready: true }, 'error', null), 'error')
})

test('a missing or stopped Codex program is named instead of asking for a login', () => {
  const room = { type: 'dm' }
  const ready = (rows, auth = signedOut) => ChatState.chatThreadReadiness(room, { engines: rows, authStatus: auth, connected: true })
  assert.equal(ready(engines('offline', { installed: false })).reason, 'Codex 설치 필요')
  assert.equal(ready(engines('offline')).reason, 'Codex 연결을 확인해 주세요')
  assert.equal(ready(engines('loginRequired')).down, undefined)
  assert.equal(ready(engines('starting')).down, undefined, 'a program that is starting is not down')
  assert.equal(ready(engines('offline'), { isLoggedIn: true }).ready, true, 'a signed-in room keeps its own path')
  assert.equal(ChatState.chatEngineChoices(engines('offline', { installed: false }), signedOut)[0].note, '설치 안 됨')
  assert.equal(ChatState.chatEngineChoices(engines('offline'), signedOut)[0].note, '연결 끊김')
  assert.equal(ChatState.chatEngineChoices(engines('loginRequired'), signedOut)[0].note, '로그인 필요')
  const first = rows => FirstRun.firstEntryConnectionNotice({ entered: true, codex: { connected: true, engines: rows, authStatus: signedOut } })
  assert.equal(first(engines('offline', { installed: false })).action, 'settings')
  assert.equal(first(engines('loginRequired')).action, 'login')
  assert.equal(describeCodexEngine({ installed: false }).installed, false)
  assert.equal(describeCodexEngine({ installed: null }).installed, null)
  assert.match(read('../helper/codex-bridge-server.mjs'), /nativeCapabilities = \{ \.\.\.nativeCapabilities, version: null, installed: false \}\n\s+throw error/)
})

const ev = (event, runId, details = {}) => ({ v: 2, event, runId, details })

test('how an earlier run ended stops being news when the same room starts again', () => {
  const inRoom = (room, extra = {}) => ({ roomId: room, chatVisible: false, agentName: 'Codex', ...extra })
  let model = Attention.noteChatEvent(Attention.emptyAttention(), ev('run.completed', 'r1', { status: 'failed' }), inRoom('a'))
  model = Attention.noteChatEvent(model, ev('run.completed', 'r2', { status: 'failed' }), inRoom('b'))
  model = Attention.noteChatEvent(model, ev('approval.required', 'r3'), inRoom('a'))
  const next = Attention.noteChatEvent(model, ev('run.started', 'r4'), inRoom('a'))
  assert.deepEqual(next.items.map(i => i.runId), ['r2', 'r3'], 'another room and a question that still waits stay')
  assert.equal(Attention.noteChatEvent(next, ev('run.started', 'r5'), inRoom('c')), next)
  assert.equal(Attention.noteChatEvent(model, ev('run.started', 'r6')), model, 'without a room nothing is guessed')
})

const surface = read('../overlay/JS/eg-desk-surface.uc.js')

test('grouping with only a highlight chosen says no card is picked, not that the Canvas has none', () => {
  const start = surface.indexOf('onclick: () => {', surface.indexOf("testid: 'design-tool-frame'")) + 'onclick: () => {'.length
  const press = surface.slice(start, surface.indexOf('\n      },\n    });\n\n    const memoBtn', start))
  assert.match(press, /isEligibleGroupCard/)
  const run = entities => {
    const made = [], notices = []
    const nodes = entities.map(([id, classes, extra = {}]) => ({ id, isConnected: true, hidden: false, dataset: {}, getAttribute: () => null,
      classList: { contains: name => classes.split(' ').includes(name) }, ...extra }))
    const document = { querySelectorAll: selector => { const names = selector.replace('#egd-canvas-layer > ', '').split('.').filter(Boolean); return nodes.filter(node => names.every(name => node.classList.contains(name))) } }
    const state = { entityFrames: { promoteSubject: spec => { made.push(spec.cardIds); return null } } }
    new Function('document', 'state', 'closeWidgetMenu', 'boardNotice', press)(document, state, () => {}, text => notices.push(text))
    return { made, notices }
  }
  const memos = [['a', 'egd-canvas-card'], ['b', 'egd-canvas-card'], ['c', 'egd-canvas-card']]
  const highlight = ['h', 'egd-canvas-shape egd-entity-selected']
  assert.deepEqual(run([...memos, highlight]), { made: [], notices: ['묶을 카드를 먼저 골라 주세요. Shift를 누른 채 카드 머리를 누르면 여러 카드를 함께 고릅니다.'] }, 'the cards are in plain sight, so the notice may not deny them')
  assert.deepEqual(run([['a', 'egd-canvas-card egd-entity-selected'], memos[1], memos[2], highlight]), { made: [['a']], notices: [] })
  assert.deepEqual(run([['login', 'egd-canvas-card egd-entity-selected', { loginOnly: true }], ...memos]), { made: [], notices: ['묶을 수 있는 카드가 없습니다.'] })
  assert.deepEqual(run(memos), { made: [], notices: ['묶을 카드를 먼저 골라 주세요. Shift를 누른 채 카드 머리를 누르면 여러 카드를 함께 고릅니다.'] }, 'the Desk does not pick cards for the person')
})

test('a notice that arrives over the quick actions or an Agent status tag takes a free place and leaves them where they are', () => {
  const surface = read('../overlay/JS/eg-desk-surface.uc.js')
  const from = surface.indexOf('  function positionAttentionNoticeClearOfChrome(node) {')
  const source = surface.slice(from, surface.indexOf('\n  function viewportWorldRect(', from))
  const at = (left, top, width, height) => ({ isConnected: true, hidden: false, getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }) })
  const rail = { ...at(0, 0, 1440, 52), children: [at(16, 10, 180, 32), at(504, 10, 432, 32), at(1270, 10, 154, 32)] }
  const quickbar = at(673, 83, 193, 34), tag = at(568, 78, 197, 28)
  const place = shown => {
    const position = new Function('window', 'document', 'SurfaceAttention', 'getComputedStyle', `${source}\nreturn positionAttentionNoticeClearOfChrome;`)(
      { innerWidth: 1440, innerHeight: 900 },
      { getElementById: id => id === 'egd-desk-rail' ? rail : null,
        querySelectorAll: sel => sel.split(',').flatMap(part => shown[part.trim()] || []) },
      Attention, () => ({ display: 'flex', visibility: 'visible', opacity: '1' }))
    const node = { isConnected: true, style: {}, offsetWidth: 196, offsetHeight: 30, getBoundingClientRect: () => ({ width: 196, height: 30 }) }
    position(node)
    return node.style.transform === 'none' ? { left: parseFloat(node.style.left), top: parseFloat(node.style.top) } : null
  }
  const apart = (spot, node) => { const r = node.getBoundingClientRect(); return spot.left + 196 <= r.left || r.right <= spot.left || spot.top + 30 <= r.top || r.bottom <= spot.top }
  assert.equal(place({}), null, 'with nothing in the way it stays under the top bar')
  for (const shown of [{ '#egd-card-chrome-quickbar': [quickbar] }, { '#egd-canvas-layer .egd-agent-onsite': [tag] },
    { '#egd-card-chrome-quickbar': [quickbar], '#egd-canvas-layer .egd-agent-onsite': [tag] }]) {
    const spot = place(shown)
    assert.ok(spot, 'it moved')
    for (const node of [quickbar, tag, ...rail.children].filter(n => Object.values(shown).flat().includes(n) || rail.children.includes(n))) assert.ok(apart(spot, node))
  }
})
