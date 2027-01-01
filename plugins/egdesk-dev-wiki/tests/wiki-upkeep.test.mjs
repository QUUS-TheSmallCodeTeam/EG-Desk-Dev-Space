import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { indexRepo, loadCatalog, readSections } from '../src/indexer.mjs'
import { findRepo } from '../src/readers.mjs'
import { storagePaths } from '../src/schema.mjs'
import { openDevWikiStore } from '../src/store.mjs'
import { messageHash } from '../src/t3-decision-source.mjs'
import { updateWikiFromT3 } from '../src/wiki-editor.mjs'
import { reviewDocument } from '../src/wiki-editor-work.mjs'
import { documentJobs, nextWikiUpkeep, seedCommit, wikiSourceRevision, wikiUpkeep, wikiUpkeepStatus } from '../src/wiki-upkeep.mjs'
import { fixtureRepo, git, mcpClient } from './helpers.mjs'

const repoNote = {
  area: 'process', kind: 'ref', title: '저장 파일 이름', note: '완료한 표는 날짜별 이름을 쓴다.',
  readWhen: '표를 저장할 때', why: '파일의 기록을 반영함', evidence: { kind: 'repo_doc', path: 'docs/example.md' },
}

test('같은 AI 쪽을 실제로 합친다. 새 판과 기록이 유지되고 이미 닫힌 대상을 부르는 연결도 옮긴다', t => {
  const f = fixtureRepo()
  let store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const first = store.recordCorrection({ ...repoNote, requestId: 'one' })
  const other = store.recordCorrection({ ...repoNote, requestId: 'two' })
  const task = nextWikiUpkeep(store, findRepo(f.root))
  assert.equal(task.action, 'mergeDuplicate')
  const merged = store.applyWikiUpkeep(task)
  assert.equal(merged.replacementId, task.replacementId)
  assert.ok([first.id, other.id].includes(merged.id))
  assert.equal(store.getPage(merged.id), null)
  assert.equal(store.revisions(merged.id).at(-1).rev, 2)
  assert.equal(store.applyWikiUpkeep(task).duplicate, true)
  const linked = store.recordCorrection({ ...repoNote, title: '연결된 파일 규칙', requestId: 'linked' })
  store.close()
  const db = new DatabaseSync(storagePaths(f.env).mainPath)
  db.prepare("UPDATE agent_wiki_pages SET links_json = ?, revision = 2 WHERE id = ?")
    .run(JSON.stringify([{ type: 'refers_to', to: merged.id }]), linked.id)
  db.close()
  store = openDevWikiStore({ env: f.env })
  const relink = nextWikiUpkeep(store, findRepo(f.root))
  assert.equal(relink.action, 'replaceLinks')
  assert.equal(store.applyWikiUpkeep(relink).id, linked.id)
  assert.deepEqual(store.getPage(linked.id).links, [merged.replacementId])
})

test('사람이 볼 손질이 앞에 있어도 스스로 할 수 있는 손질을 모두 끝낸다', async t => {
  const f = fixtureRepo()
  let now = Date.now()
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const [one, two, three] = loadCatalog().pages.filter(page => page.kind === 'ref' && !page.pinned)
    .map(page => ({ ...page, sources: [], links: [], aliases: ['기억 탭'] }))
  indexRepo(store, f.root, { catalog: { version: 1, pages: [
    { ...one, id: 'ref/first' }, { ...two, id: 'ref/second' }, { ...three, id: 'ref/third', title: `「${one.title}」` },
  ] } })
  const { self, manual } = wikiUpkeep(store, repo)
  assert.deepEqual(self, [])
  assert.deepEqual(manual.map(item => [item.action, item.pageId, item.otherId]), [['nameCollision', 'ref/first', 'ref/third']],
    '찾는 말을 함께 쓰는 것은 손질 거리가 아니고, 제목을 가를 수 없을 때만 알린다')
  for (const requestId of ['a', 'b']) store.recordCorrection({ ...repoNote, title: '표 이름', requestId })
  for (const requestId of ['c', 'd']) store.recordCorrection({ ...repoNote, title: '그림 이름', requestId })
  const [stuck] = wikiUpkeep(store, repo).self
  const apply = store.applyWikiUpkeep.bind(store)
  t.mock.method(store, 'applyWikiUpkeep', task => {
    if (task.pageId === stuck.pageId) throw Object.assign(new Error('그 사이 달라짐'), { code: 'CONFLICT' })
    return apply(task)
  })
  const run = () => updateWikiFromT3(store, f.env, repo, { now, force: true, plan: null })
  assert.equal((await run()).upkeep.status, 'mergeDuplicate')
  assert.deepEqual(wikiUpkeep(store, repo).self, [stuck], '되지 않는 거리를 건너뛰고 다음 거리를 끝냈다')
  assert.equal((await run()).upkeep, undefined)
  const status = wikiUpkeepStatus(store, repo)
  assert.equal(status.upkeep.pageId, stuck.pageId)
  assert.deepEqual(status.manualUpkeep.map(item => [item.title, item.action]), [[one.title, 'nameCollision']])
  store.applyWikiUpkeep.mock.restore()
  now += 61_000
  assert.equal((await run()).upkeep.status, 'mergeDuplicate')
  assert.deepEqual(wikiUpkeep(store, repo).self, [])
})

