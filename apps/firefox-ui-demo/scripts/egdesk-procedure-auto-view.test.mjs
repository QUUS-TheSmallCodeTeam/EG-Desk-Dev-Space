// Flag EGDESK_BROWSER_PROCEDURE_AUTO (default off): the pure views of a saved procedure that keeps itself in shape
// (EGDeskProcedureAutoView, and what EGDeskProcedureView and EGDeskBrowserStepsView add for it). No screen, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as Auto from '../overlay/resources/EGDeskProcedureAutoView.sys.mjs'
import * as Proc from '../overlay/resources/EGDeskProcedureView.sys.mjs'
import * as Steps from '../overlay/resources/EGDeskBrowserStepsView.sys.mjs'
import { SIGNIN_HOSTS } from '../overlay/resources/EGDeskSurfaceState.sys.mjs'
import { browserStepFrame } from '../helper/egdesk-browser-steps-channel.mjs'

const source = name => readFileSync(new URL(`../overlay/resources/${name}`, import.meta.url), 'utf8')
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:'"`\\])\/\/.*$/gm, '$1')
const NOW = new Date(2026, 11, 26, 12, 0).getTime()
const at = (month, day, hour, minute) => new Date(2026, month - 1, day, hour, minute).getTime()
// Made-up values with the shape of a secret, put together here so that no line of this file holds one.
const API_KEY = ['sk', 'proj', 'abcdefghijklmnop1234'].join('-')
const PASSWORD_LINE = `비밀번호: ${['hunter', '2'].join('')}`
const PERSON_NUMBER = ['900101', '1234567'].join('-')
const CARD_NUMBER = ['4242', '4242', '4242', '4242'].join('-')
const MARKUP = '<img src=x onerror=alert(1)>'
const PASS = ['mySecret', 'Value99'].join(''), TOKEN = ['mysecret', 'token12345'].join('')
const KEY_HEAD = API_KEY.slice(0, 11), KEY_TAIL = API_KEY.slice(11)
const LEAKS = ['hunter', 'cretValue', 'crettoken', 'defghijklmnop', '1234567', '4242-4242']
// Characters nobody sees: word joiner, soft hyphen, grapheme joiner, Mongolian separator, a picture-form mark, a Hangul filler, zero width space, byte order mark, a control.
const UNSEEN = ['\u2060', '\u00ad', '\u034f', '\u180e', '\ufe0f', '\u3164', '\u200b', '\ufeff', '\u0001']

const autoSummary = (extra = {}) => ({
  runCount: 12, successCount: 11, failCount: 1, successRate: 92, medianMs: 1400, lastRunAt: NOW,
  stale: false, staleSteps: [], staleReason: null, hasPendingSuggestion: false, suggestionPreview: null, ...extra,
})
const preview = (extra = {}) => ({
  id: 'sug-0123456789ab', baseStepsCount: 5, candidateStepsCount: 3, baseMedianMs: 2000, candidateMs: 1400,
  reason: 'fewer_steps', createdAt: NOW, ...extra,
})
const recording = (extra = {}) => ({
  recordingId: 'rec-20261226090000-0a1b2c', label: '배송 조회 시연', startedAt: at(12, 26, 9, 0), endedAt: at(12, 26, 9, 3),
  hosts: ['erp.example'], cards: [{ cardId: 'browser-a', host: 'erp.example', stepCount: 4 }], humanStepCount: 4, hasSensitiveSteps: false, ...extra,
})

// ---- no browser globals ----

test('the modules name no browser global, no bare timer and no markup sink, and hold no long dash', () => {
  const GLOBALS = /\b(?:window|document|fetch|ChromeUtils|Services|localStorage|HTMLElement|setTimeout|setInterval|innerHTML|outerHTML|insertAdjacentHTML)\b/g
  assert.deepEqual(source('EGDeskProcedureAutoView.sys.mjs').match(GLOBALS), null, 'not even in a comment of the new module')
  for (const name of ['EGDeskProcedureView.sys.mjs', 'EGDeskBrowserStepsView.sys.mjs']) assert.deepEqual(withoutComments(source(name)).match(GLOBALS), null, name)
  for (const name of ['EGDeskProcedureAutoView.sys.mjs', 'EGDeskProcedureView.sys.mjs', 'EGDeskBrowserStepsView.sys.mjs']) {
    assert.equal(/[\u2013\u2014]/.test(source(name)), false, `${name}: long dash`)
    assert.equal(/\p{Extended_Pictographic}/u.test(source(name)), false, `${name}: picture letter`)
  }
})

// ---- the gate ----

