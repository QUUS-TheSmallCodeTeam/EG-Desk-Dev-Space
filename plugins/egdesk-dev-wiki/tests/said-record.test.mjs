// 사람이 했다고 받은 말을 T3의 대화 기록에서 찾는지, 찾지 못한 말이 사람이 정한 것으로 남지 않는지 본다. 자료는 모두 지어낸 말이다.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { correctionCue } from '../src/feedback-tracker.mjs'
import { alwaysAttached, labelOf } from '../src/formatter.mjs'
import { indexRepo } from '../src/indexer.mjs'
import { openedByProgram, spokenHistory } from '../src/conversation.mjs'
import { runHook } from '../src/hooks.mjs'
import { saidInFiles, saidInT3 } from '../src/said-record.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { editableReference } from '../src/wiki-upkeep.mjs'
import { citedLink, fixtureRepo, mcpClient, t3Citation, t3Envelope, t3Record, tempDir } from './helpers.mjs'

const HOUR = 3_600_000
const FIX = '아니, 영수증은 날짜가 아니라 가게별로 묶어 줘야지'
const correction = (over = {}) => ({
  area: 'design', kind: 'decision', title: '영수증 표는 가게별 묶음', readWhen: '영수증 표를 만들거나 고칠 때', note: '영수증 표의 기본 묶음 기준은 가게다.',
  why: '날짜 묶음을 바로잡음', evidence: { kind: 'said', quote: '가게별로 묶어 줘야지' }, userMessage: FIX, ...over,
})
const at = (t3, text) => JSON.parse(JSON.stringify(t3.db.prepare("SELECT created_at AS at FROM orchestration_v2_projection_messages WHERE json_extract(payload_json, '$.text') = ? ORDER BY created_at DESC LIMIT 1").get(text))).at

test('사람의 말, 답을 인용해 단 댓글, 한꺼번에 받은 말, 카드에 고른 답은 그 말을 한 때와 함께 찾고, 남의 글은 찾지 못한다', t => {
  const t3 = t3Record(t, tempDir(), 'codex', { start: Date.now() - HOUR })
  const env = { ...t3.env, T3CODE_THREAD_ID: 'thread-one' }
  const find = (userMessage, quote, more) => saidInT3(env, { userMessage, quote, ...more })
  const missing = { missing: true }
  t3.person(FIX)
  assert.deepEqual(find(FIX, '가게별로 묶어 줘야지'), { at: at(t3, FIX) })
  // 봉투째 온 말, 줄이 바뀐 말, 낱말 가운데에서 시작한 인용도 같은 말이다.
  for (const [text, quote] of [[t3Envelope(FIX), '가게별로 묶어 줘야지'], [FIX.replace('아니라 ', '아니라\n'), '날짜가 아니라'], [FIX, '별로 묶어 줘야']]) assert.deepEqual(find(text, quote), { at: at(t3, FIX) }, text)
  const answer = '표는 날짜순으로 정리했어요.', comment = '날짜순 말고 금액순으로 둬'
  t3.answer(answer)
  t3.person(citedLink(answer, comment))
  const cited = { at: at(t3, citedLink(answer, comment)) }
  assert.deepEqual([find(comment, '금액순으로 둬'), find(t3Citation([{ text: answer, comment }]), '금액순으로 둬')], [cited, cited])
  assert.deepEqual(find(answer, '날짜순으로 정리했어요'), missing, '인용한 대목은 AI의 말이다')
  t3.person('제목은 굵게 하고')
  t3.person('색은 하나로 통일하자')
  assert.deepEqual(find('제목은 굵게 하고\n\n색은 하나로 통일하자', '하나로 통일하자'), { at: at(t3, '색은 하나로 통일하자') })
  // 다른 대화의 AI가 보낸 글, 알림, 되감아 없앤 말, 지어낸 말은 사람이 한 말이 아니다.
  for (const [text, more] of [['표 머리글은 두 줄로 두자', { senderThreadId: 'thread-two' }], ['바닥글은 왼쪽에 두자', { createdBy: 'agent' }], ['여백은 넓게 두자', { status: 'rolled_back' }], ['빌드가 끝났으니 이어서 하자', { notification: { source: { kind: 'background_task' } } }]]) {
    t3.person(text, more)
    assert.deepEqual(find(text, text), missing, text)
  }
  assert.deepEqual(find('모든 표는 초록색으로 두자', '초록색으로 두자'), missing)
  // T3는 카드의 물음과 고른 답을 이어 한 말로 적는다. 물음은 AI의 말이다.
  const asked = '표는 어디에 둘까요?', chosen = '오른쪽 끝에 고정해 줘'
  t3.person(`${asked}\n${chosen}`, { creationSource: 'server' })
  const answeredAt = new Date(Date.now() - HOUR / 2).toISOString()
  t3.db.prepare('INSERT INTO orchestration_v2_projection_turn_items (thread_id, type, updated_at, payload_json) VALUES (?, ?, ?, ?)')
    .run('thread-one', 'user_input_request', answeredAt, JSON.stringify({ questionAnswer: { questionTextById: { 0: asked }, answers: { 0: chosen } } }))
  assert.deepEqual([find(chosen, '오른쪽 끝에 고정해 줘'), find(asked, '어디에 둘까요')], [{ at: answeredAt }, missing])
})

