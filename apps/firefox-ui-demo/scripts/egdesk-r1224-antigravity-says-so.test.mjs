// r1224: what does not happen in an Antigravity conversation is said, in one line each, where the person already looks:
//   - the engine picker, a conversation already on Antigravity, and an empty one: what it can do with the cards of the Desk
//   - under the answer: work EG-Desk refused by itself, and a memory that was not kept
// The pieces of the surface are cut out of its source and run as they are.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as Membrain from '../overlay/resources/EGDeskMembrainOntology.sys.mjs'

const surface = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const cut = (from, to) => {
  const start = surface.indexOf(from), end = surface.indexOf(to, start)
  assert.ok(start >= 0 && end > start && surface.indexOf(from, start + 1) < 0, from)
  return surface.slice(start, end)
}
const el = (tag, props = {}, ...children) => {
  const node = { tag, props, children: children.flat().filter(child => child != null), dataset: { ...props?.data }, parentNode: null,
    get firstChild() { return this.children[0] ?? null },
    get nextSibling() { return this.parentNode ? this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null : null },
    get textContent() { return this.children.map(child => typeof child === 'string' ? child : child.textContent).join('') },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child },
    insertBefore(child, before) { child.parentNode = this; this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, child); return child } }
  for (const child of node.children) if (typeof child === 'object') child.parentNode = node
  return node
}
const all = node => [node, ...node.children.filter(child => typeof child === 'object').flatMap(all)]
const byTestid = (node, id) => all(node).filter(row => row.dataset.testid === id)

const NOTHING = '책상의 카드를 읽거나 조작할 수 없습니다'
const engines = (mcp, status = 'ready') => [{ id: 'codex', label: 'Codex', status: 'ready' }, { id: 'claude', label: 'Claude', status: 'ready' }, { id: 'antigravity', label: 'Antigravity', status, runtime: { ...(mcp ? { mcp } : {}) } }]
const reach = (mcp, status) => ChatState.chatEngineChoices(engines(mcp, status), { isLoggedIn: true }).map(row => row.deskReach)

test('what Antigravity can do with the cards is read from what it was given; no other engine gets such a line', () => {
  assert.deepEqual(reach(null), [undefined, undefined, NOTHING])
  assert.deepEqual(reach({ enabled: false }), [undefined, undefined, NOTHING])
  assert.deepEqual(reach({ enabled: 'on' }), [undefined, undefined, NOTHING], 'only what the bridge plainly reports')
  assert.deepEqual(reach({ enabled: false, live: { enabled: true } }), [undefined, undefined, NOTHING])
  assert.match(reach({ enabled: true })[2], /읽을 수 있지만 조작할 수는 없습니다\. 웹 카드는 제목과 주소만 읽습니다$/)
  assert.match(reach({ enabled: true, live: { enabled: true } })[2], /조작할 수는 없습니다\. 웹 카드의 글은 함께 보낸 카드만 읽습니다$/)
  assert.deepEqual(reach(null, 'notInstalled'), [undefined, undefined, undefined], 'one that cannot be chosen says why, and nothing more')
})

test('the engine picker says it beside the engine\'s own state', () => {
  const run = codex => runInNewContext(`${cut('const renderEngineChoices = (thread) => {', '      const renderEnginePanel = (thread) => {')}; renderEngineChoices({ id: 'room' })`, {
    ChatState, el, codex, engineContext: {}, antigravityEngineOn: true, antigravityFocusOn: false, codexBridge: {}, deskIcon: () => null, bindEngineRadioGroup: group => group })
  const notes = node => byTestid(node, 'chat-engine-choice').map(row => row.children.find(child => child.props.class === 'egd-codex-engine-choice-note').textContent)
  assert.deepEqual(notes(run({ engines: engines({ enabled: false }), authStatus: { isLoggedIn: true } })), ['ChatGPT · 사용 가능', '사용 가능', `사용 가능 · ${NOTHING}`])
})

