// The search through what was said with an Agent, and past words put on the next message (flag EGDESK_AGENT_MULTI_SEARCH, provisional name; design 4.5): the state behind [찾기] and how it is drawn.
// The helper decides what may be found and what may be quoted (helper/egdesk-agent-talk-search.test.mjs, helper/egdesk-agent-attached-talk.test.mjs); here it is held that the screen asks it the way it wants to be asked.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { ATTACHED_TALK_KEY } from '../helper/codex-chat-runtime.mjs'
import { multiRig, quoted } from '../helper/egdesk-agent-multi.support.mjs'
import { talkMatcher, talkSnippet, TALK_SEARCH_LIMITS } from '../helper/egdesk-agent-talk-search.mjs'
import {
  AGENT_TALK_SEARCH_TEXT as text, createQuotedTalk, createTalkSearch, loadedTalkResults, MAX_QUOTED_TALK, mergeTalkResults, TALK_SEARCH_DELAY_MS, talkQuery, talkWhen,
} from '../overlay/resources/EGDeskAgentTalkSearch.sys.mjs'
import { quotedTalkBar, talkSearchBar, talkSearchResults } from '../overlay/resources/EGDeskAgentTalkSearchView.sys.mjs'
import { contrastRatio, readCssRules, readRootProperties, resolveColor } from '../overlay/resources/EGDeskDesignTokens.sys.mjs'
import { all, assertPressable, BROWSER_GLOBALS, buttons, byTestId, classes, codeOnly, el, event, icon, press, spoken, withClass, words } from './egdesk-agent-view.support.mjs'

const JIAN = 'jian'
const message = (id, content, createdAt, more = {}) => ({ id, localMessageId: id, role: 'user', content, createdAt, ...more })
const talk = (id, messages, more = {}) => ({ id, type: 'dm', profileEnabled: true, agentProfileId: JIAN, messages, ...more })
const textOf = message => message.content
const local = (rooms, query, more = {}) => loadedTalkResults(rooms, query, { agentId: JIAN, textOf, ...more })
/** A result as GET /chat/history/search answers it. */
const answer = (clientThreadId, localMessageId, ts, more = {}) => ({ clientThreadId, localMessageId, role: 'user', text: '견적은 백만 원', snippet: '견적은 백만 원', match: { start: 0, end: 2 }, ts, project: null, agentId: JIAN, attachable: true, heldBack: null, ...more })
const page = (results, nextCursor = null) => ({ results, nextCursor, hasMore: nextCursor !== null })
const ids = rows => rows.map(row => row.localMessageId)
const settled = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

/** A search with a clock and a bridge in the hand of the test. */
function rig({ rooms = [], ...more } = {}) {
  const timers = new Map(), asked = []
  let at = 0, changes = 0
  const search = createTalkSearch({
    agentId: JIAN, findLoaded: query => local(rooms, query), changed: () => changes++,
    setTimer: (run, ms) => { timers.set(++at, { run, ms }); return at }, clearTimer: id => timers.delete(id),
    fetchPage: request => new Promise((resolve, reject) => asked.push({ request, resolve, reject })), ...more,
  })
  return { search, timers, asked, changes: () => changes, view: () => search.view(),
    /** The hand rests: what waited for it runs. */
    rest() { const waiting = [...timers.values()]; timers.clear(); for (const { run } of waiting) run(); return waiting.length },
    async reply(which, value) { asked[which].resolve(value); await settled() }, async fail(which, error = new Error('no bridge')) { asked[which].reject(error); await settled() } }
}

// ---- the words looked for

test('what is typed: composed letters, one space, and one key however it is spaced or cased', () => {
  assert.deepEqual(talkQuery('  부품   재고 '), { query: '부품 재고', key: '부품재고' })
  assert.deepEqual(talkQuery('부품재고'.normalize('NFD')), { query: '부품재고', key: '부품재고' })
  assert.equal(talkQuery('Cable  SPEC').key, talkQuery('cablespec').key)
  for (const nothing of ['', '  ', '\n\t', '\u3000', null, undefined, '\0']) assert.deepEqual(talkQuery(nothing), { query: '', key: '' })
  const long = talkQuery(`${'가'.repeat(199)}😀나`).query
  assert.ok(long.length <= TALK_SEARCH_LIMITS.query && long.isWellFormed(), 'never more than the helper takes, and no half letter')
  assert.equal(talkQuery('견\0적').query, '견적')
})

// ---- what the screen has loaded

test('loaded words are found by the same rule as the stored ones, and shown in the same piece', () => {
  const said = ['제어반 견적은 삼백만 원입니다', '부품 재고를 봐 줘', '부품재고를 봐 줘', 'Cable SPEC is ready', '두 줄\n  로 쓴 말', '전화로 알려 줘', '값은 (3+4)*2 입니다', '👍🏽 좋습니다', '제어반'.normalize('NFD'), '전', `${'가'.repeat(60)}\n\n  표  \n견적을 봐 주세요 ${'나'.repeat(200)}`, `${'😀'.repeat(60)}견적${'😀'.repeat(60)}`, `${'😀'.repeat(60)}a견적a${'😀'.repeat(60)}`]
  for (const query of ['견적', '어반 견', '부품재고', '부품 재고', 'spec', 'cablespec', '줄로', '전ㅎ', '전호', '전활', '전하', '화전', '(3+4)*2', '좋', '제어', '제어'.normalize('NFD'), 'cabl3', 'ㅎ']) {
    for (const words of said) {
      const stored = talkMatcher(query)(words), [row] = local([talk('t', [message('m', words, 5)])], query)
      assert.deepEqual(row ? { snippet: row.snippet, match: row.match } : null, stored && talkSnippet(stored), `${query} in ${words}`)
    }
  }
})

