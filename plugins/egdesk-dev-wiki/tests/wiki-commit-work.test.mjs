import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { labelOf } from '../src/formatter.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { matchFiles, nearPages, selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { messageHash } from '../src/t3-decision-source.mjs'
import { editorStatus, updateWikiFromT3 } from '../src/wiki-editor.mjs'
import { editorScope, reviewDocument, summaryKey } from '../src/wiki-editor-work.mjs'
import { PACE, reviewCommits } from '../src/wiki-commit-work.mjs'
import { BATCH, commitBatch, commitDescription, fileKind } from '../src/wiki-commit-source.mjs'
import { wikiUpkeepStatus } from '../src/wiki-upkeep.mjs'
import { fakeSecrets, fixtureRepo, git } from './helpers.mjs'

const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
const seed = fields => ({ ...template, area: 'tools', sources: [], links: [], aliases: [], fileGlobs: [], pairedTests: [], readWhen: fields.title + '를 볼 때', summary: fields.body, ...fields })
const EXPORT = seed({ id: 'ref/export', title: '보고서 내보내기', body: '내보낸 보고서는 보관함에서 연다.', aliases: ['보고서 받기'] })
const RULE = seed({ id: 'rule/export', title: '보고서를 지우지 않는다', body: '내보낸 보고서는 지우지 않는다.', kind: 'rule', pinned: true })

function fixture(t, pages = [EXPORT, RULE]) {
  const f = fixtureRepo()
  const clock = { at: Date.now() }
  const open = () => openDevWikiStore({ env: f.env, now: () => clock.at })
  const box = { store: open() }
  t.after(() => box.store.close())
  const seeds = (version, list) => indexRepo(box.store, f.root, { catalog: { version, pages: list } })
  seeds(1, pages)
  const repo = findRepo(f.root)
  const commit = (title, files) => {
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true })
      fs.writeFileSync(path.join(f.root, file), text)
    }
    git(f.root, f.env, 'add', ...Object.keys(files))
    git(f.root, f.env, 'commit', '-q', '-m', title)
    return git(f.root, f.env, 'rev-parse', 'HEAD')
  }
  /** 커밋 여럿을 한 번에 넣는다. */
  const bulk = (count, make) => {
    const data = text => `data ${Buffer.byteLength(text)}\n${text}\n`
    const from = git(f.root, f.env, 'rev-parse', 'HEAD')
    const stream = Array.from({ length: count }, (_, i) => {
      const { title, file, text } = make(i)
      return `commit refs/heads/main\ncommitter fixture <fixture@example.invalid> ${1_800_000_000 + i} +0000\n${data(title)}${i ? '' : `from ${from}\n`}${file ? `M 100644 inline ${file}\n${data(text)}` : ''}`
    }).join('')
    execFileSync('git', ['fast-import', '--quiet'], { cwd: f.root, env: f.env, input: stream, stdio: ['pipe', 'ignore', 'inherit'] })
    git(f.root, f.env, 'reset', '-q', '--hard')
  }
  const review = (ask, wait = PACE.rest) => {
    clock.at += wait
    return reviewCommits(box.store, repo, ask, clock.at)
  }
  const cursor = () => box.store.editorQueue.commitCursor(editorScope(repo))
  const reopen = () => { box.store.close(); box.store = open() }
  return { ...f, repo, clock, box, seeds, commit, bulk, review, cursor, reopen, get store() { return box.store } }
}
const never = () => assert.fail('부를 까닭이 없다')
const SCHEDULE = "// 정한 시각에 보고서를 저절로 내보낸다.\nexport const scheduleExport = hour => queue.add({ hour })\n"
const created = { action: 'create', title: '예약 내보내기', area: 'tools', note: '보고서를 정한 시각에 저절로 내보낸다. 시각은 24시간으로 적는다.',
  readWhen: '보고서를 저절로 내보내야 할 때', aliases: ['자동 내보내기', '보고서 받기'], from: ['1.1'], line: 'export const scheduleExport = hour => queue.add({ hour })' }