test('답이 거듭 틀리는 손질은 쉬는 시간을 늘려 몇 번만 다시 하고, 닿지 못한 것은 뜸하게라도 이어 간다', t => {
  const f = fixtureRepo()
  let now = Date.now()
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  const queue = store.editorQueue
  const waits = kind => Array.from({ length: 6 }, () => {
    queue.tryUpkeep(kind)
    if (kind === 'unavailable') queue.waitForEditor(kind)
    const from = now
    while (queue.upkeepSeen(kind) && now - from < 3 * 86_400_000) now += 60_000
    return (now - from) / 60_000
  })
  assert.deepEqual(waits('unavailable'), [1, 10, 120, 120, 120, 120], '사용량이 다시 차거나 로그인하면 두 시간 안에 이어진다')
  assert.deepEqual(waits('wrong').slice(0, 4), [1, 10, 120, 4320], '네 번째부터는 내용이 바뀔 때까지 둔다')
  queue.finishUpkeep('wrong')
  queue.restUpkeep('nothing')
  assert.equal(queue.upkeepSeen('nothing'), true)
  now += 60_000
  assert.equal(queue.upkeepSeen('nothing'), false)
})

test('커밋하지 않은 원문의 변경과 main에서 경로가 바뀐 원문을 가른다', t => {
  const f = fixtureRepo()
  const root = f.root
  const spec = findRepo(root)
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const catalog = loadCatalog()
  const base = catalog.pages.find(page => !page.pinned && ['protocol', 'ref'].includes(page.kind) && page.sources.length === 1)
  assert.ok(base)
  const seed = { version: catalog.version, pages: [base] }
  const proof = base.sources[0]
  const source = proof.path
  const file = path.join(root, source)
  const content = fs.readFileSync(file, 'utf8')
  const section = readSections(content, proof.headings)
  assert.ok(section.lines.length)
  proof.sha256 = messageHash(section.text)
  indexRepo(store, root, { catalog: seed })
  const lines = content.split('\n')
  lines.splice(section.lines[0][0], 0, '커밋하지 않은 변경')
  fs.writeFileSync(file, lines.join('\n'))
  indexRepo(store, root, { catalog: seed, force: true })
  assert.ok(store.getPage(base.id).stale)
  assert.equal(nextWikiUpkeep(store, spec), null)
  git(root, f.env, 'restore', '--', source)
  const renamed = path.join(path.dirname(source), 'moved-wiki-source.md')
  git(root, f.env, 'mv', source, renamed)
  git(root, f.env, 'commit', '-q', '-m', 'move fixture document')
  indexRepo(store, root, { catalog: seed, force: true })
  const task = nextWikiUpkeep(store, spec)
  assert.equal(task.action, 'sourceMoved')
  assert.equal(task.changed[0].to, renamed)
  assert.equal(task.changed[0].commit, task.revision)
  assert.throws(() => store.applyWikiUpkeep(task), { code: 'EVIDENCE_REQUIRED' })
})

test('작업 폴더가 main보다 옛것이고 한 문서에 기댄 쪽이 여럿이어도 그 문서는 한 번만 읽고 모두 살핀다', t => {
  const f = fixtureRepo()
  const rooms = Array.from({ length: 12 }, (_, i) => `방 ${i}`)
  const write = place => {
    const sections = rooms.map(room => `# ${room}\n표는 ${place}에 둔다.`)
    fs.writeFileSync(path.join(f.root, 'docs/rooms.md'), sections.join('\n') + '\n')
    git(f.root, f.env, 'add', 'docs/rooms.md')
    git(f.root, f.env, 'commit', '-qm', `표를 ${place}에 둔다`)
    return sections.map(messageHash)
  }
  write('보관함')
  const old = f.addWorktree('old')
  const hashes = write('책상')
  const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  indexRepo(store, old, { catalog: { version: 1, pages: rooms.map((room, i) => ({ ...template, id: `ref/room-${i}`, title: `${room} 안내`, body: '표는 책상에 둔다.',
    aliases: [], links: [], fileGlobs: [], pairedTests: [], sources: [{ path: 'docs/rooms.md', headings: [room], sha256: hashes[i] }] })) } })
  assert.equal(store.sourceStates().filter(state => state.stale).length, rooms.length)
  const trace = path.join(f.dir, 'git-trace.txt')
  process.env.GIT_TRACE = trace
  t.after(() => { delete process.env.GIT_TRACE })
  const { manual, left } = wikiUpkeep(store, findRepo(old), { sources: 40 })
  delete process.env.GIT_TRACE
  assert.deepEqual([manual, left], [[], 0])
  assert.equal(fs.readFileSync(trace, 'utf8').match(/show [a-f0-9]+:docs\/rooms\.md/g).length, 1)
})