test('only ordinary talk with this very Agent is looked through, and only what was really said', () => {
  const said = message('m', '견적', 5)
  for (const [name, room] of Object.entries({ other: talk('t', [said], { agentProfileId: 'seoyeon' }), none: talk('t', [said], { profileEnabled: false, agentProfileId: null }), board: talk('t', [said], { type: 'group' }), once: talk('t', [said], { stateless: true }), branch: talk('t', [said], { forkedFrom: 'x' }) })) assert.deepEqual(local([room], '견적'), [], name)
  assert.deepEqual(ids(loadedTalkResults([talk('t', [said], { profileEnabled: false, agentProfileId: null })], '견적', { agentId: 'direct:', textOf })), ['m'])
  const kept = [message('a', '견적 하나', 1), message('b', '견적 둘', 2, { role: 'assistant', status: 'complete' })]
  const unsaid = [{ role: 'system' }, { status: 'streaming' }, { status: 'failed' }, { status: 'interrupted' }, { status: 'submitting' }, { presentation: 'notice' }, { kind: 'workNote' }, { phase: 'commentary' }].map((more, at) => message(`x${at}`, '견적', 10 + at, more))
  assert.deepEqual(ids(local([talk('t', [...kept, ...unsaid, null])], '견적')), ['b', 'a'], 'newest first')
  assert.deepEqual(ids(local([talk('t', kept)], '견적', { skip: one => one.id === 'b' })), ['a'])
  for (const rooms of [null, undefined, [null], [talk('t', null)]]) assert.deepEqual(local(rooms, '견적'), [])
  assert.deepEqual(local([talk('t', kept)], '  '), [])
})

test('a loaded result knows where it stands on the screen and in the store, whose project it was, and when', () => {
  const project = { projectId: 'p', title: '하늘테크 제어반', setAt: 3 }
  const [after, before] = local([talk('room', [message('old', '견적 전', 2), message('new', '견적 뒤', 4)], { project, clientBindingId: 'room-binding-1' })], '견적')
  assert.deepEqual([after.clientThreadId, after.threadId, after.messageId, after.ts, after.project, after.attachable, after.heldBack], ['room-binding-1', 'room', 'new', 4, { projectId: 'p', title: '하늘테크 제어반' }, null, null])
  assert.equal(before.project, null, 'said before the talk had its project')
  assert.equal(local([talk('room', [message('m', '견적', 1, { boundSeq: { key: 'room-binding-0', seq: 1 } })])], '견적')[0].clientThreadId, 'room-binding-0')
  const [waiting] = local([talk('room', [message('m', '견적', 1, { localMessageId: undefined })])], '견적')
  assert.deepEqual([waiting.localMessageId, waiting.attachable, waiting.heldBack], [null, false, 'notStored'])
  assert.equal(local([talk('room', Array.from({ length: 200 }, (_, at) => message(`m${at}`, '견적', at + 1)))], '견적').length, 50)
})

test('a loaded message without any name of its own is no result: it cannot be told from another, gone to, or put on', () => {
  const nameless = at => message(undefined, '견적', at), rows = local([talk('t', [nameless(1), nameless(2), message('m', '견적', 3), message('', '견적', 4), message(undefined, '견적', 5, { localMessageId: 'stored' })])], '견적')
  assert.deepEqual(rows.map(row => [row.messageId, row.localMessageId, row.threadId]), [['stored', 'stored', 't'], ['m', 'm', 't']])
  assert.equal(new Set(mergeTalkResults({ loaded: rows }).map(row => row.key)).size, 2)
  assert.deepEqual(byTestId(drawn({ rows }).node, 'chat-talk-search-row').map(row => row.props.data.messageId), ['stored', 'm'])
  assert.deepEqual(local([talk(undefined, [message('m', '견적', 3)])], '견적'), [], 'nor one in a talk without a name')
})

test('a talk without an Agent belongs to no project, also where one is left from the Agent that was taken off it', () => {
  const rooms = [talk('t', [message('m', '견적', 5)], { profileEnabled: false, agentProfileId: null, project: { projectId: 'p', title: '바다산업' } })]
  assert.deepEqual(loadedTalkResults(rooms, '견적', { agentId: 'direct:', textOf }).map(row => [row.localMessageId, row.project]), [['m', null]])
})

// ---- both together

test('the same message found twice is one row: the helper says what may be done with it, the screen where it stands', () => {
  const here = local([talk('t', [message('a', '견적 하나', 10), message('b', '견적 둘', 30)])], '견적')
  const rows = mergeTalkResults({ loaded: here, stored: [answer('t', 'b', 30, { snippet: '견적 둘', attachable: false, heldBack: 'forgotten' }), answer('far', 'a', 20)] })
  assert.deepEqual(rows.map(row => [row.clientThreadId, row.localMessageId, row.threadId, row.attachable, row.heldBack]), [['t', 'b', 't', false, 'forgotten'], ['far', 'a', null, true, null], ['t', 'a', 't', null, null]], 'a in another talk is another message')
  assert.deepEqual(ids(mergeTalkResults({ loaded: here, stored: [answer('t', 'b', 30), answer('t', 'b', 30)] })), ['b', 'a'])
  const whole = mergeTalkResults({ loaded: here, stored: [answer('t', 'b', 30)], complete: true })
  assert.deepEqual(whole.map(row => [row.attachable, row.heldBack]), [[true, null], [false, 'unknown']], 'everything was looked through and the helper does not have it: it could only refuse it')
  assert.deepEqual(mergeTalkResults(), [])
})

