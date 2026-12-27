// A web card the person allowed to be operated, between that press and the words that use it. The real grant, chip and send-gate code
// of the surface runs here; the card, the clock and the DOM are small stand-ins.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readSurfaceSource } from './egdesk-surface-source.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as BrowserGrant from '../overlay/resources/EGDeskBrowserGrant.sys.mjs'
import * as ChatComposer from '../overlay/resources/EGDeskChatComposer.sys.mjs'
import * as InputContext from '../overlay/resources/EGDeskInputContext.sys.mjs'

const source = readSurfaceSource()
const between = (start, end) => {
  const first = source.indexOf(start), last = source.indexOf(end, first)
  assert.ok(first >= 0 && last > first, `surface boundary missing: ${start}`)
  return source.slice(first, last)
}
// A whole function of the surface; empty when this source does not have it yet.
const fn = name => {
  const i = source.indexOf(`  function ${name}(`)
  return i < 0 ? '' : source.slice(i, source.indexOf('\n  }\n', i) + 5)
}
const siteOf = host => host.split('.').slice(-2).join('.')

// One conversation with web cards on the desk. `cards[id].at` is the live page and account of a card.
function desk({ ids = ['card-a'], thread = {} } = {}) {
  const clock = { now: 1_000_000 }
  const cards = {}, woken = []
  for (const id of ids) {
    const at = { cardId: id, cardEpoch: `epoch-${id}`, profileId: 'firefox-default', accountId: '', userContextId: 0,
      engineAccountKey: 'codex:fixture', authorityEpoch: 3, url: `https://shop.example.test/${id}` }
    const card = { id, at, held: false, isConnected: true, dataset: {}, classList: { contains: name => name === 'egd-browser-card' } }
    card._browserControls = { toolBinding: () => { woken.push(id); return { ...at } }, toolBindingQuiet: () => ({ ...at }),
      agentControlState: () => ({ held: card.held }), agentEndHold: () => { card.held = false } }
    cards[id] = card
  }
  const room = { id: 'room', clientBindingId: 'client', type: 'dm', inputSources: [], ...thread }
  const state = { codex: { threads: [room], activeThreadId: 'room' } }
  const tokens = new Map(), looks = [], runs = new Map()
  function sourceOf(id) {
    const at = cards[id].at
    return { id: `chip-${id}-${++minted}`, kind: 'browser', label: `가게 ${id}`, sourceRef: { viewId: id, uri: at.url, profileId: at.profileId, accountId: at.accountId },
      browserToolIdentity: { cardEpoch: at.cardEpoch, userContextId: at.userContextId, engineAccountKey: at.engineAccountKey, authorityEpoch: at.authorityEpoch } }
  }
  let minted = 0, redrawn = 0
  state.codexBridge = { redrawForRunProjectTalk: () => { redrawn += 1 } }
  const api = new Function('state', 'getCodexThreadById', 'document', 'browserToolUserSelections', 'chatBindingNonce', 'ChatState', 'BrowserGrant',
    'servicesRef', 'browserToolRoomKeyFor', 'Date', 'ChatComposer', 'window', 'browserToolRunBindings', 'browserToolPendingBindings', 'browserToolActionLeases',
    'browserToolCancelledRuns', 'browserToolStoppedRuns', 'chatInputSourceForView', 'browserCardState', `
    ${between('  const browserToolThreadGrants = new Map();', '  const browserToolFixtureAuthorizationByCard = new Map();')}
    ${between('  function registerBrowserToolSelection(threadId, source, permission) {', '  function browserToolSafeNavigationUrl(value) {')}
    ${fn('boardBrowserSourcesKey')}
    ${between('  function revokeBrowserToolRunImmediately(run, thread) {', '  // BRW-13 display: the permission a live Agent run holds')}
    return { registerBrowserToolSelection, browserToolSelectedSources, browserToolThreadGrants, revokeBrowserToolGrants, boardBrowserSourcesKey,
      revokeBrowserToolRunImmediately, revokeBrowserToolCard, browserToolOperateStands, browserOperateSays, browserOperateRecheck, browserOperateMoved: typeof browserOperateMoved === 'function' ? browserOperateMoved : null, browserOperateSayOver: typeof browserOperateSayOver === 'function' ? browserOperateSayOver : null, browserChipNow, browserOperateAgain, browserReadAgain, browserToolGrantHolds, browserToolThreadSiteSet, browserToolNavigationAllowed, browserToolNavigationPolicy, browserToolGrantKey, browserToolSiteForHost }`)(
    state, (codex, id) => codex.threads.find(item => item.id === id), { getElementById: id => cards[id] || null }, tokens,
    () => `token-${++minted}`, ChatState, BrowserGrant, () => ({ eTLD: { getBaseDomainFromHost: siteOf } }), () => undefined, { now: () => clock.now }, ChatComposer,
    { setTimeout: (run, ms) => { looks.push({ run, ms }); return looks.length }, clearTimeout: id => { if (looks[id - 1]) looks[id - 1].run = null } },
    runs, new Map(), new Map(), new Map(), new Set(), card => (card ? sourceOf(card.id) : null), card => ({ uri: card.at.url }))
  // What a turn does with the card: the one-time token is spent and the run holds the card.
  const spend = (id, runId = 'run') => {
    const [sent] = api.browserToolSelectedSources('room').filter(item => item.sourceRef.viewId === id)
    tokens.get(sent.browserToolSelection.token).usedRunId = runId
    runs.set(`${runId}\u0000${id}\u0000client`, { binding: { cardId: id }, permission: 'interact', clientThreadId: 'client', selectionToken: sent.browserToolSelection.token })
    return sent
  }
  const pick = (id, permission) => {
    const chip = api.registerBrowserToolSelection('room', sourceOf(id), permission)
    state.codex.threads[0].inputSources = [...state.codex.threads[0].inputSources.filter(item => item.sourceRef.viewId !== id), chip]
    return chip
  }
  return { ...api, sourceOf, state, cards, tokens, runs, clock, woken, looks, pick, spend, room: () => state.codex.threads[0], chip: () => state.codex.threads[0].inputSources[0], redrawn: () => redrawn }
}

test('allowed, then the page moved on inside the same site before the first word: the word goes to the page now open', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  d.cards['card-a'].at.url = 'https://www.example.test/orders?page=2'
  const [sent, ...rest] = d.browserToolSelectedSources('room')
  assert.equal(rest.length, 0)
  assert.equal(sent?.sourceRef.uri, 'https://www.example.test/orders?page=2')
  assert.equal(sent.browserToolPermission, 'interact')
  assert.equal(d.tokens.get(sent.browserToolSelection.token).selectedUrl, 'https://www.example.test/orders?page=2')
  assert.equal([...d.tokens.values()].filter(entry => entry.cardId === 'card-a').length, 1, 'the token of the old address does not linger')
})

test('allowed, then the page went to another site before the first word: the grant is over, as it was', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  d.cards['card-a'].at.url = 'https://elsewhere.test/'
  assert.deepEqual(d.browserToolSelectedSources('room'), [])
  assert.equal(d.browserToolThreadGrants.size, 0)
})

test('allowed and not moved: the same unspent token is used, however often the draft is looked at', () => {
  const d = desk()
  const chip = d.pick('card-a', 'interact')
  for (let i = 0; i < 3; i++) assert.equal(d.browserToolSelectedSources('room')[0].browserToolSelection.token, chip.browserToolSelection.token)
})

test('a card attached to read stays with the page it was attached at', () => {
  const d = desk()
  d.pick('card-a', 'observe')
  d.cards['card-a'].at.url = 'https://shop.example.test/next'
  assert.deepEqual(d.browserToolSelectedSources('room'), [])
})

test('a room with several: a move inside the allowed site is not "답변 대상이나 포함 범위가 바뀌어", another card or a read page that moved is', () => {
  const d = desk({ ids: ['card-a', 'card-b'], thread: { type: 'group' } })
  d.pick('card-a', 'interact')
  const pressed = d.boardBrowserSourcesKey(d.room().inputSources)
  d.cards['card-a'].at.url = 'https://shop.example.test/next'
  const [moved] = d.browserToolSelectedSources('room')
  assert.equal(d.boardBrowserSourcesKey([moved]), pressed)
  assert.notEqual(d.boardBrowserSourcesKey([{ ...moved, sourceRef: { ...moved.sourceRef, viewId: 'card-b' } }]), pressed)
  assert.notEqual(d.boardBrowserSourcesKey([{ ...moved, browserToolIdentity: { ...moved.browserToolIdentity, userContextId: 7 } }]), pressed)
  const read = { ...moved, browserToolPermission: 'observe' }
  assert.notEqual(d.boardBrowserSourcesKey([read]), d.boardBrowserSourcesKey([{ ...read, sourceRef: { ...read.sourceRef, uri: 'https://shop.example.test/other' } }]))
})