test('시간이 모자라 견주지 못한 쪽은 사람이 볼 것으로 세지 않고 따로 적는다', t => {
  const f = documentFixture(t, Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map(name => [name, `${name} 표는 보관 폴더에 있다.`])))
  for (const name of ['a', 'b', 'c']) f.write(name, `${name} 표는 다운로드 폴더에 있다.`)
  // d와 e는 작업 폴더에서만 다르다. main의 글은 요지와 같다.
  for (const name of ['d', 'e']) fs.writeFileSync(path.join(f.root, `docs/${name}.md`), '# 안내\n쓰는 중\n')
  indexRepo(f.store, f.root, { catalog: f.catalog, force: true })
  const status = wikiUpkeepStatus(f.store, f.repo)
  // 바쁜 컴퓨터에서는 셋을 다 보기 전에 시간이 끝날 수 있다. 본 것과 보지 않은 것을 더하면 늘 다섯이다.
  assert.deepEqual(status.manualUpkeep.map(item => item.pageId), ['ref/a', 'ref/b', 'ref/c'].slice(0, status.manualUpkeep.length))
  assert.deepEqual([status.manualUpkeepLeft, status.manualUpkeep.length + status.manualUpkeepUnchecked], [0, 5])
})

test('정정의 범위를 유지한 채 일반 대기 목록에서 옮긴 결과를 MCP로 읽는다', async t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  indexRepo(store, f.root)
  const target = store.getPage('concept/ontology')
  const recorded = store.recordCorrection({
    ...repoNote, kind: 'decision', targetId: target.id, baseRev: target.rev, requestId: 'ordinary',
    note: '직속 구성만 먼저 놓는다.', userMessage: '첫눈에는 안쪽 항목만 먼저 펼쳐 줘.', evidence: { kind: 'said', quote: '안쪽 항목만 먼저' },
  })
  const text = '온톨로지 리더는 열린 관계를 강조해야 해.'
  const scoped = store.recordCorrection({
    ...repoNote, kind: 'decision', targetId: target.id, baseRev: target.rev, requestId: 'scoped',
    note: '리더에서는 연결된 항목을 돋보이게 한다.', userMessage: text, evidence: { kind: 'said', quote: '열린 관계를 강조해야' },
    saidAt: new Date(Date.now() - 1000).toISOString(),
    directive: { source: 'user', action: 'set', issuer: 'owner', authority: 'owner', subject: 'viewer',
      purpose: 'presentation', scope: 'viewer', constraint: 'relation' },
  })
  store.close()
  const client = mcpClient(t, { env: f.env, cwd: f.root })
  const result = await client.call('wiki_apply_correction', {
    targetId: target.id, baseRev: target.rev, applies: [recorded.id], carry: [scoped.id],
    note: '직속 구성이 먼저 표시된다.', body: target.body + '\n- 직속 구성이 먼저 표시된다.',
    why: '확인된 발언을 반영함',
  })
  assert.equal(result.data.status, 'applied')
  assert.deepEqual(result.data.carried, [scoped.id])
  const read = openDevWikiStore({ env: f.env })
  try {
    assert.deepEqual(read.pendingFor(target.id), [])
    assert.equal(read.getPage(scoped.id).provenance.directive.scope, 'viewer')
    assert.equal(read.getPage(scoped.id).reflected, true)
  } finally { read.close() }
})