test('an answer of the bridge that is not one is not drawn', () => {
  const bad = [null, 'x', {}, answer('', 'a', 1), answer('t', '', 1), answer('t', 'a', 1, { role: 'system' }), answer('t', 'a', 1, { snippet: 3 })]
  assert.deepEqual(mergeTalkResults({ stored: bad }), [])
  const [row] = mergeTalkResults({ stored: [answer('t', 'a', 'soon', { match: { start: 5, end: 900 }, project: { title: 3 }, attachable: 'yes', heldBack: 'because' })] })
  assert.deepEqual([row.ts, row.match, row.project, row.attachable, row.heldBack], [0, null, null, false, 'unknown'])
})

// ---- typing

test('loaded words show at once, the stored ones a moment after the hand rests, and one question is asked for one word', async () => {
  const r = rig({ rooms: [talk('t', [message('a', '견적 하나', 10), message('c', '견우', 5)])] })
  assert.deepEqual([r.view().status, r.view().rows], ['idle', []])
  r.search.type('견'); r.search.type('견적')
  assert.deepEqual([r.view().status, ids(r.view().rows), r.asked.length, r.timers.size, [...r.timers.values()][0].ms], ['searching', ['a'], 0, 1, TALK_SEARCH_DELAY_MS])
  r.rest()
  assert.deepEqual(r.asked.map(one => one.request), [{ agentId: JIAN, query: '견적', limit: 30, cursor: null }])
  await r.reply(0, page([answer('far', 'b', 20), answer('t', 'a', 10)]))
  assert.deepEqual([r.view().status, ids(r.view().rows), r.view().hasMore], ['ready', ['b', 'a'], false])
  const before = r.changes()
  for (const same of ['견적 ', ' 견 적', '견적'.normalize('NFD')]) r.search.type(same)
  assert.deepEqual([r.rest(), r.asked.length, r.view().status, r.changes()], [0, 1, 'ready', before], 'spacing is no other word')
})

test('an answer that comes late never replaces a newer one, nor comes back after the words are gone', async () => {
  const r = rig()
  r.search.type('견적'); r.rest(); r.search.type('납기'); r.rest()
  await r.reply(1, page([answer('t', 'new', 2)]))
  await r.reply(0, page([answer('t', 'old', 1)], 'more'))
  assert.deepEqual([r.view().query, ids(r.view().rows), r.view().hasMore], ['납기', ['new'], false])
  r.search.type('단가'); r.rest(); r.search.type('  ')
  assert.deepEqual([r.view().status, r.view().rows, r.view().query], ['idle', [], ''])
  await r.reply(2, page([answer('t', 'late', 3)]))
  assert.deepEqual([r.view().status, r.view().rows], ['idle', []])
  r.search.type('도면'); r.rest(); r.search.type('도면도'); await r.fail(3)
  assert.equal(r.view().status, 'searching', 'a late failure is no failure of the new words')
  r.search.type('견'); r.search.close()
  assert.deepEqual([r.rest(), r.view().status, r.view().text], [0, 'idle', ''])
  await r.fail(0).catch(() => {})
})

test('while a syllable is being made nothing runs at each key; when the hand rests, what stands there is looked for', async () => {
  const r = rig({ rooms: [talk('t', [message('a', '견적 하나', 10)])] })
  for (const typed of ['ㄱ', '겨', '견']) r.search.type(typed, { composing: true })
  assert.deepEqual([r.view().status, r.view().rows, r.asked.length, r.timers.size, r.changes()], ['idle', [], 0, 1, 0])
  r.rest()
  assert.deepEqual([r.view().status, ids(r.view().rows), r.asked[0].request.query], ['searching', ['a'], '견'])
  await r.reply(0, page([answer('t', 'a', 10)]))
  r.search.type('견ㅈ', { composing: true })
  assert.deepEqual([r.view().status, ids(r.view().rows), r.asked.length], ['ready', ['a'], 1], 'what was found stays until there is something new to show')
  r.search.type('견적', { composing: true }); r.search.type('견적')
  assert.deepEqual([r.view().status, r.timers.size], ['searching', 1], 'the syllable is done: the loaded words show at once')
  r.rest()
  assert.deepEqual(r.asked.map(one => one.request.query), ['견', '견적'])
})

test('Enter does not wait, and does not ask twice', async () => {
  const r = rig()
  assert.equal(r.search.submit(), false)
  r.search.type('견적')
  assert.deepEqual([r.search.submit(), r.asked.length, r.timers.size, r.search.submit(), r.asked.length], [true, 1, 0, false, 1])
  await r.reply(0, page([]))
  assert.deepEqual([r.search.submit(), r.asked.length, r.view().status, r.view().rows], [false, 1, 'ready', []])
})

test('without the bridge the loaded words stay and say so; once more asks again', async () => {
  const r = rig({ rooms: [talk('t', [message('a', '견적 하나', 10)])] })
  r.search.type('견적'); r.rest(); await r.fail(0)
  assert.deepEqual([r.view().status, ids(r.view().rows)], ['local', ['a']])
  assert.equal(r.search.retry(), true)
  assert.deepEqual([r.view().status, ids(r.view().rows), r.asked.length], ['searching', ['a'], 2])
  await r.reply(1, page([answer('t', 'a', 10), answer('far', 'b', 5)]))
  assert.deepEqual([r.view().status, ids(r.view().rows), r.search.retry()], ['ready', ['a', 'b'], false])
  for (const nonsense of [null, {}, { results: 'x' }]) { const odd = rig(); odd.search.type('견적'); odd.rest(); await odd.reply(0, nonsense); assert.equal(odd.view().status, 'local') }
  const thrown = rig({ fetchPage: () => { throw new Error('no bridge yet') } }); thrown.search.type('견적'); thrown.rest(); await settled()
  assert.equal(thrown.view().status, 'local')
})