const says = (d, chip = d.chip()) => ChatComposer.formatAttachmentChipLabel(chip, '', { operateEnded: !d.browserOperateSays('room', chip) })
const IDLE = BrowserGrant.BROWSER_GRANT_IDLE_MS

test('the chip says the operation is over once it is: Stop, half an hour unused, the pause of the card; looking does not wake the card', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  assert.equal(says(d), '가게 card-a · 조작 허용')
  d.spend('card-a')
  d.woken.length = 0
  assert.equal(says(d), '가게 card-a · 조작 허용', 'between two turns the grant stands')
  assert.deepEqual(d.woken, [])
  d.revokeBrowserToolRunImmediately({ runId: 'run', clientThreadId: 'client' }, d.room())
  assert.equal(says(d), '가게 card-a · 조작 허용 끝남')
  assert.equal(d.chip().browserToolPermission, 'interact', 'it stays what the person chose, and is never turned into a reading one')
  assert.deepEqual(d.browserToolSelectedSources('room'), [])

  const idle = desk()
  idle.pick('card-a', 'interact')
  idle.spend('card-a')
  idle.clock.now += IDLE + 1
  assert.equal(says(idle), '가게 card-a · 조작 허용 끝남')
  assert.equal(idle.browserToolThreadGrants.size, 0, 'said once, it is over: the record is gone')

  const paused = desk()
  paused.pick('card-a', 'interact')
  paused.cards['card-a'].held = true
  paused.revokeBrowserToolCard('card-a')
  assert.equal(says(paused), '가게 card-a · 조작 허용 끝남')
  assert.equal(ChatComposer.formatAttachmentChipLabel({ ...paused.chip(), browserToolPermission: 'observe' }, '', { operateEnded: true }), '가게 card-a', 'a reading chip says nothing about operating')
})

test('once over, only a press brings it back: not the page coming back to the site, not the clock, not the word that was never sent', () => {
  for (const spent of [true, false]) {
    const d = desk()
    d.pick('card-a', 'interact')
    if (spent) d.spend('card-a')
    d.cards['card-a'].at.url = 'https://elsewhere.test/'
    assert.equal(says(d), '가게 card-a · 조작 허용 끝남')
    d.cards['card-a'].at.url = 'https://shop.example.test/card-a'
    assert.equal(says(d), '가게 card-a · 조작 허용 끝남', `back on the page it was allowed on (${spent ? 'used' : 'never used'})`)
    assert.deepEqual(d.browserToolSelectedSources('room'), [])
    const again = d.browserOperateAgain('room')
    d.state.codex.threads[0].inputSources = [...again.values()]
    assert.equal(says(d), '가게 card-a · 조작 허용', 'a press')

    const idle = desk()
    idle.pick('card-a', 'interact')
    if (spent) idle.spend('card-a')
    idle.clock.now += IDLE + 1
    if (!spent) assert.deepEqual(idle.browserToolSelectedSources('room'), [], 'half an hour unused is over also before the first word')
    assert.equal(says(idle), '가게 card-a · 조작 허용 끝남')
    idle.clock.now -= IDLE
    assert.equal(says(idle), '가게 card-a · 조작 허용 끝남')
  }
})

test('a card taken to another site and back while nobody looked is over too, and the chip says so at once; a move inside the site is not', () => {
  const d = desk({ ids: ['card-a', 'card-b'] })
  d.pick('card-a', 'interact')
  d.pick('card-b', 'interact')
  const [a, b] = d.room().inputSources
  says(d, a); says(d, b)
  const move = url => { d.cards['card-a'].at.url = url; d.browserOperateMoved('card-a') }
  move('https://shop.example.test/orders')
  move('https://www.example.test/')
  assert.equal(d.redrawn(), 0)
  assert.equal(says(d, a), '가게 card-a · 조작 허용')
  move('https://elsewhere.test/')
  assert.equal(d.redrawn(), 1)
  move('https://shop.example.test/orders')
  assert.equal(says(d, a), '가게 card-a · 조작 허용 끝남')
  assert.equal(says(d, b), '가게 card-b · 조작 허용', 'only that card')
})

test('a run at work on the card is told: the next operation has the reason; what cannot be read just now ends nothing', () => {
  const why = (change, d = desk()) => {
    d.pick('card-a', 'interact')
    d.spend('card-a')
    change(d, d.cards['card-a'])
    says(d)
    return [...d.runs.values()][0].over ?? null
  }
  assert.equal(why(() => {}), null)
  assert.equal(why((d, card) => { card.at.url = 'https://shop.example.test/next' }), null)
  assert.equal(why(d => { d.clock.now += IDLE + 1 }), 'idle')
  assert.equal(why((d, card) => { card.at.url = 'https://elsewhere.test/' }), 'site-changed')
  assert.equal(why((d, card) => { card.at.url = 'about:blank' }), 'site-changed')
  assert.equal(why((d, card) => { card.at.url = 'about:blank'; card._agentMoveBlocked = true }), null, 'the blank page EG-Desk put there itself')
  assert.equal(why((d, card) => { card.at.engineAccountKey = null }), null, 'the account is not known yet')
  assert.equal(why((d, card) => { card.at.engineAccountKey = 'codex:other' }), 'account-changed')
  assert.equal(why(d => { d.pick('card-a', 'observe') }), 'revoked', 'attached again only to be read')
})

test('the conversation has one quiet line about it, with why and where to allow it again; none for what the person ended', () => {
  const d = desk(), lines = []
  d.state.codexBridge.noteBrowserOperateOver = (clientThreadId, host, over) => lines.push({ clientThreadId, host, over })
  d.pick('card-a', 'interact')
  d.spend('card-a')
  const [bound] = d.runs.values()
  d.clock.now += IDLE + 1
  says(d)
  d.browserOperateSayOver(bound, d.cards['card-a'])
  d.browserOperateSayOver(bound, d.cards['card-a'])
  assert.deepEqual(lines, [{ clientThreadId: 'client', host: 'shop.example.test', over: 'idle' }])
  const view = ChatState.browserUserControlNoticeView(ChatState.addBrowserUserControlNotice([], { ...lines[0], at: 1 })[0])
  assert.deepEqual(view, { line: '브라우저 조작 허용이 끝났습니다', detail: "shop.example.test · 30분 동안 쓰지 않아 Agent의 조작 요청은 거절됩니다. 카드의 ⋯에서 '대화 조작 허용'을 누르면 이어집니다" })
  assert.match(ChatState.browserUserControlNoticeView({ over: 'site-changed' }).detail, /^사이트나 계정이 바뀌어 /)
  d.browserOperateSayOver({ clientThreadId: 'client', over: 'revoked' }, d.cards['card-a'])
  assert.equal(lines.length, 1)
})

test('https allowed, then http, or another port: over, and allowed again only at the card; http that became https is not', () => {
  const at = (from, to) => {
    const d = desk()
    d.cards['card-a'].at.url = from
    d.pick('card-a', 'interact')
    d.spend('card-a')
    d.cards['card-a'].at.url = to
    return [says(d).endsWith('조작 허용'), d.browserChipNow('room', d.chip()).gone, d.browserOperateAgain('room').size]
  }
  const stands = [true, null, 0]
  assert.deepEqual(at('https://shop.example.test/a', 'https://pay.example.test/b'), stands)
  assert.deepEqual(at('http://shop.example.test/a', 'https://shop.example.test/a'), stands)
  assert.deepEqual(at('https://shop.example.test:8443/a', 'https://www.example.test:8443/b'), stands)
  assert.deepEqual(at('https://shop.example.test/a', 'http://shop.example.test/a'), [false, 'insecure', 0])
  assert.deepEqual(at('https://shop.example.test/a', 'https://shop.example.test:8443/a'), [false, 'elsewhere', 0])
  assert.deepEqual(at('http://localhost:3000/', 'http://localhost:4000/'), [false, 'elsewhere', 0])
  assert.equal(ChatState.browserOperateEndedText([{ name: '가게', gone: 'insecure' }]),
    "'가게' 카드가 보안 연결(https)이 아닌 주소로 바뀌어 조작 허용이 끝났습니다. 그 카드의 ⋯에서 '대화 조작 허용'을 눌러 주세요.")
})