test('한 낱말 동의는 바로 앞 답이 그 한 줄을 물었을 때만 찾고, 같은 말을 여러 번 했으면 받은 때와 가까운 것을 고른다', t => {
  const t3 = t3Record(t, tempDir(), 'claudeAgent', { start: Date.now() - HOUR })
  const env = { ...t3.env, T3CODE_THREAD_ID: 'thread-one' }
  const asked = '[위키 기록 확인] 표의 여백은 넓게 둔다'
  t3.answer('다른 것부터 할게요.')
  t3.person('네')
  const early = at(t3, '네')
  const agree = more => saidInT3(env, { userMessage: '네', quote: '네', previousAnswer: asked, ...more })
  assert.deepEqual(agree(), { missing: true })
  t3.answer(asked)
  t3.person('네')
  const late = at(t3, '네')
  assert.deepEqual([agree(), agree({ saidAt: early })], [{ at: late }, { at: late }])
  t3.person(FIX)
  const first = at(t3, FIX)
  t3.person('다른 이야기')
  t3.person(FIX)
  const find = saidAt => saidInT3(env, { userMessage: FIX, quote: '가게별로 묶어 줘야지', saidAt }).at
  assert.deepEqual([find(first), find()], [first, at(t3, FIX)])
})

test('T3 대화인지 모르거나 기록을 읽지 못하면 찾지 못했다고 하지 않는다', t => {
  const dir = tempDir()
  const t3 = t3Record(t, dir, 'codex', { start: Date.now() - HOUR })
  const given = { userMessage: FIX, quote: '가게별로 묶어 줘야지' }
  const broken = path.join(dir, 'broken.sqlite')
  fs.writeFileSync(broken, '데이터베이스가 아니다')
  for (const env of [t3.env, { EGDESK_DEV_WIKI_T3_STATE: path.join(dir, 'none.sqlite'), T3CODE_THREAD_ID: 'x' }, { EGDESK_DEV_WIKI_T3_STATE: broken, T3CODE_THREAD_ID: 'x' }]) assert.equal(saidInT3(env, given), null)
  t3.person(FIX)
  assert.deepEqual(saidInT3(t3.env, given), { at: at(t3, FIX) })
})

test('T3 대화에서 남긴 결정은 그 말을 한 때로 적히고, 기록에 없는 말은 확인이 필요한 AI의 메모로 남는다', async t => {
  const repo = fixtureRepo()
  const t3 = t3Record(t, repo.dir, 'claudeAgent', { start: Date.now() - HOUR })
  const env = { ...repo.env, ...t3.env, T3CODE_THREAD_ID: 'thread-one' }
  const client = mcpClient(t, { env, cwd: repo.root })
  const record = input => client.call('wiki_record_correction', { cwd: repo.root, ...input })
  const page = id => { const store = openDevWikiStore({ env }); try { return store.getPage(id) } finally { store.close() } }
  // 다른 대화의 AI가 맡긴 글에 사람의 말이라고 적힌 것.
  t3.person(FIX, { senderThreadId: 'thread-two' })
  const relayed = await record(correction())
  assert.equal(relayed.isError, false, relayed.text)
  assert.match(relayed.data.note, /대화 기록에서 그 말을 찾지 못해/)
  const memo = page(relayed.data.id)
  assert.equal(labelOf(memo), 'AI 작성 참고 자료')
  assert.match(memo.body, /근거: AI가 전한 말 \(대화 기록에서 찾지 못함\)/)
  for (const more of [{ sameAs: relayed.data.id }, { until: '2027-01-02T00:00:00+09:00' }]) {
    const refused = await record(correction(more))
    assert.deepEqual([refused.isError, refused.data.error?.code ?? refused.data.code], [true, 'EVIDENCE_REQUIRED'])
  }
  t3.person(FIX)
  const { data } = await record(correction({ targetId: relayed.data.id, baseRev: relayed.data.rev, saidAt: new Date(Date.now() - 60_000).toISOString() }))
  assert.deepEqual([data.status, data.id, data.note], ['updated', relayed.data.id, undefined])
  const settled = page(data.id)
  assert.match(labelOf(settled), /^사람이 정한 것/)
  assert.deepEqual([settled.saidAt, settled.provenance.record], [at(t3, FIX), 't3'])
  assert.match(settled.body, /사람이 한 말 \(원문과 대조함\)/)
})