test('older words come page after page; a page that fails leaves what is there', async () => {
  const r = rig({ rooms: [talk('t', [message('a', '견적', 1)])] })
  r.search.type('견적'); r.rest()
  assert.equal(r.search.more(), false)
  await r.reply(0, page([answer('far', 'c', 30)], 'next-1'))
  assert.deepEqual([ids(r.view().rows), r.view().hasMore, r.view().rows[1].attachable], [['c', 'a'], true, null])
  assert.deepEqual([r.search.more(), r.search.more(), r.view().loadingMore, r.asked[1].request.cursor], [true, false, true, 'next-1'])
  await r.fail(1)
  assert.deepEqual([ids(r.view().rows), r.view().hasMore, r.view().loadingMore, r.view().moreFailed, r.view().status], [['c', 'a'], true, false, true, 'ready'])
  r.search.more()
  await r.reply(2, page([answer('far', 'c', 30), answer('far', 'b', 20), answer('t', 'a', 1)]))
  assert.deepEqual([ids(r.view().rows), r.view().hasMore, r.view().moreFailed, r.view().rows[2].attachable], [['c', 'b', 'a'], false, false, true])
  r.search.type('납기'); r.rest(); await r.reply(3, page([], 'next-9')); r.search.more(); r.search.type('단가'); await r.reply(4, page([answer('t', 'z', 9)]))
  assert.deepEqual([r.view().query, r.view().rows], ['단가', []], 'a page of the words before')
})

// ---- words put on the next message

test('at most three, each once, each talk on its own, and only their places are sent', () => {
  const quotes = createQuotedTalk(), rows = mergeTalkResults({ stored: ['a', 'b', 'c', 'd'].map((id, at) => answer('t', id, 9 - at)) }), [a, b, c, d] = rows
  assert.deepEqual([quotes.add('room', a), quotes.add('room', { ...a }), quotes.add('room', b), quotes.add('room', c), quotes.add('room', d), quotes.add('room', b)], ['added', 'already', 'added', 'added', 'full', 'already'])
  assert.equal(MAX_QUOTED_TALK, 3)
  assert.deepEqual([quotes.has('room', a), quotes.has('room', d), quotes.has('other', a), quotes.full('room'), quotes.full('other')], [true, false, false, true, false])
  assert.deepEqual(quotes.referencedTalk('room'), ['a', 'b', 'c'].map(localMessageId => ({ clientThreadId: 't', localMessageId })))
  assert.deepEqual([quotes.add('other', d), quotes.referencedTalk('other'), quotes.referencedTalk('nobody')], ['added', [{ clientThreadId: 't', localMessageId: 'd' }], []])
  assert.deepEqual([quotes.remove('room', a.key), quotes.remove('room', a.key), ids(quotes.list('room')), ids(quotes.list('other'))], [true, false, ['b', 'c'], ['d']])
  quotes.list('room').pop()
  assert.equal(quotes.list('room').length, 2, 'the list given out is no way in')
  const sent = quotes.referencedTalk('room'); quotes.add('room', d); quotes.clear('room', sent)
  assert.deepEqual(ids(quotes.list('room')), ['d'], 'what was added while the message was on its way waits for the next one')
  const [late] = mergeTalkResults({ stored: [answer('t', 'd', 6, { attachable: false, heldBack: 'forgotten' })] })
  assert.deepEqual([quotes.has('room', late), quotes.remove('room', late.key), quotes.add('room', late), quotes.add('room', d)], [true, true, 'unavailable', 'added'], 'put on before the helper answered, and refused by it: found by the same place, and taken off')
  quotes.clear('room'); quotes.clear('nobody')
  assert.deepEqual([quotes.list('room'), ids(quotes.list('other'))], [[], ['d']])
})

test('what the helper would refuse is not put on', () => {
  const quotes = createQuotedTalk(), [row] = mergeTalkResults({ stored: [answer('t', 'a', 1)] })
  for (const no of [null, {}, { ...row, attachable: false }, { ...row, localMessageId: null }, { ...row, localMessageId: ' ' }, { ...row, clientThreadId: 'a\0b' }, { ...row, localMessageId: 'x'.repeat(301) }]) assert.equal(quotes.add('room', no), 'unavailable')
  assert.equal(quotes.add('', row), 'unavailable')
  assert.equal(quotes.add('room', { ...row, attachable: null }), 'added', 'not looked up yet: the helper looks before it sends')
})

test('with the real helper: found, put on, sent, and read by the Agent', async t => {
  const r = await multiRig(t), { room, projectId } = await r.projectRoom('panel', '하늘테크 제어반'), plain = r.plainRoom('plain')
  r.write(room, 'p-1', 'assistant', '제어반 견적은 삼백만 원입니다.'); r.write(plain, 'w-1', 'user', '배선 견적은 구리로'); r.write(plain, 'w-2', 'user', '견적은 부가세 별도')
  const timers = [], search = createTalkSearch({ agentId: r.jian, fetchPage: ({ agentId, query, limit, cursor }) => r.chat.searchAgentTalk({ agentId, query, limit, cursor }), setTimer: run => timers.push(run), clearTimer() {}, changed() {} })
  search.type('견 적'); timers.at(-1)()
  while (search.view().status === 'searching') await new Promise(resolve => setImmediate(resolve))
  const rows = search.view().rows
  assert.deepEqual(rows.map(row => [row.clientThreadId, row.localMessageId, row.project, row.attachable]), [[plain, 'w-2', null, true], [plain, 'w-1', null, true], [room, 'p-1', { projectId, title: '하늘테크 제어반' }, true]])
  const quotes = createQuotedTalk()
  for (const row of rows) assert.equal(quotes.add(room, row), 'added')
  await r.send(room, '이걸로 정리해 줘', { referencedTalk: quotes.referencedTalk(room) })
  assert.deepEqual(quoted(r.contextOf('이걸로 정리해 줘', ATTACHED_TALK_KEY)).map(line => line.replace(/^\[[\d-]+\] /, '')), ['[사람] 견적은 부가세 별도', '[사람] 배선 견적은 구리로', '[프로젝트: 하늘테크 제어반] [Agent] 제어반 견적은 삼백만 원입니다.'])
  assert.deepEqual(JSON.parse(JSON.stringify(quotes.referencedTalk(room))).map(Object.keys), Array(3).fill(['clientThreadId', 'localMessageId']))
})