test('a page that is between two documents is not an ended grant', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  d.spend('card-a')
  d.cards['card-a']._browserControls.toolBindingQuiet = () => { throw new Error('Selected Browser Card is unavailable') }
  assert.equal(says(d), '가게 card-a · 조작 허용')
})

test('the chip is drawn again when what it said stops being true, and only then', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  d.spend('card-a')
  says(d)
  const look = d.looks.at(-1)
  assert.ok(look.ms > IDLE - 1000 && look.ms <= IDLE + 5000, `one look when the half hour is over: ${look.ms}`)
  d.browserOperateRecheck()
  assert.equal(d.redrawn(), 0)
  d.clock.now += IDLE + 1
  d.looks.filter(item => item.run).at(-1).run()
  assert.equal(d.redrawn(), 1)
})

test('"다시 조작 허용": the same card, account and site again, from the page now open; a paused card is handed back by the same press; nothing is given twice or elsewhere', () => {
  const d = desk({ ids: ['card-a', 'card-b', 'card-c', 'card-d'] })
  for (const id of ['card-a', 'card-b', 'card-c', 'card-d']) d.pick(id, 'interact')
  const old = Object.fromEntries(d.room().inputSources.map(item => [item.sourceRef.viewId, item]))
  for (const id of ['card-a', 'card-b', 'card-c']) d.revokeBrowserToolCard(id)
  d.cards['card-a'].held = true
  d.cards['card-a'].at.url = 'https://shop.example.test/orders'
  d.cards['card-b'].at.url = 'https://elsewhere.test/'
  d.cards['card-c'].at.userContextId = 9
  const again = d.browserOperateAgain('room')
  assert.deepEqual([...again.keys()], [old['card-a'].id], 'another site or another account is allowed at the card itself; a grant that stands is left alone')
  const given = again.get(old['card-a'].id)
  assert.notEqual(given.id, old['card-a'].id)
  assert.equal(given.sourceRef.uri, 'https://shop.example.test/orders')
  assert.equal(d.cards['card-a'].held, false)
  d.state.codex.threads[0].inputSources = [given]
  assert.deepEqual(d.browserToolSelectedSources('room').map(item => item.id), [given.id])
  assert.equal(d.browserOperateAgain('room').size, 0)
})

test('what the refusal says: which card, in words, and what to do where the button cannot help', () => {
  const d = desk({ ids: ['card-a', 'card-b', 'card-c'] })
  for (const id of ['card-a', 'card-b', 'card-c']) d.pick(id, 'interact')
  const [a, b, c] = d.room().inputSources
  for (const id of ['card-a', 'card-b', 'card-c']) d.revokeBrowserToolCard(id)
  const text = (...chips) => ChatState.browserOperateEndedText(chips.map(chip => d.browserChipNow('room', chip)))
  assert.equal(text(a), "'가게 card-a'의 조작 허용이 끝나 보내지 않았습니다.")
  assert.equal(text(a, b), "'가게 card-a', '가게 card-b'의 조작 허용이 끝나 보내지 않았습니다.")
  assert.equal(text(a, b, c), "'가게 card-a', '가게 card-b' 외 1장의 조작 허용이 끝나 보내지 않았습니다.")
  d.cards['card-b'].at.url = 'https://elsewhere.test/'
  assert.equal(text(a, b), "'가게 card-b' 카드의 사이트나 계정이 바뀌어 조작 허용이 끝났습니다. 그 카드의 ⋯에서 '대화 조작 허용'을 눌러 주세요.")
  d.cards['card-c'].isConnected = false
  assert.equal(text(a, b, c), "'가게 card-c' 카드가 닫혀 있어 보내지 않았습니다. 첨부에서 빼고 다시 보내 주세요.")
  const long = ChatState.browserOperateEndedText([{ name: '아주 긴 이름의 판매자 관리 화면 주문 목록 페이지', gone: 'elsewhere' }])
  assert.equal(ChatState.chatOperationalNotice(long).text, long, 'shown whole, not folded behind 자세히')
})

// The part of the real send that decides about the web cards. `captured`: what this send read of its attachments before that (all of the reading ones, unless said otherwise).
const gate = between('        // Claude B2 reads the selected immutable capture, not the live Browser', '        const browserSseStatus = rootSseReady();')
function send(d, { engineId = 'codex', captured = null, submittedBoard = null } = {}) {
  const calls = [], update = (id, change) => { d.state.codex.threads = d.state.codex.threads.map(item => (item.id === id ? change(item) : item)) }
  const selectedInputs = d.room().inputSources
  const inputReferences = (captured || selectedInputs.filter(input => input.browserToolPermission !== 'interact')).map(input => ({ localSource: structuredClone(input) }))
  const out = new Function('engineId', 'claudeBrowserPlan', 'browserToolSelectedSources', 'browserChipNow', 'activeThread', 'selectedInputs', 'inputReferences', 'submittedBoard', 'boardBrowserSourcesKey', 'stopStaleBoard',
    'updateThreadById', 'epochScope', 'token', 'ChatState', 'emit', `${gate}\nreturn typeof liveCards === 'undefined' ? { cards: selectedBrowserSources, left: [] } : liveCards`)(
    engineId, { live: engineId === 'claude' }, d.browserToolSelectedSources, d.browserChipNow, d.room(), selectedInputs, inputReferences, submittedBoard, d.boardBrowserSourcesKey, () => { calls.push('stale') },
    update, { finish: () => calls.push('finish') }, {}, ChatState, () => calls.push('emit'))
  return { sent: out?.cards || null, left: out?.left || null, calls }
}

// The bridge's own methods about these chips.
function bridgeOf(d, more = {}) {
  const body = between('      readChipsAgain(threadId', '      // CTX-03 \'이것도 붙일까요?\'.')
  const notices = [], update = (id, change) => { d.state.codex.threads = d.state.codex.threads.map(item => (item.id === id ? change(item) : item)) }
  const deps = { state: d.state, getCodexThreadById: (codex, id) => codex.threads.find(item => item.id === id), getActiveCodexThread: codex => codex.threads.find(item => item.id === codex.activeThreadId), updateThreadById: update,
    emit: () => {}, ChatState, browserChipNow: d.browserChipNow, browserOperateAgain: d.browserOperateAgain, browserReadAgain: d.browserReadAgain, browserToolOperateStands: d.browserToolOperateStands,
    boardNotice: text => notices.push(text), threadBusy: () => false, getCodexThreadDraft: () => '말', boardComposerDelivery: thread => ({ key: JSON.stringify(thread.inputSources) }), ...more }
  const bridge = new Function(...Object.keys(deps), `return {${body}}`)(...Object.values(deps))
  bridge.removeInputSource = (id, chip) => update(id, item => ({ ...item, inputSources: InputContext.removeInputSource(item.inputSources, chip) }))
  bridge.addInputSources = (id, chips) => update(id, item => ({ ...item, inputSources: InputContext.addInputSources(item.inputSources, chips) }))
  return { bridge, notices }
}

test('two operated cards, one of them over: the send stops and names it instead of going with the other alone', () => {
  const d = desk({ ids: ['card-a', 'card-b'] })
  d.pick('card-a', 'interact')
  d.pick('card-b', 'interact')
  assert.equal(send(d).sent.length, 2)
  d.revokeBrowserToolCard('card-b')
  const refused = send(d)
  assert.equal(refused.sent, null)
  assert.equal(d.room().sendError, "'가게 card-b'의 조작 허용이 끝나 보내지 않았습니다.")
  assert.equal(d.room().operateEndedNotice, d.room().sendError)
  assert.deepEqual(refused.calls, ['finish', 'emit'])
})

