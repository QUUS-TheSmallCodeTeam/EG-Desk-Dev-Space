// Browser cards closed while a sign-in, an Await, a download or an Agent's work still runs (flag EGDESK_BROWSER_BACKGROUND_LIVE, default off): which closes ask, which pages are held and for how long, and what of them is shown.
// The screen moves and closes the page itself; here it is held that the pool never ends a running sign-in to make room, always lets go in the end, and shows no address, title or sign-in it should not.
// No browser and no real waiting: the clock and the timers below are the test's own. Every site and name is invented.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import * as Sleep from '../overlay/resources/EGDeskCardSleep.sys.mjs'
import * as Pool from '../overlay/resources/EGDeskBrowserRuntimePool.sys.mjs'
import { BROWSER_GLOBALS, codeOnly } from './egdesk-agent-view.support.mjs'

const MINUTE = 60_000
const source = file => fs.readFileSync(new URL(`../overlay/resources/${file}`, import.meta.url), 'utf8')

// ---- 닫을 때 묻는지

const WORKING = [['hasActiveAwait', 'await-oauth'], ['isAuthLogin', 'auth-login'], ['isSigninLinked', 'auth-login'], ['hasActiveDownload', 'download'], ['hasAgentWork', 'agent-work']]
const page = { featureEnabled: true, isNativeBrowser: true, uri: 'https://app.example.com/board' }

test('닫기: 꺼져 있으면 무엇이 돌고 있어도 묻지 않고 바로 닫는다', () => {
  const everything = Object.fromEntries(WORKING.map(([signal]) => [signal, true]))
  for (const featureEnabled of [undefined, false, null, 'on', 1]) {
    const policy = Pool.classifyBrowserClosePolicy({ ...page, ...everything, featureEnabled })
    assert.deepEqual([policy.mode, policy.prompt, policy.canKeepBackground, policy.reasons, policy.primaryReason], ['immediate-close', false, false, [], null])
    assert.equal(Pool.shouldPromptBackgroundClose({ ...page, ...everything, featureEnabled }), false)
  }
  for (const nothing of [undefined, null, {}]) assert.equal(Pool.shouldPromptBackgroundClose(nothing), false)
})

test('닫기: 켜져 있어도 쉬고 있는 보통 페이지는 묻지 않고, 원하면 유지할 수는 있다', () => {
  const policy = Pool.classifyBrowserClosePolicy(page)
  assert.deepEqual(policy, { mode: 'immediate-close', prompt: false, canKeepBackground: true, reasons: [], primaryReason: null, opaque: false })
  assert.equal(Pool.shouldPromptBackgroundClose(page), false)
})

test('닫기: 로그인, 기다리는 일, 다운로드, Agent 작업이 있을 때만 묻는다', () => {
  for (const [signal, reason] of WORKING) {
    const policy = Pool.classifyBrowserClosePolicy({ ...page, [signal]: true })
    assert.deepEqual([policy.mode, policy.prompt, policy.canKeepBackground, policy.reasons, policy.primaryReason], ['confirm-keep-or-close', true, true, [reason], reason], signal)
    assert.equal(Pool.shouldPromptBackgroundClose({ ...page, [signal]: true }), true, signal)
    for (const unsure of ['true', 1, null, {}]) assert.equal(Pool.shouldPromptBackgroundClose({ ...page, [signal]: unsure }), false, `${signal} ${unsure}`)
  }
})

test('닫기: 까닭이 여럿이면 기다리는 일, 로그인, 다운로드, Agent 작업 차례이고 같은 까닭은 한 번만 있다', () => {
  const policy = Pool.classifyBrowserClosePolicy({ ...page, hasAgentWork: true, hasActiveDownload: true, isSigninLinked: true, isAuthLogin: true, hasActiveAwait: true })
  assert.deepEqual(policy.reasons, ['await-oauth', 'auth-login', 'download', 'agent-work'])
  assert.equal(policy.primaryReason, 'await-oauth')
  assert.deepEqual([...Pool.CLOSE_REASONS], ['await-oauth', 'auth-login', 'download', 'agent-work', 'manual'])
})

test('닫기: 옮길 수 없는 페이지는 유지할 수 없으니, 일이 돌고 있어도 묻지 않고 전처럼 바로 닫는다', () => {
  const unmovable = [{ isNativeBrowser: false }, ...['chrome://browser/content/x.xhtml', 'file:///tmp/x.html', 'about:preferences', 'resource://gre/x', 'not an address'].map(uri => ({ uri }))]
  const movable = ['http://localhost:3000/', 'https://example.com', 'about:blank', '', undefined].map(uri => ({ uri }))
  for (const [signal, reason] of WORKING) {
    for (const [where, keep, mode] of [...unmovable.map(more => [more, false, 'immediate-close']), ...movable.map(more => [more, true, 'confirm-keep-or-close'])]) {
      const signals = { ...page, [signal]: true, ...where }, policy = Pool.classifyBrowserClosePolicy(signals)
      assert.deepEqual([policy.canKeepBackground, policy.prompt, policy.mode, Pool.shouldPromptBackgroundClose(signals)], [keep, keep, mode, keep], `${signal} ${JSON.stringify(where)}`)
      assert.equal(policy.primaryReason, reason, 'what runs is still told')
    }
  }
})

test('닫기: 비공개 페이지와 로그인 페이지는 이름을 가릴 페이지로 알린다', () => {
  for (const signal of ['isPrivateBrowsing', 'isAuthLogin', 'isSigninLinked']) assert.equal(Pool.classifyBrowserClosePolicy({ ...page, [signal]: true }).opaque, true, signal)
  assert.equal(Pool.classifyBrowserClosePolicy({ ...page, hasActiveAwait: true }).opaque, false)
})

// ---- 보여도 되는 것

const HOST = 'app.example.com:8443'
const SECRET_PAGE = { uri: `https://user:pass@${HOST}/oauth/cb?code=SECRET#frag`, title: '급여 명세 SECRET' }