// ---- how it is drawn

test('the field: a syllable on its way keeps Enter and Esc, and what is typed says whether it is done', () => {
  const log = [], bar = talkSearchBar({ el, icon }, { text: '견적', onType: (...said) => log.push(said), onSubmit: () => log.push('enter'), onClose: () => log.push('close') })
  const [input] = all(bar).filter(node => node.tag === 'input'), on = (name, more = {}) => { const ev = event({ currentTarget: { value: more.value ?? '' }, ...more }); input.props[`on${name}`](ev); return ev.done }
  assert.deepEqual([bar.props.role, input.props.value, input.props.maxlength, input.props['aria-label']], ['search', '견적', '200', text.field])
  assert.deepEqual([input.props.type, input.props.role, input.props.inputmode], ['text', 'searchbox', 'search'], 'in type="search" Gecko draws a second button that clears it, beside the one that closes')
  assert.equal(buttons(bar).length, 1)
  on('compositionstart', { timeStamp: 900 }); on('input', { value: '겨', isComposing: true })
  assert.deepEqual(on('keydown', { key: 'Enter', isComposing: true, timeStamp: 950 }), { prevented: false, stopped: false })
  on('keydown', { key: 'Escape', timeStamp: 960 }) // a composition that Gecko does not mark on the key
  on('compositionend', { value: '견', timeStamp: 1000 }); on('keydown', { key: 'Enter', timeStamp: 1010 }); on('input', { value: '견', timeStamp: 1011 })
  assert.deepEqual(log, [['겨', { composing: true }], ['견', { composing: false }], ['견', { composing: false }]], 'the Enter that ends the syllable is not the one that searches')
  on('keydown', { key: 'Escape', timeStamp: 1020 })
  assert.equal(log.length, 3, 'nor is the Esc that gives a syllable up the one that closes')
  assert.deepEqual(on('keydown', { key: 'Enter', timeStamp: 1200 }), { prevented: true, stopped: true })
  on('keydown', { key: 'Enter', keyCode: 229, timeStamp: 1300 }); on('keydown', { key: 'a', timeStamp: 1400 })
  assert.deepEqual(on('keydown', { key: 'Escape', timeStamp: 1500 }), { prevented: true, stopped: true })
  press(buttons(bar)[0])
  assert.deepEqual(log.slice(3), ['enter', 'close', 'close'])
  assert.equal(spoken(buttons(bar)[0]), '찾기 닫기')
  assertPressable(bar)
})

const NOW = new Date(2026, 11, 26, 15, 0).getTime(), DAY = 86_400_000
const drawn = (view, more = {}) => {
  const log = [], quotes = createQuotedTalk()
  const node = talkSearchResults({ el, icon }, { view: { status: 'ready', query: '견적', rows: [], hasMore: false, loadingMore: false, moreFailed: false, ...view }, now: NOW, agentName: '지안',
    quoted: row => quotes.has('room', row), full: false, onOpen: row => log.push(['open', row.localMessageId]), onQuote: row => log.push(['quote', row.localMessageId]), onMore: () => log.push('more'), onRetry: () => log.push('retry'), ...more })
  return { node, log, quotes }
}
const said = node => byTestId(node, 'chat-talk-search-state').map(words).join()

test('a row: the project, the day and the time, who said it, the words with what was looked for marked, and the way there', () => {
  const rows = mergeTalkResults({ stored: [answer('t', 'a', NOW - DAY, { role: 'assistant', snippet: '…제어반 견적은 삼백만 원', match: { start: 5, end: 7 }, project: { projectId: 'p', title: '하늘테크 제어반' } }), answer('t', 'b', NOW - 40 * DAY)] })
  const { node, log } = drawn({ rows }), [first, second] = byTestId(node, 'chat-talk-search-row')
  assert.deepEqual(['project', 'when', 'who', 'snippet'].map(part => withClass(first, `egd-codex-talk-search-${part}`).map(words).join()), ['하늘테크 제어반', '어제 오후 3:00', '지안', '…제어반 견적은 삼백만 원'])
  assert.deepEqual(all(first).filter(one => one.tag === 'mark').map(words), ['견적'])
  assert.deepEqual([withClass(second, 'egd-codex-talk-search-project').length, words(withClass(second, 'egd-codex-talk-search-who')[0]), words(withClass(second, 'egd-codex-talk-search-when')[0])], [0, '나', '11월 16일 오후 3:00'])
  assert.equal(spoken(buttons(first)[0]), '하늘테크 제어반, 어제 오후 3:00, 지안: …제어반 견적은 삼백만 원. 그 자리로 가기')
  for (const button of buttons(node)) assert.equal(press(button).done.stopped, true)
  assert.deepEqual(log, [['open', 'a'], ['quote', 'a'], ['open', 'b'], ['quote', 'b']])
  assert.equal(said(node), '2개를 찾았습니다')
  assertPressable(node)
  assert.equal(new Set(buttons(node).map(button => button.props.data.focusKey)).size, 4)
  assert.equal(talkWhen(NOW - 60_000, NOW, { formatTime: () => '14:59' }), '오늘 · 14:59'); assert.equal(talkWhen(NOW - DAY, NOW, { formatTime: () => '15:00' }), '어제 15:00'); assert.equal(talkWhen(0, NOW), ''); assert.equal(talkWhen(NOW - DAY, NOW, { formatTime: () => '오후 · 3:00' }), '어제 오후 · 3:00', 'whatever the screen writes a time like')
})