// The line under the talk about a send: what it holds, or nothing.
function sendLine(thread, bridge = {}, blocked = () => null) {
  const line = between('        const operateBlocked = activeThread.sendError', '        const memoSendNotice = memoManualSendNotices.get(activeThread.id);')
  const kids = [], el = (tag, attrs, ...inner) => ({ tag, attrs, inner: inner.flat().filter(Boolean) })
  new Function('activeThread', 'ChatState', 'conversation', 'el', 'codexBridge', 'openNewRoom', 'sendNoticeDetailsThreadId', 'operateChipBlocked', 'codex', line)(
    thread, ChatState, { appendChild: node => kids.push(node) }, el, bridge, make => make(), null, blocked)
  return kids[0]?.inner || []
}

test('the refusal carries "다시 조작 허용" while it can help, and pressing it sends nothing', () => {
  const draw = (thread, bridge) => sendLine(thread, bridge).filter(node => node.tag === 'button')
  const pressed = [], bridge = { operateAgainHosts: () => ['shop.example.test'], allowOperateAgain: id => pressed.push(id) }
  const said = "'가게'의 조작 허용이 끝나 보내지 않았습니다."
  const [button, ...others] = draw({ id: 'room', sendError: said, operateEndedNotice: said }, bridge)
  assert.equal(others.length, 0)
  assert.deepEqual(button.inner, ['다시 조작 허용'])
  assert.match(button.attrs.title, /shop\.example\.test/)
  assert.match(button.attrs.title, /보내지는 않습니다/)
  button.attrs.onclick()
  assert.deepEqual(pressed, ['room'])
  assert.deepEqual(draw({ id: 'room', sendError: said, operateEndedNotice: said }, { ...bridge, operateAgainHosts: () => [] }), [], 'no card it could give back')
  assert.deepEqual(draw({ id: 'room', sendError: '다른 까닭입니다.', operateEndedNotice: said }, bridge), [])
})

test('the press: the chips are exchanged, the line goes away, the words stay and nothing is sent', () => {
  const d = desk()
  d.pick('card-a', 'interact')
  d.revokeBrowserToolCard('card-a')
  send(d)
  const { bridge, notices } = bridgeOf(d)
  assert.deepEqual(bridge.operateAgainHosts('room'), ['shop.example.test'])
  assert.equal(bridge.allowOperateAgain('room'), true)
  assert.equal(d.room().sendError, null)
  assert.equal(says(d), '가게 card-a · 조작 허용')
  assert.deepEqual(bridge.operateAgainHosts('room'), [])
  assert.equal(send(d).sent.length, 1)
  d.revokeBrowserToolCard('card-a')
  d.cards['card-a'].at.url = 'https://elsewhere.test/'
  send(d)
  assert.equal(bridge.allowOperateAgain('room'), false)
  assert.match(d.room().sendError, /다른|바뀌어/)
  assert.equal(notices.length, 1, 'a press that could give nothing says so')
})

// The Desk closed and open again: the same cards with new marks, nothing in memory, the chips as they were saved.
function reopened(d) {
  d.browserToolThreadGrants.clear()
  d.tokens.clear()
  for (const card of Object.values(d.cards)) { card.at.cardEpoch += '-next'; card.at.authorityEpoch += 1 }
  const restore = between('        // Every Card has a new mark after a restart.', "        state.codex.hudView = snapshot.chat.hudView || 'conversation';")
  d.state.codex.threads = JSON.parse(JSON.stringify(d.state.codex.threads))
  new Function('state', restore)(d.state)
}

test('the Desk open again: a page attached to be read goes with the next word from the card as it is now; one allowed to be operated waits for a press', () => {
  const d = desk({ ids: ['card-a', 'card-b'] })
  d.pick('card-a', 'observe')
  d.pick('card-b', 'interact')
  reopened(d)
  const { bridge } = bridgeOf(d)
  assert.deepEqual(d.browserToolSelectedSources('room'), [])
  d.cards['card-a'].at.url = 'https://shop.example.test/orders'
  const options = { pressed: null }
  assert.equal(bridge.readChipsAgainForSend(options), options)
  const [read, operate] = d.room().inputSources
  assert.equal(read.browserToolPermission, 'observe')
  assert.equal(read.sourceRef.uri, 'https://shop.example.test/orders')
  assert.equal(read.browserToolIdentity.cardEpoch, d.cards['card-a'].at.cardEpoch, 'the refusal "카드가 바뀌었습니다" compares this mark')
  assert.equal(read.fromLastSession, undefined)
  assert.deepEqual(d.browserToolSelectedSources('room').map(item => item.id), [read.id])
  assert.equal(operate.browserToolPermission, 'interact')
  assert.equal(d.browserToolThreadGrants.size, 0, 'nothing is allowed again by itself')
  assert.equal(says(d, operate), '가게 card-b · 조작 허용 끝남')
  assert.equal(send(d).sent, null)
  assert.deepEqual(bridge.operateAgainHosts('room'), ['shop.example.test'])
  assert.equal(bridge.allowOperateAgain('room'), true)
  assert.equal(send(d).sent.length, 2)
})

// Drawing the conversation takes the composer that was pressed off the screen and ends its hold on the send; sendMessage looks at that hold right after.
test('the Desk open again: the first Enter with a page attached to be read is not lost to a drawing of its own conversation', () => {
  const d = desk({ ids: ['card-a', 'card-b'] })
  d.pick('card-a', 'observe')
  d.pick('card-b', 'interact')
  reopened(d)
  let drawn = 0
  const { bridge } = bridgeOf(d, { emit: () => { drawn++ } }), read = d.room().inputSources[0].id
  bridge.readChipsAgainForSend({ pressed: null })
  assert.notEqual(d.room().inputSources[0].id, read, 'the chip is the card as it is now')
  assert.equal(drawn, 0, 'the composer that was pressed is still the one on the screen')
  // Looking at a chip draws, as before: nothing is on its way.
  reopened(d)
  assert.equal(bridge.readChipsAgain('room'), true)
  assert.equal(drawn, 1)
})

test('the Desk open again: another account, container or site, or a closed card, is not the page that was attached; it stays to be refused', () => {
  const change = { site: card => { card.at.url = 'https://elsewhere.test/' }, account: card => { card.at.accountId = 'other' }, container: card => { card.at.userContextId = 4 }, closed: card => { card.isConnected = false } }
  for (const [what, make] of Object.entries(change)) {
    const d = desk()
    const chip = d.pick('card-a', 'observe')
    reopened(d)
    make(d.cards['card-a'])
    bridgeOf(d).bridge.readChipsAgainForSend({})
    assert.equal(d.chip().id, chip.id, what)
    assert.deepEqual(d.chip().browserToolIdentity, chip.browserToolIdentity, what)
  }
})

test('the Desk open again, a room with several: the press is compared with the chips it was made of, then they are made again', () => {
  const pressed = d => JSON.stringify(d.room().inputSources)
  const d = desk({ thread: { type: 'group' } })
  const old = d.pick('card-a', 'observe').id
  reopened(d)
  const { bridge } = bridgeOf(d)
  assert.equal(bridge.readChipsAgainForSend({ boardPreviewKey: 'something else' }).boardPreviewKey, 'something else')
  assert.equal(d.chip().id, old, 'a press that no longer fits is refused as before, with nothing changed')
  assert.equal(bridge.readChipsAgainForSend({ boardPreviewKey: pressed(d) }).boardPreviewKey, null)
  assert.notEqual(d.chip().id, old)
  const same = { boardPreviewKey: 'k' }
  assert.equal(bridge.readChipsAgainForSend(same), same, 'only once')
})

// Whether the AI of a conversation can operate a web card at all, asked before the person is told it was allowed.
const HARNESS = ['claude-browser']
function engineDesk(thread, chatCapabilities = []) {
  const state = { codex: { threads: [{ id: 'room', clientBindingId: 'client', type: 'dm', messages: [], inputSources: [], ...thread }], activeThreadId: 'room', chatCapabilities, recentEngineId: 'codex',
    engines: [{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'ready' }, { id: 'antigravity', label: 'Antigravity', status: 'ready' }] } }
  const api = new Function('state', 'ChatState', `${fn('chatSendEngineId')}\n${fn('browserOperateBlock')}\n${fn('operateChipBlocked')}\nreturn { browserOperateBlock, operateChipBlocked }`)(state, ChatState)
  return { ...api, state, room: () => state.codex.threads[0] }
}