test('처음에는 지금 자리만 적고, 새 커밋이 들어오면 새 기능의 쪽을 만들고 틀려진 쪽에는 정정을 단다', async t => {
  const f = fixture(t)
  assert.equal(await f.review(never), null)
  assert.equal(f.cursor().revision, git(f.root, f.env, 'rev-parse', 'HEAD'), '지난 커밋을 거슬러 읽지 않는다')
  f.commit('시험만 고친다', { 'tests/export.test.mjs': 'test("export", () => {})\n' })
  assert.equal(await f.review(never), null, '시험만 바뀐 커밋은 묻지 않고 지나간다')
  const head = f.commit('보고서를 정한 시각에 내보낸다\n\n밤에 돌린다.\n\nCo-Authored-By: Robot <robot@example.com>', {
    'src/schedule.mjs': SCHEDULE, 'docs/export.md': '# 내보내기\n보고서는 이제 다운로드 폴더에 놓인다.\n' })
  const result = await f.review((kind, question, prompt, options) => {
    assert.equal(kind, 'commitReview')
    assert.ok(options.timeout > 25_000)
    const [one, ...rest] = question.commits
    assert.deepEqual(rest, [])
    assert.deepEqual([one.title, one.description], ['보고서를 정한 시각에 내보낸다', '밤에 돌린다.'])
    assert.deepEqual(one.files.map(file => file.path), ['docs/export.md', 'src/schedule.mjs'], '문서를 먼저 싣는다')
    assert.doesNotMatch(JSON.stringify(question), /robot@example/)
    const page = question.pages.find(item => item.title === EXPORT.title)
    assert.equal(page.text, EXPORT.body)
    return { changes: [
      { ...created, from: ['1.2'] },
      { action: 'correct', page: page.n, note: '내보낸 보고서는 다운로드 폴더에 있다.', from: ['1.1'], line: '+보고서는 이제 다운로드 폴더에 놓인다.' },
    ] }
  })
  assert.deepEqual([result.status, result.created, result.corrected, result.dropped], ['reviewed', 1, 1, 0])
  assert.equal(f.cursor().revision, head)
  assert.equal(await f.review(never), null, '같은 커밋을 두 번 묻지 않는다')

  const page = f.store.listPages().find(item => item.title === created.title)
  assert.equal(labelOf(page), 'AI 작성 참고 자료')
  assert.match(page.body, new RegExp(`근거: 커밋 ${head.slice(0, 12)}의 src/schedule.mjs`))
  assert.deepEqual(page.fileGlobs, ['src/schedule.mjs'])
  assert.deepEqual(page.aliases, ['자동 내보내기'], '다른 쪽이 쓰는 말은 찾는 말로 겹쳐 쓰지 않는다')
  assert.deepEqual(matchFiles(f.store.listPages(), ['src/schedule.mjs'])[0].pages.map(item => item.id), [page.id])
  const found = await selectPages({ pages: f.store.listPages(), query: '보고서 자동 내보내기 어떻게 해?', limit: 3 })
  assert.equal(found.pages[0].id, page.id)

  const [correction] = f.store.listPages().filter(item => item.corrects === EXPORT.id)
  assert.match(labelOf(correction), /^대기 정정 -> ref\/export/)
  assert.match(correction.body, /다운로드 폴더에 있다\.\n\n근거: 새로 들어온 코드와 견주었어요\. 커밋 [a-f0-9]{12}의 docs\/export\.md/)
  assert.equal(f.store.getPage(EXPORT.id).body, EXPORT.body, '문서에서 온 쪽의 본문은 그대로 둔다')
  assert.deepEqual(f.store.pendingFor(EXPORT.id), [], '사람이 옮기거나 닫을 정정이 아니다')

  // 보조 색인을 새로 만들어도 정본의 글과 사건에서 되살린다.
  f.store.close()
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(storagePaths(f.env).indexPath + suffix, { force: true })
  f.box.store = openDevWikiStore({ env: f.env, now: () => f.clock.at })
  const again = f.store.getPage(page.id)
  for (const key of ['title', 'summary', 'body', 'readWhen', 'aliases', 'fileGlobs', 'rankTier', 'provenance', 'authoredBy']) assert.deepEqual(again[key], page[key], key)
})

