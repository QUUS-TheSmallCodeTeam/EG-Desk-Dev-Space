// 사람이 말한 기한이 그 결정에만 걸리고, 기한이 지나도 다른 글을 데려가지 않는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixtureRepo, git, mcpClient, t3Citation } from './helpers.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { renderPage } from '../src/formatter.mjs'
import { localPage, sharedPage } from '../src/shared-page.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { detourEnd, lifetimeFromSpeech, lifetimeState } from '../src/wiki-lifetime.mjs'
import { summaryKey } from '../src/wiki-editor-work.mjs'

const DAY = 86_400_000
const TUESDAY = '2026-12-29T05:00:00Z'
const [TODAY, TOMORROW, WEEK, NEXT_WEEK] = ['2026-12-29', '2026-12-30', '2027-01-03', '2027-01-10'].map(day => day + 'T15:00:00.000Z')

function opened(t, pages) {
  const f = fixtureRepo()
  let now = Date.parse(TUESDAY)
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  indexRepo(store, f.root, pages && { catalog: { version: 1, pages } })
  return { ...f, store, pass: days => { now += days * DAY } }
}
const said = (userMessage, quote, over) => ({ area: 'process', kind: 'decision', title: '일일 보고 분량', readWhen: '일일 보고를 쓸 때',
  note: '하루 보고는 짧게 적는다.', why: '분량을 정했다.', evidence: { kind: 'said', quote }, userMessage, ...over })

test('한 말에 든 다른 일의 마감은 앞으로 지킬 결정의 기한이 아니다', t => {
  const read = (text, quote) => lifetimeFromSpeech(text, TUESDAY, quote)?.at ?? null
  for (const [text, quote] of [
    ['내일까지 발표 자료 초안을 만들어 줘. 그리고 앞으로 커밋 메시지는 항상 한국어로 써 줘.', '커밋 메시지는 항상 한국어로'],
    ['내일까지 초안 만들어 줘 커밋 메시지는 한국어로 써', '커밋 메시지는 한국어로'],
    ['내일까지 끝내고, 앞으로는 커밋 전에 시험부터 돌려.', '커밋 전에 시험부터'],
    ['내일까지 끝내고 커밋 전에는 시험부터 돌려.', '커밋 전에는 시험부터'],
    ['커밋은 한국어로 쓰고 내일까지 마무리해 줘.', '커밋은 한국어로'],
    ['표는 접고 이번 주까지는 합계를 먼저 보여 줘.', '표는 접고'],
    ['오늘까지 한 일은 요약하고 표는 가로로 놓아 줘.', '표는 가로로'],
    ['2026-12-31까지의 매출만 보고 합계는 맨 위에 둬.', '합계는 맨 위에'],
    ['이번 주까지만 이 표로 보고해 줘. 합계는 맨 위에 둬.', '합계는 맨 위에'],
    ['이번 주까지는 보고를 세 줄로 써도 될까?', '보고를 세 줄로'],
  ]) assert.equal(read(text, quote), null, text)
  for (const [text, quote, until] of [
    ['이번 주까지는 보고를 세 줄로 써. 알겠지?', '보고를 세 줄로', WEEK],
    ['이번 주까지는 표를 접고 합계를 먼저 보여 줘.', '합계를 먼저 보여', WEEK],
    ['이번 주까지 보고 분량은 세 줄로 해.', '세 줄로 해', WEEK],
    ['앞으로 이번 주까지는 보고를 세 줄로 써.', '보고를 세 줄로', WEEK],
    ['보고는 세 줄로 써. 이번 주까지만.', '보고는 세 줄로', WEEK],
    ['보고는 세 줄로 써 줘. 내일까지는 그렇게 해 줘.', '보고는 세 줄로', TOMORROW],
    ['오늘까지만 보고는 세 줄로 써.', '보고는 세 줄로', TODAY],
    ['오늘까지 한 일은 요약하고 이번 주까지는 표를 가로로 놓아 줘.', '표를 가로로', WEEK],
    [t3Citation([{ text: '내일까지 다섯 줄로 쓸게요.', comment: '이번 주까지는 보고를 세 줄로 써.' }]), '보고를 세 줄로', WEEK],
  ]) assert.equal(read(text, quote), until, text)

  const { store, pass } = opened(t)
  const saved = store.recordCorrection(said('내일까지 초안을 만들어 줘. 앞으로 일일 보고는 세 줄로 써.', '일일 보고는 세 줄로'))
  assert.equal(saved.until, undefined)
  pass(30)
  assert.ok(store.getPage(saved.id))
})