test('an AI that cannot operate a web card: said for a conversation that can still change its AI and for one that cannot; Codex always can, Claude where it is on', () => {
  const said = (thread, capabilities) => { const d = engineDesk(thread, capabilities); return d.browserOperateBlock(d.room()) }
  const started = { conversationId: 'c1' }
  assert.equal(said({ engineId: 'codex' }), null)
  assert.equal(said({}), null)
  assert.equal(said({ engineId: 'claude' }, HARNESS), null)
  assert.equal(said({ engineId: 'claude' }), '이 대화의 Claude는 웹 카드를 조작하지 못합니다. AI를 Codex로 바꾸면 됩니다.')
  assert.equal(said({ engineId: 'claude', ...started }), '이 대화의 Claude는 웹 카드를 조작하지 못합니다. Codex 새 대화에서 허용해 주세요.')
  assert.equal(said({ engineId: 'antigravity' }), '이 대화의 Antigravity는 웹 카드를 조작하지 못합니다. AI를 Codex로 바꾸면 됩니다.')
  assert.equal(said({ engineId: 'antigravity', ...started }, HARNESS), '이 대화의 Antigravity는 웹 카드를 조작하지 못합니다. Codex나 Claude 새 대화에서 허용해 주세요.')
  assert.equal(said({ engineId: 'claude' }, null), null, 'not connected yet: nothing is known, so nothing is claimed')
})

test('the card menu cannot be pressed to allow what this AI cannot do, says why in the menu, and gives the keys to a line that works', () => {
  const menu = between('    const selectBrowserForChat = (permission) => {', '    card._browserState = browserState;')
  const open = (thread, { regrant = false, capabilities = [] } = {}) => {
    const d = engineDesk(thread, capabilities), notices = [], registered = [], focused = [], shown = []
    const el = (tag, attrs = {}, ...inner) => { const node = { tag, ...attrs, inner: inner.flat().filter(Boolean), append(...more) { node.inner.push(...more) }, addEventListener() {}, setAttribute() {}, contains: () => false, focus: () => focused.push(node) }; return node }
    const card = { id: 'card-a', _sourceRef: {} }
    const deps = { state: d.state, card, menuButton: el('button'), browserMenuPanel: null, chatInputSourceForView: () => ({ id: 'n', kind: 'browser', sourceRef: { viewId: 'card-a' } }),
      registerBrowserToolSelection: (...args) => { registered.push(args[2]); return { id: 'n' } }, getCodexThreadById: (codex, id) => codex.threads.find(item => item.id === id), boardNotice: text => notices.push(text), showAgentActivity() {},
      closeBrowserMenu() {}, focusBrowserMenuReturn() {}, endAgentHold() {}, browserToolGrantFor: () => null, revokeBrowserToolGrants() {}, chatCardsOnDesk: () => [], ChatState, browserState: { uri: 'https://a.test/', homeUrl: '' },
      isCardFullscreen: () => false, resolveFloatingMenuPlacement: (_rect, _width, height) => { shown.push(height); return { left: 0, top: 0 } }, el, document: { activeElement: null, documentElement: { appendChild() {} } }, window: { innerHeight: 720, setTimeout() {}, addEventListener() {} },
      browserOperateBlock: d.browserOperateBlock }
    deps.state.codexBridge = { addInputSources: (_id, chips) => registered.push(chips.length), removeInputSource() {} }
    deps.menuButton.getBoundingClientRect = () => ({})
    const api = new Function(...Object.keys(deps), `${menu}\nreturn { selectBrowserForChat, showBrowserMenu }`)(...Object.values(deps))
    const panel = api.showBrowserMenu(deps.menuButton, { regrant })
    const line = panel.inner.find(node => /조작 허용/.test(String(node.inner[0])))
    return { ...api, line, panel, notices, registered, focused, height: shown[0] }
  }
  const claude = open({ engineId: 'claude' })
  assert.equal(claude.line.disabled, true)
  const why = claude.line.inner.find(node => node.tag === 'small')
  assert.deepEqual(why.inner, ['이 대화의 Claude는 웹 카드를 조작하지 못합니다. AI를 Codex로 바꾸면 됩니다.'])
  claude.selectBrowserForChat('interact')
  assert.deepEqual(claude.registered, [], 'no grant and no chip, also when the line was drawn before the AI changed')
  assert.deepEqual(claude.notices, why.inner)
  claude.selectBrowserForChat('observe')
  assert.deepEqual(claude.registered, ['observe', 1], 'reading is as it was')
  const back = open({ engineId: 'claude' }, { regrant: true })
  assert.equal(back.line.inner[0], '다시 조작 허용')
  assert.notEqual(back.focused[0], back.line)
  assert.equal(back.focused[0].disabled, false)
  const codex = open({ engineId: 'codex' }, { regrant: true })
  assert.equal(codex.line.disabled, false)
  assert.equal(codex.line.inner.length, 1)
  assert.equal(codex.focused[0], codex.line)
  assert.ok(claude.height > codex.height, 'the menu makes room for the reason')
  assert.equal(open({ engineId: 'claude' }, { capabilities: HARNESS }).line.disabled, false)
})

test('allowed, then the AI changed to one that cannot: the line says so before anything is pressed and goes when the AI is back or the card is taken off', () => {
  const d = engineDesk({ engineId: 'codex', inputSources: [{ id: 'chip', kind: 'browser', browserToolPermission: 'interact', selectedByUser: true }] })
  const line = () => sendLine(d.room(), {}, d.operateChipBlocked)
  const change = patch => { d.state.codex.threads = [{ ...d.room(), ...patch }] }
  assert.deepEqual(line(), [])
  change({ engineId: 'claude' })
  assert.deepEqual(line().map(node => node.inner), [['이 대화의 Claude는 웹 카드를 조작하지 못합니다. AI를 Codex로 바꾸면 됩니다.']])
  change({ sendError: '다른 까닭입니다.' })
  assert.deepEqual(line().map(node => node.inner), [['다른 까닭입니다.']], 'one line at a time')
  change({ sendError: null, engineId: 'codex' })
  assert.deepEqual(line(), [])
  change({ engineId: 'antigravity', inputSources: [{ id: 'chip', kind: 'browser', browserToolPermission: 'observe', selectedByUser: true }] })
  assert.deepEqual(line(), [])
})

test('and the send stops there with that line, before anything is read', () => {
  const stop = between('        // The AI of this conversation cannot operate the card attached to it.', '        if (activeThread && engineId === \'claude\' && claudeBrowserGate.refuse) {')
  const run = (thread, blocked) => { const calls = []; let room = thread; const out = new Function('activeThread', 'operateChipBlocked', 'updateThreadById', 'emit', `${stop}\nreturn 'goes on'`)(thread, () => blocked, (_id, change) => { room = change(room) }, () => calls.push('emit')); return { out, room, calls } }
  assert.deepEqual(run({ id: 'room', sendError: '앞의 까닭' }, '못 합니다'), { out: undefined, room: { id: 'room', sendError: null }, calls: ['emit'] })
  assert.equal(run({ id: 'room' }, null).out, 'goes on')
})

// More web cards than one turn can hold (four in the helper: MAX_RUN_CARDS).
const five = ['card-a', 'card-b', 'card-c', 'card-d', 'card-e'], cardsOf = list => list.map(item => item.sourceRef.viewId)

test('five web cards to read: four go to be looked at, the words of the fifth went already, and it is said which one', () => {
  const d = desk({ ids: five })
  for (const id of five) d.pick(id, 'observe')
  const { sent, left, calls } = send(d)
  assert.deepEqual(cardsOf(sent), five.slice(0, 4))
  assert.deepEqual(cardsOf(left), ['card-e'])
  assert.deepEqual(calls, [])
  assert.equal(ChatState.liveCardsLeftText(left.map(chip => d.browserChipNow('room', chip))), "AI가 한 번에 직접 볼 수 있는 웹 카드는 4장까지입니다. '가게 card-e' 카드는 페이지의 글만 함께 갔습니다.")
  assert.equal(ChatState.liveCardsLeftText([{ name: '가' }, { name: '나' }, { name: '다' }]), "AI가 한 번에 직접 볼 수 있는 웹 카드는 4장까지입니다. '가', '나' 외 1장은 페이지의 글만 함께 갔습니다.")
  assert.equal(ChatState.liveCardsLeftText([]), null)
})