test('문서의 커밋을 대조해 정정을 붙이고 원문과 요지가 함께 갱신되면 닫는다', async t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const file = 'docs/export.md'
  const before = '# Exports\nReports open in the archive.\n'
  const after = '# Exports\nReports now open in downloads.\n'
  const page = { ...loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned),
    id: 'ref/export-fixture', title: '보고서 폴더', body: '보관 폴더에서 본다.', summary: '보관 폴더를 쓴다.',
    sources: [{ path: file, headings: ['Exports'], sha256: messageHash(before.trim()) }] }
  fs.writeFileSync(path.join(f.root, file), before)
  git(f.root, f.env, 'add', file)
  git(f.root, f.env, 'commit', '-qm', 'Write export instructions')
  const catalog = { version: 1, pages: [page] }
  indexRepo(store, f.root, { catalog })
  fs.writeFileSync(path.join(f.root, file), after)
  assert.equal(await reviewDocument(store, repo, () => assert.fail('uncommitted source')), null)
  git(f.root, f.env, 'add', file)
  git(f.root, f.env, 'commit', '-qm', 'Move exports to downloads')
  const changed = await reviewDocument(store, repo, (action, input) => {
    assert.equal(action, 'sourceChanged')
    assert.match(input.sources[0].text, /downloads/)
    assert.match(input.page.body, /보관 폴더/)
    return { action: 'correct', note: '내보낸 보고서는 다운로드 폴더에 있다.' }
  })
  assert.equal(changed.status, 'correct')
  const correction = store.listPages().find(item => item.corrects === page.id)
  assert.match(correction.body, /원문 문서가 바뀌어 다시 읽었어요/)
  assert.equal(correction.provenance.revision, git(f.root, f.env, 'rev-parse', 'main'))
  assert.equal(store.getPage(page.id).body, page.body)
  assert.equal(await reviewDocument(store, repo, () => assert.fail('same evidence')), null)
  indexRepo(store, f.root, { catalog: { version: 2, pages: [{ ...page, sources: [{ ...page.sources[0], sha256: messageHash(after.trim()) }] }] } })
  assert.ok(store.getPage(correction.id), 'restamping by itself leaves the correction visible')
  indexRepo(store, f.root, { catalog: { version: 3, pages: [{ ...page, summary: correction.summary, body: correction.summary,
    sources: [{ ...page.sources[0], sha256: messageHash(after.trim()) }] }] } })
  assert.equal(store.getPage(correction.id), null)
  indexRepo(store, f.root, { catalog: { version: 4, pages: [{ ...page,
    sources: [{ ...page.sources[0], sha256: messageHash(after.trim()) }] }] } })
  assert.equal(store.getPage(correction.id), null, 'a later rewrite does not reopen the closed correction')
})

/** 문서 하나를 요지로 옮긴 쪽들. write로 문서를 고쳐 커밋하고, turn으로 정리 담당의 다음 차례를 돈다. */
function documentFixture(t, documents) {
  const f = fixtureRepo()
  const clock = { at: Date.now() }
  const store = openDevWikiStore({ env: f.env, now: () => clock.at })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const write = (name, body, message = '문서를 고친다', above = '') => {
    fs.writeFileSync(path.join(f.root, `docs/${name}.md`), `${above}# 안내\n${body}\n`)
    git(f.root, f.env, 'add', `docs/${name}.md`)
    git(f.root, f.env, 'commit', '-qm', message)
    return messageHash(`# 안내\n${body}`.trim())
  }
  const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
  const pages = Object.entries(documents).map(([name, body]) => ({ ...template, id: `ref/${name}`, title: `${name} 안내`, summary: '보관 폴더를 쓴다.', body: '보관 폴더에서 본다.',
    aliases: [], links: [], fileGlobs: [], pairedTests: [], sources: [{ path: `docs/${name}.md`, headings: ['안내'], sha256: write(name, body) }] }))
  const catalog = { version: 1, pages }
  indexRepo(store, f.root, { catalog })
  const turn = (ask, wait = 61_000) => { clock.at += wait; return reviewDocument(store, repo, ask) }
  const corrections = id => store.listPages().filter(page => page.corrects === id).map(page => page.summary)
  return { ...f, repo, store, catalog, clock, write, turn, corrections }
}
const asRef = (store, id, fields) => store.recordCorrection({ area: store.getPage(id).area, kind: 'ref', title: '실제 자리', readWhen: '표를 찾을 때', why: '코드와 달라서', targetId: id, baseRev: 1, ...fields })

test('AI가 남긴 정정이 열린 쪽도 바뀐 문서와 한 번 견주고, 다음 문서로 넘어간다', async t => {
  const f = documentFixture(t, { first: '표는 보관 폴더에 있다.', second: '그림은 보관 폴더에 있다.' })
  asRef(f.store, 'ref/first', { note: '코드는 이미 다운로드 폴더에 쓴다.', evidence: { kind: 'code', path: 'src/export.js' } })
  f.write('first', '표는 다운로드 폴더에 있다.')
  f.write('second', '그림은 다운로드 폴더에 있다.')
  const asked = []
  for (let i = 0; i < 5; i += 1) await f.turn((action, { page }) => {
    asked.push([page.title, page.corrections])
    return { action: 'correct', note: `${page.title}: 다운로드 폴더에 있다.` }
  })
  assert.deepEqual(asked, [['first 안내', ['코드는 이미 다운로드 폴더에 쓴다.']], ['second 안내', undefined]])
  assert.deepEqual(f.corrections('ref/first').sort(), ['first 안내: 다운로드 폴더에 있다.', '코드는 이미 다운로드 폴더에 쓴다.'].sort())
  assert.equal(f.corrections('ref/second').length, 1)
})