test('보이는 이름: 비공개 페이지는 비공개라는 것만, 로그인 페이지는 로그인 중이라는 것만 보인다', () => {
  assert.deepEqual(Pool.redactBackgroundBrowserMeta({ ...SECRET_PAGE, privateBrowsing: true }),
    { opaque: true, privateBrowsing: true, authOpaque: false, displayTitle: '비공개 브라우저', displayHost: '', publicOrigin: null })
  for (const signin of [{ authOpaque: true }, { codexRole: 'auth' }, { signinSessionId: 'signin-1' }]) {
    assert.deepEqual(Pool.redactBackgroundBrowserMeta({ ...SECRET_PAGE, ...signin }),
      { opaque: true, privateBrowsing: false, authOpaque: true, displayTitle: '로그인 진행 중', displayHost: '', publicOrigin: null })
  }
  assert.equal(Pool.redactBackgroundBrowserMeta({ ...SECRET_PAGE, privateBrowsing: true, codexRole: 'auth' }).displayTitle, '비공개 브라우저')
})

test('보이는 이름: 보통 페이지도 사이트까지만 보이고 경로, 질의, 로그인 값은 없다', () => {
  const shown = Pool.redactBackgroundBrowserMeta({ uri: SECRET_PAGE.uri, title: '일정표' })
  assert.deepEqual(shown, { opaque: false, privateBrowsing: false, authOpaque: false, displayTitle: '일정표', displayHost: 'app.example.com:8443', publicOrigin: 'https://app.example.com:8443' })
  for (const uri of ['about:blank', 'file:///tmp/secret.html', 'data:text/html,secret', 'nonsense', '', null, undefined, 7]) {
    const none = Pool.redactBackgroundBrowserMeta({ uri })
    assert.deepEqual([none.displayTitle, none.displayHost, none.publicOrigin], ['브라우저', '', null], String(uri))
  }
  for (const nothing of [undefined, null]) assert.equal(Pool.redactBackgroundBrowserMeta(nothing).displayTitle, '브라우저')
})

test('보이는 이름: 제목이 없으면 사이트 이름이고, 제목에 주소나 비밀 값이 들어 있으면 그 부분은 빠진다', () => {
  const titled = title => Pool.redactBackgroundBrowserMeta({ uri: SECRET_PAGE.uri, title }).displayTitle
  for (const title of ['', '  ', null, undefined, 3]) assert.equal(titled(title), 'app.example.com:8443')
  assert.equal(titled(SECRET_PAGE.uri), 'app.example.com:8443')
  assert.equal(titled('app.example.com:8443/oauth/cb?code=SECRET'), 'app.example.com:8443')
  assert.equal(titled('/oauth/cb?code=SECRET 여는 중'), '/oauth/cb 여는 중')
  assert.equal(titled('Index of file:///srv/files/'), 'Index of')
  assert.equal(titled(['token', 'SECRETSECRET 확인'].join('=')).includes('SECRET'), false)
  assert.equal(titled('C# 배우기? 네'), 'C# 배우기? 네')
})

test('보이는 이름: 눈에 안 보이는 글자와 방향을 바꾸는 글자는 빠지고 64자를 넘지 않는다', () => {
  const titled = title => Pool.redactBackgroundBrowserMeta({ title }).displayTitle
  assert.equal(titled('가\u202e나\u0000다\u200b라\n마'), '가나다라 마')
  assert.equal(titled('가'.repeat(500)), '가'.repeat(64))
  assert.equal(titled('a' + '\u{1f600}'.repeat(100)), 'a' + '\u{1f600}'.repeat(31), 'no half of a pair is left at the end')
})

// ---- 보관함: 시계와 타이머는 시험이 직접 돌린다

function desk(options = {}) {
  let t = Date.UTC(2026, 11, 26, 1, 0), seq = 0, shift = 0 // what goes by, and how far the clock on the wall is off
  const timers = new Map(), closed = [], changes = [], working = new Set()
  const pool = Pool.createBrowserRuntimePool({
    now: () => t + shift,
    schedule: (fn, ms) => { timers.set(++seq, { fn, ms, at: t + ms }); return seq },
    cancel: id => { timers.delete(id) },
    isProtected: entry => working.has(entry.cardId),
    onDisposeEntry: (entry, reason) => { closed.push([entry.cardId, reason]) },
    onChange: (event, summary) => { changes.push([event, summary]) },
    ...options,
  })
  return {
    pool, timers, closed, changes, working,
    now: () => t,
    setClockBack(ms) { shift = -ms },
    hold: (cardId, more = {}) => pool.admit({ cardId, browser: { name: cardId }, uri: `https://${cardId}.example.com/a?code=SECRET`, title: cardId, reason: 'manual', ...more }),
    held: () => pool.listPublic().map(item => item.cardId),
    pass(ms) {
      const end = t + ms
      for (;;) {
        const [id, next] = [...timers].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0] ?? []
        if (!next) break
        timers.delete(id); t = Math.max(t, next.at); next.fn()
      }
      t = end
    },
  }
}