test('지어낸 근거, 읽지 않은 쪽, 이미 있는 이름은 까닭을 알려 한 번만 다시 묻고 그래도 아니면 버린다', async t => {
  const far = Array.from({ length: 60 }, (_, i) => seed({ id: `ref/far-${i}`, title: `창고 ${i}번 칸 정리`, body: '창고의 칸을 정리하는 차례다. '.repeat(40) }))
  const f = fixture(t, [EXPORT, RULE, ...far])
  await f.review(never)
  f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  const asked = []
  let unread, unreadTitle
  const result = await f.review((kind, question) => {
    asked.push(kind)
    if (kind === 'commitReview') {
      const [, n, title] = /^(\d+) ([^:]+)/.exec(Object.values(question.catalog).flat().at(-1))
      unread = Number(n)
      unreadTitle = title
      assert.ok(!question.pages.some(page => page.n === unread))
      return { changes: [
        { ...created, line: '실리지 않은 줄을 지어냄' },
        { ...created, title: EXPORT.title },
        { action: 'correct', page: unread, note: '칸은 이제 정한 시각에 정리한다.', from: ['1.1'], line: created.line },
      ] }
    }
    assert.deepEqual(question.drafts.map(item => item.draft.title ?? item.draft.page), [created.title, EXPORT.title, unread])
    assert.match(question.drafts[0].problem, /changed에 실린 줄/)
    assert.match(question.drafts[1].problem, /같은 제목/)
    assert.deepEqual(question.pages.map(page => page.title).sort(), [EXPORT.title, unreadTitle].sort(), '답이 가리킨 쪽만 다시 싣는다')
    assert.deepEqual(question.files.map(file => file.path), ['src/schedule.mjs'])
    return { changes: [created, { ...created, title: '예약 내보내기!' }, { ...created, title: EXPORT.title },
      { action: 'correct', page: unread, note: '칸은 이제 정한 시각에 정리한다.', from: ['1.1'], line: '또 지어낸 줄입니다' }] }
  })
  assert.deepEqual(asked, ['commitReview', 'commitDraft'])
  assert.deepEqual([result.created, result.corrected, result.dropped], [1, 0, 3])
  assert.deepEqual(f.store.listPages().filter(page => page.provenance.kind === 'commit_reference').map(page => page.title), [created.title])
  assert.equal(f.store.listPages().some(page => page.corrects), false)
})

test('씨앗에 같은 이름의 쪽이나 새로 쓴 요지가 올라오면 로컬 쪽과 정정은 저절로 물러난다', async t => {
  const f = fixture(t)
  await f.review(never)
  f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  await f.review((kind, { pages }) => ({ changes: [created,
    { action: 'correct', page: pages.find(page => page.title === EXPORT.title).n, note: '내보내는 시각을 정할 수 있다.', from: ['1.1'], line: created.line }] }))
  const local = () => f.store.listPages().filter(page => page.authoredBy === 'ai').map(page => page.title)
  assert.deepEqual(local().sort(), [EXPORT.title, created.title].sort())
  f.seeds(2, [EXPORT, RULE, seed({ id: 'ref/other', title: '다른 이야기', body: '다른 이야기다.' })])
  assert.equal(local().length, 2, '관계없는 씨앗이 올라온 것으로는 물러나지 않는다')
  f.seeds(3, [{ ...EXPORT, body: '내보내는 시각을 정하면 저절로 내보낸다.', summary: '시각을 정해 내보낸다.' }, RULE])
  assert.deepEqual(local(), [created.title])
  f.seeds(4, [EXPORT, RULE, seed({ id: 'ref/schedule', title: '「예약 내보내기」', body: '정한 시각에 내보낸다.' })])
  assert.deepEqual(local(), [], '옛 요지로 되돌아가도 한 번 물러난 정정은 다시 열리지 않는다')
})

test('전에 커밋으로 만든 쪽이 달라지면 정정을 쌓지 않고 그 쪽을 새 판으로 고친다', async t => {
  const f = fixture(t)
  await f.review(never)
  const first = f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  await f.review(() => ({ changes: [created] }))
  const before = f.store.listPages().find(page => page.title === created.title)
  const second = f.commit('요일도 고른다', { 'src/schedule.mjs': SCHEDULE + 'export const scheduleDay = day => queue.add({ day })\n' })
  await f.review((kind, { pages }) => {
    const page = pages.find(item => item.own)
    assert.equal(page.text, created.note, '근거와 찾는 말은 빼고 글만 보인다')
    return { changes: [{ action: 'correct', page: page.n, note: '보고서를 정한 요일과 시각에 저절로 내보낸다.', from: ['1.1'], line: 'export const scheduleDay = day => queue.add({ day })' }] }
  })
  const page = f.store.getPage(before.id)
  assert.equal(page.rev, before.rev + 1)
  assert.match(page.body, /^보고서를 정한 요일과 시각에 저절로 내보낸다\./)
  for (const commit of [first, second]) assert.ok(page.body.includes(commit.slice(0, 12)))
  assert.deepEqual([page.aliases, page.readWhen], [before.aliases, before.readWhen])
  assert.equal(f.store.listPages().some(item => item.corrects), false)
})