test('a conversation already on Antigravity says it where its engine is shown', () => {
  const locked = cut("          ? el('div', { class: 'egd-codex-engine-locked' },", '          : renderEngineChoices(thread);')
  const show = choice => runInNewContext(`true ${locked} : null`, { ChatState, el, choice, label: choice.label, thread: { id: 'room' }, antigravityEngineOn: true, antigravityFocusOn: false, codexBridge: {}, openNewRoom: () => {}, deskIcon: () => null })
  const [codex, , antigravity] = ChatState.chatEngineChoices(engines(), { isLoggedIn: true })
  assert.deepEqual(byTestid(show(antigravity), 'chat-desk-reach').map(row => row.textContent), [`${NOTHING}.`])
  assert.deepEqual(byTestid(show(codex), 'chat-desk-reach'), [])
})

test('an empty conversation on Antigravity says it before the first message, in one line of its own that the look without explanations does not take away', () => {
  const code = cut('        // Before the first message to Antigravity:', "        if (!hasConversation && typeof firstRunCalmSyncEmptyStates === 'function')")
  const draw = given => {
    const messages = el('div', {}, el('div', { data: { testid: 'chat-dm-empty' } }))
    runInNewContext(`{${code}}`, { ChatState, el, messages, hasConversation: false, activeEngine: { engineId: 'antigravity', ready: true }, codex: { engines: engines(), authStatus: {} }, ...given })
    return messages.children.slice(1).map(row => [row.props.class, row.dataset.testid, row.textContent])
  }
  assert.deepEqual(draw({}), [['egd-codex-engine-hint', 'chat-desk-reach', `Antigravity 대화에서는 ${NOTHING}.`]])
  assert.deepEqual(draw({ hasConversation: true }), [])
  assert.deepEqual(draw({ activeEngine: { engineId: 'antigravity', ready: false } }), [], 'not signed in: that is what is said')
  assert.deepEqual(draw({ activeEngine: { engineId: 'codex', ready: true } }), [])
  assert.deepEqual(draw({ activeEngine: { engineId: 'claude', ready: true } }), [])
})

test('that line is there while the empty conversation is in hand, and at rest the card is quiet like any other empty conversation', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const rules = css.split('\n').filter(line => line.includes('[data-testid="chat-desk-reach"]')).map(line => line.trim())
  assert.deepEqual(rules, [':root.egd-design-virtual .egd-chat-card:not(:hover, .egd-entity-active, .egd-card-fullscreen, :focus-within, :has([aria-haspopup][aria-expanded="true"])) .egd-codex-messages > [data-testid="chat-desk-reach"] { opacity: 0; }'])
  // Who asked for more contrast always sees it.
  const before = css.slice(0, css.indexOf(rules[0]))
  assert.match(before.slice(before.lastIndexOf('@media')), /^@media \(prefers-contrast: no-preference\) and \(not \(forced-colors: active\)\) \{\s*$/)
})

const drawing = cut('  /** What EG-Desk refused by itself while an Antigravity answer was made', '  // EGD-DESIGN-V9-MBUNSURE-JS-END')
const hooks = codex => runInNewContext(`${drawing};({ drawRefusedWork, drawMembrainUnsure })`, { ChatState, el, state: { codex }, membrainModule: () => Membrain })
const refusedRun = { activities: [{ id: 'host:engine-refused', kind: 'hostNotice', status: 'completed', title: 'Antigravity가 하려던 작업 1개를 EG-Desk가 저절로 거절했습니다', detail: { text: 'Fetch https://example.test' } }] }
const REFUSED = 'Antigravity가 하려던 작업 1개를 EG-Desk가 저절로 거절했습니다: Fetch https://example.test'