test('이번 주만의 예외는 늘 지킬 글 옆에 붙었다가 기한이 지나면 혼자 사라진다', t => {
  const { store, pass } = opened(t)
  const base = store.recordCorrection(said('앞으로 일일 보고는 세 줄로 써.', '일일 보고는 세 줄로'))
  const brief = said('이번 주까지는 일일 보고는 다섯 줄로 써.', '일일 보고는 다섯 줄로', { note: '하루 보고를 조금 길게 적는다.' })
  const note = store.recordCorrection({ ...brief, targetId: base.id, baseRev: base.rev })
  const rule = store.getPage('rule/desk-experience')
  const fix = store.recordCorrection({ ...said('이번 주까지는 겹친 카드는 자동으로 풀어.', '겹친 카드는 자동으로',
    { title: '겹친 카드', readWhen: '카드를 놓을 때', note: '겹침을 푼다.' }), targetId: rule.id, baseRev: rule.rev })
  assert.deepEqual([note, fix].map(item => [item.status, item.until.at]), [['pending', WEEK], ['pending', WEEK]])
  const move = { targetId: rule.id, baseRev: rule.rev, applies: [fix.id], note: rule.summary, body: rule.body + '\n- 이번 주에는 겹침을 푼다.', why: '정정을 옮긴다.' }
  assert.throws(() => store.applyCorrections(move), { code: 'INVALID_INPUT', message: /keep에 남겨/ })
  // 뒤에서 도는 정리 담당도 옮기지 않고, 같은 일을 되풀이하지 않게 붙은 채로 마친다.
  assert.deepEqual(store.applyCorrections({ ...move, requestId: 'editor-brief' }, { fromT3: true }), { status: 'pending', id: fix.id, rev: 1, corrects: rule.id })
  assert.equal(store.pendingFor(base.id)[0].id, note.id)
  pass(8)
  assert.equal(store.getPage(base.id).summary, '하루 보고는 짧게 적는다.')
  assert.deepEqual([store.getPage(rule.id).rev, store.getPage(rule.id).body], [rule.rev, rule.body])
  assert.deepEqual([...store.pendingFor(base.id), ...store.pendingFor(rule.id)], [])
})

test('기한이 있던 결정을 고치면 기한을 잇고, 기한이 달라진 말은 같은 말로 넘기지 않는다', t => {
  const { store } = opened(t)
  const first = store.recordCorrection(said('이번 주까지는 일일 보고는 세 줄로 써.', '일일 보고는 세 줄로'))
  const edit = said('아니, 일일 보고는 세 줄 말고 다섯 줄로 해.', '세 줄 말고 다섯 줄로', { note: '하루 보고를 조금 길게 적는다.' })
  assert.equal(store.recordCorrection({ ...edit, targetId: first.id, baseRev: 1 }).until.at, WEEK)
  const longer = said('다음 주까지는 일일 보고는 다섯 줄로 써.', '일일 보고는 다섯 줄로', { note: '하루 보고를 조금 길게 적는다.' })
  assert.throws(() => store.recordCorrection({ ...longer, sameAs: first.id }), { code: 'CONFLICT', message: /기한이 달라졌어요/ })
  assert.equal(store.recordCorrection({ ...longer, targetId: first.id, baseRev: 2 }).until.at, NEXT_WEEK)
  assert.equal(store.recordCorrection({ ...longer, sameAs: first.id }).status, 'confirmed')
})

test('PR의 머리를 받아 두지 않는 사본에서도 PR이 들어올 때까지 지킬 결정이 보인다', t => {
  const { store, root, env } = opened(t)
  const saved = store.recordCorrection(said('PR #42가 main에 합쳐질 때까지 배포는 하지 말고 기다려.', '배포는 하지 말고 기다려', { title: '배포 보류', readWhen: '배포를 정할 때', note: '새 판을 내보내지 않는다.' }))
  assert.deepEqual(saved.until, { kind: 'pr', number: 42 })
  assert.ok(store.getPage(saved.id))
  git(root, env, 'commit', '--allow-empty', '-qm', 'Merge pull request #42 from feature/export')
  assert.equal(lifetimeState({ kind: 'pr', number: 42 }, root, 0), 'expired')
})

test('원문 문서가 바뀌어 위키가 붙인 정정도 사람이 닫으면 떨어지고 쪽은 그대로 남는다', t => {
  const page = { ...loadCatalog().pages.find(item => item.kind === 'ref' && !item.pinned), id: 'ref/export' }
  const { store } = opened(t, [page])
  const before = store.getPage(page.id)
  const evidence = before.sources.map(({ path, headings, sha256 }) => ({ path, headings, sha256, before: sha256 }))
  store.saveEditorPageWork(before, { kind: 'document', id: 'doc-fix/' + 'a'.repeat(16), note: '원문이 바뀌었다.', summaryKey: summaryKey(before),
    revision: 'b'.repeat(40), baseRev: before.rev, evidence })
  const fix = store.listPages().find(item => item.corrects === page.id)
  assert.deepEqual(store.resolveCorrection(fix.id, 'rejected'), { id: fix.id, corrects: page.id, outcome: 'rejected' })
  assert.equal(store.listPages().some(item => item.corrects === page.id), false)
  assert.deepEqual([store.getPage(page.id).rev, store.getPage(page.id).body], [before.rev, before.body])
})

test('요일과 날짜로 말한 기한은 말한 날의 달력으로 읽고, 알 수 없으면 읽지 않는다', () => {
  const read = text => lifetimeFromSpeech(text, TUESDAY, '보고를 세 줄로')?.at ?? null
  const end = day => new Date(Date.parse(day + 'T00:00:00+09:00') + DAY).toISOString()
  for (const [when, day] of [
    ['금요일까지는', '2027-01-01'], ['이번 주 금요일까지만', '2027-01-01'], ['월요일까지', '2027-01-04'], ['다음 주 월요일까지', '2027-01-04'],
    ['이번 주 화요일까지', '2026-12-29'], ['12월 31일까지', '2026-12-31'], ['1월 5일까지', '2027-01-05'], ['2027년 3월 2일까지', '2027-03-02'],
  ]) assert.equal(read(when + ' 보고를 세 줄로 써.'), end(day), when)
  for (const when of ['화요일까지', '이번 주 월요일까지', '2027년 2월 30일까지', '2025년 1월 5일까지', '여기까지']) assert.equal(read(when + ' 보고를 세 줄로 써.'), null, when)
})