test('처음 다는 정정은 짧게 받고, 앞의 정정을 갈음할 때는 아직 맞는 것까지 온전한 문장으로 담을 자리를 준다', async t => {
  const f = fixture(t)
  await f.review(never)
  const long = '내보낸 보고서는 다운로드 폴더에서 연다. ' + '받는 사람을 고르면 그 사람의 폴더에도 같은 보고서가 놓인다. '.repeat(10)
  const asked = []
  const answer = note => (kind, { pages, drafts }) => {
    asked.push([kind, drafts?.[0].problem])
    const { n } = pages.find(page => page.title === EXPORT.title)
    return { changes: [{ action: 'correct', page: n, note: drafts ? '내보낸 보고서는 다운로드 폴더에서 연다.' : note, from: ['1.1'], line: "export const place = 'downloads'" }] }
  }
  f.commit('보고서 내보내기 자리를 바꾼다', { 'src/export.mjs': "export const place = 'downloads'\n" })
  await f.review(answer(long))
  f.commit('보고서 내보내기에서 받는 사람을 고른다', { 'src/export.mjs': "export const place = 'downloads'\nexport const people = ['one']\n" })
  await f.review((kind, question) => { const reply = answer(long)(kind, question); reply.changes[0].line = "export const people = ['one']"; return reply })
  assert.deepEqual(asked, [['commitReview', undefined], ['commitDraft', 'note는 320자까지이고 개인 정보가 없어야 합니다.'], ['commitReview', undefined]])
  assert.deepEqual(f.store.listPages().filter(page => page.corrects === EXPORT.id).map(page => page.summary), [long.trim()])
})

test('기능이 되돌려지면 붙였던 정정을 떼고, 커밋으로 만든 쪽도 거둔다', async t => {
  const f = fixture(t)
  await f.review(never)
  f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  await f.review((kind, { pages }) => ({ changes: [created,
    { action: 'correct', page: pages.find(page => page.title === EXPORT.title).n, note: '내보내는 시각을 정할 수 있다.', from: ['1.1'], line: created.line }] }))
  const page = f.store.listPages().find(item => item.title === created.title)
  f.commit('예약 내보내기를 뺀다', { 'src/schedule.mjs': '// 손으로만 내보낸다.\nexport const exportNow = () => queue.add()\n' })
  const line = '-' + created.line
  const result = await f.review((kind, { pages, commits }) => {
    assert.ok(commits[0].files[0].changed.includes(line))
    assert.deepEqual(pages.find(item => item.title === EXPORT.title).corrections, ['내보내는 시각을 정할 수 있다.'])
    return { changes: pages.filter(item => item.own || item.corrections).map(item => ({ action: 'correct', page: item.n, note: '', from: ['1.1'], line })) }
  })
  assert.deepEqual([result.lifted, result.corrected, result.dropped], [2, 0, 0])
  assert.deepEqual(f.store.listPages().filter(item => item.authoredBy === 'ai'), [])
  assert.equal(f.store.getPage(EXPORT.id).body, EXPORT.body)
  f.reopen()
  assert.equal(f.store.getPage(page.id), null)
})

test('저장이 어긋나도 같은 묶음을 차례마다 되풀이하지 않는다', async t => {
  const f = fixture(t)
  await f.review(never)
  f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  t.mock.method(f.store, 'saveEditorPages', () => { throw Object.assign(new Error('그 사이 바뀜'), { code: 'CONFLICT' }) })
  let calls = 0
  const ask = () => { calls += 1; return { changes: [created] } }
  for (const minutes of [60, 1, 1, 1, 10, 60, 60, 120, 120, 1440, 1440]) await f.review(ask, minutes * 60_000 + 1000)
  assert.equal(calls, 4)
  assert.equal(f.cursor().skipped.length, 1)
  assert.equal(f.cursor().revision, git(f.root, f.env, 'rev-parse', 'HEAD'))
})