test('묻는 사이 사람의 정정이 열려 저장하지 못해도 같은 물음을 되풀이하지 않고 다음 문서를 본다', async t => {
  const f = documentFixture(t, { first: '표는 보관 폴더에 있다.', second: '그림은 보관 폴더에 있다.' })
  f.write('first', '표는 다운로드 폴더에 있다.')
  f.write('second', '그림은 다운로드 폴더에 있다.')
  const asked = []
  const statuses = []
  for (let i = 0; i < 6; i += 1) statuses.push((await f.turn((action, { page }) => {
    asked.push(page.title)
    if (asked.length === 1) asRef(f.store, 'ref/first', { kind: 'decision', note: '표는 바탕 화면에 둔다.', userMessage: '앞으로 표는 바탕 화면에 놓아 줘.', evidence: { kind: 'said', quote: '바탕 화면에 놓아 줘' } })
    return { action: 'correct', note: '다운로드 폴더에 있다.' }
  }))?.status)
  assert.deepEqual(asked, ['first 안내', 'second 안내'])
  assert.deepEqual(statuses.slice(0, 3), ['page_changed', 'correct', undefined])
  assert.deepEqual(f.corrections('ref/first'), ['표는 바탕 화면에 둔다.'])
})

test('문서가 다시 맞게 돌아오면 붙였던 정정을 떼고, 또 바뀌면 다시 본다', async t => {
  const f = documentFixture(t, { export: '표는 보관 폴더에 있다.' })
  const correct = () => ({ action: 'correct', note: '표는 다운로드 폴더에 있다.' })
  f.write('export', '표는 다운로드 폴더에 있다.')
  await f.turn(correct)
  assert.equal(f.corrections('ref/export').length, 1)
  f.write('export', '표는 보관 폴더에 있다.', '되돌린다')
  assert.equal(await f.turn(() => assert.fail('원래 글로 돌아왔으면 묻지 않는다')), null)
  assert.deepEqual(f.corrections('ref/export'), [])
  f.write('export', '표는 다운로드 폴더에 있다.', '다시 바꾼다')
  assert.equal((await f.turn(correct)).status, 'correct')
  assert.equal(f.corrections('ref/export').length, 1)
  f.write('export', '표는 다운로드 폴더가 아니라 보관 폴더에 있다.', '표현만 다르게 바로잡는다')
  assert.equal((await f.turn((action, { page, sources }) => {
    assert.equal(page.corrections, undefined, '갈음할 앞의 정정은 보이지 않는다')
    assert.deepEqual([sources[0].removed, sources[0].added], ['표는 보관 폴더에 있다.', '표는 다운로드 폴더가 아니라 보관 폴더에 있다.'])
    return { action: 'keep' }
  })).status, 'keep')
  assert.deepEqual(f.corrections('ref/export'), [], '쪽의 글이 맞다고 보았으면 옛 정정은 뗀다')
})

test('문서의 다른 절에 줄이 늘어 줄 번호만 밀린 것은 다시 묻지 않는다', async t => {
  const f = documentFixture(t, { export: '표는 보관 폴더에 있다.' })
  const keep = () => ({ action: 'keep' })
  f.write('export', '표는 이제부터 보관 폴더에 둔다.')
  assert.equal((await f.turn(keep)).status, 'keep')
  f.write('export', '표는 이제부터 보관 폴더에 둔다.', '앞에 다른 절을 넣는다', '# 차례\n먼저 읽을 것.\n')
  assert.equal(await f.turn(() => assert.fail('견준 글이 그대로면 묻지 않는다')), null)
  f.write('export', '표는 다운로드 폴더에 있다.', '바탕 절을 고친다', '# 차례\n먼저 읽을 것.\n')
  assert.equal((await f.turn(keep)).status, 'keep', '글이 달라지면 다시 본다')
})

