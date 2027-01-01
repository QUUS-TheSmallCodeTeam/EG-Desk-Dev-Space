import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { MEMO_CATALOG, fileMemos, memoSpace, mergedNotes, saveMemo } from '../src/file-memos.mjs'
import { indexRepo, loadCatalog } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { messageHash } from '../src/t3-decision-source.mjs'
import { commitPrompt, PACE, reviewCommits } from '../src/wiki-commit-work.mjs'
import { updateWikiFromT3 } from '../src/wiki-editor.mjs'
import { fixtureRepo, git } from './helpers.mjs'

const APP = 'apps/firefox-ui-demo/helper/'
const EXPORT = APP + 'export.mjs'
const SHELF = APP + 'shelf.mjs'
const TEST = APP + 'shelf.test.mjs'
const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
const PAGE = { ...template, id: 'ref/export', title: '보고서 내보내기', summary: '내보낸 보고서는 보관함에서 연다.', body: '내보낸 보고서는 보관함에서 연다.', area: 'tools',
  sources: [], links: [], aliases: [], fileGlobs: [], pairedTests: [], readWhen: '보고서를 내보낼 때' }
const idOf = file => 'n-' + messageHash(file).slice(0, 12)
const SHELF_TEXT = `보관함에 보고서 넣기\n보고서를 보관함의 맨 위 칸에 넣고 이름을 돌려준다.\n함께 볼 코드 · ${EXPORT}\n짝 시험 · ${TEST}\n주의 · 칸이 차면 가장 오래된 보고서부터 뺀다.`

/** 코드와 그 코드를 보고 쓴 메모를 담은 저장소. */
function fixture(t, files, memos) {
  const f = fixtureRepo()
  const clock = { at: Date.now() }
  const store = openDevWikiStore({ env: f.env, now: () => clock.at })
  t.after(() => store.close())
  const run = (...args) => git(f.root, f.env, ...args)
  const save = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(f.root, file)), { recursive: true })
    fs.writeFileSync(path.join(f.root, file), text)
  }
  const commit = (title, changes) => {
    for (const [file, text] of Object.entries(changes)) save(file, text)
    run('add', ...Object.keys(changes))
    run('commit', '-q', '-m', title)
    return run('rev-parse', 'HEAD')
  }
  const written = commit('처음', files)
  const memo = (file, text, more) => ({ id: idOf(file), path: file, text, kind: 'note', author: 'agent', time_state: 'present', source: 'git:' + written,
    anchor_blob: run('rev-parse', `${written}:${file}`), created_at: 1000, updated_at: 1000, ...more })
  const rows = memos.map(([file, text, more]) => memo(file, text, more))
  const seeded = commit('메모', { [MEMO_CATALOG]: rows.map(row => JSON.stringify(row)).join('\n') + '\n' })
  indexRepo(store, f.root, { catalog: { version: 1, pages: [PAGE] } })
  const repo = findRepo(f.root)
  const review = (ask, env = f.env) => {
    clock.at += PACE.rest
    return reviewCommits(store, repo, ask, clock.at, env)
  }
  /** 이 작업 폴더에서 그 파일을 열 때 붙는 메모. */
  const attached = file => fileMemos({ files: [file], cwd: f.root, repo: findRepo(f.root), env: f.env })
  const local = file => mergedNotes(f.env, repo).local.get(idOf(file))
  return { ...f, repo, store, clock, run, commit, memo, written, seeded, review, attached, local }
}
const never = () => assert.fail('부를 까닭이 없다')