test('gate: both capabilities, exactly true; the bridge state and its capabilities read the same', () => {
  const both = { browserProcedures: true, browserProcedureAuto: true }
  assert.equal(Auto.procedureAutoEnabled(both), true)
  assert.equal(Auto.procedureAutoEnabled({ capabilities: both }), true)
  for (const caps of [{ browserProcedures: true }, { browserProcedureAuto: true }, { ...both, browserProcedures: false }, { ...both, browserProcedureAuto: 'on' }, { ...both, browserProcedures: 1 }, {}]) {
    assert.equal(Auto.procedureAutoEnabled(caps), false, JSON.stringify(caps))
    assert.equal(Auto.procedureAutoEnabled({ capabilities: caps }), false, JSON.stringify(caps))
  }
  for (const nothing of [undefined, null, 'on', true, { capabilities: null }]) assert.equal(Auto.procedureAutoEnabled(nothing), false)
  assert.equal(Auto.procedureAutoEnabled({ get capabilities() { throw new Error('dead') } }), false)
})

// ---- how a procedure is doing ----

test('durations: one decimal under ten seconds, whole seconds from there, nothing for a value that is none', () => {
  assert.deepEqual([1400, 500, 20, 0, 10000, 12600].map(Auto.formatDurationShort), ['1.4초', '0.5초', '0.1초', '0.1초', '10초', '13초'])
  assert.equal(Auto.formatDurationShort(86_400_000), '86400초', 'a whole day is the most')
  for (const bad of [null, undefined, NaN, Infinity, -1, '1400', 86_400_001, 1e308]) assert.equal(Auto.formatDurationShort(bad), '')
  assert.equal(Auto.formatProcedureStats(autoSummary({ medianMs: 1e308 })).text, '12회 실행 · 성공률 92%')
})

test('stats: runs, success rate and median time; no runs say nothing; a missing part is left out', () => {
  assert.deepEqual(Auto.formatProcedureStats(autoSummary()), { text: '12회 실행 · 성공률 92% · 중앙 1.4초', runCount: 12, successRate: 92, medianText: '1.4초' })
  assert.equal(Auto.formatProcedureStats(autoSummary({ successRate: 0, medianMs: null })).text, '12회 실행 · 성공률 0%', 'a rate of zero is a rate')
  assert.equal(Auto.formatProcedureStats(autoSummary({ successRate: null })).text, '12회 실행 · 중앙 1.4초')
  const none = { text: '', runCount: 0, successRate: null, medianText: '' }
  for (const auto of [null, undefined, {}, [], 'x', autoSummary({ runCount: 0, successRate: null, medianMs: null }), autoSummary({ runCount: 0 }), autoSummary({ runCount: -3 }), autoSummary({ runCount: '12' }), autoSummary({ runCount: NaN })]) {
    assert.deepEqual(Auto.formatProcedureStats(auto), none)
  }
  for (const rate of [101, -1, NaN, '92']) assert.equal(Auto.formatProcedureStats(autoSummary({ successRate: rate })).successRate, null, String(rate))
})

test('stale: a badge, the reason code, the steps and the way back; only when it is marked so', () => {
  assert.deepEqual(Auto.procedureStaleView(autoSummary({ stale: true, staleSteps: ['s2', '_start'], staleReason: 'target_not_found' })), {
    badge: '낡음', reason: 'target_not_found', steps: ['s2', '_start'], hint: Auto.AUTO_COPY.staleHint, clearLabel: '다시 활성화',
  })
  for (const auto of [null, undefined, {}, autoSummary(), autoSummary({ stale: 'true', staleSteps: ['s2'] }), autoSummary({ stale: 1 })]) assert.equal(Auto.procedureStaleView(auto), null)
  const odd = Auto.procedureStaleView(autoSummary({ stale: true, staleSteps: ['s2', MARKUP, 7, null, API_KEY], staleReason: MARKUP }))
  assert.deepEqual([odd.reason, odd.steps], ['', ['s2']], 'only step names and closed codes pass')
  assert.equal(Auto.procedureStaleView(autoSummary({ stale: true, staleReason: API_KEY })).reason, '')
  assert.deepEqual(Auto.procedureStaleView({ stale: true }).steps, [])
})

test('suggestion: from the list summary or the full record, only while it waits for an answer', () => {
  const expected = {
    id: 'sug-0123456789ab', title: '더 짧은 경로 제안', summary: '5단계 -> 3단계로 줄인 경로가 검증되었습니다.',
    acceptLabel: '제안 적용', dismissLabel: '무시', baseStepsCount: 5, candidateStepsCount: 3,
  }
  assert.deepEqual(Auto.procedureSuggestionView(autoSummary({ hasPendingSuggestion: true, suggestionPreview: preview() })), expected)
  assert.deepEqual(Auto.procedureSuggestionView({ suggestion: { ...preview(), status: 'pending', draft: { name: API_KEY } } }), expected, 'the draft never reaches the view')
  for (const auto of [null, undefined, {}, autoSummary(), autoSummary({ hasPendingSuggestion: true }), autoSummary({ suggestionPreview: preview() }),
    { suggestion: null }, { suggestion: { ...preview(), status: 'dismissed' } }, { suggestion: preview() },
    autoSummary({ hasPendingSuggestion: true, suggestionPreview: preview({ id: MARKUP }) }),
    autoSummary({ hasPendingSuggestion: true, suggestionPreview: preview({ candidateStepsCount: 0 }) }),
    autoSummary({ hasPendingSuggestion: true, suggestionPreview: preview({ baseStepsCount: null }) })]) {
    assert.equal(Auto.procedureSuggestionView(auto), null, JSON.stringify(auto))
  }
})