test('사람이 정한 쪽과 늘 지키는 글은 고치지 않고 사람이 볼 손질로 남긴다', async t => {
  const f = fixture(t)
  const said = f.store.recordCorrection({ area: 'tools', kind: 'decision', title: '내보내기는 손으로만 한다', readWhen: '보고서를 내보낼 때', note: '보고서는 사람이 단추를 눌렀을 때만 내보낸다.',
    why: '사람이 정함', userMessage: '보고서는 내가 단추를 눌렀을 때만 내보내 줘.', evidence: { kind: 'said', quote: '눌렀을 때만 내보내 줘' } })
  await f.review(never)
  f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  const note = '보고서를 정한 시각에도 내보낸다.'
  const result = await f.review((kind, { pages }) => ({ changes: pages.filter(page => page.fixed).map(page => ({ action: 'correct', page: page.n, note, from: ['1.1'], line: created.line })) }))
  assert.deepEqual([result.noticed, result.corrected], [2, 0])
  assert.equal(f.store.listPages().some(page => page.corrects), false)
  const { manualUpkeep } = wikiUpkeepStatus(f.store, f.repo)
  assert.deepEqual(manualUpkeep.map(item => [item.action, item.pageId]).sort(), [['differsFromCode', said.id], ['differsFromCode', RULE.id]].sort())
  assert.ok(manualUpkeep.every(item => item.next.includes(note) && item.files[0] === 'src/schedule.mjs'))
  f.seeds(2, [EXPORT, { ...RULE, body: '내보낸 보고서는 석 달 동안 지우지 않는다.' }])
  assert.deepEqual(wikiUpkeepStatus(f.store, f.repo).manualUpkeep.map(item => item.pageId), [said.id], '그 글이 바뀌면 알림도 사라진다')
})

test('가지가 갈리면 지금 커밋에서 다시 시작하고, 앞선 자리를 옛 커밋으로 되돌리지 않는다', async t => {
  const f = fixture(t)
  await f.review(never)
  const base = f.cursor().revision
  const ahead = f.commit('앞으로 간 커밋', { 'src/a.mjs': 'export const alpha = 1\n' })
  await f.review(() => ({ changes: [] }))
  assert.equal(f.cursor().revision, ahead)
  git(f.root, f.env, 'reset', '-q', '--hard', base)
  assert.equal(await f.review(never), null)
  assert.equal(f.cursor().revision, ahead, '잠깐 옛 커밋을 보고 있어도 이미 본 것을 다시 보지 않는다')
  const forked = f.commit('갈라진 커밋', { 'src/b.mjs': 'export const beta = 1\n' })
  assert.equal(await f.review(never), null)
  assert.equal(f.cursor().revision, forked)
})

test('답을 얻지 못하면 묶음을 반씩 줄여 다시 보고, 거듭 안 되면 넘기고 그 자리를 보인다', async t => {
  const f = fixture(t)
  await f.review(never)
  const start = f.cursor().revision
  for (let i = 0; i < 12; i += 1) f.commit(`기능 ${i}`, { [`src/part-${i}.mjs`]: `export const part${i} = 'value ${i}'\n` })
  const sizes = []
  const wrong = (kind, { commits }) => { sizes.push(commits.length); return { nonsense: true } }
  assert.equal((await f.review(wrong)).status, 'invalid_reply')
  assert.equal(await f.review(never, 30_000), null, '되지 않은 묶음은 잠깐 쉰다')
  for (const wait of [60_000, 10 * 60_000, 120 * 60_000]) await f.review(wrong, wait)
  assert.deepEqual(sizes, [12, 12, 10, 5])
  const [skipped] = f.cursor().skipped
  assert.equal(skipped.from, start.slice(0, 12))
  assert.equal(editorStatus(f.store, f.env, f.repo).commits.waiting, 7)
  assert.deepEqual(editorStatus(f.store, f.env, f.repo).commits.skipped, f.cursor().skipped)
  await assert.rejects(f.review(() => { throw Object.assign(new Error('닿지 못함'), { code: 'EDITOR_UNAVAILABLE' }) }), { code: 'EDITOR_UNAVAILABLE' })
  assert.equal(await f.review(never, 30_000), null)
  assert.equal(f.cursor().skipped.length, 1, '닿지 못한 것은 넘기지 않는다')
})