test('refused work is one quiet line right under its answer, alone or first in the lines already there', () => {
  const { drawRefusedWork } = hooks({})
  for (const already of [false, true]) {
    const answer = el('div'), time = el('div'), stack = el('div', {}, answer, time)
    const before = already ? Membrain.placeReceipts(stack, [{ testid: 'other', state: 'recorded', text: 'kept' }], { el, after: answer, answerId: 'a' }) : null
    const block = drawRefusedWork(before, stack, refusedRun, { answerId: 'a' }, answer)
    assert.deepEqual(stack.children, [answer, block, time])
    assert.deepEqual(block.children.map(row => [row.props.class, row.dataset.testid, row.textContent]), [['egd-codex-run-status', 'chat-engine-refused', REFUSED], ...(already ? [['egd-codex-run-status', 'other', 'kept']] : [])])
  }
  const stack = el('div')
  for (const run of [null, {}, { activities: [] }, { activities: [{ id: 'host:topic-answer-grounding', kind: 'hostNotice', title: 'x' }] }]) assert.equal(drawRefusedWork(null, stack, run, { answerId: 'a' }, null), null)
  assert.deepEqual(stack.children, [])
  // It is asked for the last words of the turn it belongs to; a turn without any words has it at the end of the conversation.
  assert.match(surface, /lastAnswerOfRun\.get\(messageRunKey\) === message\.id\) receiptBlock = drawRefusedWork\(receiptBlock, messageStack, runsByKey\.get\(messageRunKey\), message,/)
  const alone = given => { const conversation = el('div'); runInNewContext(`{${cut('        const refusedWork = answerHoldsRecord', '        const answerNotice = run?.activities')}}`, { ChatState, el, conversation, run: { runId: 'r', ...refusedRun }, answerHoldsRecord: false, ...given }); return conversation.children.map(row => row.textContent) }
  assert.deepEqual([alone({}), alone({ answerHoldsRecord: true }), alone({ run: { runId: 'r' } })], [[REFUSED], [], []])
})

test('a memory Antigravity could not write is said under the answer with where to say it instead; a failure elsewhere stays as it was', async () => {
  const key = 'c/r', turn = { conversationId: 'c', runId: 'r', answerId: 'a' }
  const said = async ({ engineId = 'antigravity', reason = 'engine_unavailable', watched = true, status = 'failed', failLine = false } = {}) => {
    const codex = { threads: [{ id: 'room', conversationId: 'c', engineId }, { id: 'other', conversationId: 'd', engineId: 'antigravity' }], ...(failLine ? { membrainFailLineUi: true } : {}) }
    // The controller's own options, as the surface gives them.
    const options = runInNewContext(`({${cut("        failLineOn: () => typeof membrainFailLineOn === 'function'", '        refreshOntology: () => {')}})`, { ChatState, state: { codex }, membrainFailLineOn: () => failLine })
    const controller = Membrain.createMembrainController({ ...options, sleep: async () => {}, fetch: async url => ({ ok: true, json: async () => url.startsWith('chrome:') ? { version: 1, profileId: 'a'.repeat(64), token: 'b'.repeat(64) }
      : url.endsWith('/propose') ? { auto: true, jobId: 'j', receiptText: 'record' } : url.endsWith('/jobs/j') ? { status, reason } : { receipts: [] } }) })
    if (watched) controller.watch(key)
    await controller.ensure(key, { message: 'remember this', turn })
    const answer = el('div'), stack = el('div', {}, answer)
    hooks(codex).drawMembrainUnsure(Membrain, null, stack, controller, key, { ...turn }, answer, new Set())
    return byTestid(stack, 'chat-membrain-fail-line').map(row => row.textContent)
  }
  const WHERE = '기억하려 했지만 남기지 못했습니다. Antigravity 대화에서는 새 기억을 만들 수 없으니 Codex나 Claude 대화에서 말해 주세요.'
  assert.deepEqual(await said(), [WHERE], 'also with the general failure line off')
  assert.deepEqual(await said({ failLine: true }), [WHERE], 'and once with it on')
  assert.deepEqual(await said({ status: 'done' }), [], 'kept: nothing failed')
  assert.deepEqual(await said({ watched: false }), [])
  for (const engineId of ['codex', 'claude', null]) assert.deepEqual(await said({ engineId }), [], 'the words name Antigravity, so only there')
  assert.deepEqual(await said({ reason: 'engine_failed' }), [])
  assert.deepEqual(await said({ engineId: 'codex', failLine: true }), ['기억하려 했지만 남기지 못했습니다'])
  assert.deepEqual(await said({ reason: 'engine_failed', failLine: true }), ['기억하려 했지만 남기지 못했습니다'])
})
