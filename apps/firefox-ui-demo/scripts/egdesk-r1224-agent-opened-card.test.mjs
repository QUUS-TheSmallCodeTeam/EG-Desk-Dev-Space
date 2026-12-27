// "다른 화면을 하나 더 열어 거기 장바구니에 넣어 줘": AI가 답하는 중에 스스로 연 웹 카드를 그 답 안에서 누르고 적는다.
// 카드 요청을 받는 화면의 진짜 코드 전체를 돌린다. 카드, 페이지, 시계만 작은 대역이다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readSurfaceSource } from './egdesk-surface-source.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as BrowserGrant from '../overlay/resources/EGDeskBrowserGrant.sys.mjs'
import { classifyPublicToolError } from '../helper/codex-tool-errors.mjs'
import { CodexChatRuntime } from '../helper/codex-chat-runtime.mjs'
import { createCodexBrowserToolProvider } from '../helper/codex-browser-tool-provider.mjs'
import { BROWSER_INTERACTION_TOOL_NAMES, operateOverOf } from '../helper/egdesk-browser-tool-runtime.mjs'

const surface = readSurfaceSource()
const first = surface.indexOf('  const browserToolRunBindings = new Map();'), last = surface.indexOf('  function attachBrowserToolTransport(', first)
assert.ok(first >= 0 && last > first)
const code = surface.slice(first, last)
const HOME = 'https://shop.example.test/cart', NEW = 'https://shop.example.test/item/7'