test('보관: 받아 두면 밖에 보여도 되는 것만 돌려주고, 돌려줄 때 쓸 것은 그대로 지닌다', () => {
  const d = desk(), browser = { browsingContext: { id: 41 } }, slot = {}, sourceRef = { kind: 'web' }, browserIdentity = { userContextId: 7 }, detachListeners = () => {}
  const given = {
    cardId: 'card-1', openerCardId: 'card-0', browser, slot, uri: SECRET_PAGE.uri, title: '일정표', history: ['https://a.example.com/', SECRET_PAGE.uri], historyIndex: 1, sourceRef, browserIdentity,
    codexRole: null, codexAuthSessionId: 'auth-9', signinSessionId: null, reason: 'await-oauth', boundClientThreadIds: ['talk-1', 'talk-1', '', null], boardId: 'board-1', detachListeners,
  }
  const { ok, runtimeId, item } = d.pool.admit(given)
  assert.equal(ok, true)
  assert.match(runtimeId, /^brt-1-[0-9a-z]+$/)
  assert.deepEqual(item, {
    runtimeId, cardId: 'card-1', openerCardId: 'card-0', displayTitle: '일정표', displayHost: 'app.example.com:8443', publicOrigin: 'https://app.example.com:8443', opaque: false, privateBrowsing: false, authOpaque: false,
    reason: 'await-oauth', protected: false, detachedAt: d.now(), expiresAt: d.now() + 10 * MINUTE, remainingMs: 10 * MINUTE,
  })
  assert.deepEqual(d.pool.listPublic(), [item])
  const start = d.now(), { entry } = d.pool.takeForReattach(runtimeId)
  assert.deepEqual(entry, {
    runtimeId, cardId: 'card-1', openerCardId: 'card-0', browser, slot, browsingContextId: 41, uri: SECRET_PAGE.uri, internalOrigin: 'https://app.example.com:8443', title: '일정표', history: given.history, historyIndex: 1,
    sourceRef, browserIdentity, codexRole: null, codexAuthSessionId: 'auth-9', signinSessionId: null, privateBrowsing: false, authOpaque: false, opaque: false, reason: 'await-oauth', boundClientThreadIds: ['talk-1'], boardId: 'board-1',
    detachedAt: start, expiresAt: start + 10 * MINUTE, hardExpiresAt: start + 60 * MINUTE, lastActivityAt: start, protected: false, detachListeners,
  })
  assert.ok(entry.browser === browser && entry.slot === slot, 'the very same page, not a copy')
})

test('보관: 비공개 페이지와 로그인 페이지는 목록, 찾기, 알림 어디에도 주소와 제목이 없다', () => {
  const d = desk()
  d.hold('private', { ...SECRET_PAGE, privateBrowsing: true, browserIdentity: { note: 'SECRET' }, history: ['https://hidden.example.com/SECRET'] })
  d.hold('signin', { ...SECRET_PAGE, codexRole: 'auth', codexAuthSessionId: 'SECRET-session' })
  d.hold('plain', { uri: SECRET_PAGE.uri, title: '일정표' })
  d.pool.updateLocation('private', { uri: 'https://hidden.example.com/SECRET', title: 'SECRET' })
  d.pool.kill('plain')
  const outside = JSON.stringify([d.pool.listPublic(), d.pool.findForGate({ cardId: 'private' }), d.pool.findByCodexAuthSession('SECRET-session'), d.changes, d.pool.stats()])
  for (const word of ['SECRET', 'hidden.example.com', '급여', 'user', 'pass', '/oauth']) assert.equal(outside.includes(word), false, word)
  assert.deepEqual(d.pool.listPublic().map(item => [item.displayTitle, item.privateBrowsing, item.authOpaque]), [['로그인 진행 중', false, true], ['비공개 브라우저', true, false]])
  assert.equal(d.pool.take('private').entry.uri, 'https://hidden.example.com/SECRET', 'what gives the page back is untouched')
})

test('보관: 이름이 바르지 않거나 페이지가 없거나 이미 있는 카드는 받지 않고, 있던 것은 그대로 둔다', () => {
  const d = desk()
  for (const cardId of ['', '  ', null, undefined, 7, '__proto__', 'constructor', 'prototype', 'card\u0000', 'card\u202e', 'x'.repeat(300)]) assert.deepEqual(d.hold(cardId), { ok: false, code: 'INVALID_CARD_ID' }, String(cardId))
  for (const browser of [null, undefined, 'browser', 1]) assert.deepEqual(d.hold('card-1', { browser }), { ok: false, code: 'INVALID_BROWSER' })
  for (const nothing of [undefined, null, 'card-1']) assert.equal(d.pool.admit(nothing).ok, false)
  assert.equal(d.timers.size, 0)
  const first = d.hold('card-1')
  assert.deepEqual(d.hold('card-1', { title: '다른 페이지' }), { ok: false, code: 'DUPLICATE_CARD_ID' })
  assert.deepEqual(d.pool.listPublic(), [first.item])
  assert.deepEqual([d.pool.size(), d.pool.hasCardId('card-1'), d.pool.hasCardId('card-2'), d.closed.length, d.timers.size], [1, true, false, 0, 1])
})

test('자리: 네 개까지 두고, 다섯째가 오면 일이 돌고 있지 않은 것 가운데 가장 오래된 하나만 닫는다', () => {
  assert.equal(Pool.MAX_ENTRIES, 4)
  assert.equal(Pool.DEFAULT_MAX_BACKGROUND_BROWSERS, 4)
  const d = desk()
  d.working.add('a')
  for (const cardId of ['a', 'b', 'c', 'd']) { assert.equal(d.hold(cardId).ok, true); d.pass(1000) }
  assert.equal(d.hold('e').ok, true)
  assert.deepEqual(d.closed, [['b', 'capacity']])
  assert.deepEqual(d.held(), ['e', 'd', 'c', 'a'], 'the newest first')
  assert.equal(d.timers.size, 4)
})

test('자리: 네 개 모두 일이 돌고 있으면 새것을 받지 않고 하나도 닫지 않는다', () => {
  const d = desk()
  for (const cardId of ['a', 'b', 'c', 'd']) { d.working.add(cardId); d.hold(cardId) }
  assert.deepEqual(d.hold('e'), { ok: false, code: 'POOL_FULL_PROTECTED', maxEntries: 4, protectedCount: 4 })
  assert.deepEqual([d.closed, d.held()], [[], ['d', 'c', 'b', 'a']])
  d.working.delete('c')
  assert.equal(d.hold('e').ok, true, 'what is asked is how things are now')
  assert.deepEqual(d.closed, [['c', 'capacity']])
})