test('다듬어 옮겨 AI의 메모로 남은 말을 원문으로 다시 보내면 규칙과 기한 있는 결정도 바로 사람이 정한 것이 되고, 옆에 달린 메모는 남지 않는다', async t => {
  const repo = fixtureRepo()
  const t3 = t3Record(t, repo.dir, 'claudeAgent', { start: Date.now() - HOUR })
  const env = { ...repo.env, ...t3.env, T3CODE_THREAD_ID: 'thread-one' }
  const client = mcpClient(t, { env, cwd: repo.root })
  const record = async input => (await client.call('wiki_record_correction', { cwd: repo.root, ...input })).data
  const read = work => { const store = openDevWikiStore({ env }); try { return work(store) } finally { store.close() } }
  // AI가 띄어쓰기와 조사를 다듬어 옮기면 기록의 말과 글자가 다르다.
  const resent = async (person, retold, quote, over) => {
    t3.person(person)
    const memo = await record(correction({ separate: true, ...over, userMessage: retold, evidence: { kind: 'said', quote: retold } }))
    assert.match(memo.note, /대화 기록에서 그 말을 찾지 못해/, retold)
    const target = memo.corrects ? {} : { targetId: memo.id, baseRev: memo.rev }
    return [memo, await record(correction({ separate: true, ...over, ...target, userMessage: person, evidence: { kind: 'said', quote } }))]
  }
  const [, rule] = await resent('앞으로 영수증은 무조건 가게별로 묶어라', '앞으로 영수증은 무조건 가게별로 묶는다', '무조건 가게별로 묶어라', { kind: 'rule' })
  assert.equal(rule.status, 'updated', JSON.stringify(rule))
  assert.equal(read(store => alwaysAttached(store.getPage(rule.id))), true, '새 대화를 시작할 때 전문으로 붙는다')
  const [, dated] = await resent('이번주까지만 영수증 사진은 찍지마라', '이번 주까지만 영수증 사진은 찍지 않는다', '사진은 찍지마라', { title: '영수증 사진 쉼', readWhen: '영수증을 모을 때', note: '사진은 남기지 않는다.' })
  assert.deepEqual([dated.status, dated.until?.kind], ['updated', 'date'], JSON.stringify(dated))
  // 이미 있는 결정을 고칠 때는 메모가 그 쪽 옆에 달린다. 원문으로 쪽을 고치면 메모는 닫힌다.
  const target = { title: '영수증 이름', readWhen: '영수증 이름을 지을 때', note: '이름은 두 글자로 짓는다.' }
  t3.person('영수증 이름은 다 두글자로 해')
  const first = await record(correction({ separate: true, ...target, userMessage: '영수증 이름은 다 두글자로 해', evidence: { kind: 'said', quote: '다 두글자로 해' } }))
  const [memo, changed] = await resent('영수증 이름 세글자도 괜찮아. 그렇게 해', '영수증 이름은 세 글자도 괜찮으니 그렇게 한다', '세글자도 괜찮아', { ...target, note: '이름은 세 글자까지 짓는다.', targetId: first.id, baseRev: first.rev })
  assert.deepEqual([memo.corrects, changed.status, changed.id], [first.id, 'updated', first.id])
  assert.deepEqual(read(store => [store.pendingFor(first.id).map(page => page.id), store.getPage(memo.id)]), [[], null])
  // 새 글을 쓴 뒤 보조 색인을 새로 만들어도 닫힌 메모는 되살아나지 않는다.
  fs.rmSync(storagePaths(env).indexPath)
  assert.deepEqual(read(store => [store.pendingFor(first.id).map(page => page.id), store.getPage(first.id).summary]), [[], '이름은 세 글자까지 짓는다.'])
})