// The line itself, as the send says it: the names, the addresses the cards show, and the places of the names under the message.
function leftLine(d, captured = null) {
  const { sent, left } = send(d)
  const line = between('          if (liveCards.left.length)', '          appendMessageToThread(activeThread.id, { ...createCodexMessage(\'user\'')
  const inputReferences = [...(captured || []), ...d.room().inputSources].map(input => ({ localSource: structuredClone(input) }))
  const said = new Function('liveCards', 'activeThread', 'inputReferences', 'ChatState', 'browserChipNow', 'browserVisibleAddress', `let leftCardsLine = null;\n${line}\nreturn leftCardsLine`)(
    { cards: sent, left }, d.room(), inputReferences, ChatState, d.browserChipNow, url => decodeURI(url))
  assert.ok(said?.startsWith('AI가 한 번에 직접 볼 수 있는 웹 카드는 4장까지입니다. ') && said.endsWith(' 페이지의 글만 함께 갔습니다.'), said)
  return said.slice('AI가 한 번에 직접 볼 수 있는 웹 카드는 4장까지입니다. '.length, -' 페이지의 글만 함께 갔습니다.'.length)
}

test('five web cards of one name: the one whose words alone went is told by the address its card shows; of one address too, by its place among the attachments', () => {
  const named = (ids, url, name = () => '하늘테크 견적서') => {
    const d = desk({ ids })
    ids.forEach((id, i) => { d.cards[id].at.url = url(i + 1); d.pick(id, 'observe'); d.room().inputSources.at(-1).label = name(i + 1) })
    return d
  }
  assert.equal(leftLine(named(five, n => `https://www.sky.example.test/quote?n=${n}`)), "'하늘테크 견적서'(sky.example.test/quote?n=5) 카드는")
  assert.equal(leftLine(named(five, n => `https://sky.example.test/quote?n=${n}`, n => `견적 ${n}`)), "'견적 5' 카드는", 'names that differ stay as they were')
  assert.equal(leftLine(named(five, n => `https://sky.example.test/quote?n=${n}`, n => (n < 5 ? '견적' : '주문'))), "'주문' 카드는", 'only the others share a name')
  assert.equal(leftLine(named(five, n => `https://sky.example.test/quote?n=${n}`, n => `아주 긴 이름의 견적서 비교 화면 ${n}`)), "'아주 긴 이름의 견적서 비교…'(sky.example.test/quote?n=5) 카드는", 'one name once it is cut')
  assert.equal(leftLine(named([...five, 'card-f'], n => `https://sky.example.test/${encodeURI('견적')}/${n}`)), "'하늘테크 견적서'(sky.example.test/견적/5), '하늘테크 견적서'(sky.example.test/견적/6) 카드는")
  const same = named(five, () => 'https://sky.example.test/quote')
  assert.equal(leftLine(same), "'하늘테크 견적서'(첨부 5번째) 카드는")
  assert.equal(leftLine(same, [{ id: 'file', kind: 'file', label: '계약서.pdf' }]), "'하늘테크 견적서'(첨부 6번째) 카드는", 'as the names stand under the message')
  // A long address is cut around the place where it differs from the others.
  const long = 'https://sell.example.test/orders/list/2026/december/detail/view'
  assert.equal(leftLine(named(five, n => `${long}/${n}?from=main&sort=recent&page=1&session=0123456789`)), "'하늘테크 견적서'(…r/detail/view/5?from=main&sort=recen…) 카드는")
  assert.equal(leftLine(named(five, n => `${long}?from=main&sort=recent&page=${n}`)), "'하늘테크 견적서'(…il/view?from=main&sort=recent&page=5) 카드는")
})

test('the ones allowed to be operated go before the ones to read, wherever they stand in the row; up to four nothing changes', () => {
  const d = desk({ ids: five })
  for (const id of five) d.pick(id, id === 'card-d' || id === 'card-e' ? 'interact' : 'observe')
  const { sent, left } = send(d)
  assert.deepEqual(cardsOf(sent), ['card-d', 'card-e', 'card-a', 'card-b'])
  assert.deepEqual(cardsOf(left), ['card-c'])
  const four = desk({ ids: five.slice(0, 4) })
  for (const id of five.slice(0, 4)) four.pick(id, id === 'card-d' ? 'interact' : 'observe')
  assert.deepEqual(cardsOf(send(four).sent), five.slice(0, 4))
})

test('five allowed to be operated: nothing goes and it is said how many to take off; one of them over is said first', () => {
  const d = desk({ ids: five })
  for (const id of five) d.pick(id, 'interact')
  const refused = send(d)
  assert.equal(refused.sent, null)
  assert.deepEqual(refused.calls, ['finish', 'emit'])
  assert.equal(d.room().sendError, '한 번에 조작할 수 있는 웹 카드는 4장까지라 보내지 않았습니다. 첨부에서 1장을 빼고 다시 보내 주세요.')
  assert.equal(ChatState.chatOperationalNotice(d.room().sendError).text, d.room().sendError, 'shown whole')
  assert.notEqual(d.room().operateEndedNotice, d.room().sendError, '"다시 조작 허용" is not offered for it')
  assert.equal(d.browserToolThreadGrants.size, 5, 'and what was allowed stays allowed')
  d.revokeBrowserToolCard('card-b')
  send(d)
  assert.equal(d.room().sendError, "'가게 card-b'의 조작 허용이 끝나 보내지 않았습니다.")
})

test('a card left out whose words did not go either is not left out in silence: the send stops', () => {
  const d = desk({ ids: five })
  for (const id of five) d.pick(id, id === 'card-a' ? 'interact' : 'observe')
  const claude = send(d, { engineId: 'claude', captured: [] })
  assert.equal(claude.sent, null)
  assert.equal(d.room().sendError, '이 대화에 한 번에 함께 보낼 수 있는 웹 카드는 4장까지라 보내지 않았습니다. 첨부에서 1장을 빼고 다시 보내 주세요.')
  assert.equal(ChatState.chatOperationalNotice(d.room().sendError).text, d.room().sendError)
  const six = desk({ ids: [...five, 'card-f', 'card-g'] })
  for (const id of [...five, 'card-f', 'card-g']) six.pick(id, id === 'card-f' || id === 'card-g' ? 'observe' : 'interact')
  send(six)
  assert.match(six.room().sendError, /조작.*첨부에서 1장을/, 'the words of the reading ones go')
  send(six, { captured: [] })
  assert.match(six.room().sendError, /함께 보낼.*첨부에서 3장을/, 'taking off once is enough')
})

test('a room with several and five web cards: the press is compared with all of them, not with the four that go', () => {
  const d = desk({ ids: five, thread: { type: 'group' } })
  for (const id of five) d.pick(id, 'observe')
  const submittedBoard = { browserSourcesKey: d.boardBrowserSourcesKey(d.room().inputSources) }
  const { sent, calls } = send(d, { submittedBoard })
  assert.deepEqual(calls, [])
  assert.equal(sent.length, 4)
  d.cards['card-e'].at.url = 'https://shop.example.test/moved'
  assert.deepEqual(send(d, { submittedBoard }).calls, ['stale'])
})

test('the request, the names under the message and the line about what was left out are made of the same list', () => {
  const body = between('        const liveCards = ', '          const result = await pendingSend;')
  assert.ok(body.includes('chatRequest.selectedSources = liveCards.cards;'))
  assert.ok(body.includes('rememberLiveCardsSent(requestId, liveCards.cards);'))
  assert.ok(body.indexOf('registerPending = () => {') < body.indexOf('ChatState.liveCardsLeftText('), 'made when it goes, not before')
  assert.ok(!body.includes('boardDoneNotice('), 'and said only once it was taken')
  assert.doesNotMatch(body, /selectedSources = selectedBrowserSources/)
})

