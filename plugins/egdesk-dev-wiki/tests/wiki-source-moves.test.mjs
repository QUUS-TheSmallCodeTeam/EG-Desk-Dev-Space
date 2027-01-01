import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { indexRepo, loadCatalog, readSections } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { messageHash } from '../src/t3-decision-source.mjs'
import { reviewDocument } from '../src/wiki-editor-work.mjs'
import { relocate } from '../src/wiki-source-moves.mjs'
import { wikiUpkeep } from '../src/wiki-upkeep.mjs'
import { fixtureRepo, git } from './helpers.mjs'

const section = (title, ...lines) => [`## ${title}`, ...lines, ''].join('\n')
const doc = (...sections) => ['# 안내서', '처음 읽는 사람을 위한 문서다.', '', ...sections].join('\n')
const TABLE = ['표는 보관 폴더에 날짜별로 쌓인다.', '한 달이 지난 표는 스스로 닫힌다.', '닫힌 표는 이름으로 다시 찾는다.', '표 하나에는 주제 하나만 담는다.']
const PRINT = ['인쇄는 기본 프린터로 보낸다.', '여러 장이면 양면으로 묶는다.', '색은 설정에서 끈다.']

test('옮겨지거나 나뉘거나 제목이 바뀐 절을 글이 겹치는 자리에서 찾는다', () => {
  const old = doc(section('표 보관', ...TABLE), section('인쇄', ...PRINT))
  const base = { path: 'docs/a.md', headings: ['표 보관'] }
  const at = (files, from = base) => { const found = relocate(from, old, files); return found && [found.same, found.lost, found.to.map(({ path, headings }) => [path, headings])] }
  assert.deepEqual(at([['docs/b.md', doc(section('다른 일', '아침마다 창을 연다고 적는다.'), section('표 보관', ...TABLE))]]), [true, [], [['docs/b.md', ['표 보관']]]])
  assert.deepEqual(at([['docs/a.md', doc(section('표 모아 두기', ...TABLE))]]), [false, [], [['docs/a.md', ['표 모아 두기']]]], '제목이 달라지면 뜻도 달라질 수 있어 견준다')
  assert.deepEqual(at([['docs/b.md', doc(section('쌓기', ...TABLE.slice(0, 2)))], ['docs/c.md', doc(section('찾기', ...TABLE.slice(2)))]]),
    [false, [], [['docs/b.md', ['쌓기']], ['docs/c.md', ['찾기']]]])
  assert.deepEqual(at([['docs/b.md', doc(section('표 보관', TABLE[0], '나머지는 모두 새로 적은 설명으로 바뀌었다.'))]]), [false, [], [['docs/b.md', ['표 보관']]]], '제목이 그대로면 고쳐 쓴 절도 찾는다')
  assert.equal(at([['docs/b.md', doc(section('보관', TABLE[0], '나머지는 모두 새로 적은 설명으로 바뀌었다.'))]]), null, '제목도 글도 다르면 옮긴 것이 아니다')
  assert.equal(at([['docs/a.md', doc(section('인쇄', ...PRINT))]]), null)
  const both = { path: 'docs/a.md', headings: ['표 보관', '인쇄'] }
  assert.deepEqual(at([['docs/b.md', doc(section('인쇄', ...PRINT))]], both), [false, ['표 보관'], [['docs/b.md', ['인쇄']]]])
  assert.equal(at([['docs/a.md', doc(section('인쇄', ...PRINT))]], both), null, '남아 있는 절이 그대로면 새로 견줄 것이 없다')
  assert.deepEqual(at([['docs/a.md', doc(section('인쇄', ...PRINT.slice(1)))]], both), [false, ['표 보관'], [['docs/a.md', ['인쇄']]]])
})