test('말 전체 없이 인용만 낸 글은 사람이 정한 것으로 적히지 않고, 그 말을 넣어 다시 보내면 그 자리에서 사람이 정한 것이 된다', async t => {
  const repo = fixtureRepo()
  const t3 = t3Record(t, repo.dir, 'claudeAgent', { start: Date.now() - HOUR })
  const env = { ...repo.env, ...t3.env, T3CODE_THREAD_ID: 'thread-one' }
  const client = mcpClient(t, { env, cwd: repo.root })
  const record = async over => (await client.call('wiki_record_correction', { cwd: repo.root, ...correction(over) })).data
  const read = work => { const store = openDevWikiStore({ env }); try { return work(store) } finally { store.close() } }
  const claim = { kind: 'rule', userMessage: undefined, evidence: { kind: 'said', quote: '한 적 없는 말' }, saidAt: '2026-01-02T03:04:05Z' }
  const told = await record(claim)
  assert.equal(told.status, 'saved')
  assert.match(told.note, new RegExp(`사람의 말과 대조하지 못해 .*userMessage에 넣어 targetId ${told.id}, baseRev 1로 다시 보내 주세요`))
  // 앞 판이 사람이 정했다고 적어 둔 쪽도 읽을 때는 같다.
  const { indexPath } = storagePaths(env)
  const old = new DatabaseSync(indexPath)
  old.prepare("UPDATE dev_wiki_pages SET decided_by = 'user', said_at = '2026-01-02T03:04:05.000Z' WHERE id = ?").run(told.id)
  old.close()
  const memo = read(store => store.getPage(told.id))
  assert.deepEqual([labelOf(memo), memo.decidedBy, memo.saidAt, alwaysAttached(memo)], ['AI 작성 참고 자료', null, null, false])
  assert.match(memo.body, /근거: AI가 전한 말 \(사람의 말과 대조하지 않음\)/)
  assert.equal(editableReference(memo), true, '정리 담당이 새 커밋과 문서에 맞춰 고칠 수 있다')
  // 원래 쪽에 달면 대기 정정이지만, 새 결정이 아니라 확인할 말로 보인다.
  const rule = 'rule/surface-css'
  const beside = await record({ ...claim, title: '동결 끝 줄', targetId: rule })
  assert.deepEqual([beside.status, beside.corrects], ['pending', rule])
  assert.equal(labelOf(read(store => store.getPage(beside.id))), `대기 정정 -> ${rule} (AI가 전한 말, 확인 필요)`)
  t3.person(FIX)
  const kept = await record({ kind: 'rule', targetId: told.id, baseRev: 1 })
  assert.deepEqual([kept.status, kept.id, kept.note], ['updated', told.id, undefined])
  assert.equal(read(store => alwaysAttached(store.getPage(told.id))), true)
  const fixed = await record({ kind: 'rule', title: '동결 끝 줄', targetId: rule, separate: true })
  assert.deepEqual([fixed.status, read(store => store.pendingFor(rule).map(page => page.id))], ['pending', [fixed.id]], '확인된 말이 오면 전한 말은 닫힌다')
})

test('T3 밖의 대화에서는 훅이 사람에게서 받은 말이면 대조한 것으로, 아니면 대조하지 못했다고 적고 막지 않는다', t => {
  const repo = fixtureRepo()
  const store = openDevWikiStore({ env: repo.env })
  t.after(() => store.close())
  indexRepo(store, repo.root)
  const bodyOf = input => store.getPage(store.recordCorrection(input, { heard: null }).id)
  const unseen = bodyOf(correction())
  assert.match(labelOf(unseen), /^사람이 정한 것/)
  assert.match(unseen.body, /사람이 한 말 \(대화 기록과는 대조하지 못함\)/)
  const other = '앞으로 견적서에는 쪽 번호를 붙여 줘'
  store.feedback.recordTurn({ sessionId: 'plain', result: null, cue: correctionCue(other), prompt: other })
  const heard = bodyOf(correction({ title: '견적서 쪽 번호', readWhen: '견적서를 만들 때', note: '견적서는 아래에 쪽 번호를 넣는다.', userMessage: other, evidence: { kind: 'said', quote: '쪽 번호를 붙여 줘' }, separate: true }))
  assert.match(heard.body, /사람이 한 말 \(원문과 대조함\)/)
  assert.equal(heard.provenance.record, 'hook')
})