test('on the chip the name gives way, never the words about operating: they stand in a part of their own that is not cut', () => {
  const el = (tag, attrs = {}, ...inner) => { const node = { tag, attrs, inner: inner.flat().filter(Boolean), appendChild(child) { node.inner.push(child); return child }, addEventListener() {} }; return node }
  const text = node => (typeof node === 'string' ? node : node.inner.map(text).join(''))
  const name = '하늘테크 판매자 관리 화면 주문 목록과 배송 현황'
  const chipOf = (source, stands) => {
    const tray = new Function('el', 'document', 'ChatComposer', 'InputContext', 'buildChatRequestProjectControl', 'chatSourceChangeIndex', 'openChatInputPanel', 'boardNotice', 'buildChatSendScope', 'browserOperateSays',
      `${fn('buildChatInputTray')}\nreturn buildChatInputTray`)(el, { getElementById: () => null }, ChatComposer, InputContext, () => null, () => null, () => {}, () => {}, () => null, () => stands)({ id: 'room', inputSources: [source], briefingInputs: [] }, {})
    return tray.inner.find(node => node.attrs.data?.testid === 'chat-attachment').inner.find(node => node.attrs.data?.testid === 'chat-attachment-inspect')
  }
  const source = { id: 's', kind: 'browser', label: name, browserToolPermission: 'interact', selectedByUser: true, sourceRef: { viewId: 'card-a', uri: 'https://shop.example.test/' } }
  for (const [stands, words] of [[true, ' · 조작 허용'], [false, ' · 조작 허용 끝남']]) {
    const chip = chipOf(source, stands)
    assert.equal(text(chip), name + words)
    assert.deepEqual(chip.inner.map(part => [part.attrs?.class, text(part)]), [['egd-chat-chip-name', name], ['egd-chat-chip-state', words]])
  }
  assert.deepEqual(chipOf({ ...source, browserToolPermission: 'observe' }, true).inner, [name], 'a card to read is its name alone')
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  assert.match(css, /\.egd-chat-chip-name \{[^}]*text-overflow: ellipsis/)
  assert.match(css, /\.egd-chat-chip-state \{[^}]*flex: none/)
})

// An address inside the company or on this computer (an IP, a single name) has no registrable domain: the yes is for that very address, name and number.
test('an address inside the company that was allowed goes on being operated there; the same name with another number is not that address', () => {
  const current = url => ({ cardEpoch: 'e', profileId: 'p', userContextId: 0, accountId: '', engineAccountKey: 'k', authorityEpoch: 1, url })
  const table = [ // from, what the person allowed, to, may go there, is operated there
    ['http://shop.example.test/a', '192.168.0.7', 'http://192.168.0.7/stock', true, true],
    ['http://shop.example.test/a', 'nas', 'http://nas/', true, true],
    ['http://192.168.0.7/', 'nas', 'http://nas/files', true, true],
    ['http://localhost:3000/', 'localhost:4000', 'http://localhost:4000/x', true, true],
    ['http://shop.example.test/a', '192.168.0.7:5000', 'http://192.168.0.7:5000/', true, true],
    ['http://shop.example.test/a', '[::1]:3000', 'http://[::1]:3000/', true, true],
    ['https://shop.example.test/a', 'nas', 'https://nas/', true, true],
    ['http://localhost:3000/', 'localhost:4000', 'http://localhost:5000/', false, false],
    ['http://localhost:3000/', 'localhost:4000', 'http://localhost/', false, false],
    ['http://shop.example.test/a', '192.168.0.7', 'http://192.168.0.70/', false, false],
    ['http://shop.example.test/a', 'nas', 'http://nas2/', false, false],
    ['http://shop.example.test/a', '192.168.0.7', 'http://192.168.0.7:9090/', true, false], // the question named no number
    ['https://shop.example.test/a', 'nas', 'http://nas/', false, false],
    ['http://shop.example.test/a', 'other.example.org', 'http://www.other.example.org/', false, false],
    ['http://shop.example.test/a', 'example.org', 'http://www.example.org/', true, true],
    ['http://shop.example.test/a', 'example.org', 'http://www.example.org:8443/', true, false],
    ['http://shop.example.test/a', 'example.org:8443', 'http://www.example.org:8443/', false, false],
  ]
  for (const [from, allowed, to, goes, operated] of table) {
    const grant = BrowserGrant.browserGrantRecord({ clientThreadId: 'c', cardId: 'card', current: current(from), now: 5, siteForHost: siteOf })
    const state = BrowserGrant.browserGrantState(grant, current(to), { now: 6, sites: new Set([allowed]), siteForHost: siteOf })
    assert.deepEqual([BrowserGrant.browserGrantNavigation(to, from, new Set([allowed]), siteOf).allowed, state.valid], [goes, operated], `${from} (${allowed}) ${to}`)
  }
  assert.deepEqual(BrowserGrant.browserNavigationPolicy(['localhost:4000', '192.168.0.7', '[::1]:3000', 'example.org:8443', 'nas:0x1']).allow, ['localhost', '192.168.0.7', '[::1]'])
})

// The window's own answer to what a run asks about cards: the site question and another card.
function cardRequest(d, bound, more = {}) {
  const asked = [], opened = [], notes = []
  const deps = { state: d.state, Date: { now: () => d.clock.now }, BrowserGrant, browserToolTiming: () => ({}), browserToolNavigationPolicy: d.browserToolNavigationPolicy, browserToolThreadSiteSet: d.browserToolThreadSiteSet, browserToolActivityStart: () => null,
    isCardFullscreen: () => false, cardZ: 1, revealOpenCanvasCard() {}, browserToolRunBindings: d.runs, browserToolGrantHolds: d.browserToolGrantHolds, browserToolSafeNavigationUrl: () => true, browserToolRoomKeyOf: () => undefined,
    browserToolNavigationAllowed: d.browserToolNavigationAllowed, browserToolBindingRooms: new Map(), browserToolThreadGrants: d.browserToolThreadGrants, browserToolGrantKey: d.browserToolGrantKey, browserToolUserSelections: d.tokens,
    browserToolSiteForHost: d.browserToolSiteForHost, registerBrowserToolSelection: d.registerBrowserToolSelection, browserOperateSayOver: d.browserOperateSayOver, cloneJson: structuredClone, TAG: 'test',
    spawnBrowserCard: () => d.cards['card-new'], chatInputSourceForView: card => d.sourceOf(card.id), ...more }
  const run = new Function(...Object.keys(deps), `${between('  async function browserToolCardRequest(request, ', '  async function browserToolDispatchOnce(')}\nreturn browserToolCardRequest`)(...Object.values(deps))
  const [key] = [...d.runs].find(([, value]) => value === bound)
  d.state.codexBridge.addInputSources = (id, chips) => opened.push(...chips)
  d.state.codexBridge.noteBrowserOperateOver = (...note) => notes.push(note)
  d.cards['card-a']._browserControls.toolAskSite = async ({ site }) => { asked.push(site); return 'allowed' }
  return { asked, opened, notes, ask: request => run({ runId: 'run', clientThreadId: 'client', deadlineMs: 1e12, ...request }, { key, card: d.cards['card-a'], authorized: bound, requestId: 'q', receivedAtMs: 0, activity: {} }) }
}

test('the question shows the number of such an address, and the yes is remembered with it', async () => {
  const d = desk()
  d.cards['card-a'].at.url = 'http://shop.example.test/a'
  d.pick('card-a', 'interact')
  d.spend('card-a')
  const [bound] = d.runs.values(), world = cardRequest(d, bound), site = more => world.ask({ kind: 'allow-site', ...more })
  const answer = await site({ site: '192.168.0.7', port: '5000' })
  assert.deepEqual([answer.status, answer.site, answer.navigationPolicy.allow], ['site-allowed', '192.168.0.7', ['192.168.0.7']], 'the helper hears the name it asked about')
  assert.deepEqual(world.asked, ['192.168.0.7:5000'])
  await site({ site: '192.168.0.7', port: '5000' })
  assert.equal(world.asked.length, 1, 'asked once')
  d.cards['card-a'].at.url = 'http://192.168.0.7:5000/stock'
  assert.ok(d.browserToolGrantHolds('client', 'card-a', true), 'arrived, and still operated')
  await site({ site: '192.168.0.7', port: '6000' })
  await site({ site: '192.168.0.7' })
  await site({ site: 'example.org', port: '8443' })
  assert.deepEqual(world.asked, ['192.168.0.7:5000', '192.168.0.7:6000', '192.168.0.7', 'example.org'], 'a site with a domain is asked by its domain, as before')
  await assert.rejects(site({ site: 'nas', port: '50/00' }), /Invalid Browser site request/)
})