test('커밋을 읽는 물음 하나로 맞는 메모는 근거만 새로 적고, 틀려진 메모는 그 칸만 고치고, 새 파일에는 한 장을 만든다', async t => {
  const f = fixture(t, {
    [EXPORT]: 'export const makeReport = rows => rows.join()\n',
    [SHELF]: 'export const put = report => shelf.unshift(report)\nif (full) shelf.pop()\n',
    [TEST]: "import { put } from './shelf.mjs'\n",
  }, [[EXPORT, '보고서 글 만들기\n줄을 모아 보고서 한 장으로 만든다.'], [SHELF, SHELF_TEXT]])
  assert.equal(await f.review(never), null)
  const NEW = APP + 'schedule.mjs'
  const head = f.commit('가득 찬 보관함이 새 보고서를 지우던 것을 고치고, 정한 시각에 내보낸다', {
    [EXPORT]: 'export const makeReport = rows => rows.join()\nexport const reportName = day => `보고서 ${day}`\n',
    [SHELF]: 'export const put = report => shelf.unshift(report)\nif (full) throw new Error("보관함이 가득 찼어요")\n',
    [NEW]: "// 정한 시각에 보고서를 저절로 내보낸다.\nimport { makeReport } from './export.mjs'\nexport const scheduleExport = hour => queue.add({ hour })\n",
    [APP + 'schedule.test.mjs']: "import { scheduleExport } from './schedule.mjs'\n",
    'src/trial.mjs': 'export const trial = "메모를 두지 않는 폴더의 새 파일"\n',
  })
  const asked = []
  const result = await f.review((kind, question, prompt) => {
    asked.push(kind)
    assert.ok(prompt.startsWith(commitPrompt) && prompt.length > commitPrompt.length)
    const at = file => question.commits[0].files.find(item => item.path === file).n
    const [one, two, three, ...others] = question.memos
    assert.deepEqual(others, [], '메모를 두지 않는 폴더의 새 파일에는 만들지 않는다')
    assert.deepEqual([one, two].map(({ n, path: file, files, text }) => [n, file, files, text]), [
      [1, EXPORT, [at(EXPORT)], '보고서 글 만들기\n줄을 모아 보고서 한 장으로 만든다.'], [2, SHELF, [at(SHELF)], SHELF_TEXT]])
    assert.equal(one.changed, undefined, 'commits에 실린 줄을 두 번 싣지 않는다')
    assert.deepEqual(three, { n: 3, path: NEW, files: [at(NEW)], new: true, near: [APP + 'schedule.test.mjs', EXPORT] })
    return { changes: [], memos: [{ n: 1, same: true },
      { n: 2, care: '칸이 차면 넣지 않고 가득 찼다고 알린다.', broke: '가득 찬 보관함이 방금 넣은 보고서를 지웠다. 이제 지우지 않고 알린다.', from: at(SHELF), line: '+if (full) throw new Error("보관함이 가득 찼어요")' },
      { n: 3, title: '정한 시각에 보고서 내보내기', does: '정한 시각에 보고서를 저절로 내보낼 차례를 적어 둔다.', with: [EXPORT, APP + 'none.mjs'], tests: [APP + 'schedule.test.mjs'],
        line: 'export const scheduleExport = hour => queue.add({ hour })' }] }
  })
  assert.deepEqual(asked, ['commitReview'], '메모 때문에 따로 묻지 않는다')
  assert.deepEqual([result.status, result.memos], ['keep', { same: 1, written: 1, added: 1, left: 0 }])

  const [same] = f.attached(EXPORT)
  assert.deepEqual([same.text, same.stale, same.rev], ['보고서 글 만들기\n줄을 모아 보고서 한 장으로 만든다.', false, 1001], '글이 그대로면 나중에 저장소에 새로 쓴 메모가 이긴다')
  const [fixed] = f.attached(SHELF)
  assert.equal(fixed.text, SHELF_TEXT.replace(/주의 · .+$/, `주의 · 칸이 차면 넣지 않고 가득 찼다고 알린다.\n회귀 · 가득 찬 보관함이 방금 넣은 보고서를 지웠다. 이제 지우지 않고 알린다. (${head.slice(0, 9)})`))
  assert.equal(fixed.stale, false)
  const [made] = f.attached(NEW)
  assert.deepEqual([made.id, made.text, made.stale], [idOf(NEW), `정한 시각에 보고서 내보내기\n정한 시각에 보고서를 저절로 내보낼 차례를 적어 둔다.\n함께 볼 코드 · ${EXPORT}\n짝 시험 · ${APP}schedule.test.mjs`, false])
  assert.equal(f.local(NEW).source, 'git:' + head)
  // 다음 커밋에는 그 파일의 메모만 온다.
  f.commit('이름을 줄인다', { [EXPORT]: 'export const makeReport = rows => rows.join()\nexport const reportName = day => day.slice(5)\n' })
  f.clock.at += PACE.rest
  const turn = await updateWikiFromT3(f.store, f.env, f.repo, { now: f.clock.at, force: true, plan: async question => {
    assert.deepEqual(question.memos.map(memo => memo.path), [EXPORT])
    return { changes: [], memos: [{ n: 1, same: true }] }
  } })
  assert.deepEqual([turn.upkeep.action, turn.upkeep.memos], ['commitReview', { same: 1, written: 0, added: 0, left: 0 }], '저절로 도는 차례에도 메모가 함께 온다')
})

