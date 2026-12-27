// What a person asked an Agent to say again at a time they named (flag EGDESK_AGENT_REMINDERS, default off), on the screen: the card over the composer, the chip at the head of the talk, its list, and what the
// bridge tells. The surface's own code against the real reminder service, its routes, its store and its timer. Its page has no browser under it; how it looks there is not held here.
// The state and the drawing by themselves: egdesk-agent-reminders-view.test.mjs. Every name and sentence is invented.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import * as AgentChatList from '../overlay/resources/EGDeskAgentChatList.sys.mjs'
import * as AgentReminderState from '../overlay/resources/EGDeskAgentReminderState.sys.mjs'
import * as AgentReminderView from '../overlay/resources/EGDeskAgentReminderView.sys.mjs'
import * as AgentTalkSearch from '../overlay/resources/EGDeskAgentTalkSearch.sys.mjs'
import * as AgentTalkSearchView from '../overlay/resources/EGDeskAgentTalkSearchView.sys.mjs'
import * as AgentTalkStream from '../overlay/resources/EGDeskAgentTalkStream.sys.mjs'
import * as ChatState from '../overlay/resources/EGDeskChatState.sys.mjs'
import * as ErrorText from '../overlay/resources/EGDeskErrorText.sys.mjs'
import { openReminderBridge, paperPage, send } from './egdesk-agent-reminders.support.mjs'

process.env.TZ = 'Asia/Seoul' // the clock of the person, wherever this runs
const NOW = Date.UTC(2026, 11, 26, 1, 0) // 2026-12-26 10:00 there
const MINUTE = 60_000, DAY = 86_400_000, NINE = Date.UTC(2026, 11, 30, 0, 0)
const ASKS = '30일에 계약서 확인 다시 말해 줘', { AGENT_REMINDER_TEXT: text } = AgentReminderState