test('suggestion: the sentence says only what is true of the numbers', () => {
  const view = extra => Auto.procedureSuggestionView(autoSummary({ hasPendingSuggestion: true, suggestionPreview: preview(extra) }))
  assert.equal(view({ reason: 'faster_verified', candidateStepsCount: 5 }).summary, '소요 시간을 2.0초에서 1.4초로 줄인 경로가 검증되었습니다.')
  assert.equal(view({ reason: 'faster_verified', baseMedianMs: null }).summary, '5단계 -> 3단계로 줄인 경로가 검증되었습니다.', 'no time to compare: the steps')
  // A worn-out procedure is offered a new path that may be just as long (reason 'fewer_steps' with equal counts).
  const same = view({ candidateStepsCount: 5, baseMedianMs: null, candidateMs: 1400 })
  assert.deepEqual([same.title, same.summary], ['새 경로 제안', '지금 화면에서 끝까지 진행되는 경로가 검증되었습니다.'])
  assert.equal(view({ candidateStepsCount: 5 }).summary, '소요 시간을 2.0초에서 1.4초로 줄인 경로가 검증되었습니다.', 'as long, but faster')
  assert.equal(view({ reason: 'other', candidateStepsCount: 5, baseMedianMs: 1400, candidateMs: 1400 }).title, '새 경로 제안')
  for (const [baseMedianMs, candidateMs] of [[10000, 9999], [10000, 9960], [1000, 0], [1000, -5], [0, 0], [1400, 2000], [1e308, 1400], [NaN, 1400]]) {
    assert.equal(view({ reason: 'faster_verified', candidateStepsCount: 5, baseMedianMs, candidateMs }).title, '새 경로 제안', `${baseMedianMs} to ${candidateMs}`)
    assert.equal(view({ reason: 'faster_verified', baseMedianMs, candidateMs }).summary, '5단계 -> 3단계로 줄인 경로가 검증되었습니다.')
  }
  assert.equal(view({ reason: 'faster_verified', candidateStepsCount: 5, baseMedianMs: 10000, candidateMs: 9900 }).summary, '소요 시간을 10초에서 9.9초로 줄인 경로가 검증되었습니다.')
})

// ---- recorded demonstrations ----

test('recordings: newest first, one row for each card a person worked in, words like the recent runs', () => {
  const older = recording({ recordingId: 'rec-20261220080000-ffffff', label: '', startedAt: at(12, 20, 8, 0), hasSensitiveSteps: true,
    cards: [{ cardId: 'browser-b', host: 'shop.example', stepCount: 2 }, { cardId: 'browser-c', host: 'erp.example', stepCount: 1 }, { cardId: 'browser-d', host: 'none.example', stepCount: 0 }] })
  const rows = Auto.recordingListRows([older, recording()], { now: NOW })
  assert.deepEqual(rows, [
    { recordingId: 'rec-20261226090000-0a1b2c', title: '배송 조회 시연', site: 'erp.example', cardId: 'browser-a', stepsText: '4단계', timeText: '오늘 09:00', hasSensitiveSteps: false },
    { recordingId: 'rec-20261220080000-ffffff', title: 'shop.example', site: 'shop.example', cardId: 'browser-b', stepsText: '2단계', timeText: '12월 20일 08:00', hasSensitiveSteps: true },
    { recordingId: 'rec-20261220080000-ffffff', title: 'erp.example', site: 'erp.example', cardId: 'browser-c', stepsText: '1단계', timeText: '12월 20일 08:00', hasSensitiveSteps: true },
  ])
  const runs = Proc.procedureRunRows([{ runId: 'r', startedAt: at(12, 20, 8, 0), stepCount: 2 }, { runId: 'q', startedAt: at(12, 26, 9, 0), stepCount: 4 }], { now: NOW })
  assert.deepEqual([rows[0].timeText, rows[1].timeText, rows[1].stepsText], [runs[0].timeText, runs[1].timeText, runs[1].stepsText], 'the two lists of one panel read alike')
  assert.equal(Auto.recordingListRows([recording({ label: '', hosts: [], cards: [{ cardId: 'browser-a', host: '', stepCount: 1 }] })], { now: NOW })[0].title, Proc.COPY.siteUnknown)
})