test('바탕 절이 바뀐 뒤 그 문서가 서른 번 넘게 커밋돼도 또 바뀐 것을 놓치지 않는다', t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const file = 'docs/export.md'
  const write = (place, note) => {
    const section = `# Exports\nReports open in ${place}.`
    fs.writeFileSync(path.join(f.root, file), `${section}\n# Notes\n${note}\n`)
    git(f.root, f.env, 'add', file)
    git(f.root, f.env, 'commit', '-qm', `Write ${place} ${note}`)
    return messageHash(section)
  }
  const page = { ...loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned), id: 'ref/export-fixture',
    sources: [{ path: file, headings: ['Exports'], sha256: write('the archive', 'first') }] }
  const plugin = path.join(f.addWorktree('card'), 'plugins', 'egdesk-dev-wiki')
  fs.mkdirSync(plugin, { recursive: true })
  indexRepo(store, f.root, { catalog: { version: 1, pages: [page] } })
  for (let i = 0; i < 31; i += 1) write('downloads', i)
  write('the desk', 'last')
  const main = wikiSourceRevision(repo, plugin)
  assert.equal(main, git(f.root, f.env, 'rev-parse', 'main'))
  const jobs = [...documentJobs(store, repo, main, seedCommit(repo, plugin))]
  assert.deepEqual(jobs.map(job => [job.page.id, job.sources[0].before]), [[page.id, '# Exports\nReports open in the archive.']])
})

test('바탕 절이 아주 길어도 쪽의 글과 바뀐 줄을 함께 보인다', async t => {
  const long = Array.from({ length: 1500 }, (_, i) => `- ${i}번 칸은 표를 담는 자리이고 언제나 같은 차례로 놓인다.`)
  const f = documentFixture(t, { table: long.join('\n') })
  f.write('table', long.toSpliced(1200, 1, '- 1200번 칸은 이제 그림을 담는다.').join('\n'))
  const result = await f.turn((action, question) => {
    assert.ok(JSON.stringify(question).length < 40_000)
    assert.equal(question.page.body, '보관 폴더에서 본다.')
    const [{ text, added, removed }] = question.sources
    assert.equal(added, '- 1200번 칸은 이제 그림을 담는다.')
    assert.match(removed, /^- 1200번 칸은 표를/)
    assert.match(text, /1199번 칸[^]*이제 그림을 담는다\.[^]*1201번 칸/)
    return { action: 'keep' }
  })
  assert.equal(result.status, 'keep')
})

test('main보다 앞선 씨앗은 그 씨앗이 온 커밋의 문서와 견주고 main의 옛 문서로 되돌리지 않는다', t => {
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const repo = findRepo(f.root)
  const file = 'docs/export.md'
  const write = (root, place) => {
    const text = `# Exports\nReports open in ${place}.\n`
    fs.writeFileSync(path.join(root, file), text)
    git(root, f.env, 'add', file)
    git(root, f.env, 'commit', '-qm', 'Open reports in ' + place)
    return messageHash(text.trim())
  }
  write(f.root, 'the archive')
  const ahead = f.addWorktree('ahead')
  const plugin = path.join(ahead, 'plugins', 'egdesk-dev-wiki')
  fs.mkdirSync(plugin, { recursive: true })
  const page = { ...loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned), id: 'ref/export-fixture',
    sources: [{ path: file, headings: ['Exports'], sha256: write(ahead, 'downloads') }] }
  indexRepo(store, ahead, { catalog: { version: 1, pages: [page] } })
  const main = git(f.root, f.env, 'rev-parse', 'main')
  assert.deepEqual([...documentJobs(store, repo, main)], [], 'main에는 요지가 본 문서가 아직 없다')
  assert.equal(wikiSourceRevision(repo, plugin), git(ahead, f.env, 'rev-parse', 'HEAD'))
  assert.deepEqual([...documentJobs(store, repo, wikiSourceRevision(repo, plugin))], [])
  write(ahead, 'the desk')
  const [job, ...rest] = documentJobs(store, repo, wikiSourceRevision(repo, plugin))
  assert.deepEqual([job.action, job.page.id, job.revision, rest.length], ['sourceChanged', page.id, git(ahead, f.env, 'rev-parse', 'HEAD'), 0])
  assert.match(job.sources[0].text, /the desk/)
  git(f.root, f.env, 'merge', '-q', '--no-ff', '-m', 'Merge the new exports', 'tree-5')
  assert.equal(wikiSourceRevision(repo, plugin), git(f.root, f.env, 'rev-parse', 'main'), 'main이 씨앗의 커밋을 담으면 main을 본다')
  assert.equal([...documentJobs(store, repo, wikiSourceRevision(repo, plugin))].length, 1)
})

test('git이 잠깐 늦어도 아직 합치지 않은 가지를 main으로 보지 않는다', t => {
  const f = fixtureRepo()
  const tree = f.addWorktree('feature')
  git(tree, f.env, 'commit', '-q', '--allow-empty', '-m', '아직 합치지 않은 기능')
  const bin = path.join(f.dir, 'slow'), real = execFileSync('/usr/bin/which', ['git'], { encoding: 'utf8' }).trim()
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *refs/heads/main*) sleep 0.8;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 })
  const before = process.env.PATH
  t.after(() => { process.env.PATH = before })
  process.env.PATH = `${bin}:${before}`
  assert.equal(wikiSourceRevision(findRepo(tree), f.dir), git(f.root, f.env, 'rev-parse', 'main'))
})