/** 터미널에서 바로 연 대화 하나의 기록 파일. 엔진마다 실제로 적는 자리와 줄 모양이다. */
function terminal(engine, repo, session = `fixture-${engine.toLowerCase()}-terminal`, { head = [], marks = {} } = {}) {
  const file = path.join(repo.env.HOME, ...{
    Claude: ['.claude', 'projects', repo.root.replace(/[^a-zA-Z0-9]/g, '-'), `${session}.jsonl`],
    Codex: ['.codex', 'sessions', '2026', '12', '30', `rollout-2026-12-30T05-00-00-${session}.jsonl`],
    Antigravity: ['.gemini', 'antigravity', 'brain', session, '.system_generated', 'logs', 'transcript_full.jsonl'],
  }[engine])
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let serial = 0
  const row = (role, text, at) => ({
    Claude: () => ({ parentUuid: null, isSidechain: false, promptId: `prompt-${serial}`, type: role, message: { role, content: role === 'user' ? text : [{ type: 'text', text }] }, timestamp: at, sessionId: session, cwd: repo.root }),
    Codex: () => ({ timestamp: at, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } }),
    Antigravity: () => ({ step_index: serial, source: role === 'user' ? 'USER_EXPLICIT' : 'MODEL', type: role === 'user' ? 'USER_INPUT' : 'PLANNER_RESPONSE', status: 'DONE', created_at: at, content: role === 'user' ? `<USER_REQUEST>\n${text}\n</USER_REQUEST>` : text }),
  })[engine]()
  const add = (role, text, more) => { const at = new Date(Date.now() - HOUR + ++serial * 1000).toISOString(); fs.appendFileSync(file, JSON.stringify({ ...row(role, text, at), ...more }) + '\n'); return at }
  fs.appendFileSync(file, head.map(line => JSON.stringify(line) + '\n').join(''))
  return { file, session, person: (text, more = marks) => add('user', text, more), answer: text => add('assistant', text) }
}
/** 터미널에서 연 대화의 위키 도구. T3의 대화 번호가 없다. */
function terminalWiki(t, repo, more = {}) {
  const env = { ...repo.env, ...more }
  const client = mcpClient(t, { env, cwd: repo.root })
  return {
    record: input => client.call('wiki_record_correction', { cwd: repo.root, ...input }),
    page: id => { const store = openDevWikiStore({ env }); try { return store.getPage(id) } finally { store.close() } },
  }
}

for (const engine of ['Claude', 'Codex', 'Antigravity']) test(`터미널에서 연 ${engine} 대화에서도 사람이 하지 않은 말은 AI의 메모로 남고, 정말 한 말은 사람이 정한 것이 된다`, async t => {
  const repo = fixtureRepo(), talk = terminal(engine, repo)
  const { record, page } = terminalWiki(t, repo, engine === 'Claude' ? { CLAUDE_CODE_SESSION_ID: talk.session, CLAUDECODE: '1' } : {})
  talk.person('영수증 화면을 정리해 줘')
  talk.answer(`정리했어요. ${FIX}`)
  const made = await record(correction())
  assert.equal(made.isError, false, made.text)
  assert.match(made.data.note, /^대화 기록에서 그 말을 찾지 못해 확인이 필요한 AI의 메모로 남겼어요/)
  const memo = page(made.data.id)
  assert.equal(labelOf(memo), 'AI 작성 참고 자료')
  assert.match(memo.body, /근거: AI가 전한 말 \(대화 기록에서 찾지 못함\)/)
  const refused = await record(correction({ sameAs: made.data.id }))
  assert.equal(refused.isError, true)
  assert.match(refused.text, /대화 기록에서 그 말을 찾지 못했어요/)
  assert.doesNotMatch(refused.text + made.text, /T3/)
  const said = talk.person(FIX)
  const { data } = await record(correction({ targetId: made.data.id, baseRev: made.data.rev }))
  assert.deepEqual([data.status, data.note], ['updated', undefined])
  const settled = page(data.id)
  assert.match(labelOf(settled), /^사람이 정한 것/)
  assert.match(settled.body, /사람이 한 말 \(원문과 대조함\)/)
  assert.equal(settled.saidAt, said)
})

test('터미널에서 /clear로 새로 연 대화의 말도 찾고, 한 낱말 동의는 바로 앞 답이 그 한 줄을 물었을 때만 찾는다', t => {
  const repo = fixtureRepo(), before = terminal('Claude', repo, 'fixture-before-clear'), after = terminal('Claude', repo, 'fixture-after-clear')
  const env = { ...repo.env, CLAUDE_CODE_SESSION_ID: before.session }
  const find = (userMessage, quote, more) => saidInFiles(env, { userMessage, quote, ...more }, [repo.root])
  assert.equal(find(FIX, '가게별로 묶어 줘야지'), null, '사람의 말이 적힌 파일이 아직 없다')
  before.person('영수증 화면을 정리해 줘')
  const said = after.person(FIX)
  assert.deepEqual(find(FIX, '가게별로 묶어 줘야지'), { at: said, file: true })
  // 명령에 붙여 한 말도 사람의 말이다. Claude Code는 명령과 그 뒤의 말을 따로 적는다.
  const command = after.person('<command-message>pm</command-message>\n<command-name>/pm</command-name>\n<command-args>앞으로 견적서에는 쪽 번호를 붙여 줘</command-args>')
  for (const words of ['앞으로 견적서에는 쪽 번호를 붙여 줘', '/pm 앞으로 견적서에는 쪽 번호를 붙여 줘']) assert.deepEqual(find(words, '쪽 번호를 붙여 줘'), { at: command, file: true }, words)
  const asked = '[위키 기록 확인] 표의 여백은 넓게 둔다'
  after.answer('다른 것부터 할게요.')
  after.person('네')
  const agree = () => find('네', '네', { previousAnswer: asked })
  assert.deepEqual(agree(), { missing: true })
  after.answer(asked)
  assert.deepEqual(agree(), { missing: true })
  assert.deepEqual([after.person('네')].map(at => ({ at, file: true })), [agree()])
})

