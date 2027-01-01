import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { labelOf } from '../src/formatter.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { matchFiles, selectPages } from '../src/selector.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { updateWikiFromT3, wikiUpdateStatus } from '../src/wiki-editor.mjs'
import { blocksOf, reviewReferences } from '../src/wiki-tidy-work.mjs'
import { wikiUpkeep, wikiUpkeepStatus } from '../src/wiki-upkeep.mjs'
import { fixtureRepo } from './helpers.mjs'

const MINUTE = 60_000
const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
const seed = fields => ({ ...template, area: 'tools', sources: [], links: [], aliases: [], fileGlobs: [], pairedTests: [], readWhen: fields.title + '를 볼 때', summary: fields.body, ...fields })

function fixture(t, pages = [seed({ id: 'ref/export', title: '보고서 내보내기', body: '내보낸 보고서는 보관함에서 연다.' })]) {
  const f = fixtureRepo()
  const clock = { at: Date.now() }
  const open = () => openDevWikiStore({ env: f.env, now: () => clock.at })
  const box = { store: open() }
  t.after(() => box.store.close())
  const seeds = (version, list) => indexRepo(box.store, f.root, { catalog: { version, pages: list } })
  seeds(1, pages)
  const repo = findRepo(f.root)
  const review = (ask, wait = 0) => { clock.at += wait; return reviewReferences(box.store, repo, ask) }
  const note = fields => box.store.recordCorrection({ area: 'tools', kind: 'protocol', readWhen: '창고를 쓸 때', why: '창고 설정을 읽고 정리함',
    evidence: { kind: 'code', path: 'src/store.mjs' }, fileGlobs: ['src/store.mjs'], ...fields }).id
  const reindex = () => {
    box.store.close()
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(storagePaths(f.env).indexPath + suffix, { force: true })
    box.store = open()
  }
  return { ...f, repo, clock, seeds, review, note, reindex, get store() { return box.store } }
}
const never = () => assert.fail('부를 까닭이 없다')

const FENCE = '```sh\n# 제목처럼 보이는 줄\ncurl one\n\n# 빈 줄 뒤의 줄\ncurl two\n```'
const LONG = ['## 물건을 넣는 법', '물건은 이름표를 붙이고 넣는다. '.repeat(100).trim(), FENCE,
  '## 물건을 꺼내는 법\n### 급할 때', '꺼낼 때는 장부에 날짜를 적는다. '.repeat(100).trim(),
  '확인할 것:\n\n' + Array.from({ length: 60 }, (_, i) => `- ${i + 1}번 칸은 문이 잠겼는지 본다. 열려 있으면 관리자에게 알린다.`).join('\n')].join('\n\n')