test('recordings: a broken or empty one gives no row, and nothing throws', () => {
  for (const list of [undefined, null, {}, 'x', [], [null, 7, {}, []]]) assert.deepEqual(Auto.recordingListRows(list, { now: NOW }), [])
  for (const recordingId of ['', '../x', 'rec-1', `${recording().recordingId}\n`, [recording().recordingId], undefined]) assert.deepEqual(Auto.recordingListRows([recording({ recordingId })]), [], String(recordingId))
  assert.deepEqual(Auto.recordingListRows([recording({ cards: [], humanStepCount: 0 })]), [], 'nothing a person did')
  const noCards = Auto.recordingListRows([recording({ cards: null })], { now: NOW })
  assert.deepEqual(noCards.map(row => [row.cardId, row.site, row.stepsText]), [['', 'erp.example', '4단계']], 'the bridge picks the card')
  assert.deepEqual(Auto.recordingListRows([recording({ cards: [{ cardId: 'a b"', host: 'erp.example', stepCount: 4 }] })]).map(row => row.cardId), [''], 'an unusable card id is not sent back')
  assert.equal(Auto.recordingListRows([recording({ startedAt: null, endedAt: null })])[0].timeText, '')
})

test('recordings: a long name is cut; markup and secrets in a name or a site are not shown', () => {
  const title = label => Auto.recordingListRows([recording({ label })], { now: NOW })[0].title
  const long = title('가'.repeat(200))
  assert.ok(long.length <= 80 && long.endsWith('…'), long)
  assert.equal(title(`주문 ${MARKUP} 확인`), '주문 확인')
  assert.equal(title('<<b>script>주문'), '주문', 'a tag inside a tag')
  assert.equal(title('재고 < 10 확인'), '재고 < 10 확인', 'an ordinary sign stays')
  assert.equal(title('한\u0000 줄\n이름\u202e'), '한 줄 이름')
  for (const secret of [API_KEY, PASSWORD_LINE, PERSON_NUMBER, CARD_NUMBER]) {
    const shown = title(`배송 ${secret}`)
    assert.ok(shown.startsWith('배송 '), shown)
    for (const part of LEAKS) assert.equal(shown.includes(part), false, shown)
  }
  assert.equal(title(`배송 pass<b>word=${PASS}`), 'erp.example', 'a name that hides a secret is not shown: the site stands in')
})

test('recordings: a site is shown only when it is a plain host; a sign-in host is not named, in the site or the title', () => {
  const row = host => Auto.recordingListRows([recording({ label: '', cards: [{ cardId: 'browser-a', host, stepCount: 4 }] })])[0]
  for (const host of ['erp.example', 'erp.example:8443', 'erp.example:1', 'erp.example:65535', 'my_erp.example', 'intranet', 'localhost:3000', '10.0.0.7', 'xn--9n2bp8q.example', 'mylogin.example', 'claude.ai.example', 'notclaude.ai', 'openai.com']) {
    assert.deepEqual([row(host).site, row(host).title], [host, host])
  }
  for (const host of [...SIGNIN_HOSTS, 'Claude.AI', 'www.claude.ai', 'claude.ai:443', 'accounts.google.com', 'login.company.com', 'www.login.company.com:8443', 'signin.aws.amazon.com', 'auth.corp.example', 'sso.corp.example', 'oauth.corp.example', 'vault.corp.example',
    '', '.', '..', '---', '-erp.example', 'erp-.example', 'erp..example', '.erp.example', 'erp.example.', 'erp.example:', 'erp.example:0', 'erp.example:65536', 'erp.example:99999', 'erp.example:80:80', '999.1.1.1', '7', `${'a'.repeat(64)}.example`, 'a.'.repeat(4000),
    `erp.example ${MARKUP}`, `erp.example${MARKUP}`, 'https://erp.example/path', 'erp.example/path', ['user', 'erp.example'].join('@'), `erp.example:${API_KEY}`, API_KEY, 7, null, undefined, ['erp.example']]) {
    assert.deepEqual([row(host).site, row(host).title], [Proc.COPY.siteUnknown, Proc.COPY.siteUnknown], String(host).slice(0, 80))
  }
})

test('recordings: the same card of the same recording is one row; hosts that are no list are not read by letter', () => {
  const card = (cardId, stepCount) => ({ cardId, host: 'erp.example', stepCount })
  const keys = list => Auto.recordingListRows(list, { now: NOW }).map(row => [row.title, row.cardId, row.stepsText])
  assert.deepEqual(keys([recording({ cards: [card('a', 2), card('a', 5), card('b', 1)] })]), [['배송 조회 시연', 'a', '2단계'], ['배송 조회 시연', 'b', '1단계']])
  assert.deepEqual(keys([recording({ label: '첫 번째' }), recording({ label: '두 번째' })]), [['첫 번째', 'browser-a', '4단계']])
  assert.deepEqual(keys([recording({ cards: [] }), recording({ cards: [] })]).length, 1)
  assert.equal(keys([recording(), recording({ recordingId: 'rec-20261226090000-0a1b2d' })]).length, 2, 'another recording keeps its row')
  for (const hosts of ['erp.example', { 0: 'erp.example' }, null, undefined, []]) assert.equal(Auto.recordingListRows([recording({ cards: [], hosts })])[0].site, Proc.COPY.siteUnknown)
})