test('사람이 적은 메모, 더 새 코드를 보고 쓴 메모, 아직 커밋하지 않은 고침을 보고 쓴 메모는 묻지도 고치지도 않는다', async t => {
  const names = ['person', 'rule', 'branch', 'draft', 'merged'].map(name => `${APP}${name}.mjs`)
  const f = fixture(t, Object.fromEntries(names.map(file => [file, 'export const first = "처음 하던 일"\n'])), [
    [names[0], '사람이 적은 메모\n이 순서를 지킨다.', { author: 'person' }], [names[1], '정한 규칙\n이 순서를 지킨다.', { kind: 'rule' }],
    ...names.slice(2).map(file => [file, '하는 일\n처음 하던 일을 한다.'])])
  assert.equal(await f.review(never), null)
  // 다른 가지에서 더 새 코드를 보고 쓴 메모와, 고치는 가운데 쓴 메모.
  f.run('checkout', '-q', '-b', 'ahead')
  const ahead = f.commit('다른 가지에서 앞서 고친다', { [names[2]]: 'export const third = "나중에 할 일"\n' })
  const blob = f.run('rev-parse', `${ahead}:${names[2]}`)
  f.run('checkout', '-q', 'main')
  const head = f.commit('모두 고친다', Object.fromEntries(names.map(file => [file, 'export const second = "이제 하는 일"\n'])))
  await saveMemo(f.memo(names[2], '하는 일\n나중에 할 일을 한다.', { source: 'git:' + ahead, anchor_blob: blob, updated_at: 5000 }), null, f)
  await saveMemo(f.memo(names[3], '하는 일\n고치는 중인 일을 한다.', { source: 'git:' + head, anchor_blob: 'a'.repeat(40), updated_at: 5000 }), null, f)
  const result = await f.review((kind, question) => {
    assert.deepEqual(question.memos.map(memo => memo.path), [names[4]])
    return { changes: [], memos: [{ n: 1, does: '이제 하는 일을 한다.', line: '+export const second = "이제 하는 일"' }] }
  })
  assert.deepEqual(result.memos, { same: 0, written: 1, added: 0, left: 0 })
  assert.equal(f.local(names[0]), undefined)
  assert.equal(f.local(names[1]), undefined)
  assert.deepEqual([f.local(names[2]), f.local(names[3])].map(row => [row.text.split('\n')[1], row.updated_at]), [['나중에 할 일을 한다.', 5000], ['고치는 중인 일을 한다.', 5000]])
  assert.equal(f.local(names[4]).text, '하는 일\n이제 하는 일을 한다.')
})

