// 써 본 회차마다 어느 때의 화면이었는지. 책상을 열 때 적고, 마지막 표에서 읽는다.
// 고치기 전과 뒤를 견준다면서 같은 화면을 두 번 쟀거나, 써 보는 사이에 화면이 바뀐 것이 여기서 드러난다.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** 이 사본의 화면이나 로컬 서버를 마지막으로 고친 커밋과 그 때. 커밋하지 않은 고침은 파일 수를 센다. 읽지 못하면 null이다. */
export function readVersion(app = path.resolve(import.meta.dirname, '..')) {
  const git = (...given) => execFileSync('git', ['--no-optional-locks', '-C', app, ...given, '--', 'overlay', 'helper'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const [commit, at] = git('log', '-1', '--format=%h %cI').split(' ')
    return at ? { commit, at, edited: git('status', '--porcelain').split('\n').filter(Boolean).length } : null
  } catch { return null }
}

export function sayVersion(version) {
  if (!version) return '못 잼'
  const [, month, day, time] = /^\d+-(\d+)-(\d+)T(\d+:\d+)/.exec(version.at)
  return `${+month}/${+day} ${time}에 고친 화면(${version.commit}${version.edited ? `, 커밋하지 않은 고침 ${version.edited}개` : ''})`
}

function versionOf(run) {
  const file = path.join(run, 'observations', 'run.json')
  return sayVersion(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).version : null)
}

/**
 * 묶음마다 한 줄. 한 묶음에 화면이 섞였거나 견주려던 두 묶음이 같은 화면이면 그렇다고 적는다. 책상을 열지 못한 회차는 셈에서 뺀다.
 * rows: [{ group: 견줄 묶음의 이름, name: 회차의 이름, run: 회차의 폴더 }]. 묶음이 없으면 회차마다 한 줄이다.
 */
export function versionLines(rows) {
  const groups = [...Map.groupBy(rows.filter(({ run }) => run), row => row.group ?? row.name)].map(([name, runs]) => ({ name, whole: runs[0].group !== undefined, kinds: [...Map.groupBy(runs, ({ run }) => versionOf(run))] }))
  const alike = [...Map.groupBy(groups.filter(({ whole, kinds }) => whole && kinds.length === 1 && kinds[0][0] !== '못 잼'), ({ kinds }) => kinds[0][0]).values()].filter(same => same.length > 1)
  return ['열어 본 화면',
    ...groups.map(({ name, kinds }) => `- ${name}: ${kinds.length === 1 ? kinds[0][0] : `${kinds.map(([version, runs]) => `${version} ${runs.length}번`).join(', ')}. 한 묶음에 화면이 섞였다`}`),
    ...alike.map(same => `- ${same.map(({ name }) => name).join(', ')}: 같은 화면이라 고침의 차이가 아니다`)].join('\n')
}