test('자리: 알림 없이 막 시작된 로그인도 자리를 내느라 닫히지 않는다', () => {
  const d = desk()
  for (const cardId of ['a', 'b', 'c', 'd']) d.hold(cardId)
  d.working.add('a')
  d.hold('e')
  assert.deepEqual(d.closed, [['b', 'capacity']])
})

test('자리: 개수와 시간은 정해 둔 범위를 벗어나지 않는다', () => {
  const most = maxEntries => desk({ maxEntries }).pool.stats().maxEntries
  assert.deepEqual([most(0), most(2), most(99), most(NaN), most('9')], [1, 2, 16, 4, 4])
  const lives = more => { const d = desk(more); const { item } = d.hold('a'); return item.remainingMs }
  assert.deepEqual([lives({ ttlMs: 5000 }), lives({ ttlMs: 1 }), lives({ ttlMs: 9e9 }), lives({ ttlMs: Infinity })], [5000, 1000, 60 * MINUTE, 10 * MINUTE])
  const d = desk({ hardMaxProtectedMs: 9e9 }); d.hold('a')
  assert.equal(d.pool.take('a').entry.hardExpiresAt, d.now() + 60 * MINUTE)
})

test('시간: 쉬는 페이지는 10분 뒤 닫히고 타이머가 남지 않는다', () => {
  assert.deepEqual([Pool.DEFAULT_BACKGROUND_TTL_MS, Pool.PROTECTED_RECHECK_MS, Pool.HARD_MAX_PROTECTED_TTL_MS], [600_000, 60_000, 3_600_000])
  const d = desk(); d.hold('a')
  d.pass(10 * MINUTE - 1)
  assert.deepEqual([d.held(), d.pool.listPublic()[0].remainingMs], [['a'], 1])
  d.pass(1)
  assert.deepEqual([d.closed, d.held(), d.timers.size], [[['a', 'ttl-expired']], [], 0])
})

test('시간: 일이 도는 페이지는 10분이 지나도 남아 1분마다 다시 살피고, 일이 끝난 때부터 10분을 더 둔다', () => {
  const d = desk(); d.working.add('a'); d.hold('a')
  assert.deepEqual([...d.timers.values()].map(timer => timer.ms), [10 * MINUTE])
  d.pass(10 * MINUTE)
  assert.deepEqual([d.held(), [...d.timers.values()].map(timer => timer.ms)], [['a'], [MINUTE]])
  assert.equal(d.pool.listPublic()[0].remainingMs, 10 * MINUTE, 'it would get ten more minutes were the work to end now')
  d.pass(5 * MINUTE + 1000)
  d.working.delete('a')
  assert.deepEqual(d.pool.refreshProtections(), { changed: 1, protectedCount: 0 })
  assert.deepEqual(d.pool.refreshProtections(), { changed: 0, protectedCount: 0 })
  d.pass(10 * MINUTE - 1); assert.deepEqual(d.held(), ['a'])
  d.pass(1); assert.deepEqual([d.closed, d.timers.size], [[['a', 'ttl-expired']], 0])
})

test('시간: 일이 끝났다고 아무도 알려 주지 않아도 다음에 살필 때 알아차린다', () => {
  const d = desk(); d.working.add('a'); d.hold('a')
  d.pass(12 * MINUTE + 1000); d.working.delete('a')
  d.pass(11 * MINUTE)
  assert.deepEqual([d.closed, d.timers.size], [[['a', 'ttl-expired']], 0])
})

test('시간: 쉬던 페이지에 일이 생기면 10분에 닫히지 않는다', () => {
  const d = desk(); d.hold('a')
  d.pass(9 * MINUTE); d.working.add('a'); d.pass(2 * MINUTE)
  assert.deepEqual([d.closed, d.pool.listPublic()[0].protected], [[], true])
})

test('시간: 일이 끝나지 않아도 60분이면 닫힌다', () => {
  const d = desk(); d.working.add('a'); d.hold('a')
  d.pass(60 * MINUTE - 1); assert.deepEqual(d.held(), ['a'])
  assert.equal(d.pool.listPublic()[0].remainingMs, 1)
  d.pass(1); assert.deepEqual([d.closed, d.timers.size], [[['a', 'hard-ttl-expired']], 0])
})

test('시간: 일이 끝난 뒤의 10분도 60분을 넘기지 않는다', () => {
  const d = desk(); d.working.add('a'); d.hold('a')
  d.pass(55 * MINUTE); d.working.delete('a'); d.pool.refreshProtections()
  d.pass(5 * MINUTE)
  assert.deepEqual(d.closed, [['a', 'ttl-expired']])
})

test('시간: 자주 살펴도 끝이 미뤄지지 않고, 시계가 뒤로 가거나 읽히지 않아도 끝은 온다', () => {
  const often = desk(); often.hold('a')
  for (let i = 0; i < 100; i++) { often.pass(6000); often.pool.refreshProtections() }
  assert.deepEqual(often.closed, [['a', 'ttl-expired']])
  assert.equal(often.timers.size, 0)

  const back = desk(); back.hold('a')
  back.pass(MINUTE); back.setClockBack(5 * 60 * MINUTE)
  back.pass(9 * MINUTE)
  assert.deepEqual([back.closed, back.timers.size], [[['a', 'ttl-expired']], 0])

  const working = desk(); working.working.add('a'); working.hold('a')
  working.pass(20 * MINUTE); working.setClockBack(5 * 60 * MINUTE)
  for (let i = 0; i < 80; i++) { working.pass(MINUTE / 2); working.pool.refreshProtections() }
  assert.deepEqual([working.closed, working.timers.size], [[['a', 'hard-ttl-expired']], 0])

  for (const now of [() => NaN, () => { throw new Error('no clock') }]) {
    const d = desk({ now }); assert.equal(d.hold('a').item.remainingMs > 0, true)
    for (const waiting of [...d.timers.values()]) waiting.fn()
    assert.deepEqual(d.closed, [['a', 'ttl-expired']])
  }
})