test('recordings: a time that is none is left out and goes last', () => {
  const time = startedAt => Auto.recordingListRows([recording({ startedAt })], { now: NOW })[0].timeText
  for (const bad of [Number.MAX_SAFE_INTEGER, 8.64e15 + 2, 1e20, -1e20, -1, 0, NaN, Infinity, null, '1000']) assert.equal(time(bad), '', String(bad))
  assert.match(time(8.64e15), /^9월 1[23]일 \d{2}:\d{2}$/, 'the last moment there is')
  for (const now of [NaN, 1e20, -1, null, 'x']) assert.equal(Auto.recordingListRows([recording()], { now })[0].timeText.includes('NaN'), false)
  const order = Auto.recordingListRows([recording({ recordingId: 'rec-20261226090000-000001', startedAt: 1e20 }), recording(), recording({ recordingId: 'rec-20261226090000-000002', startedAt: 0 })], { now: NOW })
  assert.equal(order[0].recordingId, recording().recordingId)
})

test('draft notices: one for each thing the person should check, none when there is nothing', () => {
  const stats = { recordingId: 'rec-20261226090000-0a1b2c', convertedSteps: 6, personSteps: 2, skippedOpaqueEvents: 3, startUrlInferredFromOrigin: true }
  assert.deepEqual(Auto.recordingDraftNotices(stats), [
    '비밀번호 등 민감 단계 2개는 실행 때 직접 입력으로 표시했습니다.',
    '로그인/인증 화면 기록 3건은 안전을 위해 제외했습니다.',
    '시작 주소를 녹화된 사이트 주소 기준으로 채웠습니다. 저장 전 확인해 주세요.',
  ])
  assert.deepEqual(Auto.recordingDraftNotices({ ...stats, personSteps: 0, startUrlInferredFromOrigin: false }), ['로그인/인증 화면 기록 3건은 안전을 위해 제외했습니다.'])
  for (const nothing of [null, undefined, {}, [], { personSteps: 0, skippedOpaqueEvents: 0, startUrlInferredFromOrigin: false }, { personSteps: MARKUP, skippedOpaqueEvents: -1, startUrlInferredFromOrigin: 'yes' }]) {
    assert.deepEqual(Auto.recordingDraftNotices(nothing), [])
  }
})

// ---- the procedure panel ----

const summaries = () => [
  { id: 'proc-aaaaaaaaaaaa', name: '택배 보내기', host: 'shop.example', stepCount: 5, paramNames: ['주소'], updatedAt: at(12, 25, 9, 0),
    auto: autoSummary({ stale: true, staleSteps: ['s2'], staleReason: 'target_not_found', hasPendingSuggestion: true, suggestionPreview: preview() }) },
  { id: 'proc-bbbbbbbbbbbb', name: '배송 조회', host: 'erp.example', stepCount: 2, paramNames: [], updatedAt: at(12, 26, 9, 0) },
]
const procedure = () => ({ id: 'proc-aaaaaaaaaaaa', name: '택배 보내기', start: { url: 'https://shop.example/send', host: 'shop.example' }, params: [], steps: [{ id: 's1', op: 'click', target: { label: '보내기' }, confirm: 'submit' }] })

test('panel off: the rows and the editor are the plain ones byte for byte, and there is no recordings section', () => {
  const plain = summaries().map(({ auto, ...rest }) => rest)
  for (const options of [undefined, {}, { now: NOW }, { now: NOW, procedureAuto: false }, { now: NOW, procedureAuto: 'on' }]) {
    assert.equal(JSON.stringify(Proc.procedureAutoListRows(summaries(), options)), JSON.stringify(Proc.procedureListRows(plain, options)))
    assert.equal(Proc.procedureRecordingsView([recording()], options), null)
  }
  assert.equal(JSON.stringify(Proc.procedureListRows(summaries(), { now: NOW })), JSON.stringify(Proc.procedureListRows(plain, { now: NOW })), 'the plain list never carries it')
  assert.equal(JSON.stringify(Proc.procedureAutoEditorModel(procedure(), { recordingStats: { personSteps: 2 } })), JSON.stringify(Proc.procedureEditorModel(procedure())))
  assert.deepEqual(Proc.procedureAutoListRows(undefined), [])
})

