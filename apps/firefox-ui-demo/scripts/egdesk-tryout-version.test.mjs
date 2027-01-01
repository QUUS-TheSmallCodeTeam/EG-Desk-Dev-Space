import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { readVersion, sayVersion, versionLines } from './egdesk-tryout-version.mjs'

const temporary = t => {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'desk-version-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

test('책상이 어느 때의 화면인지는 화면과 로컬 서버를 마지막으로 고친 커밋으로 말한다', t => {
  const root = temporary(t)
  const git = (...given) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...given], { encoding: 'utf8', stdio: 'pipe' }).trim()
  const save = (at, text) => { fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true }); fs.writeFileSync(path.join(root, at), text) }
  assert.equal(readVersion(root), null, '저장소가 아니면 짐작하지 않는다')
  git('init', '-q')
  save('overlay/desk.js', '하나')
  git('add', '.'); git('commit', '-qm', '화면')
  const screen = git('log', '-1', '--format=%h')
  save('scripts/tool.mjs', '도구')
  git('add', '.'); git('commit', '-qm', '도구만')
  assert.deepEqual({ ...readVersion(root), at: null }, { commit: screen, at: null, edited: 0 }, '도구만 고친 커밋은 화면의 판이 아니다')
  save('helper/server.mjs', '아직 커밋하지 않음')
  assert.equal(readVersion(root).edited, 1)
  assert.match(sayVersion(readVersion(root)), new RegExp(`^\\d+/\\d+ \\d\\d:\\d\\d에 고친 화면\\(${screen}, 커밋하지 않은 고침 1개\\)$`))
})

test('두 묶음이 같은 화면이거나 한 묶음에 화면이 섞였으면 표가 그렇다고 말한다', t => {
  const root = temporary(t)
  const run = (name, version) => {
    fs.mkdirSync(path.join(root, name, 'observations'), { recursive: true })
    fs.writeFileSync(path.join(root, name, 'observations', 'run.json'), JSON.stringify({ scene: 'review', ...(version ? { version } : {}) }))
    return path.join(root, name)
  }
  const old = { commit: 'aaaaaaa', at: '2026-12-29T22:20:28+09:00', edited: 0 }, now = { commit: 'bbbbbbb', at: '2026-12-30T04:37:07+09:00', edited: 0 }
  const say = (...rows) => versionLines(rows.map(([group, name, version]) => ({ group, name, run: version === null ? null : run(name, version) }))).split('\n').slice(1)
  assert.deepEqual(say(['고치기 전', 'a', old], ['고친 뒤', 'b', now], ['고친 뒤', 'c', now], ['고친 뒤', 'd', null]),
    ['- 고치기 전: 12/29 22:20에 고친 화면(aaaaaaa)', '- 고친 뒤: 12/30 04:37에 고친 화면(bbbbbbb)'])
  assert.deepEqual(say(['고치기 전', 'a', now], ['고친 뒤', 'b', now]).at(-1), '- 고치기 전, 고친 뒤: 같은 화면이라 고침의 차이가 아니다')
  assert.deepEqual(say(['고친 뒤', 'a', old], ['고친 뒤', 'b', now], ['고친 뒤', 'c', now]),
    ['- 고친 뒤: 12/29 22:20에 고친 화면(aaaaaaa) 1번, 12/30 04:37에 고친 화면(bbbbbbb) 2번. 한 묶음에 화면이 섞였다'])
  // 이 칸이 없던 때의 기록은 서로 같다고 하지 않는다. 묶음 없이 회차만 적었으면 회차마다 한 줄이다.
  assert.deepEqual(say(['앞', 'a', undefined], ['뒤', 'b', undefined]), ['- 앞: 못 잼', '- 뒤: 못 잼'])
  assert.deepEqual(say([undefined, '1회', now], [undefined, '2회', now]), ['- 1회: 12/30 04:37에 고친 화면(bbbbbbb)', '- 2회: 12/30 04:37에 고친 화면(bbbbbbb)'])
})