test('시간: 타이머를 주지 않으면 시스템 타이머로 돈다', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const closed = [], pool = Pool.createBrowserRuntimePool({ onDisposeEntry: (entry, reason) => { closed.push([entry.cardId, reason]) } })
  for (const cardId of ['a', 'b']) pool.admit({ cardId, browser: {} })
  assert.equal(pool.take('b').ok, true)
  t.mock.timers.tick(10 * MINUTE)
  assert.deepEqual([closed, pool.size()], [[['a', 'ttl-expired']], 0])
})

test('시간: 타이머는 setTimer와 clearTimer로도 줄 수 있다', () => {
  const set = [], cleared = []
  const pool = Pool.createBrowserRuntimePool({ setTimer: (fn, ms) => set.push(ms), clearTimer: id => { cleared.push(id) } })
  pool.admit({ cardId: 'a', browser: {} }); pool.dispose()
  assert.deepEqual([set, cleared], [[10 * MINUTE], [1]])
})

test('다시 붙이기: 타이머를 끄고 페이지를 통째로 한 번만 내주며, 닫힌 것으로 치지 않는다', () => {
  const d = desk(); let detached = 0
  const { runtimeId } = d.hold('a', { detachListeners: () => { detached += 1 } })
  assert.equal(d.pool.takeForReattach(runtimeId).entry.cardId, 'a')
  assert.deepEqual([d.timers.size, d.pool.size(), d.closed, detached], [0, 0, [], 0])
  for (const id of [runtimeId, 'a', '', null, undefined, {}]) assert.deepEqual(d.pool.take(id), { ok: false, code: 'NOT_FOUND' })
  d.pass(60 * MINUTE); assert.deepEqual(d.closed, [])
  assert.equal(d.hold('a').ok, true, 'a page that could not be moved after all comes back the same way')
  assert.equal(d.pool.take('a').entry.cardId, 'a', 'by its card as well')
})

test('찾기: 카드, 그 카드가 연 팝업, 사이트 차례로 찾고 가장 나중 것을 고르며, 비공개 페이지는 사이트만으로 나오지 않는다', () => {
  const d = desk(), at = { uri: 'https://login.example.com/start' }
  d.hold('older', at); d.hold('newer', at); d.hold('popup', { uri: 'https://other.example.com/', openerCardId: 'desk-card' })
  d.hold('private', { ...at, privateBrowsing: true })
  const find = gate => d.pool.findForGate(gate)?.cardId ?? null
  assert.equal(find({ cardId: 'older', origin: 'https://login.example.com' }), 'older')
  assert.equal(find({ cardId: 'desk-card', origin: 'https://login.example.com' }), 'popup')
  assert.equal(find({ cardId: null, origin: 'https://login.example.com' }), 'newer')
  assert.equal(find({ cardId: 'private' }), 'private')
  for (const gate of [undefined, null, {}, { origin: 'https://nowhere.example.com' }, { origin: 'null' }, { cardId: '' }]) assert.equal(find(gate), null)
  d.pool.kill('older'); d.pool.kill('newer')
  assert.equal(find({ origin: 'https://login.example.com' }), null)
  d.pool.updateLocation('private', { uri: 'https://moved.example.com/' })
  assert.equal(find({ origin: 'https://moved.example.com' }), null)
})

test('찾기: 로그인 세션과 브라우저 자신으로도 찾는다', () => {
  const d = desk(), context = { id: 5 }, browser = { browsingContext: context }
  d.hold('a', { codexAuthSessionId: 'auth-1' }); d.hold('b', { browser })
  d.hold('c', { browser: { get browsingContext() { throw new Error('dead') } } })
  assert.equal(d.pool.findByCodexAuthSession('auth-1').cardId, 'a')
  for (const id of ['auth-2', '', null, undefined]) assert.equal(d.pool.findByCodexAuthSession(id), null)
  assert.equal(d.pool.findByBrowsingContext(context).browser, browser)
  assert.equal(d.pool.findByBrowsingContext({ id: 5 }).cardId, 'b', 'the same page through another handle')
  browser.browsingContext = { id: 6 } // Firefox gave the page a new one on the way to another site
  assert.equal(d.pool.findByBrowsingContext(browser.browsingContext).cardId, 'b')
  for (const other of [{ id: 99 }, {}, null, undefined]) assert.equal(d.pool.findByBrowsingContext(other), null)
})

test('옮겨 간 주소: 숨은 채 옮겨 간 곳이 목록과 찾기와 뒤로 가기에 남고, 앞 페이지의 제목은 따라오지 않는다', () => {
  const d = desk(); d.hold('a', { uri: 'https://one.example.com/', title: '첫 페이지', history: ['https://zero.example.com/', 'https://one.example.com/', 'https://gone.example.com/'], historyIndex: 1 })
  d.pass(1000)
  assert.equal(d.pool.updateLocation('a', { uri: 'https://two.example.com/done?code=SECRET' }), true)
  const [item] = d.pool.listPublic()
  assert.deepEqual([item.displayTitle, item.displayHost, item.remainingMs], ['two.example.com', 'two.example.com', 10 * MINUTE - 1000], 'moving on buys no time')
  assert.equal(d.pool.findForGate({ origin: 'https://two.example.com' }).cardId, 'a')
  assert.equal(d.pool.findForGate({ origin: 'https://one.example.com' }), null)
  d.pool.updateLocation('a', { uri: 'https://two.example.com/done?code=SECRET', title: '둘째 페이지' })
  d.pool.updateLocation('a', { title: '둘째' })
  for (const nothing of [undefined, null, {}, { uri: 3, title: 4 }]) assert.equal(d.pool.updateLocation('a', nothing), true)
  assert.equal(d.pool.updateLocation('b', { uri: 'https://x.example.com/' }), false)
  const { entry } = d.pool.take('a')
  assert.deepEqual([entry.title, entry.history, entry.historyIndex, entry.lastActivityAt - entry.detachedAt], ['둘째', ['https://zero.example.com/', 'https://one.example.com/', 'https://two.example.com/done?code=SECRET'], 2, 1000])
})