test('글은 문단과 제목과 긴 목록에서만 갈리고, 이으면 원래 글 그대로다', () => {
  const blocks = blocksOf(LONG)
  assert.equal(blocks.join(''), LONG)
  assert.ok(blocks.some(block => block.includes(FENCE)), '코드 울타리 안의 빈 줄과 # 줄에서는 가르지 않는다')
  assert.match(blocks[0], /^## 물건을 넣는 법\n\n물건은/)
  assert.ok(blocks.some(block => /^## 물건을 꺼내는 법\n### 급할 때\n\n꺼낼 때는/.test(block)), '제목은 뒤의 글과 함께 옮긴다')
  assert.ok(blocks.filter(block => /^- \d+번 칸/.test(block)).length >= 1, '긴 목록은 항목 사이에서 갈린다')
  assert.deepEqual(blocksOf('```\n닫히지 않은 울타리\n\n# 그 안의 줄').length, 1)
})

test('긴 AI 쪽을 정리 담당이 고른 묶음대로 나누고, 글과 근거는 그대로 옮긴다', async t => {
  const f = fixture(t)
  const id = f.note({ title: '창고 쓰는 법', note: '창고에 물건을 넣고 꺼내는 방법이다.', body: LONG })
  const before = f.store.getPage(id)
  assert.ok(before.body.length > 6_000)
  const result = await f.review((kind, question, prompt, options) => {
    assert.equal(kind, 'splitPage')
    assert.ok(options.timeout > 25_000)
    assert.equal(question.title, '창고 쓰는 법')
    assert.ok(question.titles.includes('보고서 내보내기'))
    assert.doesNotMatch(JSON.stringify(question.paragraphs), /까닭:|근거:|읽을 때:/)
    const out = question.paragraphs.findIndex(item => item.text.startsWith('## 물건을 꺼내는 법'))
    const numbers = question.paragraphs.map(item => item.n)
    return { note: '창고에 물건을 넣는 법과 꺼내는 법을 적었다.', parts: [
      { title: '창고에 물건 넣기', summary: '이름표를 붙이고 넣는다.', readWhen: '창고에 물건을 넣을 때', paragraphs: numbers.slice(0, out) },
      { title: '창고에서 물건 꺼내기', summary: '장부에 날짜를 적고 문을 살핀다.', readWhen: '창고에서 물건을 꺼낼 때', paragraphs: numbers.slice(out).reverse() },
    ] }
  })
  assert.deepEqual([result.status, result.pageId, result.parts.length], ['split', id, 2])
  const check = () => {
    const page = f.store.getPage(id)
    const parts = result.parts.map(part => f.store.getPage(part))
    assert.equal(page.rev, before.rev + 1)
    assert.match(page.body, /^창고에 물건을 넣는 법과 꺼내는 법을 적었다\.\n\n나눠 적은 쪽\n- 「창고에 물건 넣기」 \[note\/[a-f0-9]{12}\]: 창고에 물건을 넣을 때\n/)
    assert.deepEqual([page.links, page.fileGlobs, page.kind, page.readWhen], [result.parts, before.fileGlobs, 'protocol', before.readWhen])
    for (const part of parts) {
      assert.deepEqual([part.kind, part.area, part.provenance, part.links, part.fileGlobs], ['protocol', 'tools', before.provenance, [id], []])
      assert.equal(labelOf(part), labelOf(before))
      assert.match(part.body, /\n\n까닭: 창고 설정을 읽고 정리함\n근거: 코드 src\/store\.mjs\n읽을 때: 창고(?:에|에서) 물건을/)
    }
    assert.ok(parts[0].body.startsWith('창고에 물건을 넣고 꺼내는 방법이다.\n\n## 물건을 넣는 법') && parts[0].body.includes(FENCE))
    const moved = parts.map(part => part.body.split('\n\n까닭: ')[0]).join('\n\n')
    assert.equal(moved, before.body.split('\n\n까닭: ')[0], '빠지거나 바뀐 글이 없다')
    return parts
  }
  const [, taking] = check()
  assert.deepEqual(matchFiles(f.store.listPages(), ['src/store.mjs'])[0].pages.map(page => page.id), [id], '파일을 만질 때는 원래 쪽 하나가 나눈 쪽을 알려 준다')
  assert.equal((await selectPages({ pages: f.store.listPages(), query: '창고에서 물건 꺼낼 때 어떻게 해?', limit: 3 })).pages[0].id, taking.id)
  f.reindex()
  check()
  assert.equal(await f.review(never), null)
})

test('저장소에서 온 긴 쪽은 나누지 않고 사람이 볼 목록에 둔다', async t => {
  const f = fixture(t, [seed({ id: 'ref/long', title: '긴 안내', body: LONG.repeat(2) })])
  assert.equal(await f.review(never), null)
  assert.deepEqual(wikiUpkeep(f.store, f.repo).manual.map(item => [item.action, item.pageId]), [['longPage', 'ref/long']])
})

test('묶음이 빠지거나 겹치거나 이름이 이미 있으면 받지 않고, 거듭 되지 않은 쪽만 사람이 볼 목록에 올린다', async t => {
  const f = fixture(t)
  const id = f.note({ title: '창고 쓰는 법', note: '창고에 물건을 넣고 꺼내는 방법이다.', body: LONG })
  const status = editor => wikiUpkeepStatus(f.store, f.repo, { editor })
  assert.equal(status(true).upkeep.pageId, id, '정리 담당이 켜져 있으면 스스로 할 손질이다')
  assert.deepEqual(status(true).manualUpkeep, [])
  assert.deepEqual(status(false).manualUpkeep.map(item => item.action), ['longPage'], '꺼져 있으면 사람이 본다')
  const answer = (all, change) => {
    const half = Math.ceil(all.length / 2)
    const parts = [all.slice(0, half), all.slice(half)].map((paragraphs, i) => ({ title: `창고 ${i + 1}부`, summary: '창고 안내다.', readWhen: '창고를 쓸 때', paragraphs }))
    change(parts)
    return { note: '창고 안내다.', parts }
  }
  const wrong = [parts => parts[1].paragraphs.pop(), parts => parts[1].paragraphs.push(1), parts => { parts[1].title = '보고서 내보내기' },
    parts => { parts[1].title = parts[0].title }, parts => { parts[0].readWhen = '' }]
  const waits = [0, MINUTE, 10 * MINUTE, 120 * MINUTE]
  for (const [i, wait] of waits.entries()) {
    assert.equal((await f.review((_, question) => answer(question.paragraphs.map(item => item.n), wrong[i]), wait)).status, 'invalid_reply')
    assert.equal(await f.review(never), null, '쉬는 동안 같은 것을 묻지 않는다')
  }
  assert.equal(await f.review(never, 24 * 60 * MINUTE), null)
  assert.deepEqual(status(true).manualUpkeep.map(item => [item.action, item.pageId]), [['longPage', id]])
  assert.equal(status(true).upkeep, null)
  assert.equal(f.store.getPage(id).rev, 1)
})

test('제목이 같은 쪽은 새 이름을 받고, 같은 내용이면 한 쪽으로 모은다', async t => {
  const f = fixture(t)
  const first = f.note({ title: '창고 열쇠', note: '창고 열쇠는 관리실 서랍에 있다.' })
  const second = f.note({ title: '「창고 열쇠」', note: '창고 문을 두 번 잠갔을 때는 보조 열쇠로 연다. 보조 열쇠는 금고에 있다.' })
  const asked = []
  const rename = title => (kind, question) => { asked.push([kind, question.page.title]); return { action: 'rename', title } }
  const [own, other] = [first, second].sort().reverse()
  assert.equal((await f.review(rename('보고서 내보내기'))).status, 'invalid_reply', '이미 있는 이름은 받지 않는다')
  assert.equal((await f.review(rename('두 번 잠근 창고 문 열기'), MINUTE)).status, 'renamed')
  assert.deepEqual(asked.map(item => item[0]), ['renamePage', 'renamePage'])
  assert.deepEqual([f.store.getPage(own).title, f.store.getPage(own).kind], ['두 번 잠근 창고 문 열기', 'protocol'])
  assert.ok(f.store.getPage(other).title.includes('창고 열쇠'))
  assert.equal(await f.review(never), null)

  const twin = f.note({ title: '창고 열쇠', note: '창고 열쇠는 관리실의 서랍에 둔다.' })
  const pair = [other, twin].sort().reverse()
  assert.equal((await f.review(() => ({ action: 'same' }), MINUTE)).status, 'merged')
  assert.equal(f.store.getPage(pair[0]), null)
  assert.ok(f.store.getPage(pair[1]))
  assert.deepEqual(wikiUpkeep(f.store, f.repo).tidy, [])
})

test('저장소에서 온 쪽과 제목이 같으면 AI 쪽의 이름만 고치고, 고칠 AI 쪽이 없으면 사람이 본다', async t => {
  const f = fixture(t, [seed({ id: 'ref/one', title: '창고 열쇠', body: '열쇠의 모양을 적은 쪽이다.' }), seed({ id: 'ref/two', title: '창고 열쇠', body: '열쇠의 수를 적은 쪽이다.' })])
  assert.equal(await f.review(never), null)
  assert.deepEqual(wikiUpkeep(f.store, f.repo).manual.map(item => [item.action, item.pageId, item.otherId]), [['nameCollision', 'ref/one', 'ref/two']])
  const own = f.note({ title: '창고 열쇠', note: '창고 열쇠는 관리실 서랍에 있다.' })
  assert.equal((await f.review((_, { page }) => ({ action: 'rename', title: page.text.includes('관리실') ? '창고 열쇠를 두는 곳' : '틀림' }))).pageId, own)
  assert.equal(f.store.getPage(own).title, '창고 열쇠를 두는 곳')
  assert.deepEqual(wikiUpkeep(f.store, f.repo).manual.map(item => item.action), ['nameCollision'], '저장소에서 온 두 쪽은 그대로 사람이 본다')
})

test('커밋에서 만든 쪽은 이름이 다른 저장소의 쪽이 이어받으면 물러난다. 한 번 견준 짝은 다시 묻지 않는다', async t => {
  const f = fixture(t)
  const own = (id, title, note) => f.store.saveEditorPages('editor-commit:' + id, [{ id: 'commit/' + id, title, summary: note, area: 'tools', readWhen: title + '를 쓸 때', aliases: [], fileGlobs: ['src/' + id + '.mjs'],
    pairedTests: [], links: [], pinned: false, rankTier: 4, provenance: { kind: 'commit_reference', files: [{ commit: 'a'.repeat(40), path: 'src/' + id + '.mjs' }] }, body: `${note}\n\n근거: 커밋 aaaaaaaaaaaa의 src/${id}.mjs\n읽을 때: ${title}를 쓸 때` }])
  own('schedule', '예약 내보내기', '보고서를 정한 시각에 저절로 내보낸다. 시각은 24시간으로 적는다.')
  own('color', '보고서 색 고르기', '보고서 표지의 색을 여섯 가지에서 고른다. 고른 색은 다음 보고서에도 남는다.')
  assert.equal(await f.review(never), null, '앞서 있던 저장소의 쪽은 만들 때 이미 견주었다')
  f.clock.at += MINUTE
  const base = seed({ id: 'ref/export', title: '보고서 내보내기', body: '내보낸 보고서는 보관함에서 연다.' })
  const taken = seed({ id: 'ref/timer', title: '정한 시각에 보고서 내보내기', body: '보고서 예약 내보내기는 정한 시각에 저절로 돈다. 시각은 24시간으로 적고 밤에도 된다.' })
  const beside = seed({ id: 'ref/cover', title: '보고서 표지', body: '보고서 표지에는 제목과 날짜를 적는다. 보고서 색은 회사 색을 쓴다.' })
  f.seeds(2, [base, taken, beside])
  const result = await f.review((kind, { pages, documents }) => {
    assert.equal(kind, 'coveredPage')
    const schedule = pages.find(page => page.title === '예약 내보내기')
    const timer = documents.findIndex(item => item.title === taken.title) + 1
    assert.ok(schedule.near.includes(timer))
    assert.ok(!documents.some(item => item.title === base.title), '그 뒤에 바뀐 저장소의 쪽만 보인다')
    return { covered: [{ page: schedule.n, document: timer }] }
  })
  assert.deepEqual([result.status, result.covered], ['covered', 1])
  assert.deepEqual(f.store.listPages().filter(page => page.id.startsWith('commit/')).map(page => page.id), ['commit/color'])
  assert.equal(await f.review(never), null)

  f.clock.at += MINUTE
  f.seeds(3, [base, taken, { ...beside, body: beside.body + ' 색은 바꿀 수 있다.' }])
  assert.equal((await f.review(() => ({ covered: [{ page: 1, document: 9 }] }))).status, 'invalid_reply')
  assert.equal((await f.review(() => ({ covered: [] }), MINUTE)).status, 'keep', '저장소의 쪽이 고쳐지면 한 번 더 견준다')
  assert.equal(await f.review(never, MINUTE), null)
})

test('정리 담당의 차례에 이어지고, 부른 수가 갈래별로 남는다', async t => {
  const f = fixture(t)
  f.note({ title: '창고 열쇠', note: '창고 열쇠는 관리실 서랍에 있다.' })
  f.note({ title: '창고 열쇠.', note: '창고 문을 두 번 잠갔을 때는 보조 열쇠로 연다.' })
  const asked = []
  const run = () => updateWikiFromT3(f.store, f.env, f.repo, { now: f.clock.at, force: true, plan: async data => { asked.push(data); return { action: 'rename', title: '두 번 잠근 문' } } })
  assert.deepEqual((await run()).upkeep.status, 'renamed')
  assert.equal(asked.length, 1)
  assert.equal(wikiUpdateStatus(f.store, f.env, f.repo).editorCalls.renamePage.calls, 1)
  assert.equal((await run()).upkeep, undefined)
})