test('the blank page EG-Desk put in place of one outside the allowed sites ends nothing, whoever looks: a word is held back until the card is on its page again', () => {
  const d = desk(), at = d.cards['card-a'].at, home = at.url
  d.pick('card-a', 'interact')
  d.spend('card-a')
  const [bound] = d.runs.values()
  d.cards['card-a']._agentMoveBlocked = true
  at.url = 'about:blank'
  const held = send(d)
  assert.equal(held.sent, null)
  assert.deepEqual([d.browserToolThreadGrants.size, bound.over], [1, undefined])
  assert.equal(d.room().sendError, "'가게 card-a' 카드가 빈 페이지라 보내지 않았습니다. 그 카드에서 원래 페이지로 돌아간 뒤 다시 보내 주세요.")
  assert.equal(ChatState.chatOperationalNotice(d.room().sendError).text, d.room().sendError)
  assert.ok(says(d).endsWith('조작 허용'))
  assert.deepEqual(bridgeOf(d).bridge.operateAgainHosts('room'), [], 'nothing to allow again')
  d.cards['card-a']._agentMoveBlocked = false
  at.url = home
  assert.deepEqual(cardsOf(send(d).sent), ['card-a'], 'back on its page, the word goes')
  // Half an hour is over on the blank page too.
  d.cards['card-a']._agentMoveBlocked = true
  at.url = 'about:blank'
  d.clock.now += IDLE + 1
  send(d)
  assert.equal(d.browserToolThreadGrants.size, 0)
})

test('a page that is not on the web cannot be allowed to be operated: no chip that says so, no token', () => {
  const d = desk()
  d.cards['card-a'].at.url = 'about:blank'
  assert.equal(d.registerBrowserToolSelection('room', d.sourceOf('card-a'), 'interact'), null)
  assert.deepEqual([d.tokens.size, d.browserToolThreadGrants.size], [0, 0])
  assert.ok(d.registerBrowserToolSelection('room', d.sourceOf('card-a'), 'observe'), 'reading is another matter')
})

test('and it is said why, with what helps: a web page first. The same at the line under the composer, for a card that went blank and was left there', () => {
  // ⋯ '대화 조작 허용' on a card with no web page yet: a blank one, the start page.
  const press = between('    const selectBrowserForChat = (permission) => {', '    // `regrant`: opened by [돌려주기]')
  const menu = uri => {
    const d = desk(), notices = [], given = []
    d.cards['card-a'].at.url = uri
    d.state.codexBridge = { addInputSources: (_id, chips) => given.push(...chips), removeInputSource() {} }
    new Function('state', 'card', 'chatInputSourceForView', 'browserOperateBlock', 'getCodexThreadById', 'registerBrowserToolSelection', 'boardNotice', 'showAgentActivity', 'ChatState', `${press}\nselectBrowserForChat('interact')`)(
      d.state, d.cards['card-a'], card => d.sourceOf(card.id), () => null, () => d.room(), d.registerBrowserToolSelection, text => notices.push(text), () => {}, ChatState)
    return { notices, given: given.length }
  }
  const first = "이 카드에 웹페이지가 열려 있지 않아 조작을 허용하지 못했습니다. 웹페이지를 연 뒤 이 카드의 ⋯에서 '대화 조작 허용'을 눌러 주세요."
  for (const uri of ['about:blank', 'chrome://userchrome/content/egdesk-start.html']) assert.deepEqual(menu(uri), { notices: [first], given: 0 })
  assert.deepEqual(menu('https://shop.example.test/'), { notices: [], given: 1 }, 'on a web page the same press allows it')
  // '다시 조작 허용' after half an hour on the blank page.
  const d = desk(), at = d.cards['card-a'].at, home = at.url
  d.pick('card-a', 'interact')
  d.cards['card-a']._agentMoveBlocked = true
  at.url = 'about:blank'
  d.clock.now += IDLE + 1
  send(d)
  const { bridge, notices } = bridgeOf(d)
  assert.equal(bridge.allowOperateAgain('room'), false)
  assert.deepEqual(notices, ["'가게 card-a' 카드에 웹페이지가 열려 있지 않아 조작을 허용하지 못했습니다. 웹페이지를 연 뒤 그 카드의 ⋯에서 '대화 조작 허용'을 눌러 주세요."])
  assert.equal(d.browserToolThreadGrants.size, 0)
  d.cards['card-a']._agentMoveBlocked = false
  at.url = home
  assert.equal(bridge.allowOperateAgain('room'), true, 'on the page again the same button gives it')
  assert.equal(notices.length, 1)
  // A page that is there and still cannot be allowed (the card changed hands meanwhile): not that there is none.
  const other = desk()
  other.pick('card-a', 'interact')
  other.revokeBrowserToolCard('card-a')
  other.tokens.clear()
  for (let n = 0; n < 256; n += 1) other.tokens.set('full-' + n, {})
  const full = bridgeOf(other)
  assert.equal(full.bridge.allowOperateAgain('room'), false)
  assert.deepEqual(full.notices, ['브라우저 조작 대상을 확인하지 못했습니다. 현재 페이지에서 다시 선택해 주세요.'])
})

test('a word sent just as the page changes is held back that once and ends nothing; a card that is gone does', () => {
  const d = desk(), controls = d.cards['card-a']._browserControls, read = [controls.toolBinding, controls.toolBindingQuiet]
  d.pick('card-a', 'interact')
  d.spend('card-a')
  const [bound] = d.runs.values()
  controls.toolBinding = controls.toolBindingQuiet = () => { throw new Error('Selected Browser Card is unavailable') }
  assert.equal(send(d).sent, null)
  assert.deepEqual([d.browserToolThreadGrants.size, bound.over], [1, undefined])
  assert.equal(d.room().sendError, "'가게 card-a' 카드의 페이지가 넘어가는 중이라 보내지 않았습니다. 잠시 뒤 다시 보내 주세요.")
  assert.deepEqual(bridgeOf(d).bridge.operateAgainHosts('room'), [])
  ;[controls.toolBinding, controls.toolBindingQuiet] = read
  assert.deepEqual(cardsOf(send(d).sent), ['card-a'])
  d.cards['card-a'].isConnected = false
  send(d)
  assert.deepEqual([d.browserToolThreadGrants.size, bound.over], [0, 'card-closed'])
})

test('the card menu only looks: opening it ends nothing', () => {
  assert.match(source, /const standingGrant = browserToolGrantFor\(activeClientThreadId, card\.id, true\);/)
})

test('the permission taken back, or over, while another card is opening does not pass to that card: it closes again', async () => {
  for (const [why, end] of [['revoked', d => d.revokeBrowserToolGrants({ clientThreadId: 'client', cardId: 'card-a', over: 'revoked' })], ['idle', d => { d.clock.now += IDLE + 1 }]]) for (const word of ['first', 'second']) {
    const d = desk({ ids: ['card-a', 'card-new'] }), fresh = d.cards['card-new']
    let ready = null, closed = 0
    fresh._browserControls.toolWhenReady = () => new Promise(resolve => { ready = resolve })
    fresh._deskWindowShell = { requestClose: () => { closed += 1 } }
    d.pick('card-a', 'interact')
    d.spend('card-a')
    if (word === 'second') { d.runs.clear(); d.spend('card-a') }
    const [bound] = d.runs.values(), world = cardRequest(d, bound)
    bound.openedByAgent = false
    const asked = world.ask({ kind: 'open-card', url: 'https://shop.example.test/card-new' })
    end(d)
    ready()
    await assert.rejects(asked, new RegExp(`^Error: The person's permission to operate this Browser Card is over \\[${why}\\]`), `${why}, ${word}`)
    assert.deepEqual([d.browserToolThreadGrants.size, d.runs.size, world.opened.length, closed], [0, 1, 0, 1], `${why}, ${word}`)
    assert.equal(world.notes.length, why === 'revoked' ? 0 : 1, 'said once, and not where the person did it')
  }
  // Allowed all along: the card opens and is operated, as before.
  const d = desk({ ids: ['card-a', 'card-new'] })
  d.pick('card-a', 'interact')
  d.spend('card-a')
  const [bound] = d.runs.values(), world = cardRequest(d, bound)
  assert.equal((await world.ask({ kind: 'open-card', url: 'https://shop.example.test/card-new' })).status, 'card-opened')
  assert.deepEqual([d.browserToolThreadGrants.size, d.runs.size, world.opened.length], [2, 2, 1])
})