test('대화 잊기: 그 대화의 페이지만, 일이 돌고 있어도 닫는다', () => {
  const d = desk(); d.working.add('a')
  const a = d.hold('a', { boundClientThreadIds: ['talk-1', 'talk-2'] }), b = d.hold('b', { boundClientThreadIds: ['talk-2'] }); d.hold('c', { boundClientThreadIds: ['talk-3'] }); d.hold('d')
  assert.deepEqual(d.pool.disposeByThreadKeys(new Set(['talk-1', 'elsewhere'])), [a.runtimeId])
  assert.deepEqual(d.closed, [['a', 'thread-forgotten']])
  assert.deepEqual(d.pool.terminateByThread('talk-2'), [b.runtimeId])
  for (const nothing of [undefined, null, '', [], [''], new Set(), {}, 7]) assert.deepEqual(d.pool.disposeByThreadKeys(nothing), [])
  assert.deepEqual(d.held(), ['d', 'c'])
})

test('책상 되살리기: 일이 도는 페이지는 남기고 나머지만 닫는다', () => {
  const d = desk(), a = d.hold('a'); d.hold('b')
  d.working.add('b') // since it was put away
  assert.deepEqual(d.pool.disposeUnprotected('desk-restore'), [a.runtimeId])
  assert.deepEqual([d.closed, d.held()], [[['a', 'desk-restore']], ['b']])
})

test('끝내기: 하나씩, 모두, 보관함째 끝낼 수 있고 두 번 해도 한 번이며 남는 타이머가 없다', () => {
  const d = desk(); d.working.add('b')
  const a = d.hold('a'); for (const cardId of ['b', 'c', 'd']) d.hold(cardId)
  assert.deepEqual(d.pool.kill(a.runtimeId), { ok: true, runtimeId: a.runtimeId, reason: 'explicit-kill' })
  assert.deepEqual(d.pool.kill('a'), { ok: false })
  assert.equal(d.pool.terminate('c', 'popup-self-closed').reason, 'popup-self-closed')
  assert.equal(d.pool.terminateAll(), 2)
  assert.equal(d.pool.killAll(), 0)
  assert.deepEqual(d.closed, [['a', 'explicit-kill'], ['c', 'popup-self-closed'], ['b', 'kill-all'], ['d', 'kill-all']])
  d.hold('e')
  assert.deepEqual([d.pool.dispose('flag-off'), d.pool.dispose(), d.timers.size], [1, 0, 0])
  assert.deepEqual(d.closed.at(-1), ['e', 'flag-off'])
  assert.deepEqual(d.hold('f'), { ok: false, code: 'POOL_DISPOSED' })
  assert.deepEqual(d.pool.take('e'), { ok: false, code: 'POOL_DISPOSED' })
  assert.deepEqual([d.pool.stats(), d.pool.listPublic(), d.pool.refreshProtections()], [{ size: 0, maxEntries: 4, protectedCount: 0, disposed: true }, [], { changed: 0, protectedCount: 0 }])
})

test('끝내기: 까닭은 정해 둔 말만 쓴다', () => {
  const d = desk(); d.hold('a', { reason: 'https://x.example.com/SECRET' })
  assert.equal(d.pool.listPublic()[0].reason, 'manual')
  assert.equal(d.pool.kill('a', 'https://x.example.com/SECRET').reason, 'explicit-kill')
  assert.deepEqual([...Pool.EVICT_REASONS], ['capacity', 'ttl-expired', 'hard-ttl-expired', 'explicit-kill', 'kill-all', 'thread-forgotten', 'popup-self-closed', 'flag-off', 'desk-restore', 'unload'])
})

test('탈이 나도: 페이지에 붙인 귀는 닫기 전에 한 번 떼고, 닫는 일이 실패해도 나머지는 끝까지 닫는다', async () => {
  const seen = []
  const broken = () => { throw new Error('screen gone') }
  const d = desk({ onChange: broken, cancel: broken, onDisposeEntry: (entry, reason) => { seen.push([entry.cardId, reason, entry.detachListeners]); return entry.cardId === 'a' ? broken() : Promise.reject(new Error('late')) } })
  d.hold('a', { detachListeners: () => { seen.push('a off'); broken() } }); d.hold('b', { detachListeners: () => { seen.push('b off') } })
  assert.equal(d.pool.killAll(), 2)
  assert.deepEqual(seen, ['a off', ['a', 'kill-all', null], 'b off', ['b', 'kill-all', null]])
  d.pass(60 * MINUTE) // timers that could not be cleared ring for nothing
  assert.equal(seen.length, 4)
  await new Promise(resolve => setImmediate(resolve)) // an unhandled rejection would fail the run here
})

test('탈이 나도: 일이 도는지 알 수 없으면 도는 것으로 보고 두되, 60분은 지킨다', () => {
  const d = desk({ isProtected() { throw new Error('no answer') } })
  for (const cardId of ['a', 'b', 'c', 'd']) d.hold(cardId)
  assert.equal(d.hold('e').code, 'POOL_FULL_PROTECTED')
  d.pass(59 * MINUTE); assert.deepEqual(d.closed, [])
  d.pass(MINUTE); assert.deepEqual(d.closed.map(([, reason]) => reason), Array(4).fill('hard-ttl-expired'))
})

test('탈이 나도: 타이머를 맞추지 못한 페이지는 다음에 살필 때 닫힌다', () => {
  const d = desk({ schedule() { throw new Error('no timer') } })
  assert.equal(d.hold('a').ok, true)
  d.pass(10 * MINUTE); d.pool.refreshProtections()
  assert.deepEqual(d.closed, [['a', 'ttl-expired']])
})