function desk() {
  const clock = { now: 1_000_000 }, cards = {}, inputs = [], chips = [], notes = []
  let minted = 0, api = null, opening = null
  const room = { id: 'room', clientBindingId: 'client', type: 'dm', inputSources: [] }
  const state = { codex: { threads: [room], activeThreadId: 'room' }, codexBridge: { redrawForRunProjectTalk() {},
    noteBrowserOperateOver: (...note) => notes.push(note), addInputSources: (id, added) => { chips.push(...added); room.inputSources = [...room.inputSources, ...added] } } }
  const put = (id, url) => {
    const at = { cardId: id, cardEpoch: `epoch-${id}`, profileId: 'firefox-default', accountId: '', userContextId: 0, engineAccountKey: 'codex:chatgpt:fixture\x40example.test', authorityEpoch: 3, url }
    const windowGlobal = { innerWindowId: 200 + minted++ }, browser = { browsingContext: { id: 100 + minted++, currentWindowGlobal: windowGlobal } }
    const ownerDocument = { nodePrincipal: { isSystemPrincipal: true } }
    ownerDocument.defaultView = { document: ownerDocument, addEventListener() {}, removeEventListener() {} }
    const card = { id, at, held: false, isConnected: true, dataset: {}, style: {}, classList: { contains: name => name === 'egd-browser-card' },
      _deskWindowShell: { requestClose: () => { card.isConnected = false; delete cards[id] } } }
    Object.assign(browser, { localName: 'browser', isConnected: true, ownerDocument, closest: selector => (selector === '.egd-browser-card' ? card : null), isSameNode: other => other === browser })
    card._browserControls = {
      toolBinding: () => ({ ...at }), toolBindingQuiet: () => ({ ...at }), toolBrowser: () => browser, agentControlState: () => ({ held: card.held }), toolUserHold: () => card.held, toolAskSite: async () => 'allowed',
      toolObserve: async () => ({ cardId: id, documentId: `doc-${id}`, revision: 1, readyState: 'complete', viewport: { width: 720, height: 480, devicePixelRatio: 1 }, url: at.url, text: [], interactiveElements: [] }),
      // 페이지 안의 조작은 넣기 직전에 화면에 한 번 더 묻는다(EGDeskBrowserAgentRuntimeChild)
      toolAct: async (_binding, action, _guard, lease) => {
        if (card.before) card.before()
        if (!api.browserToolAuthorizePhysicalAction({ browser, browsingContext: browser.browsingContext, windowGlobal, leaseId: lease.leaseId, requestId: lease.requestId, deadlineMs: lease.deadlineMs,
          actionType: action.type, actionRef: action.ref || null, actionUrl: action.url || null })) throw new Error('Browser action authority was revoked before input [ui-denied]')
        inputs.push([id, action.type])
        return { dispatchReceipt: { eventDispatched: true }, after: { cardId: id } }
      },
    }
    cards[id] = card
    return card
  }
  const sourceOf = card => ({ id: `chip-${card.id}`, kind: 'browser', label: card.id, sourceRef: { viewId: card.id, uri: card.at.url, profileId: card.at.profileId, accountId: card.at.accountId },
    browserToolIdentity: { cardEpoch: card.at.cardEpoch, userContextId: card.at.userContextId, engineAccountKey: card.at.engineAccountKey, authorityEpoch: card.at.authorityEpoch } })
  const deps = { state, ChatState, BrowserGrant, document: { getElementById: id => cards[id] || null }, getCodexThreadById: (codex, id) => codex.threads.find(item => item.id === id), chatBindingNonce: () => `token-${++minted}`,
    Date: { now: () => clock.now }, performance: { timeOrigin: 0, now: () => clock.now }, servicesRef: () => ({ eTLD: { getBaseDomainFromHost: host => host.split('.').slice(-2).join('.') } }),
    window: { setTimeout: () => 0, clearTimeout() {} }, ChatComposer: null, browserCardState: card => ({ uri: card.at.url }), chatInputSourceForView: sourceOf, cloneJson: structuredClone, TAG: 'test',
    BROWSER_TOOL_REPLY_MARGIN_MS: 500, spawnBrowserCard: url => { opening = put(`card-new-${++minted}`, url); return opening }, closeCanvasCard: card => card._deskWindowShell.requestClose() }
  api = new Function(...Object.keys(deps), `${code}\nreturn { browserToolDispatch, browserToolAuthorizePhysicalAction, browserToolThreadGrants, browserToolUserSelections, browserToolRunBindings,
    registerBrowserToolSelection, browserToolSelectedSources, browserToolGrantFor, revokeBrowserToolGrants, revokeBrowserToolCard, revokeBrowserToolRunImmediately }`)(...Object.values(deps))
  const ask = (card, kind, more = {}, runId = 'run') => api.browserToolDispatch({ version: 1, requestId: `ask-${++minted}`, runId, clientThreadId: 'client', cardId: card.id, targetCardEpoch: card.at.cardEpoch,
    deadlineMs: clock.now + 10_000, kind, binding: (({ url, ...binding }) => binding)(card.at), ...more })
  const act = (card, action = { type: 'click', ref: 'el_1' }, runId) => ask(card, 'act', { action, guard: { documentId: `doc-${card.id}`, revision: 1, url: card.at.url } }, runId)
  // 대표님이 카드를 조작 허용으로 붙이고 보낸 말이 그 카드를 잡는다
  const send = async (card, runId = 'run') => {
    const sent = api.browserToolSelectedSources('room').find(item => item.sourceRef.viewId === card.id)
    const token = api.browserToolUserSelections.get(sent?.browserToolSelection?.token)
    return token && ask(card, 'bind', { selection: { ...token, selectionToken: token.token, clientThreadId: 'client' } }, runId)
  }
  const allow = card => { room.inputSources = [...room.inputSources, api.registerBrowserToolSelection('room', sourceOf(card), 'interact')] }
  const open = async (card, url = NEW) => { const result = await ask(card, 'open-card', { url }); return { result, card: opening } }
  return { ...api, state, sourceOf, clock, cards, inputs, chips, notes, put, ask, act, send, allow, open }
}
const acted = (result, why = '조작') => assert.equal(result.status, 'acted', `${why}: ${result.error} ${result.inputDeniedBy || ''}`)
// 조작을 허용한 카드 한 장으로 보낸 말이 돌고 있고, AI가 카드를 하나 더 열었다
async function opened() {
  const d = desk(), home = d.put('card-home', HOME)
  d.allow(home)
  const bound = await d.send(home)
  assert.equal(bound.status, 'bound', bound.error)
  acted(await d.act(home))
  const { result, card } = await d.open(home)
  assert.equal(result.status, 'card-opened', result.error)
  return { d, home, card }
}