test('넘치면 많이 받아 본 메모부터 맞추고, 남은 것과 답을 받지 못한 것은 뒤의 묶음에서 이어 한다', async t => {
  const names = Array.from({ length: 20 }, (_, i) => `${APP}part-${String(i).padStart(2, '0')}.mjs`)
  const f = fixture(t, Object.fromEntries(names.map(file => [file, 'export const before = "앞서 하던 일"\n'])), names.map(file => [file, '하는 일\n앞서 하던 일을 한다.']))
  assert.equal(await f.review(never), null)
  const often = names.at(-1)
  for (const sessionId of ['one', 'two']) {
    f.store.deliver({ sessionId, agentKey: 'main', items: [{ key: `file-memo:claude:${memoSpace(f.repo)}:${idOf(often)}`, rev: 1 }], choose: items => items })
  }
  f.commit('모두 고친다', Object.fromEntries(names.map(file => [file, 'export const after = "이제 하는 일"\n'])))
  let first
  const result = await f.review((kind, question) => {
    first = question.memos.map(memo => memo.path)
    // 셋째 것은 보인 줄이 아닌 것을 근거로 들었고, 넷째 것은 답하지 않았다.
    return { changes: [], memos: question.memos.filter(({ n }) => n !== 4).map(({ n }) => (n === 3 ? { n, does: '지어낸 일을 한다.', line: '실리지 않은 줄' } : { n, same: true })) }
  })
  assert.equal(first[0], often)
  assert.equal(first.length, 16)
  assert.deepEqual(result.memos, { same: 14, written: 0, added: 0, left: 4 })
  assert.equal(f.local(first[2]), undefined, '받을 수 없는 답이면 메모를 그대로 둔다')
  f.commit('다른 파일을 고친다', { 'src/other.mjs': 'export const other = "다른 일"\n' })
  await f.review((kind, question) => {
    assert.deepEqual(question.memos.map(memo => memo.path), names.filter(file => !first.includes(file)), '답을 받지 못한 둘은 하루 쉰다')
    assert.match(question.memos[0].changed, /^\+export const after = "이제 하는 일"\n-export const before|^-export const before.*\n\+export const after/, '이번 묶음에 없는 파일은 바뀐 줄을 함께 싣는다')
    return { changes: [], memos: question.memos.map(({ n }) => ({ n, same: true })) }
  })
  f.clock.at += 24 * PACE.rest
  f.commit('또 고친다', { 'src/other.mjs': 'export const other = "또 다른 일"\n' })
  await f.review((kind, question) => {
    assert.deepEqual(question.memos.map(memo => memo.path), [first[2], first[3]])
    return { changes: [], memos: [{ n: 1, same: true }, { n: 2, same: true }] }
  })
})

test('많이 바뀐 파일은 메모가 말하는 것에 걸린 줄부터 싣는다', async t => {
  const lines = (word, last) => Array.from({ length: 400 }, (_, i) => `export const ${word}${i} = "${word} 값 ${i}"`).toSpliced(300, 0, last).join('\n') + '\n'
  const f = fixture(t, { [EXPORT]: lines('old', 'const place = "위쪽 막대"') }, [[EXPORT, '저장한 시각 보이기\n저장한 시각을 위쪽 막대에 보인다.']])
  assert.equal(await f.review(never), null)
  const moved = '+const place = "저장한 시각은 보드 목록에 보인다"'
  f.commit('모두 고친다', { [EXPORT]: lines('new', moved.slice(1)) })
  const result = await f.review((kind, question) => {
    const [memo] = question.memos
    assert.doesNotMatch(question.commits[0].files[0].changed, /보드 목록/, '커밋에는 앞의 줄만 실린다')
    assert.ok(memo.changed.length <= 2000 && memo.changed.includes(moved) && memo.changed.includes('-const place = "위쪽 막대"'), memo.changed)
    return { changes: [], memos: [{ n: 1, does: '저장한 시각을 보드 목록에 보인다.', line: moved }] }
  })
  assert.equal(result.memos.written, 1)
  assert.equal(f.attached(EXPORT)[0].text, '저장한 시각 보이기\n저장한 시각을 보드 목록에 보인다.')
})