test("'이번 말에 붙이기': once, not a fourth, and why not where it cannot be", () => {
  const rows = mergeTalkResults({ stored: [answer('t', 'a', 9), answer('t', 'b', 8), answer('t', 'c', 7, { attachable: false, heldBack: 'forgotten' }), answer('t', 'd', 6, { attachable: false, heldBack: 'otherAgent', agentId: 'seoyeon', role: 'assistant' }), answer('t', 'e', 5, { attachable: false, heldBack: 'unknown' })] })
  const { node, log } = drawn({ rows }, { quoted: row => row.localMessageId === 'a', full: true }), quote = byTestId(node, 'chat-talk-search-quote')
  assert.deepEqual(quote.map(button => [words(button), button.props['aria-disabled'], button.props.title]), [['붙였습니다', 'true', null], [text.quote, 'true', text.full]])
  assert.match(spoken(quote[1]), /3개/)
  for (const button of quote) press(button)
  assert.deepEqual(log, [], 'nothing to do there')
  assert.deepEqual(withClass(node, 'egd-codex-talk-search-held').map(words), [text.held.forgotten, text.held.otherAgent, text.held.unknown])
  assert.deepEqual(withClass(node, 'egd-codex-talk-search-who').map(words), ['나', '나', '나', '다른 Agent', '나'])
  assertPressable(node)
  assert.equal(byTestId(drawn({ rows: mergeTalkResults({ loaded: local([talk('t', [message('m', '견적', 1, { localMessageId: null })])], '견적') }) }).node, 'chat-talk-search-quote').length, 0)
})

test('what the list says while it looks, when there is nothing, and when it could not look everywhere', () => {
  const rows = mergeTalkResults({ stored: [answer('t', 'a', 9)] })
  assert.equal(drawn({ status: 'idle', query: '' }).node, null)
  assert.equal(said(drawn({ status: 'searching' }).node), '찾는 중…')
  assert.equal(drawn({ status: 'searching', rows }).node.props['aria-busy'], 'true')
  assert.equal(said(drawn({}).node), '찾은 말이 없습니다')
  const far = drawn({ hasMore: true })
  assert.equal(said(far.node), '최근에 나눈 말에는 없습니다'); assert.deepEqual(buttons(far.node).map(words), [text.more]); press(buttons(far.node)[0])
  const off = drawn({ status: 'local', rows })
  assert.equal(said(off.node), text.onlyLoaded); assert.match(said(drawn({ status: 'local' }).node), /찾은 말이 없습니다/)
  press(byTestId(off.node, 'chat-talk-search-retry')[0])
  assert.deepEqual([far.log, off.log], [['more'], ['retry']])
  const loading = drawn({ rows, hasMore: true, loadingMore: true }), more = byTestId(loading.node, 'chat-talk-search-more')[0]
  press(more); assert.deepEqual([more.props['aria-disabled'], loading.log], ['true', []])
  assert.equal(said(drawn({ rows, hasMore: true, moreFailed: true }).node), text.moreFailed)
  for (const { node } of [far, off, loading]) { assertPressable(node); assert.equal(byTestId(node, 'chat-talk-search-state')[0].props.role, 'status') }
  let closed = 0
  const esc = drawn({ rows }, { onClose: () => closed++ }).node, ev = event({ key: 'Escape' })
  esc.props.onkeydown(ev); esc.props.onkeydown(event({ key: 'Escape', isComposing: true })); esc.props.onkeydown(event({ key: 'Tab' }))
  assert.deepEqual([closed, ev.done], [1, { prevented: true, stopped: true }])
})

test('over the composer: what was put on stands there by its words, each with its own way off', () => {
  const quotes = createQuotedTalk(), off = []
  for (const row of mergeTalkResults({ stored: [answer('t', 'a', 9, { project: { projectId: 'p', title: '바다산업' } }), answer('t', 'b', 8)] })) quotes.add('room', row)
  const bar = quotedTalkBar({ el, icon }, { quotes: quotes.list('room'), agentName: '지안', onRemove: key => { off.push(key); quotes.remove('room', key) } })
  assert.deepEqual([bar.props.role, bar.props['aria-label']], ['group', '이번 말에 붙인 지난 말 2개'])
  assert.deepEqual(byTestId(bar, 'chat-quoted-talk-chip').map(chip => [withClass(chip, 'egd-codex-talk-search-chip-from').map(words).join(), withClass(chip, 'egd-codex-talk-search-chip-words').map(words).join()]), [['바다산업', '견적은 백만 원'], ['나', '견적은 백만 원']])
  const [first] = buttons(bar)
  assert.equal(spoken(first), '붙인 말 빼기: 견적은 백만 원'); press(first)
  assert.deepEqual([off.length, ids(quotes.list('room'))], [1, ['b']])
  assertPressable(bar)
  for (const none of [[], null, undefined]) assert.equal(quotedTalkBar({ el, icon }, { quotes: none, onRemove() {} }), null)
})