test('AI가 연 웹 카드를 그 답 안에서 바로 누르고, 적고, 같은 사이트의 다른 주소로 옮긴다', async () => {
  const { d, home, card } = await opened()
  assert.equal((await d.ask(card, 'observe')).status, 'observed')
  for (const action of [{ type: 'click', ref: 'el_1' }, { type: 'fill', ref: 'el_2', text: '2' }, { type: 'press', ref: 'el_2', key: 'Enter' }, { type: 'navigate', url: HOME }]) {
    acted(await d.act(card, action), action.type)
  }
  assert.deepEqual(d.inputs.map(([id, type]) => [id === home.id ? '처음 카드' : '연 카드', type]), [['처음 카드', 'click'], ['연 카드', 'click'], ['연 카드', 'fill'], ['연 카드', 'press'], ['연 카드', 'navigate']])
  acted(await d.act(home), '처음 카드도 그대로 조작한다')
})

// 처음 카드가 그 주소로 갔다면 조작 허용이 끝났을 곳: 같은 이름의 다른 번호는 다른 프로그램이다.
test('허락하지 않은 번호의 주소를 AI가 새 카드로 열면 읽기만 한다. 누르고 적으려면 대표님이 그 카드에서 허락한다', async () => {
  const shop = 'http://shop.example.test/cart'
  for (const [from, site, url, operated] of [
    [shop, { site: '192.168.0.7' }, 'http://192.168.0.7:9090/admin', false], [shop, { site: '192.168.0.7' }, 'http://192.168.0.7/stock', true],
    [shop, { site: '192.168.0.7', port: '5000' }, 'http://192.168.0.7:5000/stock', true],
    [HOME, null, 'https://shop.example.test:8443/', false], [HOME, null, NEW, true],
    [HOME, { site: 'other.test' }, 'https://other.test:8443/', false], [HOME, { site: 'other.test' }, 'https://www.other.test/a', true]]) {
    const d = desk(), home = d.put('card-home', from), why = `${url} ${JSON.stringify(site)}`
    d.allow(home)
    await d.send(home)
    if (site) assert.equal((await d.ask(home, 'allow-site', site)).status, 'site-allowed', why)
    const { result, card } = await d.open(home, url)
    assert.deepEqual([result.status, result.permission], ['card-opened', operated ? 'interact' : 'observe'], why)
    assert.equal((await d.ask(card, 'observe')).status, 'observed', why)
    if (operated) { acted(await d.act(card), why); assert.equal(d.chips.length, 1, why); continue }
    assert.equal((await d.act(card)).status, 'rejected', why)
    assert.deepEqual([d.inputs, d.chips], [[], []], why)
    // 그 카드에서 하나 더 열지도 못하고, 처음 카드의 허락은 그대로다
    assert.equal((await d.ask(card, 'open-card', { url: `${url}x` })).status, 'rejected', why)
    acted(await d.act(home), why)
    // 대표님이 그 카드의 ⋯에서 허락하면 다음 말부터 조작한다
    d.allow(card)
    assert.equal((await d.send(card, 'next')).status, 'bound', why)
    acted(await d.act(card, undefined, 'next'), why)
  }
})

test('그 답에서 조작한 것이 다음 말의 허락을 써 버리지 않는다: 다음 말에서도 새 카드를 조작한다', async () => {
  const { d, card } = await opened()
  acted(await d.act(card))
  assert.equal(d.chips.length, 1, '새 카드가 대화에 붙어 있다')
  assert.equal(d.browserToolUserSelections.get(d.chips[0].browserToolSelection.token).usedRunId, null)
  assert.equal((await d.send(card, 'next')).status, 'bound')
  acted(await d.act(card, undefined, 'next'))
})

test('새 카드의 조작 허용을 해제하면 그 답은 새 카드를 더 조작하지 못하고, 다시 허락을 받으라는 까닭을 듣는다', async () => {
  const { d, home, card } = await opened()
  acted(await d.act(card))
  d.revokeBrowserToolGrants({ clientThreadId: 'client', cardId: card.id, over: 'revoked' })
  const refused = await d.act(card)
  assert.deepEqual([refused.status, refused.dispatchPhase, operateOverOf(refused)], ['rejected', 'not-dispatched', 'revoked'])
  assert.equal((await d.ask(card, 'observe')).status, 'observed', '읽기는 이어진다')
  acted(await d.act(home), '처음 카드의 허락은 그대로다')
  assert.equal(d.inputs.filter(([id]) => id === card.id).length, 1)
})