test('문서만 지운 쪽은 두고 기능을 없앤 쪽은 로컬에서 보관한 뒤 되돌린다', async t => {
  const { reviewDocument } = await import('../src/wiki-editor-work.mjs')
  const f = fixtureRepo()
  const store = openDevWikiStore({ env: f.env })
  t.after(() => store.close())
  const file = 'docs/old-export.md'
  const content = '# Old export\nA Reports button opens a download screen.\n'
  fs.writeFileSync(path.join(f.root, file), content)
  git(f.root, f.env, 'add', file)
  git(f.root, f.env, 'commit', '-qm', 'Describe the export panel')
  const template = loadCatalog().pages.find(page => page.kind === 'ref' && !page.pinned)
  const pages = ['ref/first', 'ref/second'].map(id => ({ ...template, id,
    sources: [{ path: file, headings: ['Old export'], sha256: messageHash(content.trim()) }] }))
  indexRepo(store, f.root, { catalog: { version: 1, pages } })
  git(f.root, f.env, 'rm', file)
  fs.writeFileSync(path.join(f.root, 'change.txt'), 'Export route removed.\n')
  git(f.root, f.env, 'add', 'change.txt')
  git(f.root, f.env, 'commit', '-qm', 'Remove the obsolete export route')
  const repo = findRepo(f.root)
  const review = action => reviewDocument(store, repo, (kind, input) => {
    assert.equal(kind, 'allSourcesDeleted')
    assert.match(input.sources[0].title, /Remove the obsolete export route/)
    assert.match(input.sources[0].patch, /Export route removed/)
    return { action }
  })
  assert.equal((await review('keep')).pageId, pages[0].id)
  assert.ok(store.getPage(pages[0].id))
  assert.equal((await review('shelve')).pageId, pages[1].id)
  assert.equal(store.getPage(pages[1].id), null)
  assert.deepEqual(wikiUpkeepStatus(store, repo).shelved, [{ pageId: pages[1].id, title: pages[1].title }], '되살릴 쪽의 ID를 알 수 있다')
  assert.equal(store.restoreEditorShelf(pages[1].id), true)
  assert.ok(store.getPage(pages[1].id))
  assert.equal(wikiUpkeepStatus(store, repo).shelved, undefined)
})

test('기능과 문서를 지운 커밋이 되돌려지면 거두었던 쪽이 다시 보인다', async t => {
  const f = documentFixture(t, { export: '표는 보관 폴더에 있다.' })
  git(f.root, f.env, 'rm', '-q', 'docs/export.md')
  git(f.root, f.env, 'commit', '-qm', '내보내기를 없앤다')
  const removed = git(f.root, f.env, 'rev-parse', 'HEAD')
  assert.equal((await f.turn(() => ({ action: 'shelve' }))).status, 'shelve')
  assert.equal(f.store.getPage('ref/export'), null)
  f.write('other', '상관없는 문서')
  assert.equal(await f.turn(() => assert.fail('물을 것이 없다')), null)
  assert.equal(f.store.getPage('ref/export'), null, '지운 채면 거둔 대로 둔다')
  f.write('export', '표는 보관 폴더에 있다.', '되돌린다')
  assert.equal(await f.turn(() => assert.fail('요지가 그대로 맞으면 묻지 않는다')), null)
  assert.ok(f.store.getPage('ref/export'))
  git(f.root, f.env, 'reset', '-q', '--hard', removed)
  assert.equal((await f.turn(() => ({ action: 'shelve' }))).status, 'shelve', '되돌린 것을 물리면 다시 본다')
})