test('답을 읽을 수 없거나 저장이 거절되거나 도중에 죽거나 사용량이 오래 막혀도, 그 뒤에 들어온 커밋을 계속 따라간다', async t => {
  const f = fixture(t)
  await f.review(never)
  const throws = code => () => { throw Object.assign(new Error(code ?? '도중에 죽음'), code && { code }) }
  const again = async (ask, times, wait) => { for (let i = 0; i < times; i += 1) await f.review(ask, wait).catch(() => {}) }
  const feature = i => f.commit(`기능 ${i}`, { [`src/part-${i}.mjs`]: `export const part${i} = 'value ${i}'\n` })
  /** 다음에 묻는 커밋의 제목. 묻지 않으면 빈 목록이다. */
  const follows = async (wait, reply = () => ({ changes: [] })) => {
    let titles = []
    await f.review((kind, { commits }) => { titles = commits.map(commit => commit.title); return reply() }, wait).catch(() => {})
    return titles
  }
  feature(1)
  await again(throws('UNREADABLE_EDITOR_REPLY'), 4, 3 * PACE.rest)
  assert.equal(f.cursor().skipped.length, 1, '읽을 수 없는 답도 틀린 답처럼 넘기고 그 자리를 보인다')
  feature(2)
  const save = t.mock.method(f.store, 'saveEditorPages', throws('HIDDEN_TEXT'))
  await again(() => ({ changes: [created, { ...created, line: "export const part2 = 'value 2'" }] }), 4, 3 * PACE.rest)
  save.mock.restore()
  assert.equal(f.cursor().skipped.length, 2, '저장이 거절된 묶음도 넘긴다')
  feature(3)
  await again(throws(), 4, 3 * PACE.rest)
  assert.deepEqual(await follows(24 * PACE.rest), ['기능 3'], '네 번째에 죽었어도 하루 뒤에 다시 본다')
  feature(4)
  await again(throws('EDITOR_UNAVAILABLE'), 8, 3 * PACE.rest)
  assert.deepEqual(await follows(2 * PACE.rest, throws('UNREADABLE_EDITOR_REPLY')), ['기능 4'], '사용량이 풀리면 두 시간 안에 다시 본다')
  assert.deepEqual(await follows(2 * PACE.rest), ['기능 4'], '막혀 있던 동안이 남은 기회를 쓰지 않는다')
  assert.equal(f.cursor().skipped.length, 2)
})

test('커밋이 이백 개 들어와도 몇 번만 묻고, 지금은 없는 줄이나 비밀값은 싣지 않는다', async t => {
  const f = fixture(t)
  await f.review(never)
  const base = f.cursor().revision
  const [secret] = Object.values(fakeSecrets())
  f.commit('넣었다가 고친 줄', { 'src/turn.mjs': 'export const place = "archive folder"\n' })
  f.commit('다시 고친 줄', { 'src/turn.mjs': 'export const place = "download folder"\n' })
  f.commit('열쇠가 든 파일', { 'src/key.mjs': `const value = '${secret}'\nexport const harmless = 'visible words'\n`, 'package-lock.json': '{"lock": true}\n' })
  f.bulk(250, i => (i < 197 ? { title: `빈 커밋 ${i}` } : { title: `기능 ${i}`, file: `src/part-${i}.mjs`, text: `export const part${i} = 'value ${i}'\n` }))
  let calls = 0
  let last
  do {
    last = await f.review((kind, question) => {
      calls += 1
      assert.equal(kind, 'commitReview')
      const text = JSON.stringify(question)
      assert.ok(text.length < 125_000)
      assert.ok(question.commits.length <= 40)
      assert.ok(!text.includes(secret))
      assert.doesNotMatch(text, /archive folder|"lock"/)
      if (calls === 1) assert.match(text, /download folder[^]*visible words/)
      return { changes: [] }
    }, calls ? PACE.full : PACE.rest)
  } while (last)
  assert.equal(calls, 1)
  assert.ok(await f.review(() => { calls += 1; return { changes: [] } }, PACE.rest - PACE.full), '덜 찬 마지막 묶음은 한 시간을 기다렸다가 본다')
  assert.equal(calls, 2)
  assert.equal(f.cursor().revision, git(f.root, f.env, 'rev-parse', 'HEAD'))
  assert.equal(commitBatch(f.root, base, 'HEAD').full, true)
})