test('불러오는 줄만 바뀐 메모와 이름만 바뀐 파일의 메모는 묻지 않고 맞추고, 적힌 경로의 새 이름을 따라간다', async t => {
  const f = fixture(t, { [EXPORT]: 'export const makeReport = rows => rows.join()\n', [SHELF]: 'export const put = report => shelf.unshift(report)\nif (full) shelf.pop()\n', [TEST]: 'test("shelf", () => {})\n' },
    [[EXPORT, '보고서 글 만들기\n줄을 모아 보고서 한 장으로 만든다.'], [SHELF, SHELF_TEXT]])
  assert.equal(await f.review(never), null)
  const REPORT = APP + 'report.mjs'
  f.run('mv', EXPORT, REPORT)
  f.commit('이름을 바꾼다', { [REPORT]: 'export const makeReport = rows => rows.join()\n', [SHELF]: "import { makeReport } from './report.mjs'\nexport const put = report => shelf.unshift(report)\nif (full) shelf.pop()\n",
    'docs/shelf.md': '# 보관함\n보관함에는 보고서를 스무 장까지 둔다.\n' })
  const result = await f.review((kind, question, prompt) => {
    assert.deepEqual([question.memos, prompt === commitPrompt], [undefined, true], '물을 메모가 없으면 물음이 그대로다')
    return { changes: [] }
  })
  assert.deepEqual(result.memos, { same: 1, written: 1, added: 0, left: 0 })
  assert.deepEqual(f.attached(REPORT).map(memo => [memo.path, memo.stale]), [[REPORT, false]])
  assert.equal(f.attached(SHELF)[0].text, SHELF_TEXT.replace(EXPORT, REPORT))
})

test('메모를 적지 못해도 쪽은 고치고, 하루 동안 메모를 싣지 않는다. 다시 묻는 묶음에도 싣지 않는다', async t => {
  const f = fixture(t, { [EXPORT]: 'export const makeReport = rows => rows.join()\n' }, [[EXPORT, '보고서 글 만들기\n줄을 모아 보고서 한 장으로 만든다.']])
  assert.equal(await f.review(never), null)
  f.commit('보고서에 날짜를 붙인다', { [EXPORT]: 'export const makeReport = (rows, day) => day + rows.join()\n' })
  const line = '+export const makeReport = (rows, day) => day + rows.join()'
  const unread = await f.review((kind, question) => { assert.equal(question.memos.length, 1); return { changes: '잘못된 답' } })
  assert.deepEqual([unread.status, unread.memos.left], ['invalid_reply', 1])
  const seen = []
  const answer = (kind, question) => {
    seen.push(question.memos?.length ?? 0)
    const page = question.pages.find(item => item.title === PAGE.title)
    return { changes: [{ action: 'correct', page: page.n, note: '보고서 맨 앞에 날짜가 붙는다.', from: ['1.1'], line }], memos: (question.memos ?? []).map(({ n }) => ({ n, same: true })) }
  }
  assert.equal((await f.review(answer)).corrected, 1)
  f.commit('다른 파일을 고친다', { 'src/other.mjs': 'export const other = "다른 일"\n' })
  await f.review((kind, question) => { seen.push(question.memos.length); return { changes: [] } })
  const broken = { ...f.env, EGDESK_DEV_WIKI_CODE_MAP_DB: path.join(f.root, EXPORT, 'map.sqlite') }
  f.commit('날짜를 뒤로 옮긴다', { [EXPORT]: 'export const makeReport = (rows, day) => rows.join() + day\n' })
  const result = await f.review((kind, question) => {
    seen.push(question.memos.length)
    return { changes: [], memos: [{ n: 1, same: true }] }
  }, broken)
  assert.deepEqual([result.status, result.memos.status, result.memos.same], ['keep', 'CODE_MAP_UNAVAILABLE', 0])
  f.commit('또 고친다', { [EXPORT]: 'export const makeReport = rows => rows.join("; ")\n' })
  await f.review((kind, question) => { seen.push(question.memos?.length ?? 0); return { changes: [] } })
  assert.deepEqual(seen, [0, 1, 1, 0], '답을 통째로 읽지 못한 메모는 쉬지 않고 다음 묶음에 다시 온다')
})