const source = readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const section = (from, to) => {
  const i = source.indexOf(from), j = source.indexOf(to, i + from.length)
  assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`)
  return source.slice(i, j)
}
const fn = name => section(`  function ${name}(`, '\n  }\n') + '\n  }\n', line = from => section(from, '\n')
const OWN = section('  // ── What an Agent is asked to say again at a time (flag EGDESK_AGENT_REMINDERS', '  // One list per Chat card or panel.')
const plain = value => JSON.parse(JSON.stringify(value ?? null)) // what the surface makes comes from another realm
let onTheirWay = new Set() // the calls of the last desk to the bridge without an answer yet
/** Until it is so; a call that never ends fails its own test and holds up no other. */
const comes = async (so, what) => { for (const start = performance.now(); !so();) { assert.ok(performance.now() - start < 5000, `never came: ${what}`); await new Promise(resolve => setImmediate(resolve)) } }
/** Everything asked of the bridge is answered, and what came of the answers is done. */
const settled = async () => { let quiet = 0; await comes(() => (quiet = onTheirWay.size ? 0 : quiet + 1) > 5, 'an answer') }

/**
 * The desk of one person: 지안 with an open talk ('room-1') and a room for a project, 서연 with a talk of their own.
 * capabilities: what the bridge lists; own: false takes the code of this step away, as it was before it. steps: 'lists' the switches of the steps 1 and 2, 'multi' the step 4 as well.
 */
async function desk(t, { capabilities = { agentReminders: true }, own = true, steps = 'multi' } = {}) {
  const page = paperPage(), asked = [], notices = [], opened = [], history = [], hooks = { before: null, after: null }, ways = onTheirWay = new Set()
  let hear = () => {}
  const b = await openReminderBridge(t, { now: NOW, onEvent: event => hear(event) })
  const { projectId, room: projectRoom } = await b.rig.projectRoom('panel', '하늘테크 제어반')
  b.rig.plainRoom('room-1'); b.rig.plainRoom('room-seoyeon', { agentId: b.rig.seoyeon })
  const people = { [b.rig.jian]: '지안', [b.rig.seoyeon]: '서연' }
  const msg = (id, role, content) => ({ id, localMessageId: `lm-${id}`, requestId: `req-${id}`, role, content, status: 'complete', createdAt: NOW - DAY })
  const room = (id, agentProfileId, messages, more = {}) => ({ id, type: 'dm', title: id, participants: ['나', 'Codex'], profileEnabled: true, agentProfileId, engineId: 'codex', createdAt: NOW - DAY, updatedAt: NOW - DAY, unreadCount: 0, messages, inputSources: [], ...more })
  const lists = steps !== 'none', multi = steps === 'multi'
  const codex = { threads: [room('room-1', b.rig.jian, [msg('m1', 'user', ASKS)]), room(projectRoom, b.rig.jian, [msg('m2', 'user', '도면 보여 줘')], { project: { projectId, title: '하늘테크 제어반' } }), room('room-seoyeon', b.rig.seoyeon, [msg('m3', 'user', '안녕')])],
    activeThreadId: 'room-1', hudView: 'conversation', connected: true, liveRevision: 0, threadDrafts: {}, draft: '', agentListUi: lists, agentProjectsUi: lists, agentMultiSearchUi: multi, messageThreadMap: {} }
  const state = { codex, hudOpen: true, hudApp: 'chat', boards: { projections: {} } }
  class Clock extends Date { constructor(...given) { super(...(given.length ? given : [b.clock()])) } static now() { return b.clock() } }
  const el = vm.runInNewContext(`${fn('el')}; el`, { document: page, Object })
  const quiet = () => {}, timers = []
  const sandbox = {
    Date: Clock, Math, console: { ...console, warn: (...said) => notices.push(['console', ...said]) }, URLSearchParams, AbortSignal, setTimeout: run => { timers.push(run); return timers.length }, clearTimeout: quiet, requestAnimationFrame: run => run(),
    window: { setTimeout: run => { timers.push(run); return timers.length }, clearTimeout: quiet, addEventListener: quiet, removeEventListener: quiet, confirm: () => true }, document: page, Element: page.Element, el, state, codex, drawn: 0,
    AgentChatList, AgentReminderState, AgentReminderView, AgentTalkSearch, AgentTalkSearchView, AgentTalkStream, ChatState, ErrorText, SELF_MEMBER: '나',
    deskIcon: name => el('span', { class: 'icon', 'aria-hidden': 'true', data: { icon: name } }), codexAgentProfile: id => ({ id, name: people[id] ?? id, lifecycle: 'active' }), codexThreadAgentProfile: thread => ({ id: thread.agentProfileId, name: people[thread.agentProfileId], avatar: null }),
    agentProjects: () => ({ projects: () => [{ projectId, title: '하늘테크 제어반' }] }), chatRoomProjectState: () => null, agentTalkName: thread => people[thread?.agentProfileId] ?? '', agentListText: message => message.content, formatMessageTime: String,
    agentProjectsLine: () => (codex.agentProjectsUi ? el('div', { class: 'egd-codex-agent-projects' }, '맡은 프로젝트 1개') : null), agentQuotesOf: () => [], agentQuotedTalk: () => ({ has: () => false, full: () => false }), normalizeHudView: view => view, sideDockInstance: null,
    fetchJson: async (pathname, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      asked.push([init.method, pathname, body])
      const call = {}
      ways.add(call)
      try {
        await hooks.before?.(pathname, body)
        const answer = await b.ask(init.method, pathname, body)
        await hooks.after?.(pathname, body)
        return answer
      } finally { ways.delete(call) }
    },
    findThreadIndexById: id => codex.threads.findIndex(thread => thread.id === id), memoReadWatches: new Map(), observeMemoReadWatch: quiet,
    setActiveThread: id => { if (!codex.threads.some(thread => thread.id === id)) return false; codex.activeThreadId = id; codex.threads = codex.threads.map(thread => (thread.id === id ? { ...thread, unreadCount: 0 } : thread)); return true },
    openCodexThreadFromRailSearch: id => { opened.push(id); state.codexBridge.selectThread(id) }, loadHistory: async id => { history.push(id); return true },
    scheduleDeskSessionSave: quiet, syncBoardMembers: quiet, refreshConversation: async () => null, update: quiet, ForgetQueue: () => ({ enqueue: () => true }), forget: quiet, protocol: ChatState.createChatProtocolState(),
  }
  const surface = vm.runInNewContext([
    section('  function getCodexThreadById(', '  function withCodexThread('), line('  function agentListOn() {'), line('  function agentProjectsOn() {'), line('  function agentMultiSearchOn() {'), 'const agentMultiOn = agentMultiSearchOn;',
    fn('chatFocusSnapshot'), fn('restoreChatFocus'), fn('agentRoomProject'), fn('sameAgentStreamThreadIds'), fn('boardDoneNotice'), fn('boardNotice'), fn('chatCardsOnDesk'), fn('chatCardRoom'), fn('chatCardShowing'), fn('sideDockCardShown'), fn('chatCardVisiblyShowing'),
    section('  function agentTalkSearchButton(', '  // Names are left off the answers of a stream'), own ? OWN : '',
    section('    const updateThreadById = (threadId, updater) => {', '    const resetThreadConversations ='),
    'const draws = new Set(); let emits = 0; function emit() { emits += 1; for (const draw of [...draws]) draw(); }',
    'const bridge = { subscribe: () => () => {}, closeMemberMenu() {}, closeThreadMenu() {}, closeEngineMenu() {}, toggleThreadMenu() {}, refreshRoomProjectDefault: async () => null, setDraft(words, id) { state.codex.threadDrafts[id] = words; },',
    section('      setHudView(view) {', '      toggleThreadMenu('), section('      selectThread(threadId, options = {}) {', '      detachBoardThread() {'), section('      detachBoardThread() {', '      renameThread('), section('      deleteThread(threadId) {', '      openFreshRoomAfterAccountHold('),
    own ? section('      // Flag EGDESK_AGENT_REMINDERS: one call to the routes', '      async loadOlderRoomHistory(threadId) {') : '',
    'loadOlderRoomHistory: id => loadHistory(id) }; state.codexBridge = bridge;',
    `function hear(event) { switch (event.type) { ${own ? section("        case 'agent.reminder.created':", "        case 'chat.event': {") : ''} } }`,
    `function mount(body, mode) {
      let compositionInProgress = false, kept = null;
      const codexBridge = bridge, activeEngine = {}, engineContext = {}, choice = {}, quietMemory = true, directTalk = true, roomMenuOpen = false, threadMenuOpen = false, bindOn = false, bindTalkOn = false, renderHudMemberRow = () => null, openNewRoom = () => {};
      const nothing = () => null, renderBoardBindChip = nothing, buildCodexThreadKindBadge = nothing, buildCodexSessionBadge = nothing, chatHeadUsageRing = nothing, codexHeadFace = nothing, onMessageScrollGesture = nothing, holdWhileComposing = () => () => {};
      const renderEngineChip = () => el('button', { type: 'button', class: 'egd-codex-engine-chip' }, 'Codex');
      ${section('    const closeFloatingMenus = (', '    // SUB-14 account access chip.')}
      ${section('    const onDocumentMouseDown = (ev) => {', "    document.addEventListener('mousedown', onDocumentMouseDown, true);")}
      const draw = () => {
        const card = body._egdCard, codex = card?._chatRoom ? { ...state.codex, activeThreadId: card._chatRoom.id, hudView: card._chatRoom.view } : state.codex;
        const activeThread = getCodexThreadById(codex, codex.activeThreadId), focus = chatFocusSnapshot(body, document.activeElement), old = body.querySelector('.egd-codex-input');
        body.textContent = ''; body._draws = (body._draws || 0) + 1;
        if (codex.hudView === 'list' || !activeThread) { body.append(el('div', { class: 'egd-codex-thread-list' })); restoreChatFocus(body, focus); return; }
        const streamAgentId = agentProjectsOn() ? AgentChatList.agentIdOf(activeThread) : null, conversation = el('div', { class: 'egd-codex-conversation-pane' }), activeIdentity = { recipient: agentTalkName(activeThread), title: agentTalkName(activeThread), showRecipient: true };
        ${section("          conversation.appendChild(el('div', { class: 'egd-codex-conversation-hud-head', data: { kind: activeThread.type } },", "          if (typeof bindChatHeadGestures === 'function') bindChatHeadGestures(")}
        const log = el('div', { class: 'egd-codex-messages' });
        for (const message of streamAgentId ? codex.threads.filter(one => AgentChatList.agentIdOf(one) === streamAgentId).flatMap(one => one.messages) : activeThread.messages) log.append(el('p', { data: { testid: 'chat-message', messageId: message.id } }, message.content));
        const input = el('textarea', { class: 'egd-codex-input', data: { focusKey: 'composer', threadId: activeThread.id } });
        input.value = old?.dataset.threadId === activeThread.id ? old.value : state.codex.threadDrafts[activeThread.id] || '';
        input._egdHand = () => { body._measured = (body._measured || 0) + 1; };
        conversation.append(log, el('div', { class: 'egd-codex-footer' },
          ${own ? line("              typeof mountAgentReminderCard === 'function'") : ''}
          input));
        body.append(conversation);
        ${line("      if (typeof settleAgentTalkSearch === 'function')")}
        ${own ? line("      if (typeof settleAgentReminders === 'function')") : ''}
        restoreChatFocus(body, focus);
      };
      draws.add(draw); draw();
      return { draw, pressed: onDocumentMouseDown, rolled: ev => { ${own ? line("      if (ev.type === 'wheel' && !ev.ctrlKey && !ev.metaKey && ev.target?.closest?.('.egd-codex-reminder-panel')) return;") : ''}
        closeFloatingMenus(); }, over() { draws.delete(draw); ${section("      if (typeof agentList !== 'undefined') agentList?.dispose();", '      composerViewport.dispose();')} } };
    }`,
    `({ mount, hear, bridge, emits: () => emits, boardNotice, ${own ? 'bridgeAgentRemindersField, askAgentReminder, agentRemindersAgain, store: () => agentReminderDesk' : ''} })`,
  ].join('\n'), sandbox, { filename: 'surface' })
  if (own) Object.assign(codex, plain(surface.bridgeAgentRemindersField({ capabilities })))
  hear = event => surface.hear(event)
  const body = el('div', { class: 'egd-hud-body' })
  page.body.append(body)
  const view = surface.mount(body, 'hud')
  await settled()
  const d = { b, page, body, view, codex, state, surface, sandbox, asked, opened, history, hooks, notices, projectRoom, projectId, el, timers, bridge: surface.bridge, room: id => codex.threads.find(thread => thread.id === id),
    all: (id, root = body) => root.querySelectorAll(`[data-testid="chat-agent-reminder-${id}"]`), at: (id, root = body) => d.all(id, root)[0] ?? null, says: (id, root = body) => d.at(id, root)?.textContent ?? null,
    input: () => body.querySelector('.egd-codex-input'), focus: () => page.activeElement?.dataset?.focusKey ?? page.activeElement?.getAttribute('class'), notice: () => page.getElementById('egd-board-notice'),
    posts: () => asked.filter(([method]) => method === 'POST').map(([, pathname, sent]) => [pathname.replace('/chat/reminders', ''), sent]),
    /** The message `id` of the open talk went out. */
    async said(words = ASKS, id = 'm1', over = codex.activeThreadId) { await surface.askAgentReminder(over, words, `req-${id}`); await settled() },
    async press(id, root = body, nth = 0) { const node = d.all(id, root)[nth]; assert.ok(node, `no button to press: ${id}`); node.focus(); send(node, 'click'); await settled() },
    async type(value, root = body) { const field = d.at('field', root); field.focus(); field.value = value; send(field, 'keydown', { key: 'Enter' }); await settled() },
    async kept(words = ASKS, id = 'm1') { await d.said(words, id); await d.press('confirm'); return d.waiting().at(-1) },
    waiting: (agentId = b.rig.jian) => AgentReminderState.agentPendingReminders(surface.store()?.state, agentId),
    async until(time) { await b.until(time); await settled() },
    /** The events come on a line of their own, and here it is slower than the answers. What it holds is heard with the call this gives back. */
    lateEvents() { const { hear: now } = surface, late = []; surface.hear = event => late.push(event); return async () => { surface.hear = now; for (const event of late.splice(0)) now(event); await settled() } },
    /** The next calls to `pathname` stay on their way, `when` they leave or have been answered: gives the ends of them, first one first. */
    holds(pathname, when = 'before') { const ends = []; hooks[when] = path => (path === pathname ? new Promise((resolve, reject) => { ends.push(error => (error ? reject(error) : resolve())) }) : null); return ends },
    /** A press while a call is on its way. */
    push(id, nth = 0, root = body) { const node = d.all(id, root)[nth]; assert.ok(node, `no button to press: ${id}`); node.focus(); send(node, 'click') },
    /** The second Chat card on the Desk. */
    card(room) { const card = el('div', { id: 'card-2', class: 'egd-chat-card' }), its = el('div', { class: 'egd-chat-card-body' }); Object.assign(card, { _chatRoom: room }); its._egdCard = card; card.append(its); page.body.append(card); return { card, body: its, view: surface.mount(its, 'canvas') } } }
  return d
}
const seoulTime = at => AgentReminderState.reminderFieldValue(at)

// ---- (a) switched off

test('꺼져 있으면: 부탁하는 말을 보내도, 다른 창에서 잡힌 약속이 와도, 부르는 것도 그리는 것도 없다', async t => {
  for (const capabilities of [{}, { agentReminders: 'true' }, { agentReminders: false }]) for (const steps of ['multi', 'lists', 'none']) {
    const before = await desk(t, { own: false, steps }), d = await desk(t, { capabilities, steps }), html = d.body.html, { threads } = d.codex, emits = d.surface.emits()
    assert.deepEqual([Object.hasOwn(d.codex, 'agentRemindersUi'), html], [false, before.body.html.replaceAll(before.projectId, d.projectId).replaceAll(before.b.rig.jian, d.b.rig.jian)], '이 걸음이 없던 때와 글자 하나 다르지 않다')
    await d.said()
    const { reminder } = await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE, summary: '계약서 확인' })
    await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE, summary: '도면 보기' })
    await d.b.ask('POST', `/chat/reminders/${reminder.reminderId}/cancel`, {})
    await d.until(NINE)
    d.surface.agentRemindersAgain()
    d.view.pressed({ target: d.input(), button: 0 })
    assert.deepEqual(d.b.heard.map(event => event.type), ['agent.reminder.created', 'agent.reminder.created', 'agent.reminder.cancelled', 'agent.reminder.fired'], '브리지는 말했다')
    assert.deepEqual([d.asked, d.surface.store(), d.body.html, d.codex.threads === threads, d.surface.emits(), d.notices, d.notice()], [[], null, html, true, emits, [], null])
    d.view.draw()
    d.bridge.selectThread('room-seoyeon'); d.bridge.setHudView('list'); d.bridge.deleteThread('room-1')
    assert.deepEqual([d.asked, d.surface.store()], [[], null])
  }
})

test('켜져 있다가 꺼지면 남는 것이 없고, 다시 켜면 처음부터 읽는다', async t => {
  const d = await desk(t)
  await d.kept()
  assert.equal(d.says('chip'), '약속 1')
  Object.assign(d.codex, plain(d.surface.bridgeAgentRemindersField({ capabilities: {} })))
  assert.deepEqual([d.codex.agentRemindersUi, d.surface.store()], [false, null])
  const calls = d.asked.length
  d.view.draw()
  assert.doesNotMatch(d.body.html, /reminder/)
  await d.said(); await d.until(NINE)
  assert.deepEqual([d.asked.length, d.surface.store(), d.notice()], [calls, null, null])
  Object.assign(d.codex, plain(d.surface.bridgeAgentRemindersField({ capabilities: { agentReminders: true } })))
  d.view.draw(); await settled()
  assert.deepEqual([d.asked.at(-1).slice(0, 2), d.at('chip')], [['GET', `/chat/reminders?agentId=${d.b.rig.jian}&status=pending`], null], '그사이 말한 것은 기다리지 않는다')
})

// ---- (b) asked, kept, seen, moved, called off

test('부탁하는 말이면 입력창 위에서 묻고, 눌러야 잡히며, 머리말에 약속 1이 선다', async t => {
  const d = await desk(t)
  assert.deepEqual(d.asked, [['GET', `/chat/reminders?agentId=${d.b.rig.jian}&status=pending`, undefined]], '그 Agent의 약속을 한 번 읽는다')
  assert.equal(d.at('chip'), null, '0건이면 칩이 없다')
  assert.equal(d.body.querySelector('.egd-codex-reminder-bar'), null)
  await d.said('안녕, 견적서 고마워')
  await d.said('30일이 마감이에요')
  assert.equal(d.at('card'), null)

  d.input().value = '다음 말'; d.input().focus()
  await d.said()
  assert.deepEqual([d.at('card').dataset.state, d.says('detail'), d.at('card').querySelectorAll('button').map(node => node.textContent)], ['asking', '12월 30일 오전 9:00 · 계약서 확인', ['그날로 잡기', '다른 때로', '안 잡기']])
  assert.deepEqual([d.page.activeElement, d.input().value, d.body.querySelector('.egd-codex-footer').children[0].contains(d.at('card'))], [d.input(), '다음 말', true], '쓰던 말과 자리는 그대로다')
  assert.deepEqual([d.posts().map(([route]) => route), d.b.heard], [['/propose', '/propose', '/propose'], []], '묻는 것만으로는 잡히지 않는다')
  assert.deepEqual(d.posts().at(-1)[1], { text: ASKS, now: NOW, tzOffsetMin: -540 })

  let saving = null
  d.hooks.before = () => { saving = [d.at('card').dataset.state, d.at('card').querySelectorAll('button:not([disabled])').length, d.focus()] }
  await d.press('confirm')
  assert.deepEqual(saving, ['saving', 0, 'agent-reminder-card'], '누르고 있는 자판이 다음 단추로 넘어가지 않는다')
  assert.deepEqual(d.posts().at(-1), ['', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE, tzOffsetMin: -540, summary: '계약서 확인', sourceMessageId: 'lm-m1' }])
  assert.deepEqual([d.says('saved'), d.says('chip'), d.at('chip').getAttribute('aria-label')], ['12월 30일 오전 9:00에 지안이 다시 말씀드릴게요.', '약속 1', '잡아 둔 약속 1개'])
  assert.ok(d.body.querySelector('.egd-codex-conversation-hud-head').classList.contains('egd-codex-reminder-bar'))
  await d.press('dismiss')
  assert.deepEqual([d.at('card'), d.page.activeElement, d.says('chip')], [null, d.input(), '약속 1'])
  assert.ok(d.body._measured > 0, '입력창이 높이를 다시 잰다')
})

test('안 잡기: 아무것도 보내지 않고 사라진다. 알아듣지 못한 때는 까닭만 말한다', async t => {
  const d = await desk(t)
  await d.said()
  await d.press('dismiss')
  assert.deepEqual([d.at('card'), d.page.activeElement, d.posts().length], [null, d.input(), 1])
  await d.said('나중에 알려 줘')
  assert.deepEqual([d.at('card').dataset.state, d.at('card').querySelectorAll('button').map(node => node.textContent), d.at('confirm')], ['notice', ['닫기'], null])
  await d.said('고마워요')
  assert.equal(d.at('card'), null, '말만 하던 카드는 다음 말이 나가면 물러난다')
  await d.said()
  await d.said('고마워요')
  assert.equal(d.at('card').dataset.state, 'asking', '묻고 있던 카드는 기다린다')
  await d.said('31일 오전 10시에 도면 보라고 말해 줘')
  assert.match(d.says('detail'), /^12월 31일 오전 10:00/, '새 부탁이 앞의 것을 대신한다')
  d.hooks.before = () => { throw new Error('offline') }
  await d.said()
  assert.deepEqual([d.notice(), d.notices.at(-1)[0]], [null, 'console'], '읽어 보지 못한 것은 대화를 막지 않는다')
})

test('다른 때로: 고른 때로 잡는다. 비었거나 지난 때면 그 자리에서 말하고, 고른 값은 남는다', async t => {
  const d = await desk(t)
  await d.said()
  await d.press('other')
  assert.deepEqual([d.at('card').dataset.state, d.at('field').value, d.focus(), d.at('confirm')], ['other', '2026-12-30T09:00', 'agent-reminder-field-card', null])
  const posts = d.posts().length
  await d.type('')
  assert.deepEqual([d.says('error'), d.at('field').getAttribute('aria-invalid')], [text.whenMissing, 'true'])
  await d.type('2026-12-25T09:00')
  assert.deepEqual([d.says('error'), d.at('field').value, d.posts().length], [text.whenPassed, '2026-12-25T09:00', posts], '지난 때는 브리지에 묻지 않는다')
  // The talk is drawn again while another time is being picked.
  d.at('field').value = '2026-12-31T14:30'; d.at('field').focus()
  d.view.draw()
  assert.deepEqual([d.at('field').value, d.focus()], ['2026-12-31T14:30', 'agent-reminder-field-card'], '고르던 때는 대화가 다시 그려져도 남는다')
  await d.press('submit')
  const { dueAt } = d.waiting()[0]
  assert.deepEqual([seoulTime(dueAt), d.says('saved'), d.says('chip')], ['2026-12-31T14:30', '12월 31일 오후 2:30에 지안이 다시 말씀드릴게요.', '약속 1'])

  await d.said('30일 오전 11시에 도면 보라고 말해 줘')
  await d.press('other')
  send(d.at('field'), 'keydown', { key: 'Escape' })
  assert.deepEqual([d.at('card').dataset.state, d.at('field')], ['asking', null], '그대로 두면 처음 물음으로 돌아간다')
})

test('약속 N을 누르면 목록이 머리말 아래에 뜨고, 취소하면 사라지며, 마지막 하나까지 취소하면 칩도 사라진다', async t => {
  const d = await desk(t)
  await d.kept(); await d.kept('31일 오전 10시에 도면 보라고 말해 줘', 'm2')
  await d.press('dismiss')
  const head = d.body.querySelector('.egd-codex-conversation-hud-head'), log = d.body.querySelector('.egd-codex-messages')
  assert.equal(d.at('panel'), null)
  await d.press('chip')
  const panel = d.at('panel'), under = panel.closest('.egd-codex-reminder-under')
  assert.deepEqual([d.at('chip').getAttribute('aria-expanded'), d.at('chip').getAttribute('aria-controls') === panel.id, d.focus()], ['true', true, 'agent-reminder-list'])
  assert.deepEqual([d.all('when').map(node => node.textContent), head.nextElementSibling.classList.contains('egd-codex-agent-projects'), head.nextElementSibling.nextElementSibling === under, log.contains(panel)], [['12월 30일 오전 9:00', '12월 31일 오전 10:00'], true, true, false], '프로젝트 줄 바로 아래, 대화 기록 밖이다')
  assert.deepEqual(d.all('place'), [], '이 대화에서 부탁한 것에는 자리를 적지 않는다')
  await d.press('cancel')
  assert.deepEqual([d.posts().at(-1)[0].endsWith('/cancel'), d.posts().at(-1)[1], d.all('row').length, d.says('chip'), d.focus()], [true, {}, 1, '약속 1', 'agent-reminder-list'])
  await d.press('cancel')
  assert.deepEqual([d.says('empty'), d.at('chip'), d.body.querySelector('.egd-codex-reminder-bar'), (await d.b.ask('GET', '/chat/reminders?status=pending')).reminders], ['잡아 둔 약속이 없어요.', null, null, []])
  send(d.at('panel'), 'keydown', { key: 'Escape' })
  assert.deepEqual([d.at('panel'), d.page.activeElement], [null, d.input()], '칩이 없으면 입력창으로 돌아간다')
})

test('목록은 Esc, 닫기, 칩, 바깥 누름, 바깥 휠로 닫히고 안을 누르거나 굴리면 닫히지 않는다', async t => {
  const d = await desk(t)
  await d.kept()
  const ways = { Esc: () => send(d.at('panel'), 'keydown', { key: 'Escape' }), 닫기: () => d.press('close'), 칩: () => d.press('chip'), 바깥: () => d.view.pressed({ target: d.input(), button: 0 }), 휠: () => d.view.rolled({ type: 'wheel', target: d.input() }), 창닫힘: () => d.view.over() }
  for (const [name, close] of Object.entries(ways)) {
    await d.press('chip')
    d.view.pressed({ target: d.at('cancel'), button: 0 }); d.view.pressed({ target: d.at('chip'), button: 0 }); d.view.rolled({ type: 'wheel', target: d.at('row') })
    assert.ok(d.at('panel'), name)
    await close()
    assert.deepEqual([d.at('panel'), d.at('chip').getAttribute('aria-expanded')], [null, 'false'], name)
    if (['Esc', '닫기'].includes(name)) assert.equal(d.focus(), 'agent-reminder-chip', name)
  }
})

test('시간 변경: 새 때로 먼저 잡고 나서 앞의 것을 취소한다. 같은 때면 아무것도 하지 않는다', async t => {
  const d = await desk(t), old = await d.kept()
  await d.press('chip'); await d.press('change')
  assert.deepEqual([d.at('field').value, d.focus(), d.at('cancel'), d.says('submit')], ['2026-12-30T09:00', `agent-reminder-field-${old.reminderId}`, null, '이때로 바꾸기'])
  const posts = d.posts().length
  await d.press('submit')
  assert.deepEqual([d.at('field'), d.posts().length, d.all('row').length], [null, posts, 1])
  await d.press('change')
  // Something else is kept in another window meanwhile: the time being picked stays.
  d.at('field').value = '2026-12-31T16:00'
  const field = d.at('field')
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' }); await settled()
  assert.deepEqual([d.at('field') === field, field.value, d.says('chip')], [true, '2026-12-31T16:00', '약속 2'])
  await d.press('submit')
  assert.deepEqual(d.posts().slice(posts).map(([route]) => route), ['', `/${old.reminderId}/cancel`], '새 것이 먼저다')
  assert.deepEqual([d.waiting().map(row => [row.summary, seoulTime(row.dueAt)]), d.at('field'), d.at('told')], [[['도면 보기', '2026-12-31T09:00'], ['계약서 확인', '2026-12-31T16:00']], null, null])
  assert.equal(d.waiting()[1].sourceMessageId, 'lm-m1', '부탁한 말은 그대로 이어진다')
})

test('시간을 바꾸는 동안 그 줄은 더 누를 수 없고, 다른 줄에서 고르던 때는 앞의 일이 끝나도 그대로 있다', async t => {
  const d = await desk(t), first = await d.kept(), { reminder: second } = await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' }); await settled()
  const row = given => d.all('row').find(node => node.dataset.reminderId === given.reminderId), buttons = given => row(given).querySelectorAll('button').map(node => [node.textContent, node.disabled])
  await d.press('chip'); d.push('change')
  d.at('field').value = '2027-01-02T10:00'
  const posts = d.posts().length, ends = d.holds('/chat/reminders')
  d.push('submit')
  assert.deepEqual([d.at('field').disabled, ends.length], [true, 1])
  d.push('change') // of the other one: the first line has its form in place of the buttons
  assert.deepEqual([buttons(first), row(first).getAttribute('aria-busy'), d.at('field').getAttribute('data-focus-key')], [[['시간 변경', true], ['취소', true]], 'true', `agent-reminder-field-${second.reminderId}`])
  const field = d.at('field')
  field.value = '2027-01-05T15:00'
  ends[0]()
  await settled()
  assert.deepEqual([d.at('field') === field, field.value, d.says('told'), d.notice()], [true, '2027-01-05T15:00', null, null], '고르던 때는 그대로다')
  assert.deepEqual([d.posts().slice(posts).map(([route]) => route), d.waiting().map(one => [one.summary, seoulTime(one.dueAt)])], [['', `/${first.reminderId}/cancel`], [['도면 보기', '2026-12-31T09:00'], ['계약서 확인', '2027-01-02T10:00']]], '새 약속은 하나다')
  // What the list still shows of the first one is over: a press there leaves the time being picked alone.
  d.push('submit')
  ends[1]()
  await settled()
  assert.deepEqual([d.at('field'), d.waiting().map(one => [one.summary, seoulTime(one.dueAt)]), d.all('row').length, d.surface.store().cancelling.size], [null, [['계약서 확인', '2027-01-02T10:00'], ['도면 보기', '2027-01-05T15:00']], 2, 0])
})

test('다른 줄에서 때를 고르는 동안 앞의 일이 잘못되면 한 줄로 알리고, 고르던 때는 남는다', async t => {
  for (const [route, words, count] of [['/chat/reminders', text.notMoved('계약서 확인'), 2], ['cancel', text.bothStand, 3]]) {
    const d = await desk(t), first = await d.kept()
    await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' }); await settled()
    await d.press('chip'); d.push('change')
    d.at('field').value = '2027-01-02T10:00'
    const ends = d.holds(route === 'cancel' ? `/chat/reminders/${first.reminderId}/cancel` : route)
    d.push('submit')
    await comes(() => ends.length, 'the call that is held')
    d.push('change')
    const field = d.at('field')
    field.value = '2027-01-05T15:00'
    ends[0](new Error('offline'))
    await settled()
    assert.deepEqual([d.at('field') === field, field.value, d.notice()?.firstChild.textContent, d.waiting().length], [true, '2027-01-05T15:00', words, count], route)
    d.hooks.before = null
    await d.press('leave')
    assert.ok(d.all('cancel').every(node => !node.disabled), '실패한 뒤에는 다시 누를 수 있다')
  }
  // The same for one that could not be called off.
  const d = await desk(t)
  await d.kept()
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' }); await settled()
  await d.press('chip'); d.push('change', 1)
  d.hooks.before = () => { throw new Error('offline') }
  await d.press('cancel')
  assert.deepEqual([d.notice()?.firstChild.textContent, d.at('field') !== null], [text.cancelFailed.other, true])
})

test('같은 약속을 두 카드에서 함께 바꾸어도 새 약속은 하나다', async t => {
  const d = await desk(t), first = await d.kept(), other = d.card({ id: d.projectRoom, view: 'conversation' })
  for (const root of [d.body, other.body]) { await d.press('chip', root); await d.press('change', root) }
  const posts = d.posts().length, ends = d.holds('/chat/reminders')
  for (const [root, value] of [[d.body, '2027-01-02T10:00'], [other.body, '2027-01-03T11:00']]) { d.at('field', root).value = value; d.push('submit', 0, root) }
  assert.deepEqual([ends.length, d.at('field', other.body), d.all('cancel', other.body).map(node => node.disabled)], [1, null, [true]])
  ends[0]()
  await settled()
  assert.deepEqual([d.posts().slice(posts).map(([route]) => route), d.waiting().map(row => seoulTime(row.dueAt))], [['', `/${first.reminderId}/cancel`], ['2027-01-02T10:00']])
  assert.deepEqual([d.body, other.body].map(root => d.all('when', root).map(node => node.textContent)), [['2027년 1월 2일 오전 10:00'], ['2027년 1월 2일 오전 10:00']])
  // On the second card the time of another one is being picked, so its list still shows the buttons of the one that is on its way.
  const { reminder: second } = await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE, summary: '도면 보기' }); await settled()
  await d.press('change', other.body, 0); d.at('field', other.body).value = '2027-01-05T15:00'
  await d.press('change', d.body, 1); d.at('field').value = '2027-01-04T12:00'
  d.push('submit')
  const field = d.at('field', other.body), calls = d.posts().length
  for (const id of ['change', 'cancel']) { assert.equal(d.at(id, other.body).disabled, false); d.push(id, 0, other.body) }
  assert.deepEqual([d.at('field', other.body) === field, field.value, d.posts().length, ends.length], [true, '2027-01-05T15:00', calls, 2])
  ends[1]()
  await settled()
  assert.deepEqual([d.waiting().map(row => seoulTime(row.dueAt)), d.waiting()[0].reminderId], [['2026-12-30T09:00', '2027-01-04T12:00'], second.reminderId])
})

test('취소나 시간 변경의 답이 소식보다 먼저 와도, 옛 때에 말씀드리겠다던 카드는 남지 않는다', async t => {
  for (const [does, left] of [[d => d.press('cancel'), []], [async d => { await d.press('change'); await d.type('2026-12-31T16:00') }, ['2026-12-31T16:00']]]) {
    const d = await desk(t), heard = d.lateEvents(), looks = () => [d.at('card'), d.says('chip'), d.waiting().map(row => seoulTime(row.dueAt))]
    await d.kept()
    assert.equal(d.at('card').dataset.state, 'saved')
    await d.press('chip'); await does(d)
    const now = [null, left.length ? '약속 1' : null, left]
    assert.deepEqual(looks(), now)
    d.view.draw()
    assert.deepEqual(looks(), now)
    await heard()
    assert.deepEqual(looks(), now)
  }
  // Called off in another window, and that is heard before the answer that it was kept.
  const d = await desk(t)
  await d.said()
  d.hooks.after = async pathname => { if (pathname !== '/chat/reminders') return; d.hooks.after = null; await d.b.ask('POST', `/chat/reminders/${d.b.heard.at(-1).reminder.reminderId}/cancel`, {}) }
  await d.press('confirm')
  assert.deepEqual([d.b.heard.map(event => event.type), d.at('card'), d.at('chip')], [['agent.reminder.created', 'agent.reminder.cancelled'], null, null])
})

test('시간 변경이 막히면 앞의 약속이 그대로 남고, 앞의 것을 취소하지 못하면 둘 다 서 있다고 말한다', async t => {
  const d = await desk(t), old = await d.kept()
  await d.press('chip'); await d.press('change')
  d.hooks.before = pathname => { if (pathname === '/chat/reminders') throw new Error('offline') }
  await d.type('2026-12-31T16:00')
  assert.deepEqual([d.says('error'), d.at('field').value, d.waiting().map(row => row.reminderId)], [text.failed.other, '2026-12-31T16:00', [old.reminderId]])
  d.hooks.before = pathname => { if (pathname.endsWith('/cancel')) throw new Error('offline') }
  await d.press('submit')
  assert.deepEqual([d.says('told'), d.all('row').length, d.at('field')], [text.bothStand, 2, null])
  // It was said while its new time was being picked: there is nothing to call off, and the new one stands.
  d.hooks.before = null
  await d.press('cancel', d.body, 0)
  await d.press('change')
  d.hooks.before = pathname => { if (pathname === '/chat/reminders') throw new Error('offline') }
  d.at('field').value = '2027-01-02T09:00'
  const gone = d.press('submit')
  d.bridge.selectThread('room-seoyeon')
  await gone
  assert.equal(d.notice().firstChild.textContent, text.notMoved('계약서 확인'), '떠난 뒤라도 바꾸지 못했다고 알린다')
})

test('다른 방에서 부탁한 약속도 같은 목록에 서고, 그 대화로 갈 수 있다', async t => {
  const d = await desk(t)
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: d.projectRoom, dueAt: NINE, summary: '제어반 도면', sourceMessageId: 'lm-m2' })
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.seoyeon, clientThreadId: 'room-seoyeon', dueAt: NINE, summary: '남의 약속' }); await settled()
  assert.equal(d.says('chip'), '약속 1', '다른 Agent의 것은 세지 않는다')
  await d.press('chip')
  assert.deepEqual([d.says('place'), d.says('open')], ['하늘테크 제어반', '그 대화로'])
  await d.press('open')
  assert.deepEqual([d.opened, plain(d.codex.revealMessage), d.codex.activeThreadId, d.at('panel')], [[d.projectRoom], { threadId: d.projectRoom, messageId: 'm2' }, d.projectRoom, null])
  for (const run of d.timers.splice(0)) run()
  assert.equal(d.codex.revealMessage, null)
})

// ---- (c) what the bridge tells

test('때가 되면: 열린 대화에는 말이 한 번 들어가고, 쓰던 글과 자리, 열린 것은 그대로다', async t => {
  const d = await desk(t), row = await d.kept()
  await d.press('dismiss')
  d.input().value = '쓰던 말'; d.input().focus()
  const focused = d.page.focused.length
  await d.until(row.dueAt)
  const { messages, unreadCount } = d.room('room-1')
  assert.deepEqual([messages.at(-1).content, messages.at(-1).phase, messages.at(-1).localMessageId, unreadCount], ['약속하신 시간이 되었어요. 계약서 확인', 'reminder', `reminder:${row.reminderId}`, 0])
  assert.deepEqual([d.at('chip'), d.notice(), d.input().value, d.page.activeElement === d.input(), d.opened, d.codex.activeThreadId], [null, null, '쓰던 말', true, [], 'room-1'])
  assert.ok(d.page.focused.slice(focused).every(node => node.dataset.focusKey === 'composer'), '자리를 가져가지 않는다')
  const { threads } = d.codex, html = d.body.html, draws = d.body._draws
  for (const event of [...d.b.heard, ...d.b.heard]) d.surface.hear(event)
  assert.deepEqual([d.codex.threads === threads, d.body.html === html, d.body._draws, d.notice()], [true, true, draws, null], '늦게 또 온 소식은 아무것도 바꾸지 않는다')
})

test('보고 있지 않은 대화의 말은 그 방에 넣고, 안 읽은 수와 조용한 한 줄로만 알린다', async t => {
  const d = await desk(t)
  await d.kept()
  d.bridge.selectThread('room-seoyeon')
  d.input().value = '서연에게 쓰던 말'; d.input().focus()
  await d.until(NINE)
  assert.deepEqual([d.room('room-1').messages.at(-1).content, d.room('room-1').unreadCount, d.codex.activeThreadId], ['약속하신 시간이 되었어요. 계약서 확인', 1, 'room-seoyeon'])
  assert.deepEqual([d.notice().childNodes[0].textContent, d.notice().children[0].textContent, d.notice().getAttribute('role')], ['지안이 약속하신 이야기를 남겼어요.', '그 대화로', 'status'])
  assert.deepEqual([d.page.activeElement === d.input(), d.input().value, d.opened], [true, '서연에게 쓰던 말', []])
  send(d.notice().children[0], 'click')
  assert.deepEqual([d.opened, d.codex.activeThreadId, d.room('room-1').unreadCount, d.notice(), d.codex.revealMessage.messageId], [['room-1'], 'room-1', 0, null, d.room('room-1').messages.at(-1).id])
})

test('닫을 때까지 남는 안내는 덮지 않고, 목록을 보고 있거나 채팅을 접어 두었으면 보지 않은 것으로 센다', async t => {
  for (const away of [d => d.bridge.setHudView('list'), d => { d.state.hudOpen = false }]) {
    const d = await desk(t)
    await d.kept()
    away(d)
    d.surface.boardNotice('저장하지 못했습니다.')
    await d.until(NINE)
    assert.deepEqual([d.notice().firstChild.textContent, d.room('room-1').unreadCount], ['저장하지 못했습니다.', 1])
  }
})

test('같은 Agent의 다른 방에서 한 말은, 그 대화를 보고 있으면 안 읽음으로 세지 않고 한 줄로 알린다', async t => {
  const d = await desk(t)
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: d.projectRoom, dueAt: NINE, summary: '제어반 도면' })
  await d.until(NINE)
  assert.deepEqual([d.room(d.projectRoom).messages.at(-1).content, d.room(d.projectRoom).unreadCount, d.notice()?.firstChild.textContent], ['약속하신 시간이 되었어요. 제어반 도면', 0, '지안이 약속하신 이야기를 남겼어요.'])
  const apart = await desk(t, { steps: 'none' })
  await apart.b.ask('POST', '/chat/reminders', { agentId: apart.b.rig.jian, clientThreadId: apart.projectRoom, dueAt: NINE, summary: '제어반 도면' })
  await apart.until(NINE)
  assert.equal(apart.room(apart.projectRoom).unreadCount, 1, '방마다 따로 보는 화면에서는 다른 대화다')
})

test('그 방이 목록이나 접힌 자리에만 있으면, 거기서 한 말은 보고 있는 것으로 치지 않고 한 줄로 알린다', async t => {
  const said = async d => { await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: d.projectRoom, dueAt: NINE, summary: '제어반 도면' }); await d.until(NINE); return d.notice()?.firstChild.textContent ?? null }, told = '지안이 약속하신 이야기를 남겼어요.'
  const listed = await desk(t)
  listed.card({ id: listed.projectRoom, view: 'list' })
  assert.equal(await said(listed), told, '다른 카드가 그 방을 골라 둔 채 목록을 보인다')
  for (const [shown, words] of [[false, told], [true, null]]) {
    const d = await desk(t), { card } = d.card({ id: d.projectRoom, view: 'conversation' })
    d.sandbox.sideDockInstance = { isPinned: node => node === card, isVisible: () => shown, activeEntry: () => ({ card }) }
    assert.equal(await said(d), words, shown ? '옆에 펼쳐져 있다' : '옆 자리가 접혀 있다')
  }
  const away = await desk(t)
  away.bridge.selectThread(away.projectRoom); away.bridge.setHudView('list')
  away.card({ id: 'room-1', view: 'conversation' })
  assert.deepEqual([await said(away), away.room(away.projectRoom).unreadCount], [told, 0], '서랍은 목록이고, 같은 Agent의 다른 방이 카드에 열려 있다')
})

test('아직 읽지 않은 대화에는 말만 따로 넣지 않는다', async t => {
  const d = await desk(t), row = await d.kept()
  d.codex.threads = d.codex.threads.map(room => (room.id === 'room-1' ? { ...room, messages: [], conversationId: 'conv-1' } : room))
  await d.until(row.dueAt)
  assert.deepEqual([d.room('room-1').messages, d.history], [[], ['room-1']], '저장된 대화를 읽으면 그 안에 있다')
  assert.equal(d.room('room-1').unreadCount, 0)
})

test('다른 창에서 취소하거나 잡으면 칩과 목록이 따라가고, 대화는 다시 그리지 않는다', async t => {
  const d = await desk(t), row = await d.kept()
  await d.press('chip')
  const draws = d.body._draws, emits = d.surface.emits(), input = d.input()
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' }); await settled()
  assert.deepEqual([d.says('chip'), d.all('row').length, d.at('card').dataset.state], ['약속 2', 2, 'saved'])
  await d.b.ask('POST', `/chat/reminders/${row.reminderId}/cancel`, {}); await settled()
  assert.deepEqual([d.says('chip'), d.all('summary').map(node => node.textContent), d.at('card')], ['약속 1', ['도면 보기'], null], '취소된 약속을 말씀드리겠다던 카드도 물러난다')
  assert.deepEqual([d.body._draws, d.surface.emits(), d.input() === input, d.notice()], [draws, emits, true, null])
})

test('이미 끝난 약속을 취소하면 까닭을 말하고 브리지의 목록을 다시 읽는다. 뒤늦게 온 말도 놓치지 않는다', async t => {
  const d = await desk(t), row = await d.kept()
  await d.press('chip')
  const { hear } = d.surface, late = []
  d.surface.hear = event => late.push(event) // the line of the events is slower than the answer
  await d.b.until(row.dueAt); await settled()
  assert.deepEqual([late.map(event => event.type), d.all('row').length], [['agent.reminder.fired'], 1])
  await d.press('cancel')
  assert.deepEqual([d.says('error'), d.all('row').length, d.at('chip'), d.asked.at(-1)[0]], [text.cancelFailed.REMINDER_NOT_PENDING, 0, null, 'GET'])
  d.surface.hear = hear
  hear(late[0])
  assert.equal(d.room('room-1').messages.at(-1).content, '약속하신 시간이 되었어요. 계약서 확인')
})

test('다시 이어지면 그사이의 일을 읽고, 읽지 못했으면 조금 뒤에 다시 읽는다', async t => {
  const d = await desk(t), reads = () => d.asked.filter(([method]) => method === 'GET').length
  d.view.draw(); await settled()
  assert.equal(reads(), 1, '한 번 이어진 동안 한 번')
  await d.kept()
  const { hear } = d.surface
  d.surface.hear = () => {}
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: 'room-1', dueAt: NINE + DAY, summary: '도면 보기' })
  d.surface.hear = hear
  d.hooks.before = () => { throw new Error('offline') }
  d.surface.agentRemindersAgain(); d.view.draw(); await settled()
  d.view.draw(); await settled()
  assert.deepEqual([reads(), d.says('chip')], [2, '약속 1'])
  d.hooks.before = null
  await d.b.until(NOW + MINUTE)
  d.view.draw(); await settled()
  assert.deepEqual([reads(), d.says('chip')], [3, '약속 2'])
  d.codex.connected = false
  d.surface.agentRemindersAgain(); d.view.draw(); await settled()
  assert.equal(reads(), 3, '끊긴 동안에는 묻지 않는다')
})

// ---- (d) another talk, and one that is gone

test('다른 대화나 목록으로 옮기면 카드와 목록이 따라가지 않고, 뒤늦은 답은 버린다', async t => {
  for (const leave of [d => d.bridge.selectThread('room-seoyeon'), d => d.bridge.setHudView('list'), d => d.bridge.detachBoardThread()]) {
    const d = await desk(t)
    await d.kept(); await d.press('chip')
    leave(d)
    assert.deepEqual([d.at('panel'), d.at('card'), d.surface.store().cards.size, d.surface.store().lists.size], [null, null, 0, 0])
    d.bridge.selectThread('room-1'); d.bridge.setHudView('conversation')
    assert.deepEqual([d.at('panel'), d.at('card'), d.says('chip')], [null, null, '약속 1'], '돌아와도 칩만 있다')
    d.hooks.after = () => leave(d)
    await d.said()
    d.hooks.after = null
    d.bridge.selectThread('room-1'); d.bridge.setHudView('conversation')
    assert.equal(d.at('card'), null, '떠난 뒤 온 물음은 나중에 튀어나오지 않는다')
  }
})

test('대화가 그려져 있지 않은 동안 옮겨 다녀도, 돌아왔을 때 앞의 카드가 다시 나오지 않는다', async t => {
  const d = await desk(t)
  await d.said()
  d.view.over()
  d.bridge.selectThread('room-seoyeon'); d.bridge.selectThread('room-1')
  assert.equal(d.surface.store().cards.size, 0)
})

test('떠났다 돌아오면, 떠나기 전에 읽던 말의 물음은 늦게 와도 뜨지 않고 새로 한 말의 물음만 뜬다', async t => {
  for (const again of [false, true]) {
    const d = await desk(t), ends = d.holds('/chat/reminders/propose')
    void d.surface.askAgentReminder('room-1', ASKS, 'req-m1')
    d.bridge.selectThread('room-seoyeon'); d.bridge.selectThread('room-1')
    if (again) void d.surface.askAgentReminder('room-1', '31일에 도면 확인 다시 말해 줘', 'req-m9')
    // The first is answered first.
    let answered = false
    d.hooks.after = () => { d.hooks.after = null; answered = true }
    ends[0]()
    await comes(() => answered, 'the first answer')
    for (let turn = 0; turn < 5; turn += 1) await new Promise(resolve => setImmediate(resolve))
    assert.equal(d.says('detail'), null)
    ends[1]?.()
    await settled()
    assert.equal(d.says('detail'), again ? '12월 31일 오전 9:00 · 도면 확인' : null)
  }
})

test('한 Agent의 다른 방으로 옮기면 카드는 물러나고 칩은 남는다. 다른 Agent의 대화에는 그 Agent의 것만 선다', async t => {
  const d = await desk(t)
  await d.kept()
  d.bridge.selectThread(d.projectRoom)
  assert.deepEqual([d.at('card'), d.says('chip')], [null, '약속 1'])
  d.bridge.selectThread('room-seoyeon'); await settled()
  assert.deepEqual([d.at('chip'), d.asked.at(-1)[1]], [null, `/chat/reminders?agentId=${d.b.rig.seoyeon}&status=pending`])
})

test('저장하는 사이에 옮겼는데 잡지 못했으면 무엇을 못 잡았는지 알린다', async t => {
  const d = await desk(t)
  await d.said()
  d.hooks.before = () => { throw new Error('offline') }
  const going = d.press('confirm')
  d.bridge.selectThread('room-seoyeon')
  await going
  assert.equal(d.notice().firstChild.textContent, text.lost('계약서 확인'))
  assert.equal(d.at('card'), null)
})

test('대화를 지우면 그 방의 약속과 카드가 함께 사라지고, 뒤에 오는 취소 소식은 조용하다', async t => {
  const d = await desk(t)
  await d.b.ask('POST', '/chat/reminders', { agentId: d.b.rig.jian, clientThreadId: d.projectRoom, dueAt: NINE, summary: '제어반 도면' })
  await d.kept(); await d.press('chip')
  assert.equal(d.says('chip'), '약속 2')
  d.bridge.deleteThread('room-1', { confirmed: true })
  const own = d.surface.store()
  assert.deepEqual([[...own.state.pending.keys()], own.cards.size, own.lists.size, d.at('panel')], [[d.projectRoom], 0, 0, null])
  for (const row of (await d.b.ask('GET', '/chat/reminders?clientThreadId=room-1&status=pending')).reminders) await d.b.ask('POST', `/chat/reminders/${row.reminderId}/cancel`, {})
  await settled()
  assert.deepEqual([d.notice().firstChild.textContent, [...own.state.pending.keys()]], ['대화방을 삭제했습니다.', [d.projectRoom]], '지웠다는 말만 있다')
})

test('잡거나 바꾸는 사이에 대화를 지우면, 늦은 답과 소식이 그 방의 약속을 되살리지 않고 지웠다는 말도 덮지 않는다', async t => {
  const deleted = '대화방을 삭제했습니다.'
  for (const moves of [false, true]) for (const fails of [false, true]) {
    const d = await desk(t), looks = () => [d.notice()?.firstChild.textContent, d.says('chip') ?? d.says('told'), d.waiting().length]
    if (moves) { await d.kept(); d.bridge.selectThread(d.projectRoom); await d.press('chip'); await d.press('change'); d.at('field').value = '2026-12-31T16:00' } else await d.said()
    const heard = d.lateEvents(), ends = d.holds('/chat/reminders', fails ? 'before' : 'after')
    d.push(moves ? 'submit' : 'confirm')
    await comes(() => ends.length, 'the call that is held')
    d.bridge.deleteThread('room-1', { confirmed: true })
    assert.deepEqual(looks(), [deleted, null, 0])
    ends[0](fails ? Object.assign(new Error('gone'), { code: 'CONVERSATION_NOT_FOUND' }) : null)
    await settled()
    assert.deepEqual(looks(), [deleted, null, 0], `${moves} ${fails}`)
    d.hooks.after = null; d.hooks.before = null
    await heard()
    // The bridge has not forgotten the room yet, and is asked for all that waits.
    d.surface.agentRemindersAgain(); if (!moves) d.bridge.selectThread(d.projectRoom); d.view.draw(); await settled()
    assert.deepEqual(looks(), [deleted, null, 0], `${moves} ${fails}`)
  }
})

// ---- (e) beside the steps before it

test('찾기, 프로젝트 줄과 함께 선다: 칩은 찾기 앞에, 목록은 둘 아래에, 찾기가 열려 있어도 그 위에 뜬다', async t => {
  for (const steps of ['multi', 'lists', 'none']) {
    const d = await desk(t, { steps })
    await d.kept()
    const head = d.body.querySelector('.egd-codex-conversation-hud-head'), order = head.children.map(node => node.className.split(' ')[0])
    assert.deepEqual(order.slice(order.indexOf('egd-codex-engine-chip') + 1), ['egd-codex-reminder-at-head', ...(steps === 'multi' ? ['egd-codex-talk-search-toggle'] : []), 'egd-codex-conversation-menu-trigger'], steps)
    assert.deepEqual([head.classList.contains('egd-codex-talk-search-head'), head.classList.contains('egd-codex-reminder-bar')], [steps === 'multi', true])
    if (steps === 'multi') send(d.body.querySelector('.egd-codex-talk-search-toggle'), 'click')
    await d.press('chip')
    const rows = d.body.querySelector('.egd-codex-conversation-pane').children.map(node => node.className.split(' ')[0])
    assert.deepEqual(rows, ['egd-codex-conversation-hud-head', ...(steps === 'none' ? [] : ['egd-codex-agent-projects']), 'egd-codex-reminder-under', ...(steps === 'multi' ? ['egd-codex-talk-search-panel'] : []), 'egd-codex-messages', 'egd-codex-footer'], steps)
    // What was asked in the room of a project goes there, with its project only while Agents have projects: without them the bridge knows of none and would refuse it.
    d.bridge.selectThread(d.projectRoom)
    await d.said('30일에 도면 확인 다시 말해 줘', 'm2')
    await d.press('confirm')
    assert.deepEqual([Object.hasOwn(d.posts().at(-1)[1], 'projectId'), d.at('card').dataset.state], [steps !== 'none', 'saved'], steps)
  }
})

test('Chat 카드가 둘이면 목록은 연 카드에만 뜨고, 닫힌 카드의 것은 남지 않는다', async t => {
  const d = await desk(t), { el, page } = d
  await d.kept()
  const card = el('div', { id: 'card-2', class: 'egd-chat-card' }), other = el('div', { class: 'egd-chat-card-body' })
  Object.assign(card, { _chatRoom: { id: d.projectRoom, view: 'conversation' } }); other._egdCard = card
  card.append(other); page.body.append(card)
  const view = d.surface.mount(other, 'canvas')
  assert.deepEqual([d.says('chip'), d.says('chip', other), d.at('card', other)], ['약속 1', '약속 1', null])
  await d.press('chip', other)
  assert.deepEqual([d.at('panel'), d.all('panel', other).length, d.says('place', other)], [null, 1, 'room-1'])
  await d.press('chip')
  assert.notEqual(d.at('panel').id, d.at('panel', other).id)
  await d.until(NINE)
  assert.deepEqual([d.at('chip'), d.at('chip', other), d.room('room-1').unreadCount], [null, null, 0])
  view.over()
  assert.equal(d.surface.store().lists.size, 1)
})

test('목록을 열고 닫을 때마다 그 카드의 작업 중 배지를 다시 맞춘다. 꺼져 있으면 부르지 않는다', async t => {
  const d = await desk(t), { page } = d, second = d.card({ id: d.projectRoom, view: 'conversation' }), seats = []
  await d.kept()
  d.sandbox.agentOnsiteSyncChatBadge = host => seats.push([host === d.body ? 'first' : host === second.body ? 'second' : null, Boolean(d.at('panel', host))])
  const heard = () => seats.splice(0).filter((one, i, all) => one.join() !== all[i - 1]?.join()) // the same said twice in a row is one
  await d.press('chip', second.body)
  assert.deepEqual(heard(), [['second', true]], '연 뒤에, 연 카드만')
  await d.press('chip', second.body)
  assert.deepEqual(heard(), [['second', false]], '칩으로 닫는다')
  await d.press('chip'); await d.press('close')
  assert.deepEqual(heard(), [['first', true], ['first', false]])
  await d.press('chip')
  d.view.draw()
  assert.deepEqual(heard(), [['first', true]], '다시 그려도 열려 있다')
  d.view.pressed({ target: page.body, button: 0 })
  assert.deepEqual([heard(), d.at('panel')], [[['first', false]], null], '바깥을 눌러 닫는다')
  d.view.pressed({ target: page.body, button: 0 })
  assert.deepEqual(heard(), [], '닫혀 있으면 할 일이 없다')
  const off = await desk(t, { capabilities: {} })
  off.sandbox.agentOnsiteSyncChatBadge = () => seats.push('off')
  off.view.draw(); off.view.pressed({ target: off.page.body, button: 0 })
  assert.deepEqual(seats, [])
})

test('화면을 옮기는 일은 3걸음의 자리에 맡기고, 4걸음의 여러 프로젝트 전송과 함께 한 번만 묻는다', async t => {
  assert.match(OWN, /openCodexThreadFromRailSearch\(room\.id\)/)
  assert.doesNotMatch(OWN, /spawnCodexChatCard|toggleHUD|\bsetActiveThread\(/)
  const batch = section('      async agentProjectBatchGo(', '      // A stop said in words')
  assert.match(batch, /agentReminderDone: true/)
  assert.equal(batch.split('askAgentReminder(asked.threadId, words, asked.result.requestId, originId)').length, 2)
  // Asked where it was written, kept in the first room that took it.
  const d = await desk(t)
  await d.surface.askAgentReminder(d.projectRoom, ASKS, 'req-m2', 'room-1'); await settled()
  assert.equal(d.codex.activeThreadId, 'room-1')
  await d.press('confirm')
  assert.deepEqual([d.posts().at(-1)[1].clientThreadId, d.posts().at(-1)[1].sourceMessageId, d.says('saved'), d.says('chip')], [d.projectRoom, 'lm-m2', '12월 30일 오전 9:00에 지안이 다시 말씀드릴게요.', '약속 1'])
})

test('브리지가 켠 것은 이을 때와 다시 읽을 때 모두 알고, 새로 이어지면 그리기 전에 다시 읽을 준비를 한다', () => {
  assert.equal(source.split('bridgeAgentRemindersField(bridgeState) : {}), // EGDESK_AGENT_REMINDERS').length, source.split('bridgeAgentMultiSearchField(bridgeState) : {}), // EGDESK_AGENT_MULTI_SEARCH').length)
  assert.match(section('        streamReady = true;\n', '        update({ connected: true });'), /agentRemindersAgain\(\)/)
})

test('보낸 말마다 접수된 뒤에 한 번만 묻고, 보내기는 그 일을 기다리지 않는다', async () => {
  const asked = [], answers = [], codex = { threads: [{ id: 'other', messages: [] }, { id: 'room-1' }, { id: 'room-2', messages: [{ role: 'user', requestId: 'req-1', content: ASKS }, { role: 'assistant', requestId: 'req-1', content: '네.' }] }] }
  const send = vm.runInNewContext(`${section('  // Flag EGDESK_AGENT_REMINDERS: the words of a message that was taken', '  function plainMessageSender({')}; codexMessageSender('given').sendMessage`, {
    state: { codex }, askAgentReminder: async (...given) => { asked.push(given); await new Promise(() => {}) },
    plainMessageSender: context => { assert.equal(context, 'given'); return { sendMessage(options) { answers.push([this.name, options]); return this.answer(options) } } },
  })
  const bridge = answer => ({ name: 'the bridge', sendMessage: send, answer: typeof answer === 'function' ? answer : async () => answer }), taken = { requestId: 'req-1', accepted: true }
  assert.equal(await bridge(taken).sendMessage({ runProjectTalkDone: true }), taken)
  assert.deepEqual(plain(answers), [['the bridge', { runProjectTalkDone: true }]])
  assert.deepEqual(asked.splice(0), [['room-2', ASKS, 'req-1']])
  // A send that goes on through another one (the folder question, another project) is one message.
  const through = { requestId: 'req-1', accepted: true }
  assert.equal(await bridge(function (options) { return options.done ? Promise.resolve(through) : this.sendMessage({ done: true }) }).sendMessage(), through)
  await settled()
  assert.deepEqual(asked.splice(0), [['room-2', ASKS, 'req-1']])
  // Not taken, not known, stopped before it left, several at once, or of no room here: nothing is asked.
  for (const answer of [{ requestId: 'req-1', accepted: false, status: 'failed' }, { requestId: 'req-1', accepted: false, status: 'unconfirmed' }, undefined, { accepted: true, multiBatchId: 'batch-1' }, { requestId: 'req-9', accepted: true }]) assert.equal(await bridge(answer).sendMessage(), answer)
  await assert.rejects(bridge(async () => { throw new Error('away') }).sendMessage(), /away/)
  // An answer to a question, a memo, and a message for several projects, which is asked about where it was written.
  for (const options of [{ heldAnswer: { askId: 'a' } }, { memoAskReservation: {} }, { agentReminderDone: true }]) await bridge({ ...taken }).sendMessage(options)
  await settled()
  assert.deepEqual(asked, [])
})

// ---- (f) what the check of the drawing left for this step

test('다시 눌러도 소용없는 거절에는 묻는 줄이 없고, 때가 문제면 다른 때를 고를 수 있다', async t => {
  const d = await desk(t), refuse = code => { d.hooks.before = pathname => { if (pathname === '/chat/reminders') throw Object.assign(new Error('refused'), { code }) } }
  await d.said()
  refuse('PROJECT_WITHDRAWN')
  await d.press('confirm')
  assert.deepEqual([d.at('card').dataset.state, d.at('ask'), d.says('error'), d.at('card').querySelectorAll('button').map(node => node.textContent)], ['failed', null, text.failed.PROJECT_WITHDRAWN, ['닫기']])
  await d.press('dismiss')
  await d.said()
  refuse('REMINDER_DUE_IN_PAST')
  await d.press('confirm')
  assert.deepEqual([d.at('ask'), d.at('card').querySelectorAll('button').map(node => node.textContent)], [null, ['다른 때로', '닫기']])
  await d.press('other'); await d.type('2026-12-31T09:00')
  assert.deepEqual([d.at('card').dataset.state, d.says('error')], ['other', text.failed.REMINDER_DUE_IN_PAST])
  d.hooks.before = null
  await d.press('submit')
  assert.equal(d.says('saved'), '12월 31일 오전 9:00에 지안이 다시 말씀드릴게요.')
  await d.said()
  d.hooks.before = pathname => { if (pathname === '/chat/reminders') throw new Error('offline') }
  await d.press('confirm')
  assert.deepEqual([d.at('ask') !== null, d.at('card').querySelectorAll('button').map(node => node.textContent), d.focus()], [true, ['그날로 잡기', '다른 때로', '안 잡기'], 'agent-reminder-card'], '끊겼던 것이면 다시 누를 수 있다')
})

test('그날이 안 된다고 한 뒤 다른 때도 막히면, 그대로 두어도 그날로 잡겠냐고 다시 묻지 않는다', async t => {
  const d = await desk(t), refuse = code => { d.hooks.before = pathname => { if (pathname === '/chat/reminders') throw Object.assign(new Error('refused'), { code }) } }, card = () => [d.at('card').dataset.state, d.at('ask') !== null, d.says('error'), d.at('confirm') !== null]
  await d.said()
  refuse('REMINDER_DUE_IN_PAST')
  await d.press('confirm'); await d.press('other')
  refuse('REMINDER_DUE_TOO_SOON')
  await d.type('2026-12-26T10:01')
  assert.equal(d.says('error'), text.failed.REMINDER_DUE_TOO_SOON)
  await d.press('leave')
  assert.deepEqual(card(), ['failed', false, text.failed.REMINDER_DUE_IN_PAST, false])
  await d.press('dismiss')
  // The other time was refused, and of the day itself nothing is known: it may still be asked about.
  await d.said(); await d.press('other'); await d.type('2026-12-26T10:01'); await d.press('leave')
  assert.deepEqual(card(), ['asking', true, null, true])
  // The day itself, given in the field.
  refuse('REMINDER_DUE_IN_PAST')
  await d.press('other'); await d.press('submit')
  assert.deepEqual([d.at('card').dataset.state, d.says('error')], ['other', text.failed.REMINDER_DUE_IN_PAST])
  await d.press('leave')
  assert.deepEqual(card(), ['failed', false, text.failed.REMINDER_DUE_IN_PAST, false])
  d.hooks.before = null
  await d.press('other'); await d.type('2026-12-31T09:00')
  assert.equal(d.says('saved'), '12월 31일 오전 9:00에 지안이 다시 말씀드릴게요.')
})

// ---- the stylesheet

test('모양은 정한 자리에만 있고, 정한 이름의 값만 쓴다', () => {
  const css = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const from = '/* EGD-DESIGN-V9-R1222-POLISH-END */\n', block = css.slice(css.indexOf(from) + from.length, css.indexOf('/* EGD-DESIGN-V9-STEP4VISFIX-BEGIN */'))
  assert.equal(css.split('egd-codex-reminder').length, block.split('egd-codex-reminder').length, '다른 곳에는 없다')
  assert.match(block, /^\n\/\* EGD-DESIGN-V9-AGENTREMINDERS-BEGIN \*\/\n[\s\S]*\n\/\* EGD-DESIGN-V9-AGENTREMINDERS-END \*\/\n\n$/)
  const rules = block.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map(rule => rule.trim()).filter(Boolean)
  for (const rule of rules) {
    const [selector, body] = rule.split('{')
    for (const part of selector.split(/,(?![^(]*\))/)) assert.match(part.trim(), /^:root\.egd-design-virtual .*egd-codex-reminder/, selector)
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|!important|backdrop-filter/i, selector)
  }
  assert.doesNotMatch(block, /:has\(|[\u2013\u2014]/)
  const drawn = new Set([...`${OWN}${readFileSync(new URL('../overlay/resources/EGDeskAgentReminderView.sys.mjs', import.meta.url), 'utf8')}`.matchAll(/egd-codex-reminder(?:-[a-z]+)*/g)].map(([name]) => name))
  for (const [name] of block.matchAll(/egd-codex-reminder(?:-[a-z]+)*/g)) assert.ok(drawn.has(name) || /^egd-codex-reminder-(?:confirm|submit|chip|cancel|close|actions|saved|detail|ask|error)$/.test(name), `${name}: nothing is drawn with this name`)
  assert.doesNotMatch(OWN, /innerHTML|outerHTML|insertAdjacentHTML|[\u2013\u2014]/)
})