test('여러 커밋이 든 병합은 그만큼 넉넉히 싣고, 파일이 많아도 정해 둔 양은 넘지 않는다', t => {
  const f = fixture(t)
  const run = (...args) => git(f.root, f.env, ...args)
  const base = run('rev-parse', 'HEAD')
  const part = name => Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`src/${name}${i}.mjs`,
    Array.from({ length: 60 }, (_, n) => `export const ${name}${i}x${n} = '보고서 묶음 ${name}${i}에서 ${n}번째 것을 고른다'\n`).join('')]))
  run('checkout', '-q', '-b', 'work')
  for (const name of ['a', 'b', 'c']) f.commit(`보고서 묶음 ${name}를 더한다`, part(name))
  run('checkout', '-q', 'main')
  run('merge', '-q', '--no-ff', '-m', '보고서 묶음을 합친다', 'work')
  const merged = commitBatch(f.root, base, run('rev-parse', 'HEAD'))
  assert.deepEqual(merged.commits.map(commit => commit.includes), [['보고서 묶음 c를 더한다', '보고서 묶음 b를 더한다', '보고서 묶음 a를 더한다']])
  run('checkout', '-q', '-b', 'one', base)
  run('merge', '-q', '--squash', 'work')
  run('commit', '-q', '-m', '보고서 묶음을 더한다')
  const one = commitBatch(f.root, base, run('rev-parse', 'HEAD'))
  assert.ok(one.chars <= BATCH.chars / 4 + 500, '커밋 하나는 묶음을 다 차지하지 않는다')
  assert.ok(merged.chars > one.chars * 2 && merged.chars <= BATCH.chars)
  // 답을 얻지 못해 양을 줄이면, 넘치는 파일은 이름만 보인다.
  const small = commitBatch(f.root, base, run('rev-parse', 'HEAD'), { commits: 1, chars: 3000 })
  assert.ok(small.chars <= 3000, `${small.chars}자`)
  assert.ok(small.commits[0].files.length > 3)
  assert.equal(small.commits[0].files.length + small.commits[0].others.length, 15)
})

test('이미 읽은 커밋들이 다른 가지에 병합 하나로 들어오면, 그 뒤에 새로 들어온 것만 읽는다', async t => {
  const f = fixture(t)
  const run = (...args) => git(f.root, f.env, ...args)
  const start = run('rev-parse', 'HEAD')
  await f.review(never)
  const read = f.commit('보고서를 정한 시각에 내보낸다', { 'src/schedule.mjs': SCHEDULE })
  assert.equal((await f.review(() => ({ changes: [] }))).status, 'keep')
  const mergeInto = (branch, work) => {
    run('checkout', '-q', '-b', branch, start)
    run('merge', '-q', '--no-ff', '-m', '작업을 합친다', work)
    run('branch', '-q', '-f', 'main', 'HEAD')
    return run('rev-parse', 'HEAD')
  }
  const same = mergeInto('release', read)
  assert.equal(await f.review(never), null, '읽은 것뿐이면 묻지 않는다')
  assert.equal(f.cursor().revision, same)

  run('checkout', '-q', '--detach', read)
  const mail = "export const mailReport = address => outbox.add({ address })"
  const more = f.commit('내보낸 보고서를 메일로 보낸다', { 'src/mail.mjs': mail + '\n' })
  const { commits } = commitBatch(f.root, read, mergeInto('release-next', more))
  assert.deepEqual(commits.map(({ includes, files }) => [includes, files.map(file => [file.path, file.changed])]),
    [[['내보낸 보고서를 메일로 보낸다'], [['src/mail.mjs', '+' + mail]]]])
})

test('파일 갈래와 커밋 설명에서 보일 것을 가른다', () => {
  assert.deepEqual(['docs/a.md', 'src/a.mjs', 'tests/a.test.mjs', 'apps/x/helper/a.test.mjs', 'package-lock.json', 'Cargo.lock', 'plugins/w/catalog/seeds/a.json', 'overlay/icon.svg', 'overlay/CSS/a.css'].map(fileKind),
    ['doc', 'code', 'test', 'test', 'made', 'made', 'made', 'made', 'code'])
  assert.equal(commitDescription('첫 줄\n\n\n\n둘째 줄\nSigned-off-by: Someone <someone@example.com>\nCo-Authored-By: Robot <robot@example.com>'), '첫 줄\n\n둘째 줄')
})