test('panel: options that are no object are no options, and rows that share an id keep their own record', () => {
  for (const options of [null, undefined, 'on', 7, true, []]) {
    assert.deepEqual(Proc.procedureAutoListRows(summaries(), options), Proc.procedureListRows(summaries()))
    assert.equal(Proc.procedureRecordingsView([recording()], options), null)
    assert.deepEqual(Proc.procedureAutoEditorModel(procedure(), options), Proc.procedureEditorModel(procedure()))
    assert.equal(Auto.recordingListRows([recording()], options).length, 1)
  }
  const twins = [{ id: 'x', name: '하나', updatedAt: 2, auto: autoSummary({ runCount: 1 }) }, { id: 'x', name: '둘', updatedAt: 2, auto: autoSummary({ runCount: 9 }) }, { id: 'x', name: '셋', updatedAt: 3 }]
  assert.deepEqual(Proc.procedureAutoListRows(twins, { now: NOW, procedureAuto: true }).map(row => [row.name, row.stats?.runCount]), [['셋', undefined], ['하나', 1], ['둘', 9]])
})

test('panel on: a row says how the procedure is doing and what it is offered; a row without a record stays plain', () => {
  const [plain, row] = Proc.procedureAutoListRows(summaries(), { now: NOW, procedureAuto: true })
  assert.deepEqual(plain, Proc.procedureListRows(summaries(), { now: NOW })[0])
  const { auto, stats, stale, suggestion, ...rest } = row
  assert.deepEqual(rest, Proc.procedureListRows(summaries(), { now: NOW })[1])
  assert.deepEqual(auto, summaries()[0].auto)
  assert.equal(stats.text, '12회 실행 · 성공률 92% · 중앙 1.4초')
  assert.equal(stale.badge, '낡음')
  assert.deepEqual([suggestion.acceptLabel, suggestion.dismissLabel], ['제안 적용', '무시'])
  const fresh = Proc.procedureAutoListRows([{ ...summaries()[1], auto: autoSummary({ runCount: 0 }) }], { now: NOW, procedureAuto: true })[0]
  assert.deepEqual([fresh.stats.text, fresh.stale, fresh.suggestion], ['', null, null])
  assert.equal('auto' in Proc.procedureAutoListRows([{ ...summaries()[1], auto: [] }], { now: NOW, procedureAuto: true })[0], false)
  assert.deepEqual(Proc.procedureAutoListRows(null, { procedureAuto: true }), [])
})

test('panel on: the recordings to make a procedure from, and what to check in the draft', () => {
  const view = Proc.procedureRecordingsView([recording()], { now: NOW, procedureAuto: true })
  assert.deepEqual([view.title, view.createLabel, view.rows.length], ['시연에서 절차 만들기', '절차 초안 만들기', 1])
  assert.deepEqual(view.rows, Auto.recordingListRows([recording()], { now: NOW }))
  assert.deepEqual(Proc.procedureRecordingsView(undefined, { procedureAuto: true }), { ...view, rows: [] })
  assert.equal(view.emptyText, '변환할 수 있는 브라우저 시연 녹화가 없습니다.')
  const { recordingNotices, ...model } = Proc.procedureAutoEditorModel(procedure(), { procedureAuto: true, recordingStats: { personSteps: 1 } })
  assert.deepEqual(recordingNotices, ['비밀번호 등 민감 단계 1개는 실행 때 직접 입력으로 표시했습니다.'])
  assert.deepEqual(model, Proc.procedureEditorModel(procedure()))
  for (const recordingStats of [undefined, null, { personSteps: 0 }]) assert.deepEqual(Proc.procedureAutoEditorModel(procedure(), { procedureAuto: true, recordingStats }), Proc.procedureEditorModel(procedure()))
})

// ---- the steps in Chat ----

const step = (seq, extra = {}) => ({ clientThreadId: 'thread-a', taskId: 'task-1', cardId: 'browser-a', seq, op: 'click', target: '검색', ok: true, ms: 300, by: 'decision', ...extra })
const saved = (seq, extra = {}) => step(seq, { via: 'procedure', procedureId: 'proc-0123456789ab', procedureName: '배송 조회', ...extra })
const normalized = raw => Steps.normalizeBrowserStep(raw, { ts: 1000 })
const blockOf = (...raws) => ({ key: 'task-1:0', taskId: 'task-1', steps: raws.map(normalized) })

test('steps: an ordinary step and its block are as before, to the key; a half or forged mark is an ordinary step', () => {
  const plain = { clientThreadId: 'thread-a', taskId: 'task-1', seq: 0, op: 'click', cardId: 'browser-a', target: '검색', ok: true, ms: 300, by: 'decision', ts: 1000 }
  assert.deepEqual(normalized(step(0)), plain)
  for (const forged of [{ via: 'reflex' }, { via: undefined }, { via: 'Procedure' }, { via: ['procedure'] }, { via: null, procedureName: '배송 조회' }, { procedureId: undefined }, { procedureId: 'proc-0123' }, { procedureId: 'proc-0123456789AB' },
    { procedureId: `proc-${'a'.repeat(33)}` }, { procedureId: 'proc-0123456789ab\n' }, { procedureId: ['proc-0123456789ab'] }, { procedureId: `proc-0123456789ab"${MARKUP}` }]) {
    assert.deepEqual(normalized(saved(0, forged)), plain, JSON.stringify(forged))
  }
  assert.deepEqual(Object.keys(Steps.browserStepsBlockView(blockOf(step(0), step(1)))).sort(), ['collapsed', 'foldable', 'hiddenCount', 'key', 'lines', 'summary', 'toggleLabel'])
  assert.deepEqual(Object.keys(Steps.browserStepsBlockView(null)).sort(), ['collapsed', 'foldable', 'hiddenCount', 'key', 'lines', 'summary', 'toggleLabel'])
  const activity = Steps.normalizeBrowserStep({ ...saved(0), op: 'activity', phase: 'start' }, { live: true })
  assert.deepEqual(Object.keys(activity).sort(), ['cardId', 'clientThreadId', 'op', 'phase', 'seq', 'taskId'], 'a start or stop mark carries no name')
})