test('the modules touch no browser globals, and every class is of this step', () => {
  for (const file of ['EGDeskAgentTalkSearch.sys.mjs', 'EGDeskAgentTalkSearchView.sys.mjs']) assert.doesNotMatch(codeOnly(fs.readFileSync(new URL(`../overlay/resources/${file}`, import.meta.url), 'utf8')), BROWSER_GLOBALS, file)
  const rows = mergeTalkResults({ stored: [answer('t', 'a', 9), answer('t', 'b', 8, { attachable: false, heldBack: 'forgotten' })] })
  for (const root of [drawn({ rows, hasMore: true }).node, drawn({ status: 'local', rows }).node, talkSearchBar({ el, icon }, {}), quotedTalkBar({ el, icon }, { quotes: rows, onRemove() {} })]) {
    for (const node of all(root)) for (const name of classes(node)) assert.match(name, /^egd-codex-talk-search/, name)
  }
})

// ---- how it stands in the card (the surface and its stylesheet)

const surface = fs.readFileSync(new URL('../overlay/JS/eg-desk-surface.uc.js', import.meta.url), 'utf8')
const css = fs.readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const cut = (from, to) => { const i = surface.indexOf(from), j = surface.indexOf(to, i + from.length); assert.ok(i >= 0 && j > i, `missing in the surface: ${from}`); return surface.slice(i, j) }
const box = (top, height, more = {}) => ({ getBoundingClientRect: () => ({ left: 1000, right: 1420, top, bottom: top + height, width: 420, height }), ...more })

test('who is at work is said under the row of the projects and the open search, and where it was when neither is there', () => {
  const body = cut('  function agentOnsiteSyncBadgeInset(', '\n  function agentOnsiteSyncAllBadgeInsets()')
  // `rows`: top and height of what stands over the messages, as on the screen. `scale`: how large the card is drawn there; `zoom`: how large the Desk is. A card in the side panel has a scale of its own.
  const place = (rows, { scale = 1, zoom = scale, top = 60, height = 700, chat = true, laidOut = true } = {}) => {
    const style = new Map(), asked = [], badge = { ...box(0, 24 * scale), dataset: {}, style: { getPropertyValue: k => style.get(k) || '', setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } }
    const card = box(top, height * scale, { id: 'c', dataset: {}, classList: { contains: name => chat && name === 'egd-chat-card' }, querySelector: () => null, querySelectorAll: (selector) => { asked.push(selector); return rows.map(([at, high]) => box(top + at * scale, high * scale)) }, ...(laidOut ? { offsetHeight: height } : {}) })
    const document = { documentElement: { getAttribute: () => null, dataset: {} }, getElementById: () => null }
    const inset = new Function('document', 'state', 'AgentOn', 'AGENT_ONSITE_INSET_LAYOUT', 'agentOnsitePresenceOn', 'agentOnsiteReadRect', `${body}\nreturn agentOnsiteSyncBadgeInset`)(
      document, { zoom }, { AGENT_ONSITE_CLASS: 'egd-agent-onsite' }, { badgeOutsetPx: 30, railGapPx: 4, insetPadPx: 6 }, () => true, () => ({ bottom: 52 }))(card, badge)
    return { inset, at: parseFloat(style.get('--egd-onsite-inset-top')), asked }
  }
  const projects = [80, 26], twoLines = [80, 44], search = [106, 210]
  assert.deepEqual([place([]).inset, place([]).at], [true, 6], 'neither row: the place it always had')
  assert.equal(place([[80, 0]]).at, 6, 'a row that is not drawn takes nothing')
  assert.deepEqual([place([projects]).at, place([twoLines]).at, place([projects, search]).at, place([[80, 40]]).at], [107, 125, 317, 121])
  // on the Desk, and in the side panel while the Desk is drawn smaller
  for (const scale of [0.5, 0.8, 1, 1.4]) assert.ok([107, 108].includes(place([projects], { scale }).at), `at ${scale}`)
  assert.equal(place([projects], { zoom: 0.5 }).at, 107)
  assert.equal(place([projects], { scale: 0.5, laidOut: false }).at, 107, 'a card that does not say how high it is goes by the Desk')
  assert.equal(place([projects, [106, 600]]).at, 670, 'never out of the card')
  // a card that is no Chat is not even asked, and one with room over it keeps the badge outside
  assert.deepEqual([place([projects], { chat: false }).at, place([projects], { chat: false }).asked], [6, []])
  assert.deepEqual(place([projects], { top: 200 }).inset, false)
})

test('the badge is seated again when the search opens, fills or closes, and when the names of the projects may take another line', () => {
  const log = { scrollTop: 40, offsetHeight: 400, isConnected: true, top: 100, getBoundingClientRect() { return { top: this.top, height: 400 } } }, order = []
  const body = { querySelector: selector => (selector === '.egd-codex-messages' ? log : null) }, of = [], held = cut('  function withAgentTalkHeld(', '  function openAgentTalkSearch(')
  const seat = (host) => { of.push(host); order.push(['seat', log.top]); log.top += 32 } // its band is taken from the log as well
  new Function('agentOnsiteSyncChatBadge', `${held}\nreturn withAgentTalkHeld`)(seat)(body, () => { order.push(['change']); log.top += 60 })
  assert.deepEqual([order, log.scrollTop], [[['change'], ['seat', 160]], 40 + 92], 'seated after the change, and what is read stays where it stood')
  assert.equal(of[0], body, 'in the card where it was opened')
  log.top = 100; log.scrollTop = 40
  new Function(`${held}\nreturn withAgentTalkHeld`)()(body, () => { log.top += 60 })
  assert.equal(log.scrollTop, 100)
  const seats = [], wide = cut('    const syncChatCardLayoutMode = () => {', '    const chatCardResizeObserver')
  for (const row of [null, 'egd-codex-agent-projects', 'egd-codex-talk-search-panel']) {
    const card = { ...box(0, 700), classList: { toggle() {} }, querySelector: selector => (selector.split(', ').includes(`.${row}`) ? {} : null) }
    new Function('card', 'agentOnsiteSyncChatBadge', `${wide}\nsyncChatCardLayoutMode()`)(card, target => seats.push([row, target === card]))
  }
  assert.deepEqual(seats, [['egd-codex-agent-projects', true], ['egd-codex-talk-search-panel', true]], 'each card its own, and one with neither row is left as it was')
})