test('T3가 연 대화의 파일에 적힌 다른 AI의 부탁은, 대화 번호를 받지 못한 도구에서도 사람의 말로 세지 않는다', t => {
  const repo = fixtureRepo(), talk = terminal('Codex', repo)
  const t3 = t3Record(t, repo.dir, 'codex', { native: talk.session, start: Date.now() - HOUR })
  const find = () => saidInFiles({ ...repo.env, ...t3.env }, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [repo.root])
  talk.person(FIX)
  assert.deepEqual(find(), { missing: true })
  assert.deepEqual(saidInFiles(repo.env, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [repo.root])?.file, true)
})

test('대화 기록 파일이 없어도 훅이 듣고 있는 위키에서는 받은 적 없는 말을 메모로 남기고, 대조할 곳이 하나도 없을 때만 대조하지 못했다고 적는다', async t => {
  const alone = fixtureRepo(), toolsOnly = terminalWiki(t, alone)
  const unchecked = await toolsOnly.record(correction())
  assert.match(labelOf(toolsOnly.page(unchecked.data.id)), /^사람이 정한 것/)
  assert.match(toolsOnly.page(unchecked.data.id).body, /근거: 사람이 한 말 \(대화 기록과는 대조하지 못함\)/)

  const repo = fixtureRepo(), { record, page } = terminalWiki(t, repo)
  const heard = '앞으로 견적서에는 쪽 번호를 붙여 줘'
  const store = openDevWikiStore({ env: repo.env })
  store.newEpoch('fixture-hook-session')
  store.feedback.recordTurn({ sessionId: 'fixture-hook-session', result: null, cue: correctionCue(heard), prompt: heard })
  store.close()
  const made = page((await record(correction())).data.id)
  assert.equal(labelOf(made), 'AI 작성 참고 자료')
  assert.match(made.body, /근거: AI가 전한 말 \(대화 기록에서 찾지 못함\)/)
  const kept = page((await record(correction({ title: '견적서 쪽 번호', readWhen: '견적서를 만들 때', note: '견적서는 아래에 쪽 번호를 넣는다.', userMessage: heard, evidence: { kind: 'said', quote: '쪽 번호를 붙여 줘' }, separate: true }))).data.id)
  assert.match(labelOf(kept), /^사람이 정한 것/)
  assert.match(kept.body, /사람이 한 말 \(원문과 대조함\)/)
})

const PARENT = [{ type: 'session-owner', via: 'login' }, { type: 'derived-from', v: 1, sessions: [{ type: 'claude_code_session', id: 'fixture-parent', via: 'subprocess' }] }]
const codexHead = more => [{ timestamp: new Date().toISOString(), type: 'session_meta', payload: { id: 'fixture', originator: 'codex_cli_rs', source: 'cli', thread_source: 'user', base_instructions: { text: '가'.repeat(40_000) }, ...more } }]
/** 다른 AI나 프로그램이 띄운 대화: [엔진, 파일 머리의 줄, 말한 줄에 더 적히는 표시]. 2026-12에 실제 기록에 적힌 모양이다. */
const HANDED = {
  'claude -p': ['Claude', [], { entrypoint: 'sdk-cli', promptSource: 'sdk', turnOrigin: 'sdk' }],
  '터미널의 Claude가 제 셸에서 띄운 claude -p': ['Claude', PARENT, { entrypoint: 'cli', promptSource: 'sdk', turnOrigin: 'sdk' }],
  'codex exec': ['Codex', codexHead({ originator: 'codex_exec', source: 'exec' })],
  'OpenCode의 하위 작업자': ['Claude', [], { entrypoint: 'opencode', promptSource: 'sdk', turnOrigin: 'sdk' }, 'You are a subagent spawned by another session.\n'],
  'Codex의 하위 작업자': ['Codex', codexHead({ source: { subagent: { thread_spawn: { parent_thread_id: 'fixture-parent', depth: 1 } } }, thread_source: 'subagent' })],
}
/** 사람이 직접 연 대화. 표시만으로 헷갈리는 것도 사람의 말로 둔다. */
const TYPED = {
  '터미널의 Claude Code': ['Claude', [{ type: 'session-owner', via: 'login' }], { entrypoint: 'cli', promptSource: 'typed', turnOrigin: 'human' }],
  'AI가 연 셸을 물려받은 터미널에서 직접 친 말': ['Claude', PARENT, { entrypoint: 'cli', promptSource: 'typed', turnOrigin: 'human' }],
  '데스크톱 앱': ['Claude', [], { entrypoint: 'claude-desktop', promptSource: 'sdk', origin: { kind: 'human' } }],
  'IDE': ['Claude', [], { entrypoint: 'claude-vscode', promptSource: 'sdk', turnOrigin: 'sdk' }],
  'OpenCode': ['Claude', [], { entrypoint: 'opencode', promptSource: 'sdk', turnOrigin: 'sdk' }],
  '표시가 없는 옛 기록': ['Claude', [], {}],
  '터미널의 Codex': ['Codex', codexHead()],
  'Codex 앱': ['Codex', codexHead({ originator: 'Codex Desktop', source: 'vscode' })],
}