test('날짜와 일반 PR의 main 병합은 로컬에서 확인하고 확인할 근거가 없으면 뺀다', async t => {
  const { lifetimeFromSpeech, lifetimeState } = await import('../src/wiki-lifetime.mjs')
  const { reviewExpiry } = await import('../src/wiki-editor-work.mjs')
  const f = fixtureRepo()
  const base = git(f.root, f.env, 'rev-parse', 'main')
  git(f.root, f.env, 'switch', '-qc', 'export-review')
  git(f.root, f.env, 'commit', '--allow-empty', '-qm', 'Implement exports')
  const head = git(f.root, f.env, 'rev-parse', 'HEAD')
  git(f.root, f.env, 'update-ref', 'refs/remotes/origin/pull/17/head', head)
  git(f.root, f.env, 'update-ref', 'refs/remotes/origin/main', base)
  const pr = { kind: 'pr', number: 17 }
  assert.equal(lifetimeState(pr, f.root, 0), 'current')
  assert.equal(lifetimeState({ kind: 'pr', number: 18 }, f.root, 0), 'uncertain')
  assert.equal(lifetimeState({ kind: 'commit', commit: head }, f.root, 0), 'current')
  const date = '2026-12-30T00:00:00Z'
  assert.deepEqual(lifetimeFromSpeech('이번 주까지는 보고서에 날마다 합계를 써.', date),
    { kind: 'date', at: '2027-01-03T15:00:00.000Z' })
  let now = Date.parse(date)
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  const template = loadCatalog().pages.find(item => item.kind === 'ref' && !item.pinned)
  const page = { ...template, id: 'ref/timed-pr', sources: [], until: pr }
  const timed = { ...page, id: 'ref/timed-date', until: { kind: 'date', at: '2026-12-31T00:00:00Z' } }
  indexRepo(store, f.root, { catalog: { version: 1, pages: [page, timed] } })
  for (const item of [page, timed]) {
    const live = store.getPage(item.id)
    assert.ok(live)
    assert.equal(store.deliver({ sessionId: 'expiry-session', items: [{ key: item.id, rev: live.rev, page: live }] }).length, 1)
  }
  git(f.root, f.env, 'switch', '-q', 'main')
  git(f.root, f.env, 'merge', '--no-ff', '-qm', 'Merge pull request #17 from feature/export', 'export-review')
  now += 2 * 86400000
  assert.equal(store.getPage(page.id), null)
  assert.equal(store.getPage(timed.id), null)
  assert.deepEqual(store.expiryNoticeCandidates('expiry-session', 'main').map(item => item.state), ['expired', 'expired'])
  const reviewed = await reviewExpiry(store, now, kind => {
    assert.equal(kind, 'expiredPage')
    return { action: 'permanent' }
  })
  assert.ok(store.getPage(reviewed.pageId))
  assert.equal(store.getPage(reviewed.pageId).until, undefined)
})

test('정리 담당이 찾아낼 말을 보태고, 같은 쪽을 두 번째 놓쳤거나 세게 바로잡은 때에 고칠 일로 센다', async t => {
  const { reviewReaction } = await import('../src/wiki-editor-work.mjs')
  const f = fixtureRepo()
  const now = Date.now()
  const store = openDevWikiStore({ env: f.env, now: () => now })
  t.after(() => store.close())
  const template = loadCatalog().pages.find(item => item.kind === 'ref' && !item.pinned)
  const page = { ...template, id: 'ref/plot-fixture', title: '도표 내보내기', sources: [] }
  indexRepo(store, f.root, { catalog: { version: 1, pages: [page] } })
  const text = '왜 그래프 그림으로 받고 싶다고 했는데 또 표를 주셨나요?'
  const prior = '응답에서는 표 문서를 제시했습니다.'
  const row = { id: 'reaction-row', native: 'reaction-session', at: new Date(now).toISOString(), digest: messageHash(text), text }
  const history = { context: () => prior, get: () => row }
  const record = (sessionId, attached = [], strongly = false) => store.feedback.recordTurn({ sessionId, result: { reactionPct: 80, strongly }, attached, prompt: text })
  record(row.native)
  const classified = await reviewReaction(store, history, [row], (kind, input) => {
    assert.equal(kind, 'reactionCause')
    assert.deepEqual([input.text, input.previousAnswer, input.attached], [text, prior, []])
    return { cause: 'unattached', pageId: page.id, aliases: ['그래프 이미지'], readWhen: '도표를 그림 파일로 저장할 때' }
  })
  assert.equal(classified.status, 'classified')
  assert.equal(store.feedback.summary().unclassifiedReactionTurns, 0)
  assert.ok(store.getPage(page.id).aliases.includes('그래프 이미지'))
  assert.match(store.getPage(page.id).readWhen, /그림 파일/)
  const first = record('first', [page.id])
  const second = record('second', [page.id])
  assert.equal(store.applyEditorReaction({ turn: first, cause: 'unheeded', pageId: page.id }).proposed, false)
  assert.equal(store.applyEditorReaction({ turn: second, cause: 'unheeded', pageId: page.id }).proposed, true)
  assert.equal(store.feedback.summary().proposals[0].kind, 'hook_guard')
  assert.equal(store.applyEditorReaction({ turn: record('third', [page.id]), cause: 'unheeded', pageId: page.id }).proposed, false)
  assert.equal(store.applyEditorReaction({ turn: record('strong', [page.id], true), cause: 'unheeded', pageId: page.id }).proposed, true)
})