test('the badge gives way to the open list of what is to be said again, in the card where it is open, and nothing moves for it', () => {
  const fns = cut('  function agentOnsiteSaidInChat(', '\n  function agentOnsiteSyncAllBadgeInsets()')
  const chat = (id) => {
    const style = new Map(), mark = { ...box(0, 24), dataset: {}, style: { getPropertyValue: k => style.get(k) || '', setProperty: (k, v) => style.set(k, v), removeProperty: k => style.delete(k) } }
    // Another room of this talk is at work, so the badge is there to be seen.
    const card = box(60, 700, { id, _egdOnsiteThreadId: 'at work', dataset: {}, offsetHeight: 700, open: false, classList: { contains: name => name === 'egd-chat-card' }, closest: selector => (selector === '.egd-chat-card' ? card : null),
      querySelector: selector => (selector === ':scope > .egd-agent-onsite' ? mark : selector === '.egd-codex-messages' ? box(170, 400, { dataset: { threadId: 'shown' } }) : selector === '.egd-codex-reminder-panel' && card.open ? {} : null), querySelectorAll: () => [box(140, 26)] })
    return { card, inside: { closest: card.closest }, now: () => [mark.dataset.egdOnsiteInChat ?? null, mark.dataset.egdOnsiteInset, style.get('--egd-onsite-inset-top')] }
  }
  const one = chat('written-in'), two = chat('beside'), cards = { 'written-in': one.card, beside: two.card }
  const sync = new Function('document', 'state', 'window', 'AgentOn', 'AGENT_ONSITE_INSET_LAYOUT', 'agentOnsitePresenceOn', 'agentOnsiteReadRect', `${fns}\nreturn agentOnsiteSyncChatBadge`)(
    { documentElement: { getAttribute: () => null, dataset: {} }, getElementById: id => cards[id] ?? null }, { zoom: 1, codex: { chatCardEntityId: 'written-in' } }, { innerWidth: 1440, innerHeight: 900 }, { AGENT_ONSITE_CLASS: 'egd-agent-onsite' }, { badgeOutsetPx: 30, railGapPx: 4, insetPadPx: 6 }, () => true, () => ({ bottom: 52 }))
  const seen = [null, 'true', '107px'], hidden = ['true', 'true', '107px'], untouched = [null, undefined, undefined]
  sync()
  assert.deepEqual([one.now(), two.now()], [seen, untouched], 'nothing named: the card that is written in')
  sync({ closest: () => null })
  assert.deepEqual(two.now(), untouched, 'the old panel is in no card')
  two.card.open = true
  sync(two.inside)
  assert.deepEqual([one.now(), two.now()], [seen, hidden], 'its place and its band stay, so no line of the talk moves')
  one.card.open = true; two.card.open = false
  sync(two.card); sync(one.inside)
  assert.deepEqual([one.now(), two.now()], [hidden, seen])
  assert.match(css, /\.egd-chat-card > \.egd-agent-onsite\[data-egd-onsite-in-chat="true"\] \{ visibility: hidden; \}/)
  // A redraw names its own card only where these rows can be: with the switches off it is what it was.
  const drawn = cut("      if (typeof agentOnsiteSyncChatBadge === 'function') agentOnsiteSyncChatBadge(typeof agentProjectsOn", '\n')
  const named = (projects, reminders) => { const at = []; new Function('agentOnsiteSyncChatBadge', 'agentProjectsOn', 'agentRemindersOn', 'body', drawn)(target => at.push(target), projects, reminders, 'body'); return at }
  assert.deepEqual([named(() => false, () => false), named(undefined, undefined), named(() => true, () => false), named(() => false, () => true)], [[null], [null], ['body'], ['body']])
})

test('what was found stands out from the paper in the dark too, by the approved colours alone', () => {
  const from = '/* EGD-DESIGN-V9-AGENTREMINDERS-END */\n\n/* EGD-DESIGN-V9-STEP4VISFIX-BEGIN */\n', to = '\n/* EGD-DESIGN-V9-STEP4VISFIX-END */\n'
  const i = css.indexOf(from), j = css.indexOf(to)
  assert.ok(i > 0 && j > i, 'a block of its own, after the one before it') // a later block may follow; the last rule for the mark is what is read below
  const block = css.slice(i + from.length, j), rules = readCssRules(block)
  for (const rule of rules) for (const selector of rule.selectors) assert.match(selector, /^:root\.egd-design-virtual .*egd-codex-talk-search/)
  assert.doesNotMatch(block, /:has\(|!important|#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|[\u2013\u2014]/i)
  const last = property => readCssRules(css.slice(css.indexOf('EGD-DESIGN-VIRTUAL-BEGIN'))).filter(rule => !rule.media.length && rule.selectors.includes(':root.egd-design-virtual mark.egd-codex-talk-search-mark')).flatMap(rule => rule.declarations).filter(([name]) => name === property).at(-1)[1]
  for (const [scheme, least] of [['light', 1.6], ['dark', 2]]) {
    const props = readRootProperties(css, { scheme }), colour = value => resolveColor(value, props)
    assert.ok(contrastRatio(colour(last('background')), colour('var(--egd-surface-elevated)')) >= least, `${scheme}: the mark on the paper of the talk`)
    assert.ok(contrastRatio(colour(last('color')), colour(last('background'))) >= 4.5, `${scheme}: the words in the mark`)
  }
})