test('탈이 나도: 꺼지지 않은 옛 타이머가 울려도 타이머가 늘지 않는다', () => {
  const d = desk({ cancel() {} }); d.working.add('a'); d.hold('a')
  d.pass(10 * MINUTE); d.working.delete('a'); d.pool.refreshProtections()
  assert.equal(d.timers.size, 2, 'the old one is still set')
  d.pass(MINUTE)
  assert.deepEqual([d.timers.size, d.held()], [1, ['a']])
})

test('탈이 나도: 알림을 받는 쪽이 그 자리에서 보관함을 다시 불러도 한 페이지를 두 번 닫지 않는다', () => {
  const d = desk({ onDisposeEntry(entry, reason) { d.closed.push([entry.cardId, reason]); d.pool.killAll(); d.pool.dispose() } })
  for (const cardId of ['a', 'b', 'c']) d.hold(cardId)
  d.pool.killAll()
  assert.deepEqual(d.closed.map(([cardId]) => cardId), ['a', 'b', 'c'])
})

test('탈이 나도: 일이 도는지 묻는 사이 보관함이 꺼져도 한 번씩만 닫히고 타이머가 남지 않는다', () => {
  let off = false
  const d = desk({ isProtected: () => { if (off) d.pool.dispose('flag-off'); return false } })
  d.hold('a'); d.hold('b'); off = true
  assert.deepEqual(d.pool.refreshProtections(), { changed: 0, protectedCount: 0 })
  assert.deepEqual([d.closed, d.timers.size], [[['a', 'flag-off'], ['b', 'flag-off']], 0])
})

test('받는 중: 받지 않은 카드는 닫으라고 하지 않는다. 그 페이지는 아직 화면의 카드에 있다', () => {
  const late = desk({ isProtected: () => { late.pool.dispose(); return false } })
  assert.deepEqual(late.hold('a'), { ok: false, code: 'POOL_DISPOSED' })
  assert.deepEqual([late.closed, late.changes, late.pool.size(), late.timers.size], [[], [], 0, 0])

  const off = desk({ isProtected: entry => { if (entry.cardId === 'new') off.pool.dispose('flag-off'); return false } })
  off.hold('a')
  let detached = 0
  assert.deepEqual(off.hold('new', { detachListeners: () => { detached += 1 } }), { ok: false, code: 'POOL_DISPOSED' })
  assert.deepEqual([off.closed, detached, off.pool.size(), off.timers.size], [[['a', 'flag-off']], 0, 0, 0])
  assert.equal(off.changes.some(([, summary]) => summary.cardId === 'new'), false)

  const full = desk({ maxEntries: 1, onDisposeEntry(entry, reason) { full.closed.push([entry.cardId, reason]); full.pool.dispose('flag-off') } })
  full.hold('a')
  assert.deepEqual(full.hold('new'), { ok: false, code: 'POOL_DISPOSED' })
  assert.deepEqual([full.closed, full.timers.size], [[['a', 'capacity']], 0])
})

test('받는 중: 자리를 낼 때는 옛 카드가 먼저 나가고, 새 카드는 다 정해진 뒤에야 보인다', () => {
  const seen = [], d = desk({ maxEntries: 2, onDisposeEntry(entry, reason) { seen.push([entry.cardId, reason, d.pool.size(), d.held()]) } })
  d.hold('a'); d.hold('b'); d.working.add('c'); d.changes.length = 0
  const { ok, item } = d.hold('c')
  assert.deepEqual([ok, item.protected, item.remainingMs], [true, true, 10 * MINUTE])
  assert.deepEqual(seen, [['a', 'capacity', 1, ['b']]])
  assert.deepEqual(d.changes.map(([event, summary]) => [event, summary.cardId, summary.size, summary.protectedCount]), [['disposed', 'a', 1, 0], ['admitted', 'c', 2, 1]])
  assert.deepEqual([d.held(), d.timers.size], [['c', 'b'], 2])
})

test('받는 중: 자리를 내는 사이 화면이 보관함을 만져도, 그때의 모습대로 답한다', () => {
  const during = act => {
    let done = false
    const d = desk({ maxEntries: 1, onDisposeEntry(entry, reason) { d.closed.push([entry.cardId, reason]); if (!done) { done = true; act(d) } } })
    d.hold('a')
    const { ok, code } = d.hold('new', { title: 'the one asked for' })
    return [ok, code, d.closed, d.held(), d.timers.size]
  }
  assert.deepEqual(during(d => d.pool.kill('new')), [true, undefined, [['a', 'capacity']], ['new'], 1], 'there was nothing to close yet')
  assert.deepEqual(during(d => d.hold('new')), [false, 'DUPLICATE_CARD_ID', [['a', 'capacity']], ['new'], 1])
  assert.deepEqual(during(d => d.hold('other')), [false, 'POOL_FULL_PROTECTED', [['a', 'capacity']], ['other'], 1], 'the room went to another: only one page is closed for one that comes')
})

test('알림: 무엇이 바뀌었는지와 개수만 알린다', () => {
  const d = desk(), { runtimeId } = d.hold('a')
  d.working.add('a'); d.pool.refreshProtections(); d.pool.refreshProtections()
  d.pool.updateLocation('a', { uri: 'https://two.example.com/' }); d.pool.updateLocation('a', { uri: 'https://two.example.com/' })
  d.pool.take('a'); d.hold('b'); d.pool.kill('b')
  assert.deepEqual(d.changes.map(([event, summary]) => [event, summary.cardId, summary.size, summary.protectedCount]), [['admitted', 'a', 1, 0], ['protection', 'a', 1, 1], ['location', 'a', 1, 1], ['taken', 'a', 0, 0], ['admitted', 'b', 1, 0], ['disposed', 'b', 0, 0]])
  assert.deepEqual(d.changes[0][1], { runtimeId, cardId: 'a', size: 1, maxEntries: 4, protectedCount: 0, disposed: false })
  assert.equal(d.changes.at(-1)[1].reason, 'explicit-kill')
})

