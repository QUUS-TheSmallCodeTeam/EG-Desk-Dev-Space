// 코드, 문서, 병합을 근거로 남길 때 없는 파일, 줄, 커밋은 무엇이 없는지 알려 되돌리는지 본다.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fixtureRepo, git, mcpClient } from './helpers.mjs'
import { checkEvidence } from '../src/evidence-check.mjs'
import { findRepo } from '../src/readers.mjs'

const FILE = 'src/전달.mjs'
function repoWithCode() {
  const f = fixtureRepo()
  fs.mkdirSync(path.join(f.root, 'src'))
  fs.writeFileSync(path.join(f.root, FILE), 'const 첫줄 = 1\nconst 둘째줄 = 2\n\nexport default 첫줄 + 둘째줄\n')
  git(f.root, f.env, 'add', '-A')
  git(f.root, f.env, 'commit', '-q', '-m', '코드 (#42)')
  const repo = findRepo(f.root)
  return { ...f, repo, run: (...args) => git(f.root, f.env, ...args), check: (evidence, cwd) => checkEvidence(evidence, repo, cwd),
    refused: (evidence, pattern) => assert.throws(() => checkEvidence(evidence, repo), error => error.code === 'EVIDENCE_NOT_FOUND' && pattern.test(error.message), JSON.stringify(evidence)) }
}

test('없는 파일과 줄, 그 줄에 없는 글은 무엇이 없는지 알려 되돌린다', () => {
  const { root, check, refused } = repoWithCode()
  for (const lines of ['2', '1-4', 'L2-L4', undefined]) assert.equal(check({ kind: 'code', path: FILE, lines }).path, FILE)
  refused({ kind: 'code', path: 'src/없음.mjs' }, /없는 파일이에요: src\/없음\.mjs.*commit/)
  refused({ kind: 'repo_doc', path: 'docs/none.md', lines: '3' }, /없는 파일/)
  refused({ kind: 'code', path: FILE, lines: '2-5' }, /없는 줄이에요: 2-5\. 그 파일은 4줄/)
  check({ kind: 'code', path: FILE, lines: '1-2', quote: 'const  둘째줄 = 2' })
  refused({ kind: 'code', path: FILE, lines: '1', quote: '둘째줄 = 2' }, /1줄에 그 글이 없어요\. 그 글은 2줄에 있어요/)
  refused({ kind: 'code', path: FILE, quote: '셋째줄' }, /그 글이 없어요$/)
  // 절대 경로와 "파일:줄"은 저장소 상대 경로와 줄로 나누어 남긴다. 폴더도 근거가 된다.
  const split = check({ kind: 'code', path: path.join(root, FILE) + ':2-4' })
  assert.deepEqual([split.path, split.lines], [FILE, '2-4'])
  assert.equal(check({ kind: 'code', path: '전달.mjs' }, path.join(root, 'src')).path, FILE)
  assert.equal(check({ kind: 'code', path: 'src' }).path, 'src')
  assert.deepEqual(check({ kind: 'said', quote: '하나씩' }), { kind: 'said', quote: '하나씩' })
})

test('다른 가지에서 본 파일은 커밋으로 찾고, 합쳐지지 않은 커밋은 병합 근거가 되지 않는다', () => {
  const { root, run, check, refused } = repoWithCode()
  const other = 'src/새것.mjs'
  run('switch', '-q', '-c', 'topic')
  fs.writeFileSync(path.join(root, other), '새 줄\n')
  run('add', '-A'); run('commit', '-q', '-m', '새 파일')
  const added = run('rev-parse', 'HEAD')
  run('rm', '-q', other); run('commit', '-q', '-m', '지움')
  const removed = run('rev-parse', 'HEAD')
  run('switch', '-q', 'main')
  refused({ kind: 'code', path: other }, /없는 파일/)
  assert.equal(check({ kind: 'code', path: other, commit: added.slice(0, 10), lines: '1' }).path, other)
  assert.equal(check({ kind: 'code', path: other, commit: removed }).commit, removed, '그 커밋이 지운 파일도 근거다')
  refused({ kind: 'code', path: 'src/아무것.mjs', commit: added }, /커밋 .*에 없는 파일/)
  for (const commit of ['f'.repeat(40), 'HEAD', '--all']) refused({ kind: 'merge', commit }, /없는 커밋/)
  refused({ kind: 'merge', commit: added }, /아직 main이나 합친 가지에 들어오지 않은/)
  run('merge', '-q', '--no-ff', '-m', '합침', 'topic')
  check({ kind: 'merge', commit: added })
  // PR 번호만 있으면 main의 병합 기록에서 찾고, 못 찾으면 막지 않고 확인하지 못했다고 남긴다.
  assert.equal(check({ kind: 'merge', pr: '#42' }).pr, '#42')
  assert.match(check({ kind: 'merge', pr: '#43' }).pr, /^#43 \(합쳐진 기록은 확인하지 못함\)$/)
})

test('기록 도구는 없는 근거를 저장하지 않고 되돌린다', async t => {
  const { root, env } = repoWithCode()
  const mcp = mcpClient(t, { env, cwd: root })
  const memo = { area: 'process', kind: 'ref', title: '전달 순서', readWhen: '전달을 고칠 때', note: '첫 값에 둘째 값을 더한다.', why: '코드에서 확인했다.' }
  const refused = await mcp.call('wiki_record_correction', { ...memo, evidence: { kind: 'code', path: FILE, lines: '999' } })
  assert.deepEqual([refused.isError, refused.data.code], [true, 'EVIDENCE_NOT_FOUND'])
  assert.equal((await mcp.call('wiki_search', { query: memo.title })).data.results.some(item => item.title === memo.title), false)
  const { data } = await mcp.call('wiki_record_correction', { ...memo, evidence: { kind: 'code', path: `${FILE}:4` } })
  const [page] = (await mcp.call('wiki_get', { ids: [data.id] })).data.pages
  assert.deepEqual([page.provenance.path, page.provenance.lines], [FILE, '4'])
  assert.ok(page.body.includes(`근거: 코드 ${FILE}:4`))
})