test('AI가 claude -p나 codex exec로 다른 AI에게 맡긴 글은 사람의 말로 세지 않고, 사람이 직접 연 대화의 말은 그대로 찾는다', () => {
  for (const [name, [engine, head, marks, first = '']] of Object.entries({ ...HANDED, ...TYPED })) {
    const repo = fixtureRepo(), talk = terminal(engine, repo, undefined, { head, marks })
    const said = talk.person(first + FIX), handed = Object.hasOwn(HANDED, name)
    assert.deepEqual(saidInFiles(repo.env, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [repo.root]), handed ? { missing: true, handed: true } : { at: said, file: true }, name)
    assert.deepEqual(spokenHistory(talk.file).map(row => row.text), handed ? [] : [FIX], name)
  }
  // 이지데스크 앱의 채팅도 claude -p로 엔진을 띄운다. 앱이 붙이는 머리말이 있으면 사람이 앱에서 한 말이다.
  const repo = fixtureRepo(), talk = terminal('Claude', repo, undefined, { marks: HANDED['claude -p'][2] })
  const said = talk.person(`[EG-Desk context: attached_documents]\n붙인 문서 없음\n\n${FIX}`)
  assert.deepEqual(saidInFiles(repo.env, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [repo.root]), { at: said, file: true })
})

test('사람이 연 대화를 AI가 claude -p로 이어 붙여도, 사람이 한 말만 사람의 말이다', () => {
  const repo = fixtureRepo(), talk = terminal('Claude', repo, undefined, { marks: TYPED['터미널의 Claude Code'][2] })
  const said = talk.person(FIX), brief = '앞으로 견적서에는 쪽 번호를 붙여 줘'
  talk.person(brief, HANDED['claude -p'][2])
  const find = (userMessage, quote) => saidInFiles(repo.env, { userMessage, quote }, [repo.root])
  assert.deepEqual([find(FIX, '가게별로 묶어 줘야지'), find(brief, '쪽 번호를 붙여 줘')], [{ at: said, file: true }, { missing: true, handed: true }])
})

for (const [name, [engine, head, marks, first = '']] of Object.entries(HANDED)) test(`${name}로 받은 부탁은 훅이 들어도, 도구로 남겨도 사람이 정한 것이 되지 않는다`, async t => {
  const repo = fixtureRepo(), talk = terminal(engine, repo, undefined, { head, marks })
  const brief = '앞으로 견적서에는 쪽 번호를 붙여 줘'
  const env = { ...repo.env, ...(engine === 'Claude' && { CLAUDE_PROJECT_DIR: repo.root, CLAUDE_CODE_SESSION_ID: talk.session, CLAUDE_CODE_ENTRYPOINT: marks.entrypoint }) }
  const hear = (prompt, turn) => runHook('UserPromptSubmit', JSON.stringify({ session_id: talk.session, cwd: repo.root, hook_event_name: 'UserPromptSubmit', transcript_path: talk.file, prompt, ...(engine === 'Codex' && { turn_id: turn }) }), { env })
  // 첫 말을 받는 훅은 그 말이 기록에 적히기 전에 돈다.
  await hear(first + brief, 'one')
  talk.person(first + brief)
  assert.match(await hear('이번에는 코드를 고치지 말고 읽기만 해 줘', 'two'), /읽기 전용/, '맡긴 글에 적힌 조건은 그대로 지킨다')
  const store = openDevWikiStore({ env })
  t.after(() => store.close())
  assert.deepEqual([brief, first + brief].filter(text => store.feedback.heard(text)), [], '맡긴 글을 사람의 말로 받아 두지 않는다')
  assert.deepEqual(store.listPages().filter(page => /^사람이 정한 것/.test(labelOf(page))), [])
  const { record, page } = terminalWiki(t, repo)
  const made = page((await record(correction({ title: '견적서 쪽 번호', readWhen: '견적서를 만들 때', note: '견적서는 아래에 쪽 번호를 넣는다.', userMessage: brief, evidence: { kind: 'said', quote: '쪽 번호를 붙여 줘' } }))).data.id)
  assert.equal(labelOf(made), 'AI 작성 참고 자료')
  assert.match(made.body, /근거: AI가 전한 말 \(대화 기록에서 찾지 못함\)/)
})