/** 문서를 요지로 옮긴 쪽들. seeds는 { 이름: [경로, 제목들] }이고, commit으로 문서를 바꾸고 turn으로 정리 담당의 다음 차례를 돈다. */
function fixture(t, files, seeds) {
  const f = fixtureRepo()
  const clock = { at: Date.now() }
  const store = openDevWikiStore({ env: f.env, now: () => clock.at })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
  const page = ([name, [file, headings, fields]]) => ({ ...template, id: `ref/${name}`, title: `${name} 안내`, summary: '표는 보관 폴더에 있다.', body: '표는 보관 폴더에 있다.',
    aliases: [], links: [], fileGlobs: [], pairedTests: [], sources: [{ path: file, headings, sha256: messageHash(readSections(fs.readFileSync(path.join(f.root, file), 'utf8'), headings).text) }], ...fields })
  let catalog
  const seed = (entries, version) => { catalog = { version, pages: Object.entries(entries).map(page) }; indexRepo(store, f.root, { catalog }) }
  const commit = (changes, message = '문서를 옮긴다') => {
    for (const [file, text] of Object.entries(changes)) {
      if (text === null) { fs.rmSync(path.join(f.root, file)); continue }
      fs.mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true })
      fs.writeFileSync(path.join(f.root, file), text)
    }
    git(f.root, f.env, 'add', '-A')
    git(f.root, f.env, 'commit', '-qm', message)
    if (catalog) indexRepo(store, f.root, { catalog })
  }
  commit(files)
  seed(seeds, 1)
  const turn = ask => { clock.at += 61_000; return reviewDocument(store, repo, ask) }
  const places = id => store.getPage(id).sources.map(({ path, headings, stale, missing }) => [path, headings, ...(stale ? ['낡음'] : []), ...(missing ? ['없음'] : [])])
  const corrections = id => store.listPages().filter(page => page.corrects === id)
  const manual = () => wikiUpkeep(store, repo).manual.map(({ action, pageId, next }) => [action, pageId, next])
  return { ...f, repo, store, seed, commit, turn, places, corrections, manual, root: f.root, indexAt: root => indexRepo(store, root, { catalog }) }
}
const nobody = () => assert.fail('묻지 않는다')

test('글은 그대로 자리만 바뀐 원문은 묻지 않고 새 자리에서 읽는다', async t => {
  const old = doc(section('표 보관', ...TABLE), section('인쇄', ...PRINT))
  const f = fixture(t, { 'docs/a.md': old, 'docs/other.md': '# 다른 문서\n늘 있는 글이다.\n' }, { table: ['docs/a.md', ['표 보관']], print: ['docs/a.md', ['인쇄']] })
  const before = f.addWorktree('before')
  f.commit({ 'docs/a.md': null, 'docs/guide/desk.md': old })
  assert.deepEqual(f.places('ref/table'), [['docs/a.md', ['표 보관'], '없음']])
  assert.deepEqual(await f.turn(nobody), { action: 'sourceMoved', status: 'placed', pages: 2 })
  assert.deepEqual([f.places('ref/table'), f.places('ref/print')], [[['docs/guide/desk.md', ['표 보관']]], [['docs/guide/desk.md', ['인쇄']]]])
  assert.equal(f.store.getPage('ref/table').stale, false)
  assert.deepEqual(f.manual(), ['ref/print', 'ref/table'].map(id => ['sourceMoved', id, '옮긴 자리에서 읽고 있어요. 씨앗의 원문 위치만 고치면 돼요.']))
  assert.equal(await f.turn(nobody), null)
  f.indexAt(before)
  assert.deepEqual(f.places('ref/table'), [['docs/a.md', ['표 보관']]], '문서가 아직 옛 자리에 있는 작업 폴더에서는 옛 자리를 본다')
  f.indexAt(f.root)
  f.seed({ table: ['docs/guide/desk.md', ['표 보관']], print: ['docs/guide/desk.md', ['인쇄']] }, 2)
  assert.deepEqual(f.manual(), [], '씨앗이 새 자리를 적으면 적어 둔 것은 물러난다')
  assert.deepEqual(f.store.editorPageWork('moved'), [])
})