test('모듈: 브라우저의 것을 직접 쓰지 않고, Firefox에 없는 타이머를 바로 부르지 않는다', () => {
  const bare = /(^|[^.\w$])(setTimeout|clearTimeout|setInterval|clearInterval|requestAnimationFrame)\s*\(/m
  for (const file of ['EGDeskBrowserRuntimePool.sys.mjs', 'EGDeskCardSleep.sys.mjs']) assert.equal(bare.test(codeOnly(source(file))), false, file)
  assert.equal(BROWSER_GLOBALS.test(codeOnly(source('EGDeskBrowserRuntimePool.sys.mjs'))), false)
})

// ---- 잠들지 않게 하기

const VIEW = { width: 1440, height: 900 }
const AWAY = { left: 3000, top: 100, right: 4200, bottom: 900, width: 1200, height: 800 }
const IN_VIEW = { left: 100, top: 50, right: 1300, bottom: 850, width: 1200, height: 800 }

/** One card and the sleeper, ticked by hand. What it did to the page is written down with when. */
function bed(more = {}, rect = AWAY) {
  let t = 1000
  const log = [], card = { id: 'card-1', rect: () => rect, excluded: () => false, setAwake: awake => { log.push([t, awake]) }, ...more }
  const sleeper = Sleep.createCardSleeper({ cards: () => [card], viewport: () => VIEW, now: () => t })
  return { log, card, sleeper, see(next) { rect = next }, pass(ms) { for (const end = t + ms; t < end;) { t += Sleep.TICK_MS; sleeper.tick() } } }
}

test('유지: 숨은 페이지는 그리지 않으면서 계속 돌고, 끝낼 때는 둘 다 멎는다', () => {
  const browser = { docShellIsActive: false, renderLayers: true }
  assert.equal(Sleep.setBrowserBackgroundLive(browser, true), true)
  assert.deepEqual(browser, { docShellIsActive: true, renderLayers: false })
  assert.equal(Sleep.setBrowserBackgroundLive(browser, false), true)
  assert.deepEqual(browser, { docShellIsActive: false, renderLayers: false })
  for (const none of [null, undefined, {}, 'browser', { get docShellIsActive() { throw new Error('dead') } }]) assert.equal(Sleep.setBrowserBackgroundLive(none, true), false)
})

test('유지: 페이지를 깨우는 일이 그리기까지 켜는 브라우저에서도 그리기는 꺼져 있다', () => {
  const browser = { active: false, renderLayers: true, get docShellIsActive() { return this.active }, set docShellIsActive(on) { this.active = on; this.renderLayers = on } }
  assert.equal(Sleep.setBrowserBackgroundLive(browser, true), true)
  assert.deepEqual([browser.docShellIsActive, browser.renderLayers], [true, false])
})

test('깨어 있을 까닭: 다섯 가지 가운데 하나라도 정확히 참이면 재우지 않는다', () => {
  for (const signal of ['awaited', 'authLogin', 'activeDownload', 'backgroundLive', 'agentActive']) {
    assert.equal(Sleep.isSleepExemptForActivity({ [signal]: true }), true, signal)
    for (const unsure of ['true', 1, null, undefined, {}, false]) assert.equal(Sleep.isSleepExemptForActivity({ [signal]: unsure }), false, `${signal} ${unsure}`)
  }
  for (const nothing of [undefined, null, {}, true, 'awaited', { other: true }]) assert.equal(Sleep.isSleepExemptForActivity(nothing), false)
  assert.equal(Sleep.isSleepExemptForActivity({ get awaited() { throw new Error('x') }, agentActive: true }), true)
})

test('잠: 일이 도는 카드는 화면 밖에 있거나 작게 보여도 잠들지 않고, 일이 끝나면 전처럼 잠든다', () => {
  let working = true
  for (const more of [{}, { rect: () => IN_VIEW, scale: () => 0.2 }]) {
    working = true
    const b = bed({ sleepExempt: () => working, ...more })
    b.pass(60_000); assert.deepEqual(b.log, [])
    working = false; b.pass(2500); assert.deepEqual(b.log.map(([, awake]) => awake), [false])
  }
})

test('잠: 이미 잠든 카드에 일이 생기면 바로 다음 차례에 깨어난다', () => {
  let working = false
  const b = bed({ sleepExempt: () => working })
  b.pass(2500); assert.equal(b.sleeper.isAsleep('card-1'), true)
  working = true; b.pass(Sleep.TICK_MS)
  assert.deepEqual([b.sleeper.isAsleep('card-1'), b.log.at(-1)[1]], [false, true])
})

test('잠: 재우려고 사진을 찍는 사이 일이 생기면 재우지 않는다', async () => {
  let working = false, taken
  const b = bed({ sleepExempt: () => working, prepareSleep: () => new Promise(resolve => { taken = resolve }) })
  b.pass(2500); assert.equal(b.sleeper.states()[0].preparing, true)
  working = true; b.pass(Sleep.TICK_MS)
  taken({ framed: true }); await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual([b.sleeper.isAsleep('card-1'), b.log.some(([, awake]) => awake === false)], [false, false])
})

test('잠: 알려 주지 않거나, 아니라고 하거나, 정확히 참이 아니거나, 묻다가 탈이 나면 모두 전과 똑같다', () => {
  const run = more => { const b = bed(more); b.pass(5000); b.see(IN_VIEW); b.pass(2000); b.see(AWAY); b.pass(5000); return b.log }
  const before = run({})
  assert.deepEqual(before.map(([, awake]) => awake), [false, true, false])
  for (const sleepExempt of [undefined, null, true, () => false, () => undefined, () => 'true', () => 1, () => { throw new Error('no answer') }]) assert.deepEqual(run({ sleepExempt }), before, String(sleepExempt))
})