test('기록하는 AI가 적은 시각을 기한으로 받되, 사람의 말에서 찾지 못한 때는 AI가 적은 것으로 구분한다', t => {
  const { store, pass } = opened(t)
  const six = '내일 오후 6시까지는 일일 보고를 세 줄로 써.', quote = '일일 보고를 세 줄로'
  const at = '2026-12-30T18:00:00+09:00'
  assert.throws(() => store.recordCorrection(said(six, quote)), { code: 'UNTIL_REQUIRED', message: /내일 오후 6시까지/ })
  assert.throws(() => store.recordCorrection(said(six, quote, { until: '2026-12-29T09:00:00+09:00' })), { code: 'INVALID_INPUT' }, '이미 지난 때')
  assert.throws(() => store.recordCorrection(said(six, quote, { until: '내일 6시' })), { code: 'INVALID_INPUT' })
  for (const text of ['앞으로 일일 보고를 세 줄로 써.', '내일 오후 6시까지 초안을 만들어 줘. 앞으로 일일 보고를 세 줄로 써.']) {
    const { id, until } = store.recordCorrection(said(text, quote, { until: at, separate: true })), page = store.getPage(id)
    assert.deepEqual(until, { kind: 'date', at: '2026-12-30T09:00:00.000Z', by: 'ai' }, text)
    // 붙는 글에서도, 다른 컴퓨터로 가도 누가 적은 때인지 보인다.
    assert.match(renderPage(page), /적용 기한: 2026-12-30 18:00 KST까지 \(기록한 AI가 적은 때/)
    assert.equal(localPage(sharedPage(page).page, 'print').provenance.until.by, 'ai')
  }
  // 정리 담당에게는 맞는지 보라고 알릴 수 없으므로, "앞으로"라고 한 결정에 다른 일의 마감을 붙이지 않는다.
  const later = said('내일 오후 6시까지 초안을 만들어 줘. 앞으로 일일 보고를 세 줄로 써.', quote, { until: at, separate: true, saidAt: TUESDAY })
  assert.equal(store.recordCorrection(later, { fromT3: true }).until, undefined)
  assert.throws(() => store.recordCorrection({ ...said(six, quote, { until: at }), userMessage: undefined }), { code: 'INVALID_INPUT' })
  const saved = store.recordCorrection(said(six, quote, { until: at, separate: true }))
  assert.deepEqual(saved.until, { kind: 'date', at: '2026-12-30T09:00:00.000Z' })
  assert.ok(store.getPage(saved.id))
  pass(2)
  assert.equal(store.getPage(saved.id), null)
})

test('코드가 읽은 기한은 AI가 적은 시각보다 먼저고, 다른 일의 마감이면 none으로 계속 지킬 결정을 남긴다', t => {
  const { store, pass } = opened(t)
  const read = store.recordCorrection(said('이번 주까지는 일일 보고를 세 줄로 써.', '일일 보고를 세 줄로', { until: '2027-05-01T00:00:00+09:00' }))
  assert.equal(read.until.at, WEEK)
  const until = store.recordCorrection(said('배포가 끝날 때까지 회의록은 표로 적어.', '회의록은 표로', { title: '회의록 모양', readWhen: '회의록을 쓸 때', note: '회의록 내용을 표에 담는다.', until: '2027-01-02T00:00:00Z' }))
  assert.equal(until.until.at, '2027-01-02T00:00:00.000Z')
  const kept = store.recordCorrection(said('사흘 동안 쓴 안내문은 모두 존댓말로 고쳐.', '존댓말로 고쳐', { title: '안내문 말투', readWhen: '안내문을 쓸 때', note: '안내문은 높임말을 쓴다.', until: 'none' }))
  assert.equal(kept.until, undefined)
  pass(400)
  assert.ok(store.getPage(kept.id))
})

test('"이번 주는", "오늘은"이라고 한 결정도 끝나는 때를 되묻고, 늘 지킬 결정과 다른 일에는 묻지 않는다', t => {
  const { store } = opened(t)
  const quote = '일일 보고를 세 줄로'
  for (const text of ['이번 주는 일일 보고를 세 줄로 써.', '오늘은 표를 접고 일일 보고를 세 줄로 써.', '이번달에는 일일 보고를 세 줄로 써', '사흘 동안은 표를 접고 일일 보고를 세 줄로 써.']) {
    assert.throws(() => store.recordCorrection(said(text, quote)), { code: 'UNTIL_REQUIRED' }, text)
  }
  const kept = ['밤에는 일일 보고를 세 줄로 써.', '앞으로 아침은 일일 보고를 세 줄로 써.', '오늘은 여기까지 하자. 앞으로 일일 보고를 세 줄로 써.', '오늘은 초안만 쓰고, 앞으로 일일 보고를 세 줄로 써.']
  for (const [i, text] of kept.entries()) assert.equal(store.recordCorrection(said(text, quote, { title: `보고 분량 ${i}`, separate: true })).until, undefined, text)
  for (const text of ['PR #42 머지될때까지는 일일 보고를 세 줄로 써.', 'pr 42번 합치기 전까지 일일 보고를 세 줄로 써.']) assert.deepEqual(lifetimeFromSpeech(text, TUESDAY, quote), { kind: 'pr', number: 42 }, text)
  assert.equal(lifetimeFromSpeech('PR #42를 머지해. 금요일 회의 자료까지 일일 보고를 세 줄로 써.', TUESDAY, quote), null)
})

test('위키가 때를 알 수 없는 끝을 말한 결정은 남기되, 요지에 그때가 없으면 적어 넣으라고 기록한 AI에게 알린다', async t => {
  const f = fixtureRepo()
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const record = async (text, quote, over) => (await mcp.call('wiki_record_correction', { cwd: f.root, ...said(text, quote, { separate: true, ...over }) })).data
  const pr = await record('PR 합칠 때까지 일일 보고는 세 줄로 써', '세 줄로 써')
  assert.deepEqual([pr.status, pr.until], ['saved', undefined])
  assert.match(pr.note, new RegExp(`"합칠 때까지".*targetId ${pr.id}, baseRev 1`))
  assert.match((await record('당분간 회의록은 안 써도 돼', '안 써도 돼', { title: '회의록 쉼', readWhen: '회의가 끝났을 때', note: '회의록을 남기지 않는다.' })).note, /"당분간"/)
  // 요지에 그때까지라고 적었거나, 다른 일의 마감이라고 했거나, 늘 지킬 결정이면 알릴 것이 없다.
  for (const [text, quote, over] of [
    ['PR 합칠 때까지 배포는 쉬어', '배포는 쉬어', { title: '배포 쉼', readWhen: '배포할 때', note: '열려 있는 PR이 들어올 때까지 배포하지 않는다.' }],
    ['리셋될 때까지 영수증은 모아만 둬', '모아만 둬', { title: '영수증', readWhen: '영수증을 볼 때', note: '영수증은 정리하지 않는다.', until: 'none' }],
    ['앞으로 견적은 두 벌로 뽑아', '두 벌로 뽑아', { title: '견적 벌 수', readWhen: '견적을 낼 때', note: '견적은 두 부 인쇄한다.' }],
  ]) assert.equal((await record(text, quote, over)).note, undefined, text)
})

test('"2주만", "30분 동안", "3일간"처럼 길이로 말한 기한도 되묻고, 말한 때부터 헤아린 시각을 받는다', t => {
  const { store } = opened(t)
  const quote = '일일 보고를 세 줄로', until = '2027-01-12T14:00:00+09:00'
  const record = (text, over) => store.recordCorrection(said(text, quote, { separate: true, ...over }))
  for (const [i, length] of ['2주만', '30분만', '2주 동안', '두 시간만', '3시간 동안은', '한 3일간은', '세 달 동안', '1개월만', '1주일만', '보름 동안', '한 시간 반만', '10분간', '두세 시간 정도만', '3일 뒤까지', '앞으로 일주일은', '오늘 하루는', '반나절만'].entries()) {
    const text = `${length} 일일 보고를 세 줄로 써.`
    assert.throws(() => record(text), { code: 'UNTIL_REQUIRED', message: /말한 때\(2026-12-29T14:00\+09:00\)/ }, text)
    assert.equal(record(text, { title: `보고 ${i}`, until }).until.at, '2027-01-12T05:00:00.000Z', text)
  }
  for (const text of ['일일 보고를 세 줄로 써. 2주만.', '이번 주만 일일 보고를 세 줄로 써 줄래?']) assert.throws(() => record(text), { code: 'UNTIL_REQUIRED' }, text)
  // 걸리는 시간이나 지난 동안, 되풀이하는 사이는 이 결정의 끝이 아니다.
  for (const [i, text] of ['지난 2주 동안 밀린 것까지 일일 보고를 세 줄로 써.', '최근 3일간 바뀐 것만 일일 보고를 세 줄로 써.', '오늘 한 일만 일일 보고를 세 줄로 써.',
    '세 시간 간격으로 일일 보고를 세 줄로 써.', '5분 안에 읽히게 일일 보고를 세 줄로 써.', '3일 만에 다시 말하는데 일일 보고를 세 줄로 써.'].entries()) {
    assert.equal(record(text, { title: `늘 보고 ${i}` }).until, undefined, text)
  }
  // 위키가 때로 읽지 못하는 끝도 사람이 말했으면 AI가 적은 시각을 사람이 말한 때로 받는다.
  assert.equal(record('다음 배포까지만 일일 보고를 세 줄로 써.', { until }).until.at, '2027-01-12T05:00:00.000Z')
  assert.equal(record('일일 보고를 세 줄로 써.', { until }).until.by, 'ai')
})

test('"2주일 정도 두 줄로 써 보자"처럼 길이만 어림해 말한 결정도 끝나는 때를 되묻고, AI가 적은 시각을 받는다', async t => {
  const f = fixtureRepo()
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const until = new Date(Date.now() + 14 * DAY).toISOString()
  let n = 0
  const record = async (text, quote, over) => (await mcp.call('wiki_record_correction', { cwd: f.root, ...said(text, quote, { separate: true, title: `요지 길이 ${n += 1}`, note: `요지는 짧게 적는다 ${n}.`, ...over }) })).data
  const ends = [
    ['2주일 정도 두 줄로 써 보자', '두 줄로 써 보자'], ['2주일 정도 이렇게 써 보자', '이렇게 써 보자'], ['한 이 주 정도만 두 줄로 써 보자', '두 줄로 써 보자'], ['이 주쯤 두 줄로 써 보자', '두 줄로 써 보자'],
    ['한 2주쯤 두 줄로 써 보자', '두 줄로 써 보자'], ['일주일쯤 써 보자, 요지는 두 줄로', '요지는 두 줄로'], ['요지는 두 줄로 일주일쯤 써 보자', '요지는 두 줄로'], ['삼 주 정도는 표를 접고 두 줄로 쓰자', '두 줄로 쓰자'],
    ['며칠만 두 줄로 써 보자', '두 줄로 써 보자'], ['며칠 정도 두 줄로 써 보자', '두 줄로 써 보자'], ['몇 주만 두 줄로 써 보자', '두 줄로 써 보자'], ['앞으로 한 달가량 두 줄로 써 줘', '두 줄로 써 줘'],
    ['일이 주 정도만 두 줄로 써 줘', '두 줄로 써 줘'], ['두어 주만 두 줄로 써 줘', '두 줄로 써 줘'], ['두어 달은 두 줄로 써 보자', '두 줄로 써 보자'], ['사나흘만 두 줄로 써 줘', '두 줄로 써 줘'],
    ['2주 이렇게 써 보자', '이렇게 써 보자'], ['일주일 두 줄로 써 보고 다시 정하자', '두 줄로 써 보고'], ['2주 정도 두 줄로 써 본 뒤에 정하자', '두 줄로 써 본 뒤에'], ['2주 정도 두 줄로 했으면 좋겠어', '두 줄로 했으면'], ['2주 정도 한 줄로 써 보자', '한 줄로 써 보자'],
    ['요지는 두 줄로 쓰자. 2주일 정도 이렇게 써 보자.', '요지는 두 줄로 쓰자'], ['요지는 두 줄로 쓰자. 한 2주쯤.', '요지는 두 줄로 쓰자'], ['요지는 두 줄로 쓰자. 이번 주까지야.', '요지는 두 줄로 쓰자'], ['초안 만들어 줘. 요지는 두 줄로 써. 오늘까지.', '요지는 두 줄로 써'], ['일단 2주 정도만 이렇게 해 보자. 요지는 두 줄로 써.', '요지는 두 줄로 써'],
  ]
  for (const [text, quote] of ends) {
    const asked = await record(text, quote)
    assert.equal(asked.error?.code ?? asked.code, 'UNTIL_REQUIRED', `${text} ${JSON.stringify(asked)}`)
    assert.equal((await record(text, quote, { until })).until?.at, until, text)
  }
  // 때를 되묻지는 않아도, 길이를 말했으면 AI가 읽어 적은 시각은 받는다.
  assert.equal((await record('2주 두 줄로 써 줘', '두 줄로 써 줘', { until })).until?.at, until)
  assert.match(JSON.stringify(await record('며칠만 두 줄로 써 보자', '두 줄로 써 보자')), /넉넉히/)
})

test('지난 때, 되풀이, 걸리는 시간, 뒤에 할 일을 말한 길이로는 끝을 지어내지 않는다', t => {
  const { store } = opened(t)
  const until = '2027-01-12T14:00:00+09:00'
  for (const [i, [text, quote]] of [
    ['2주 전에 정한 대로 두 줄로 써', '두 줄로 써'], ['2주 정도 전에 정한 대로 두 줄로 써', '두 줄로 써'], ['일주일에 한 번 두 줄로 써', '두 줄로 써'], ['일주일 정도에 한 번 두 줄로 써', '두 줄로 써'], ['일주일 두 번 써 보자', '두 번 써 보자'],
    ['2주 뒤에 배포할 거니까 두 줄로 써', '두 줄로 써'], ['2주쯤 뒤에 배포하니 두 줄로 써', '두 줄로 써'], ['2주 뒤에 배포하자. 요지는 두 줄로 써', '요지는 두 줄로 써'], ['30분 정도 걸리는 일은 두 줄로 써', '두 줄로 써'], ['30분쯤 일찍 두 줄로 써', '두 줄로 써'],
    ['2주 정도 써 보니 두 줄로 쓰는 게 낫겠어', '두 줄로 쓰는 게 낫겠어'], ['일주일쯤 써 봤는데 두 줄로 쓰는 게 좋아', '두 줄로 쓰는 게 좋아'], ['지난 2주 정도 쓴 것처럼 두 줄로 써', '두 줄로 써'], ['2주 정도 된 글은 두 줄로 줄여', '두 줄로 줄여'],
    ['하루 일정은 두 줄로 써 보자', '두 줄로 써 보자'], ['일주일 계획은 두 줄로 써 보자', '두 줄로 써 보자'], ['하루 두 줄로 써 보자', '두 줄로 써 보자'], ['10분 정도 분량으로 두 줄로 써', '두 줄로 써'], ['30분 정도의 회의는 두 줄로 써', '두 줄로 써'],
    ['2주마다 두 줄로 써', '두 줄로 써'], ['이 주제만 두 줄로 써', '두 줄로 써'], ['이 일 정도는 두 줄로 써', '두 줄로 써'], ['이 분만 존댓말로 불러', '존댓말로 불러'], ['요지는 두 줄 정도로 써', '두 줄 정도로 써'], ['오늘까지 초안 써 줘. 2주 정도 걸릴 거야. 앞으로 요지는 두 줄로 써', '요지는 두 줄로 써'],
    ['초안 만들어 줘. 오늘까지야. 보고는 두 줄로 써', '보고는 두 줄로 써'], ['보고는 두 줄로 써. 내일까지 부탁해.', '보고는 두 줄로 써'], ['30분쯤 걸립니다만 두 줄로 써 주세요', '두 줄로 써 주세요'], ['매일 10분 정도 보고를 두 줄로 정리해', '두 줄로 정리해'], ['답이 없으면 30분 정도 기다렸다가 두 줄로 다시 물어', '두 줄로 다시 물어'],
    ['기록은 2주 정도 남겨 두고 두 줄로 써', '두 줄로 써'], ['대화가 2주 정도 쌓이면 두 줄로 줄여', '두 줄로 줄여'], ['2주 정도 안 쓴 카드는 두 줄로 접어', '두 줄로 접어'], ['1월 13일쯤 두 줄로 정리해 보자', '두 줄로 정리해 보자'], ['확인한 시간만 두 줄로 적어', '두 줄로 적어'],
    // 보여 주거나 세는 양이다.
    ['목록에는 3개월만 보여 줘', '목록에는 3개월만 보여 줘'], ['최근 것부터 2주만 표에 보여 주고 두 줄로 써', '두 줄로 써'], ['표에는 1월 한 달만 보여 줘', '표에는 1월 한 달만 보여 줘'], ['방문은 두어 달만 세어서 두 줄로 써', '두 줄로 써'], ['목록에는 3개월 정도 보여 줘', '목록에는 3개월 정도 보여 줘'], ['기록은 1년만 보관해', '기록은 1년만 보관해'],
  ].entries()) {
    const record = over => store.recordCorrection(said(text, quote, { separate: true, title: `늘 요지 ${i}`, note: `요지는 짧게 적는다 ${i}.`, ...over }))
    assert.equal(record({ until }).until.by, 'ai', text)
    assert.equal(record().until, undefined, text)
  }
})

// 화요일 오후 2시(한국 시각)에 한 말이다.
test('잠깐 다른 일을 시키고 돌아가라는 말은 말투가 달라도 끝을 읽고, 읽지 못한 끝은 지어내지 않는다', () => {
  const end = text => { const at = detourEnd(text, TUESDAY); return at && new Date(Date.parse(at) + 9 * 3600_000).toISOString().slice(8, 16) }
  for (const text of ['예전 지시를 잠시 멈추고 지금 지시를 두 시간 동안 한 다음 되돌아가', '두 시간만 이거 먼저 하고 하던 거 계속해', '2시간만 이거부터 하고 원래 하던 거 해', '이거 먼저 두 시간 하고 아까 하던 일로 돌아가',
    '두 시간만 이거 하고 다시 예전 지시대로', '두 시간만 이거 하고 원래 작업 계속해', '두 시간 정도 고치고 나서 하던 거 마저 해 줘', '두 시간만 이거 해 줘. 끝나면 하던 거 이어서 해', '두 시간 뒤에는 원래 일로 돌아가',
    '두 시간만 이거 하고 다 못 했어도 원래 일로 돌아가', '원래 일로 돌아가기 전에 두 시간만 이거 해', '두 시간만 이거 하고 원래대로 해', '오후 4시까지 이거 하고 원래 일로 돌아가']) assert.equal(end(text), '29T16:00', text)
  for (const [text, at] of [['오늘 오후 6시 반까지만 이거 하고 하던 거 계속해', '29T18:30'], ['내일 점심 전까지만 이거 하고 하던 일로 돌아가', '30T12:00'], ['정오까지 이거 하고 하던 일로 돌아가', null],
    ['내일까지 이거 끝내고 하던 거 계속해', '31T00:00'], ['12월 31일 오후 6시까지 이거 하고 원래 일로 돌아가', '31T18:00']]) assert.equal(end(text), at, text)
  // 돌아가라는 말은 맞지만 끝이 없거나, 이미 지났거나, 오전인지 오후인지 모르거나, 코드가 읽지 못하는 날이다.
  for (const text of ['이것부터 하고 원래 일로 돌아가', '다시 예전 지시대로', '원래 작업 계속해', '원래 하던 거 해', '내일 6시까지 이거 하고 원래 일로 돌아가', '06:30까지 이거 하고 원래 일로 돌아가', '내일 자정까지 이거 하고 원래 일로 돌아가', '오전 9시까지 이거 하고 원래 일로 돌아가', '금요일 오후 6시까지 이거 하고 원래 일로 돌아가',
    '퇴근 전까지 이거 하고 원래 일로 돌아가', '두 시간 걸렸으니 원래 일로 돌아가', '두 시간 동안 고쳤는데 안 되네. 원래 일로 돌아가', '두 시간만에 끝났네. 원래 일로 돌아가', '두 시간 전에 하던 일로 돌아가', '오후 6시까지 원래 작업 계속해']) assert.equal(end(text), null, text)
  // 돌아가라는 말이 아니면 앞서 적어 둔 끝을 건드리지 않는다.
  for (const text of ['하던 거 계속해', '하던 거 이어서 해', '두 시간 걸렸어', '두 시간 걸렸어. 하던 거 계속해', '6시까지 해 줘', '오후 6시까지 하던 거 계속해', '두 시간만 하던 거 계속해', '두 시간만 자고 하던 거 계속할게', '두 시간만 이거 하고 하던 거 계속해도 될까?',
    '글자 크기 원래대로 해 줘', '두 시간만 화면 원래대로 해 줘', '두 시간만 이거 하고 기존 작업 목록 정리해 줘', '이전 작업 커밋해 줘', '원래 작업을 계속해 왔는데 느려', '원래 거랑 똑같이 해 줘']) assert.equal(end(text), undefined, text)
  // 이어 주는 말과 돌아가라는 말이 달라도 같은 뜻으로 읽는다.
  for (const text of ['두 시간 동안은 이거 우선으로 해. 시간 지나면 전에 하던 거 다시 시작하고', '두 시간은 이 오류만 파. 그러고 나서 기존 작업 재개해', '두 시간만 이거 하고 원위치해', '두 시간만 이거 해 줘. 그다음엔 원래 하던 걸로 넘어가',
    '두 시간 안에 이거 끝내고 중단했던 일 다시 시작해', '오후 4시까진 로그인 문제만 보고, 그 뒤엔 원래 계획대로 진행해', '오후 4시 전까지만 이거 하고 그다음부터는 하던 거 다시 해', '지금은 이거 먼저 하고 오후 4시부터는 하던 거 다시 해',
    '두 시간 이거 하고 하던 개발 이어서 해', '오후 네 시까지는 이거, 그다음은 하던 거', '두 시간만 이거 봐 줘. 다 못 고쳐도 놔둔 거 마저 하고', '두 시간만 이걸 보고 있다가 아까 하던 화면 작업으로 돌아가고', '두 시간만 이거 도와주고 네가 하던 일 계속해', '두 시간만 이거 보고 그 뒤엔 원래 하던 시험 계속 돌려 줘']) assert.equal(end(text), '29T16:00', text)
  // 아침, 저녁, 밤, 새벽을 붙인 시각을 읽고, 시각 없이 때만 말하면 "오늘까지"가 그날의 끝이듯 그 때의 끝으로 읽는다.
  for (const [text, at] of [['오늘 저녁까지는 이거 하고 그 뒤엔 하던 거 다시 해', '29T21:00'], ['저녁 7시 반까지만 이거 하고 그 후엔 아까 그거 마저 해', '29T19:30'], ['내일 아침 9시까지 이거 먼저 끝내고 원래 하던 작업으로 돌아가줘', '30T09:00'],
    ['내일 아침까지 이거 하고 하던 거 이어서 해', '30T09:00'], ['밤 12시까지 이것만 하고 하던 거 마저 하자', '30T00:00'], ['오늘 밤까지는 이거 하고 내일부터는 하던 거 다시 해', '30T00:00'], ['새벽 2시까지만 이거 돌리고 하던 거 다시 해', '30T02:00'],
    ['저녁 먹기 전까지만 이거 하고 하던 거 다시 해', '29T18:00'], ['오늘 하루는 이거에만 매달려. 내일부터 원래 하던 거 하면 돼', '30T00:00'], ['이번 주는 이거 하고 다음 주부터 원래 계획대로 가자', '04T00:00'], ['저녁 25시까지 이거 하고 하던 거 다시 해', null],
    ['낮 3시까지 이거 하고 하던 거 다시 해', '29T15:00'], ['금요일 저녁까지 이거 하고 하던 거 다시 해', undefined], ['금요일 저녁 18:30까지 이거 하고 원래 일로 돌아가', null]]) assert.equal(end(text), at, text)
  // 오전, 오후를 말하지 않은 시각은 다음에 오는 그 시각이다. "오늘"을 말했는데 오늘 안에 없으면 읽지 않는다.
  for (const [text, at] of [['6시까지만 이거 하고 하던 거 계속해', '29T18:00'], ['오늘 6시 반까지만 이거 하고 하던 거 계속해', '29T18:30'], ['6:30까지 이거 하고 하던 거 계속해', '29T18:30'], ['열두 시까지 이거 하고 하던 거 계속해', '30T00:00'], ['1시까지 이거 하고 하던 거 계속해', '30T01:00'],
    ['오늘 1시까지 이거 하고 하던 거 계속해', null], ['4시부터는 하던 거 다시 해', '29T16:00'], ['자정까지 이거 하고 하던 거 계속해', '30T00:00'], ['90분간 이거 하고 하던 거 계속해', '29T15:30'], ['90분간은 이것만 봐. 끝나면 하던 거 이어서 해', '29T15:30'],
    ['두 시간만 이거 하고 그 작업 재개해', '29T16:00'], ['두 시간만 이거 봐 주고 원래 자리로 복귀해', '29T16:00'], ['6시까지만 이것부터 하고 원래 자리로', '29T18:00'],
    ['두 시간만 이거 하고 카드를 원래 자리로 돌려놔', undefined], ['두 시간만 이거 하고 카드가 원래 자리로 돌아가게 해', undefined],
    ['오늘까지 이거 고쳐 줘. 카드를 옮겼다 놓으면 원래 자리로 돌아가', undefined], ['6시까지 고쳐 줘. 카드를 옮겨도 원래 자리로 돌아가.', undefined],
    ['6시까지 고쳐 줘. 메모 카드를 놓으면 원래 자리로 가 버려', undefined], ['내일까지 이 오류 잡아 줘. 창을 껐다 켜면 원래 자리로 가 있어', undefined],
    ['한 시간 안에 고쳐 줘. 카드를 끌고 놓으면 원래 자리로 가는 문제야', undefined], ['오늘 안에 이것만 봐 줘. 카드를 놓으면 원위치로 가는 거', undefined],
    ['30분만 봐 줘. 지도를 옮기면 원래 자리로 돌아가!', undefined], ['오늘까지 카드 고치고 원래 자리로 가게 해 줘', undefined], ['30분만 카드를 끌어 보고 원래 자리로 가는지 봐 줘', undefined],
    ['30분만 쉬고 그 작업 마저 할게', undefined], ['두 시간 간격으로 하던 거 저장해', undefined], ['7시까지 회의야. 하던 거 계속해', undefined]]) assert.equal(end(text), at, text)
  assert.equal(new Date(Date.parse(detourEnd('6시까지만 이거 하고 하던 거 계속해', '2026-12-29T22:00:00+09:00')) + 9 * 3600_000).toISOString().slice(8, 16), '30T06:00')
  // 끝은 있지만 돌아가라는 말이 아니거나, 사용자가 자리를 비우는 동안을 말한 것이다.
  for (const text of ['오늘 저녁까지 보고서 초안 만들어 줘', '두 시간 동안은 알림 보내지 마', '30분만 기다렸다가 서버 다시 시작해', '저녁 7시까지 끝내고 결과는 원래 폴더에 넣어 줘', '두 시간은 걸리겠지만 계획대로 진행해', '한 시간만 쉬었다가 다음 단계로 넘어가', '다음 주에는 새 계획대로 가자',
    '오늘까지는 무료로 두고 내일부터는 원래 가격대로 받아', '저녁까지 하던 거 다시 해 줘', '두 시간만 자고 하던 거 다시 시작할게', '두 시간만 자고 올게. 하던 거 계속해', '저녁 7시까지 회의야. 하던 거 계속해', '두 시간 뒤에 돌아오면 알려 줘', '내일은 계획대로 진행해', '이틀은 이 색으로 쓰고 별로면 원래 색으로 돌려 줘',
    '이전 작업은 넘어가고 다음 것부터 해 줘', '기존 계획이 둘이어서 하나로 합쳐 줘']) assert.equal(end(text), undefined, text)
  // 긴 글을 붙인 말도 훅을 오래 붙들지 않는다.
  const from = performance.now()
  assert.equal(end('두 시간만 이거 하고 '.repeat(10_000)), undefined)
  assert.ok(performance.now() - from < 2000)
})

test('"1월 한 달은"처럼 달의 이름으로 말하면 그 달의 끝까지로 읽고, 이미 지난 달이면 다음 해로 짐작하지 않고 되묻는다', t => {
  const { store } = opened(t)
  let n = 0
  const record = (text, over) => store.recordCorrection(said(text, '두 줄로 써', { separate: true, title: `그 달의 요지 ${n += 1}`, note: `요지는 짧게 적는다 ${n}.`, ...over })).until?.at
  const end = month => new Date(`${month}-01T00:00:00+09:00`).toISOString()
  for (const [when, next] of [['1월 한 달은', '2027-02'], ['1월 한 달만', '2027-02'], ['1월 한 달 동안', '2027-02'], ['12월 한 달은', '2027-01'], ['내년 3월 한 달은', '2027-04'], ['2027년 11월 한 달 내내', '2027-12']]) {
    assert.equal(record(`${when} 두 줄로 써.`), end(next), when)
  }
  for (const when of ['11월 한 달은', '7월 한 달만', '올해 1월 한 달은', '2026년 10월 한 달 동안', '이번 달 한 달은', '1월은']) {
    assert.throws(() => record(`${when} 두 줄로 써.`), { code: 'UNTIL_REQUIRED' }, when)
    assert.equal(record(`${when} 두 줄로 써.`, { until: '2027-02-01T00:00:00+09:00' }), end('2027-02'), when)
  }
  // 지난 달의 일, 해마다 하는 일, 그 달의 크기를 말한 것은 이 결정의 끝이 아니다.
  for (const text of ['1월 한 달 동안 쓴 글은 두 줄로 써.', '작년 1월 한 달은 길었으니 두 줄로 써.', '매년 1월 한 달은 두 줄로 써.', '1월 한 달 계획은 두 줄로 써.', '1월 한 달은 쉬고, 앞으로 두 줄로 써.']) assert.equal(record(text), undefined, text)
})

test('사람의 말에 없는 때를 AI가 적으면 받아 두고, 맞는지 보라고 알리며, 사람이 정한 때로 적지 않는다', async t => {
  const f = fixtureRepo()
  const mcp = mcpClient(t, { env: f.env, cwd: f.root })
  const at = new Date(Date.now() + 14 * DAY).toISOString()
  const call = async (text, quote, over) => (await mcp.call('wiki_record_correction', { cwd: f.root, ...said(text, quote, over) })).data
  const page = async id => (await mcp.call('wiki_get', { cwd: f.root, ids: [id] })).data.pages[0]
  const saved = await call('일일 보고는 세 줄로 써', '세 줄로 써', { until: at })
  assert.deepEqual([saved.status, saved.until], ['saved', { kind: 'date', at, by: 'ai' }])
  assert.match(saved.note, new RegExp(`^사람의 말에서 끝나는 때를 찾지 못했어요\\. 이 시각이 맞는지 보고, 아니면 빼 주세요.*targetId ${saved.id}, baseRev 1.*none`))
  assert.deepEqual((await page(saved.id)).until, { kind: 'date', at, by: 'ai' })
  // 같은 말을 다시 들은 것으로는 그 쪽의 기한을 바꾸지 않는다.
  const again = await call('일일 보고는 세 줄로 쓰라고', '세 줄로 쓰라고', { sameAs: saved.id, until: new Date(Date.now() + 3 * DAY).toISOString() })
  assert.deepEqual([again.status, (await page(saved.id)).until.at], ['confirmed', at])
  assert.match(again.note, /끝나는 때를 찾지 못해/)
  // 알려 준 대로 빼면 계속 지킬 결정이 된다.
  const kept = await call('일일 보고는 세 줄로 써', '세 줄로 써', { targetId: saved.id, baseRev: 1, until: 'none' })
  assert.deepEqual([kept.status, kept.id, kept.until, kept.note], ['updated', saved.id, undefined, undefined])
  assert.equal((await page(saved.id)).until, undefined)
  // 사람이 끝을 말한 결정은 그대로 사람이 정한 때다. AI가 적은 때가 그것을 바꾸지 않는다.
  const own = await call('회의록은 2주만 표로 적어', '표로 적어', { title: '회의록 모양', readWhen: '회의록을 쓸 때', note: '회의록 내용을 표에 담는다.', until: at })
  assert.deepEqual([own.until, own.note], [{ kind: 'date', at }, undefined])
  const edit = await call('회의록 표에 날짜 칸도 넣어', '날짜 칸도 넣어', { title: '회의록 모양', readWhen: '회의록을 쓸 때', note: '회의록 내용을 날짜 칸이 있는 표에 담는다.', targetId: own.id, baseRev: 1, until: new Date(Date.now() + 90 * DAY).toISOString() })
  assert.deepEqual([edit.status, edit.until], ['updated', { kind: 'date', at }])
})