test('결정 모델에 보낼 쪽을 고를 때 커밋으로 만든 쪽도 가까운 것만 남긴다', () => {
  const page = (id, title, kind, rankTier) => ({ id, title, readWhen: '', aliases: [], summary: '', body: title, fileGlobs: [], rankTier, provenance: { kind } })
  const pages = [page('note/a', '사람이 정한 것', 'said', 3), ...['예약 내보내기', '창고 정리', '지도 읽기'].map((title, i) => page(`commit/${i}`, title, 'commit_reference', 4))]
  assert.deepEqual(nearPages(pages, [['예약 내보내기는 어떻게 해', 1]]).map(item => item.id), ['note/a', 'commit/0'])
})

test('문서로 단 정정을 커밋을 볼 때 함께 보이고, 커밋으로 단 정정을 문서를 볼 때 함께 보인다', async t => {
  const f = fixture(t)
  const text = place => `# 내보내기\n보고서는 ${place}에 놓인다.\n`
  f.commit('문서를 적는다', { 'docs/export.md': text('보관함') })
  const source = { path: 'docs/export.md', headings: ['내보내기'], sha256: messageHash(text('보관함').trim()) }
  f.seeds(2, [{ ...EXPORT, sources: [source] }, RULE])
  await f.review(never)
  f.commit('자리를 옮긴다', { 'docs/export.md': text('다운로드 폴더'), 'src/place.mjs': "export const exportPlace = 'downloads'\n" })
  await reviewDocument(f.store, f.repo, () => ({ action: 'correct', note: '보고서는 다운로드 폴더에 놓인다.' }))
  await f.review((kind, { pages }) => {
    const page = pages.find(item => item.title === EXPORT.title)
    assert.deepEqual(page.corrections, ['보고서는 다운로드 폴더에 놓인다.'])
    return { changes: [{ action: 'correct', page: page.n, note: '내보낼 자리는 설정에서 바꾼다.', from: ['1.2'], line: "export const exportPlace = 'downloads'" }] }
  })
  assert.equal(f.store.listPages().filter(page => page.corrects === EXPORT.id).length, 2)
  f.commit('문서를 또 고친다', { 'docs/export.md': text('바탕 화면') })
  await reviewDocument(f.store, f.repo, (kind, { page }) => {
    assert.deepEqual(page.corrections, ['내보낼 자리는 설정에서 바꾼다.'])
    return { action: 'keep' }
  })
})

test('정리 담당이 단 정정을 고치면 새 정정이 그 자리를 잇고, 닫으면 떨어진다', async t => {
  const f = fixture(t)
  const fix = (id, title) => {
    const page = f.store.listPages().find(item => item.title === title)
    f.store.saveEditorPageWork(page, { kind: 'commit', id, note: '정한 시각에만 내보낸다.', summaryKey: summaryKey(page), revision: 'a'.repeat(40), files: [{ commit: 'a'.repeat(40), path: 'src/schedule.mjs' }] })
    return { page, notes: () => f.store.listPages().filter(item => item.corrects === page.id).map(item => [item.id.split('/')[0], item.summary]) }
  }
  const better = { area: 'tools', kind: 'ref', title: '내보내는 때', note: '정한 시각과 사람이 누른 때에 내보낸다.', readWhen: '보고서를 내보낼 때', why: '코드를 읽고 확인함',
    evidence: { kind: 'code', path: 'src/schedule.mjs' }, targetId: 'commit-fix/one', baseRev: 1 }
  const seeded = fix('commit-fix/one', EXPORT.title)
  assert.deepEqual([f.store.recordCorrection(better).status, seeded.notes()], ['pending', [['fix', better.note]]], '옛 정정과 새 정정이 함께 붙지 않는다')

  const note = f.store.recordCorrection({ ...better, targetId: undefined, baseRev: undefined, title: '예약을 멈추는 법', note: '예약은 설정에서 멈춘다.' })
  const local = fix('commit-fix/two', '예약을 멈추는 법')
  assert.throws(() => f.store.recordCorrection({ ...better, targetId: 'commit-fix/two' }), error => error.code === 'CONFLICT' && error.details.id === note.id)
  assert.equal(f.store.getPage(note.id).summary, '예약은 설정에서 멈춘다.', '정정의 글이 쪽 전체를 덮지 않는다')
  assert.equal(f.store.resolveCorrection('commit-fix/two', 'rejected').corrects, note.id)
  assert.deepEqual(local.notes(), [])
})