test('steps: a block run from a saved procedure says so and names it; its lines and summary stay the same words', () => {
  assert.deepEqual(normalized(saved(0)), { ...normalized(step(0)), via: 'procedure', procedureId: 'proc-0123456789ab', procedureName: '배송 조회' })
  const { procedureBadge, procedureName, ...rest } = Steps.browserStepsBlockView(blockOf(saved(0), step(1)))
  assert.deepEqual([procedureBadge, procedureName], ['기억한 절차로 진행', '배송 조회'])
  assert.deepEqual(rest, Steps.browserStepsBlockView(blockOf(step(0), step(1))), 'also when an ordinary step follows it')
  assert.deepEqual(Auto.procedureStepBadge(blockOf(saved(0))), { label: Auto.AUTO_COPY.runningSavedBadge, procedureName: '배송 조회' })
  assert.equal(Auto.AUTO_COPY.runningSavedBadge, procedureBadge)
  const late = Steps.browserStepsBlockView(blockOf(saved(0, { procedureName: undefined }), saved(1)))
  assert.equal(late.procedureName, '배송 조회', 'the first name there is')
  assert.equal(Steps.browserStepsBlockView(blockOf(saved(0, { procedureName: 7 }))).procedureName, '')
  for (const block of [null, undefined, {}, { steps: 'x' }, blockOf(step(0)), { steps: [null, { via: 'procedure' }] }]) assert.equal(Auto.procedureStepBadge(block), null)
})

test('steps: a name shows no secret, markup, control character or endless text, also when the step was not cleaned before', () => {
  for (const secret of [API_KEY, PASSWORD_LINE, PERSON_NUMBER, CARD_NUMBER, `Bearer\u0000${API_KEY}`]) {
    const raw = saved(0, { procedureName: `배송 ${secret}` })
    for (const name of [normalized(raw).procedureName, Steps.browserStepsBlockView({ steps: [raw] }).procedureName, Auto.procedureStepBadge({ steps: [raw] }).procedureName]) {
      assert.ok(name.startsWith('배송 '), name)
      for (const part of LEAKS) assert.equal(name.includes(part), false, name)
    }
  }
  assert.equal(normalized(saved(0, { procedureName: `배송 ${MARKUP}조회\u202e\n` })).procedureName, '배송 조회')
  assert.equal('procedureName' in normalized(saved(0, { procedureName: MARKUP })), false, 'nothing left: no name')
  assert.equal([...normalized(saved(0, { procedureName: '가'.repeat(300) })).procedureName].length, 80)
})

test('names: a secret that characters nobody sees cut in two is masked where it stands', () => {
  for (const c of UNSEEN) {
    for (const secret of [`pass${c}word=${PASS}`, `비밀${c}번호: ${PASS}`, `${KEY_HEAD}${c}${KEY_TAIL}`, `Bearer${c}${TOKEN}`, `Bearer${c} ${TOKEN}`, `${c}p${c}assword${c}=${c}${PASS}`, `<${c}b>${API_KEY}`]) {
      const name = Steps.savedNameText(`배송 ${secret} 확인`), at = JSON.stringify([c, name])
      assert.ok(name.startsWith('배송 ') && name.endsWith(' 확인') && name.includes('[REDACTED]'), at)
      for (const part of LEAKS) assert.equal(name.includes(part), false, at)
    }
    assert.equal(Steps.savedNameText(`배송 <${c}script>alert(1)</${c}script> 확인`), '배송 alert(1) 확인')
    assert.equal(Steps.savedNameText(`배${c}송 조회`), '배송 조회')
  }
})