test('새 카드의 허락이 끝나면(다른 사이트로 감, 30분 안 씀) 조작하지 못한다', async () => {
  for (const [why, end] of [['site-changed', (_, card) => { card.at.url = 'https://elsewhere.test/' }], ['idle', d => { d.clock.now += BrowserGrant.BROWSER_GRANT_IDLE_MS + 1 }]]) {
    const { d, card } = await opened()
    end(d, card)
    assert.equal(operateOverOf(await d.act(card)), why)
    assert.equal(d.inputs.length, 1, why)
  }
})

test('누르기로 한 뒤 넣기 직전에 허락이 사라져도 누르지 않는다', async () => {
  for (const [why, end] of [['해제', (d, card) => d.revokeBrowserToolGrants({ clientThreadId: 'client', cardId: card.id, over: 'revoked' })],
    ['기록만 없어짐', (d, card) => d.revokeBrowserToolGrants({ clientThreadId: 'client', cardId: card.id })], ['다른 사이트', (_, card) => { card.at.url = 'https://elsewhere.test/' }]]) {
    const { d, card } = await opened()
    card.before = () => end(d, card)
    const refused = await d.act(card)
    assert.deepEqual([refused.status, refused.dispatchPhase, refused.inputDeniedBy, d.inputs.length], ['rejected', 'not-dispatched', 'interaction-not-granted', 1], why)
    card.before = null
    // 다시 보고 되풀이하지 않게, 다음 번에는 대표님의 허락이 끝났다고 말한다
    if (why !== '다른 사이트') assert.equal(operateOverOf(await d.act(card)), 'revoked', why)
  }
})

test('멈춤, 카드의 일시중지, 다른 답: AI가 연 카드라도 조작하지 못한다', async () => {
  const stopped = await opened()
  stopped.d.revokeBrowserToolRunImmediately({ runId: 'run', clientThreadId: 'client' }, null)
  assert.equal((await stopped.d.act(stopped.card)).status, 'rejected')
  const paused = await opened()
  paused.d.revokeBrowserToolCard(paused.card.id)
  assert.equal((await paused.d.act(paused.card)).status, 'rejected')
  const held = await opened()
  held.card.held = true
  assert.equal((await held.d.act(held.card)).status, 'rejected')
  const other = await opened()
  assert.equal((await other.d.act(other.card, undefined, 'another-run')).status, 'rejected', '카드를 열지 않은 답은 허락 기록이 있어도 그 카드를 잡지 못한다')
  for (const { d } of [stopped, paused, held, other]) assert.equal(d.inputs.length, 1)
})

test('대표님이 고른 카드는 전처럼 그 말에 쓴 표로만 조작한다', async () => {
  const { d, home } = await opened()
  const bound = [...d.browserToolRunBindings.values()].find(item => item.binding.cardId === home.id)
  d.browserToolUserSelections.delete(bound.selectionToken)
  const refused = await d.act(home)
  assert.deepEqual([refused.status, refused.inputDeniedBy], ['rejected', 'selection-run-mismatch'])
})

test('허락이 없거나 끝난 카드라고 들은 AI는, 대표님께 어디에서 무엇을 눌러 달라고 할지도 듣는다', () => {
  for (const endedBy of [undefined, 'revoked', 'idle', 'site-changed']) {
    const { message } = classifyPublicToolError({ code: 'BROWSER_INTERACTION_NOT_GRANTED', endedBy }, { browser: true })
    assert.match(message, /do not retry\. .*Only the person can allow it: ask them to press '대화 조작 허용' in the ⋯ menu of that Card/)
  }
  assert.ok(surface.includes("item(regrant ? '다시 조작 허용' : '대화 조작 허용'"), '카드의 ⋯에 있는 이름 그대로다')
})

// AI가 읽기로만 연 카드: 다른 번호의 주소라 처음 카드의 허락이 이어지지 않는다
const OTHER = 'https://shop.example.test:8443/'