test('OpenCode 하위 작업자가 요약된 뒤의 지시는 opencode.db의 부모 세션으로 가리고, 사람이 연 요약 대화와 기록 없는 대화는 사람의 말로 남긴다', () => {
  const checkpoint = '<conversation-checkpoint>\n<summary>\n앞의 일을 줄인 글\n</summary>\n</conversation-checkpoint>'
  const marks = { entrypoint: 'opencode', promptSource: 'sdk', turnOrigin: 'sdk' }
  const makeDb = home => {
    const file = path.join(home, '.local', 'share', 'opencode', 'opencode.db')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const db = new DatabaseSync(file)
    db.exec(`CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT);
      CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, data TEXT);`)
    return db
  }
  const repo = fixtureRepo()
  const kvChild = terminal('Claude', repo, '11111111-1111-4111-8111-111111111111', { marks })
  const partChild = terminal('Claude', repo, '22222222-2222-4222-8222-222222222222', { marks })
  const human = terminal('Claude', repo, '33333333-3333-4333-8333-333333333333', { marks })
  for (const talk of [kvChild, partChild, human]) { talk.person(checkpoint); talk.answer('네') }
  const childFix = '앞으로 견적서에는 쪽 번호를 붙여 줘'
  const oldFix = '앞으로 영수증은 날짜순으로 정리해 줘'
  kvChild.person(childFix)
  partChild.person(oldFix)
  const humanAt = human.person(FIX)

  const db = makeDb(repo.env.HOME)
  try {
    db.prepare('INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)').run('ses_root', null)
    db.prepare('INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)').run('ses_child_a', 'ses_root')
    db.prepare('INSERT INTO session_v2 (id, parent_id) VALUES (?, ?)').run('ses_child_b', 'ses_root')
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('plugin:claude-agent:sessions/ses_child_a', JSON.stringify({ claudeSessionID: kvChild.session }))
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('plugin:claude-agent:sessions/ses_child_b', JSON.stringify({ claudeSessionID: '99999999-9999-4999-8999-999999999999' }))
    db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)').run('plugin:claude-agent:sessions/ses_root', JSON.stringify({ claudeSessionID: human.session }))
    db.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, data) VALUES (?, ?, 0, ?, ?)').run('m1', 'ses_child_b', 'text', JSON.stringify({ type: 'text', text: '진행 중', native: { sessionID: partChild.session } }))
    db.prepare('INSERT INTO session_part (message_id, session_id, ordinal, type, data) VALUES (?, ?, 0, ?, ?)').run('m2', 'ses_root', 'text', JSON.stringify({ type: 'text', text: '진행 중', native: { sessionID: human.session } }))
  } finally { db.close() }

  assert.equal(openedByProgram(kvChild.file, repo.env), true)
  assert.equal(openedByProgram(partChild.file, repo.env), true)
  assert.equal(openedByProgram(human.file, repo.env), false)
  // env를 넘기지 않아도 파일의 홈 경로에서 opencode.db를 찾아 판별한다.
  assert.deepEqual(spokenHistory(kvChild.file), [])
  assert.deepEqual(spokenHistory(partChild.file), [])
  assert.deepEqual(spokenHistory(human.file).map(row => row.text), [FIX])
  assert.deepEqual(saidInFiles(repo.env, { userMessage: childFix, quote: '쪽 번호를 붙여 줘' }, [repo.root]), { missing: true, handed: true })
  assert.deepEqual(saidInFiles(repo.env, { userMessage: oldFix, quote: '날짜순으로 정리해 줘' }, [repo.root]), { missing: true, handed: true })
  assert.deepEqual(saidInFiles(repo.env, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [repo.root]), { at: humanAt, file: true })

  // opencode.db가 없거나 깨져 있으면 요약 대화를 함부로 맡긴 글로 치지 않는다.
  const bare = fixtureRepo(), plain = terminal('Claude', bare, '44444444-4444-4444-8444-444444444444', { marks })
  plain.person(checkpoint)
  const plainAt = plain.person(FIX)
  assert.equal(openedByProgram(plain.file, bare.env), false)
  assert.deepEqual(saidInFiles(bare.env, { userMessage: FIX, quote: '가게별로 묶어 줘야지' }, [bare.root]), { at: plainAt, file: true })
  const broken = path.join(bare.env.HOME, '.local', 'share', 'opencode', 'opencode.db')
  fs.mkdirSync(path.dirname(broken), { recursive: true })
  fs.writeFileSync(broken, 'not-sqlite')
  assert.equal(openedByProgram(plain.file, bare.env), false)
})