test('names: one whose secret only markup or wide letters were hiding is not shown at all', () => {
  const wide = text => [...text].map(c => (c > ' ' && c <= '~' ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join('')
  assert.equal(wide('a=').normalize('NFKC'), 'a=')
  for (const secret of [`pass<b>word=${PASS}`, `pass<b>word</b>=${PASS}`, `비밀<b>번호: ${PASS}`, `password=${PASS.slice(0, 8)}<b>${PASS.slice(8)}`, `x<b>Bearer ${TOKEN.slice(0, 3)}<i>${TOKEN.slice(3)}`, `${KEY_HEAD}<b>${KEY_TAIL}`, `Bea<b>rer ${TOKEN}`, `Bearer<b>${TOKEN}`, `Bea<b>rer<i>${TOKEN}`,
    `pass<<i>b>word=${PASS}`, `${KEY_HEAD}<b<!--x-->>${KEY_TAIL}`, `pass<\u2060b>word=${PASS}`, `x<b>${KEY_HEAD.slice(0, 3)}<i>${KEY_HEAD.slice(3)}${KEY_TAIL}`, `${PERSON_NUMBER.slice(0, 4)}<b>${PERSON_NUMBER.slice(4)}`, `${CARD_NUMBER.slice(0, 7)}<br/>${CARD_NUMBER.slice(7)}`,
    `${wide('password=')}${PASS}`, `${wide('password')}<b>${wide('=')}${PASS}`, wide(API_KEY), wide(`Bearer ${TOKEN}`), `비밀번호：${PASS}`, `Bearer ${TOKEN}${wide(TOKEN)}`]) {
    assert.equal(Steps.savedNameText(`배송 ${secret} 확인`), '', secret)
  }
  for (const secret of [`비밀번호: <b class=x>${PASS}`, `Bearer <b>${TOKEN}</b>`, `<b>password=${PASS}</b>`]) {
    const name = Steps.savedNameText(`배송 ${secret} 확인`)
    assert.ok(name.startsWith('배송 ') && name.endsWith('[REDACTED] 확인'), name)
    for (const part of LEAKS) assert.equal(name.includes(part), false, 'markup beside a space hides nothing: masked where it stands')
  }
  assert.equal('procedureName' in normalized(saved(0, { procedureName: `배송 pass<b>word=${PASS}` })), false)
})

test('names: an ordinary name keeps its words, its wide letters and its signs', () => {
  for (const name of ['배송 조회', '재고 < 10 확인', 'a < b, b > c', '배송（주） 조회', '１２월 정산', '배송 조회'.normalize('NFD'), 'BasicAuthentication 안내', '비밀번호 바꾸기', '토큰 1,234개 정리', '주문 12345678', 'task-management-board 확인']) assert.equal(Steps.savedNameText(name), name)
  for (const [raw, name] of [[`주문 ${MARKUP} 확인`, '주문 확인'], ['<b>주문</b> 확인', '주문 확인'], ['주문<br>확인<br>완료', '주문 확인 완료'], ['<!-- 메모 -->주문', '주문'], ['\u2764\ufe0f 주문', '\u2764 주문'], ['주문\n\t확인', '주문 확인'], ['주문 \u2014 확인', '주문 - 확인'], [`<b>${API_KEY}</b> 주문`, '[REDACTED] 주문']]) assert.equal(Steps.savedNameText(raw), name)
  for (const bad of [null, undefined, 7, {}, ['배송'], '', ' \u2060 ']) assert.equal(Steps.savedNameText(bad), '')
  for (const raw of [`${'가'.repeat(60)} password: ${PASS} ${'나'.repeat(60)}`, `${'가'.repeat(68)} password: ${PASS}`, `${'가'.repeat(75)} 비밀번호: ${PASS}`]) {
    const once = Steps.savedNameText(raw)
    assert.ok(once && once.length <= 80 && !once.includes('cret'), once)
    assert.equal(Steps.savedNameText(once), once, 'read again: the same')
  }
  const started = process.hrtime.bigint()
  for (const worst of ['<'.repeat(4096), '<a'.repeat(4096), `${'<'.repeat(1300)}${'b>'.repeat(1300)}`, '<b>a'.repeat(2000), 'a\u2060'.repeat(4096), 'password='.repeat(2000)]) Steps.savedNameText(worst)
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 2000, 'a hostile name does not hold the screen')
})

test('steps: the bridge frame carries the mark to the block, and reading a step again changes nothing', () => {
  const raw = saved(3, { procedureName: `배송 ${PASSWORD_LINE} ${MARKUP}${'나'.repeat(90)}` })
  const frame = browserStepFrame({ ...raw, ts: 1000 })
  assert.deepEqual([frame.via, frame.procedureId], ['procedure', 'proc-0123456789ab'])
  assert.deepEqual(browserStepFrame(frame), frame)
  const kept = Steps.addBrowserStep([], frame, { live: true })
  assert.equal(kept[0].procedureName, frame.procedureName)
  const [block] = Steps.browserStepPlacement(Steps.browserStepsFor(kept, 'thread-a')).take()
  assert.deepEqual([Steps.browserStepsBlockView(block).procedureBadge, Steps.browserStepsBlockView(block).procedureName], ['기억한 절차로 진행', frame.procedureName])
  assert.equal(['via', 'procedureId', 'procedureName'].some(key => key in browserStepFrame({ ...step(0), ts: 1000 })), false)
})