test('화면: 읽기로만 열린 카드에서 AI가 할 수 있는 것은 읽기와, 제가 연 그 카드를 닫는 것뿐이다', async () => {
  const d = desk(), home = d.put('card-home', HOME)
  d.allow(home)
  await d.send(home)
  const { result, card } = await d.open(home, OTHER), before = Object.keys(d.cards).length
  assert.equal(result.permission, 'observe')
  const ref = { ref: 'el_1' }
  for (const action of [{ type: 'click', ...ref }, { type: 'pointer-click', ...ref }, { type: 'fill', ...ref, text: 'a' }, { type: 'type-text', ...ref, text: 'a' }, { type: 'press', ...ref, key: 'Enter' }, { type: 'scroll', direction: 'down' },
    { type: 'navigate', url: `${OTHER}next` }]) assert.equal((await d.act(card, action)).status, 'rejected', action.type)
  for (const [kind, more] of [['open-card', { url: `${OTHER}more` }], ['open-card', { url: NEW }], ['allow-site', { site: 'other.test' }], ['history', { historyAction: 'back', guard: { documentId: `doc-${card.id}` } }]]) {
    assert.equal((await d.ask(card, kind, more)).status, 'rejected', kind)
  }
  assert.deepEqual([d.inputs, d.chips, Object.keys(d.cards).length], [[], [], before])
  assert.equal((await d.ask(card, 'observe')).status, 'observed')
  // 대표님이 연 카드는 조작을 허용한 것도, 읽기로만 붙인 것도 닫지 못한다
  const read = d.put('card-read', HOME)
  d.state.codex.threads[0].inputSources.push(d.registerBrowserToolSelection('room', d.sourceOf(read), 'observe'))
  assert.equal((await d.send(read)).status, 'bound')
  for (const mine of [home, read]) assert.equal((await d.ask(mine, 'close-card')).status, 'rejected', mine.id)
  assert.equal((await d.ask(card, 'close-card', {}, 'another-run')).status, 'rejected', '카드를 열지 않은 답은 닫지도 못한다')
  // 대표님이 그 페이지를 누르거나 글을 쓴 뒤에는 닫지 않는다. 쓰던 글이 묻지도 않고 사라진다
  card._personUsedPage = true
  const used = await d.ask(card, 'close-card')
  assert.deepEqual([used.status, card.isConnected], ['rejected', true])
  assert.match(used.error, /operating this Browser Card directly/)
  assert.match(surface, /if \(!editing\) return;\n      \}\n      card\._personUsedPage = true;/, '페이지에 닿은 대표님의 손만 적는다: 누르기와 글쇠')
  card._personUsedPage = false
  assert.equal((await d.ask(card, 'close-card')).status, 'card-closed')
  assert.deepEqual([card.isConnected, home.isConnected, read.isConnected], [false, true, true])
  acted(await d.act(home), '처음 카드의 허락은 그대로다')
})