test('옮긴 글이 달라졌으면 요지와 견줘 정정을 달고, 그 뒤에 바뀐 것도 새 자리에서 본다', async t => {
  const f = fixture(t, { 'docs/a.md': doc(section('표 보관', ...TABLE), section('인쇄', ...PRINT)), 'docs/b.md': '# 책상\n책상을 쓰는 법을 적는다.\n' }, { table: ['docs/a.md', ['표 보관']] })
  const moved = TABLE.with(0, '표는 다운로드 폴더에 날짜별로 쌓인다.')
  f.commit({ 'docs/a.md': doc(section('인쇄', ...PRINT)), 'docs/b.md': ['# 책상', '책상을 쓰는 법을 적는다.', '', section('표가 쌓이는 곳', ...moved)].join('\n') })
  const result = await f.turn((action, { page, sources }) => {
    assert.equal(action, 'sourceMoved')
    assert.equal(page.body, '표는 보관 폴더에 있다.')
    const [{ path: from, headings, to, removed, added, text, ...rest }] = sources
    assert.deepEqual([from, headings, to, rest], ['docs/a.md', ['표 보관'], [{ path: 'docs/b.md', headings: ['표가 쌓이는 곳'] }], { state: 'moved' }])
    assert.match(removed, /보관 폴더에/)
    assert.match(added, /다운로드 폴더에/)
    assert.match(text, /^## 표가 쌓이는 곳/)
    return { action: 'correct', note: '표는 다운로드 폴더에 있다.' }
  })
  assert.equal(result.status, 'correct')
  assert.deepEqual(f.places('ref/table'), [['docs/b.md', ['표가 쌓이는 곳'], '낡음']])
  const [correction] = f.corrections('ref/table')
  assert.match(correction.body, /docs\/b\.md \(표가 쌓이는 곳\)/)
  assert.equal(await f.turn(nobody), null)
  f.commit({ 'docs/b.md': ['# 책상', '', section('표가 쌓이는 곳', ...TABLE.with(1, '표는 스스로 닫히지 않는다.'))].join('\n') }, '새 자리에서 또 고친다')
  assert.equal((await f.turn((action, { sources: [{ removed, added }] }) => {
    assert.deepEqual([removed, added], ['## 표 보관\n한 달이 지난 표는 스스로 닫힌다.', '## 표가 쌓이는 곳\n표는 스스로 닫히지 않는다.'], '요지를 쓸 때의 글과 견준다')
    return { action: 'keep' }
  })).status, 'keep')
  assert.deepEqual(f.corrections('ref/table'), [])
  assert.equal(await f.turn(nobody), null)
})

test('옮겼던 문서가 제자리로 돌아오면 정정을 떼고, 새 자리를 찾지 못한 절은 사람이 볼 목록에 둔다', async t => {
  const old = doc(section('표 보관', ...TABLE), section('인쇄', ...PRINT))
  const f = fixture(t, { 'docs/a.md': old }, { table: ['docs/a.md', ['표 보관']], both: ['docs/a.md', ['표 보관', '인쇄']] })
  f.commit({ 'docs/a.md': doc(section('표 쌓기', ...TABLE.with(0, '표는 다운로드 폴더에 쌓인다.')), section('인쇄', ...PRINT)) })
  const correct = () => ({ action: 'correct', note: '표는 다운로드 폴더에 있다.' })
  assert.deepEqual([(await f.turn(correct)).status, (await f.turn(correct)).status], ['correct', 'correct'])
  assert.deepEqual(f.places('ref/both'), [['docs/a.md', ['표 쌓기', '인쇄'], '낡음']])
  f.commit({ 'docs/a.md': old }, '되돌린다')
  assert.equal(await f.turn(nobody), null)
  assert.deepEqual([f.corrections('ref/table'), f.places('ref/both')], [[], [['docs/a.md', ['표 보관', '인쇄']]]])
  f.commit({ 'docs/a.md': doc(section('인쇄', ...PRINT)) }, '표 이야기를 지운다')
  assert.equal(await f.turn(nobody), null)
  assert.deepEqual(f.manual().map(([action, id]) => [action, id]), [['sourceChanged', 'ref/both'], ['sourceChanged', 'ref/table']])
  assert.deepEqual(f.places('ref/table'), [['docs/a.md', ['표 보관'], '없음']])
  f.commit({ 'docs/a.md': doc(section('인쇄', ...PRINT.slice(1))) }, '인쇄도 줄인다')
  assert.equal((await f.turn((action, { sources: [{ lost, to }] }) => {
    assert.deepEqual([lost, to], [['표 보관'], [{ path: 'docs/a.md', headings: ['인쇄'] }]])
    return { action: 'keep' }
  })).status, 'keep')
  assert.match(f.manual().find(([, id]) => id === 'ref/both')[2], /찾지 못한 절이 있어요/)
})