// 대화 → 웹 카드 도구 → 화면. 층마다 따로 보면 한 층이 막아도 나머지가 통과한다. AI 엔진과 카드의 페이지만 대역이다
async function talk() {
  const d = desk(), owner = 'codex:chatgpt:fixture\x40example.test', home = d.put('card-home', HOME), read = d.put('card-read', HOME), replies = [], asked = [], runs = new Map()
  d.clock.now = Date.now()
  const transport = { runs, hasClient: () => true, bindRun: (id, clientThreadId, transportId) => runs.set(id, { clientThreadId, transportId, ownerKey: owner }), unbindRun: id => runs.delete(id),
    sendToUi: async request => { asked.push([request.kind, request.cardId]); return d.browserToolDispatch({ ...request, deadlineMs: d.clock.now + 10_000 }) } }
  const provider = createCodexBrowserToolProvider({ transport, getOwnerKey: () => owner })
  const chat = new CodexChatRuntime({ toolProviders: [provider], getOwnerKey: () => owner, verifyFile: async () => null, emit() {}, emitLegacy() {}, respond: (...args) => replies.push(args),
    request: async method => {
      if (method === 'experimentalFeature/list') return { data: ['browser_use', 'browser_use_external', 'computer_use'].map(name => ({ name, enabled: false, stage: 'stable' })), nextCursor: null }
      if (method === 'mcpServerStatus/list') return { data: [], nextCursor: null }
      if (method === 'config/read') return { config: { developer_instructions: '' }, layers: [] }
      if (method === 'thread/start') return { thread: { id: 'thread' }, cwd: '/work', model: 'model', sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' }
      if (method === 'turn/start') return { turn: { id: 'turn', status: 'inProgress', items: [] } }
      return {}
    } })
  chat.setConnection(true)
  const pick = (card, permission) => { const chip = d.registerBrowserToolSelection('room', d.sourceOf(card), permission); return { ...chip, browserToolSelection: { ...chip.browserToolSelection, threadId: 'client' } } }
  const run = await chat.send({ message: '열어 보고 닫아 줘', requestId: 'say', clientThreadId: 'client', executionPolicy: { mode: 'browserBounded' }, browserTransportId: 'ui', selectedSources: [pick(home, 'interact'), pick(read, 'observe')] })
  let calls = 0
  const call = async (name, args) => {
    const id = `call-${++calls}`
    await chat.handleServerRequest({ id, method: 'item/tool/call', params: { threadId: run.conversationId, turnId: run.runId, callId: id, tool: `egdesk_browser_${name}`, arguments: args } })
    for (let i = 0; i < 200 && !replies.some(reply => reply[0] === id); i++) await new Promise(resolve => setImmediate(resolve))
    const [, result, error] = replies.find(reply => reply[0] === id) || []
    return error ? { rpc: error.message } : { ok: result?.success, ...JSON.parse(result?.contentItems[0].text ?? '{}') }
  }
  return { d, home, read, run, call, asked }
}

test('대화에서 화면까지: AI가 읽기로만 연 카드를 읽고 닫는다. 몇 장을 차례로 보아도 카드가 쌓이지 않는다', async () => {
  const { d, home, read, call, asked } = await talk()
  for (let i = 0; i < 5; i++) {
    const opened = await call('open_card', { cardId: home.id, url: `${OTHER}${i}` })
    assert.deepEqual([opened.status, opened.permission], ['card-opened', 'observe'], `${i}: ${JSON.stringify(opened)}`)
    assert.equal((await call('observe', { cardId: opened.cardId })).status, 'observed')
    const closed = await call('close_card', { cardId: opened.cardId })
    assert.deepEqual([closed.ok, closed.status], [true, 'card-closed'], `${i}: ${JSON.stringify(closed)}`)
    assert.equal(d.cards[opened.cardId], undefined, '책상에서도 사라진다')
  }
  const shown = asked.length
  assert.equal((await call('close_card', { cardId: home.id })).error?.code, 'BROWSER_CARD_NOT_AGENT_OPENED')
  assert.ok((await call('close_card', { cardId: read.id })).rpc)
  assert.deepEqual([asked.length, home.isConnected, read.isConnected], [shown, true, true], '대표님이 연 카드에는 닫으라는 말이 닿지도 않는다')
})

test('대화에서 화면까지: 읽기로만 열린 카드에서 닫기 말고는 아무것도 되지 않는다. 첫 자리에서 막혀 뒤로 가지도 않는다', async () => {
  const { d, home, read, run, call, asked } = await talk()
  const opened = await call('open_card', { cardId: home.id, url: OTHER }), before = Object.keys(d.cards).length, shown = asked.length
  const others = BROWSER_INTERACTION_TOOL_NAMES.map(name => name.replace('egdesk_browser_', '')).filter(name => name !== 'close_card')
  assert.equal(others.length, 11, others.join())
  for (const cardId of [opened.cardId, read.id]) for (const name of others) {
    const refused = await call(name, { cardId, url: NEW, site: 'other.test' })
    assert.equal(refused.rpc, 'This run does not authorize the requested dynamic tool', `${name}: ${JSON.stringify(refused)}`)
  }
  assert.deepEqual([asked.length, d.inputs, Object.keys(d.cards).length, run.status ?? 'inProgress'], [shown, [], before, 'inProgress'], '화면까지 간 것이 없다')
  assert.equal((await call('observe', { cardId: opened.cardId })).status, 'observed', '읽기는 이어진다')
})

test('카드의 ⋯: 읽기로만 열린 카드에는 "조작 허용 해제"가 없고, 허락하면 나온다', async () => {
  const d = desk(), home = d.put('card-home', HOME)
  d.clock.now = Date.now()
  d.allow(home)
  await d.send(home)
  const { card } = await d.open(home, OTHER)
  const start = surface.indexOf('      const revokeItem = standingGrant'), end = surface.indexOf('      // With more than one conversation on the Desk', start)
  assert.ok(start > 0 && end > start)
  const shown = () => new Function('standingGrant', 'item', `${surface.slice(start, end)}\nreturn revokeItem`)(d.browserToolGrantFor('client', card.id, true), label => label)
  assert.equal(d.browserToolGrantFor('client', card.id, true).permission, 'observe')
  assert.equal(shown(), null)
  d.allow(card)
  assert.equal(shown(), '조작 허용 해제')
})
