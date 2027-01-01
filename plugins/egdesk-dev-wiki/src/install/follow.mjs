// 고정판을 놓은 컴퓨터가 새 판을 찾는 가지. 놓을 때 준 가지나 그때 작업 폴더의 가지가 따라가던 원격 가지가 먼저이고, 없거나 합쳐져 사라졌으면 원격 기본 가지를 본다.
import { spawn, spawnSync } from 'node:child_process'
import { gitEnv } from './paths.mjs'

const MAIN = 'refs/remotes/origin/HEAD'
// 안내의 명령에 그대로 들어가므로 셸이 다르게 읽을 글자가 있는 이름은 따르지 않는다.
const BRANCH = /^refs\/(?:heads|remotes)\/[\p{L}\p{N}_][\p{L}\p{N}_./-]*$/u
const LIMIT = 20_000
const git = (repo, ...args) => spawnSync('/usr/bin/git', ['-C', repo, ...args], { env: gitEnv, encoding: 'utf8', timeout: 400 }).stdout?.trim() ?? ''
export const shortName = name => name.replace(/^refs\/(?:heads|remotes)\//, '')

/**
 * --ref에 적은 이름으로 따라갈 가지의 온전한 이름. 이 컴퓨터의 가지이면 새 판이 먼저 오는 원격 쪽이다: 따라가는 원격 가지, 없으면 같은 이름의 원격 가지.
 * 원격에 없는 가지는 이름을 주었을 때만 따르고 HEAD로 놓았으면 없다. 커밋과 태그에도 없다.
 */
export function branchNamed(repo, ref) {
  const full = name => git(repo, 'rev-parse', '--verify', '--quiet', '--symbolic-full-name', '--end-of-options', name)
  const name = full(ref)
  if (!/^refs\/(?:heads|remotes)\//.test(name)) return undefined
  const remote = [name, full(ref + '@{upstream}'), full('refs/remotes/origin/' + shortName(name))].find(found => BRANCH.test(found) && found.startsWith('refs/remotes/'))
  return remote ?? (ref !== 'HEAD' && BRANCH.test(name) ? name : undefined)
}

/** 견줄 가지들의 [온전한 이름, 받아 둔 커밋]. 놓은 가지가 먼저다. */
export function followed(repo, branch) {
  const rows = git(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)', MAIN, ...BRANCH.test(branch ?? '') ? [branch] : [])
    .split('\n').map(row => row.split(' ')).map(([name, head, target]) => [target || name, head]).filter(([name]) => BRANCH.test(name))
  return [...new Map(rows.sort((a, b) => (b[0] === branch) - (a[0] === branch)))]
}

/** 놓는 사람에게 무엇을 따라가는지 말하는 한 줄. */
export function followText(repo, branch) {
  const name = followed(repo, branch)[0]?.[0]
  if (!name) return '따라갈 원격 가지가 없어 새 판이 나와도 알리지 못해요. 원격에 올린 가지로 release update --ref <가지> --apply를 실행해 주세요.'
  return name === branch ? `새 판은 ${shortName(name)}에서 찾아요.` : `따라갈 원격 가지가 없어, 새 판은 원격 기본 가지 ${shortName(name)}에서 찾아요.`
}

/** 뒤에서 그 가지를 받아 온다. 새것이 없거나 원격에서 지워졌으면 기본 가지도 받아 온다. 원격 가지의 받아 둔 자리만 옮기고, 로그인을 묻거나 네트워크가 없으면 말없이 끝난다. */
export function fetchLater(repo, names) {
  const fetches = names.map(name => /^refs\/remotes\/([^/]+)\/(.+)$/.exec(name)).filter(Boolean).map(([name, remote, branch]) => ['-C', repo, '-c', 'credential.interactive=false',
    'fetch', '--no-tags', '--no-prune', '--no-write-fetch-head', '--no-recurse-submodules', '--no-auto-maintenance', remote, `+refs/heads/${branch}:${name}`])
  if (!fetches.length) return
  // 여는 대화보다 뒤로 물러나 돈다. git은 옮긴 자리만 ' -> '로 적고, 새것이 없으면 아무 말도 하지 않는다.
  const run = `require('node:os').setPriority(10)
for (const args of JSON.parse(process.argv[1])) {
  const { status, stderr } = require('node:child_process').spawnSync('/usr/bin/git', args, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: ${LIMIT} })
  if (status === null || stderr.includes(' -> ')) break
}`
  const child = spawn(process.execPath, ['-e', run, JSON.stringify(fetches)], { detached: true, stdio: 'ignore',
    env: { ...gitEnv, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '/usr/bin/false', SSH_ASKPASS_REQUIRE: 'never' } })
  child.on('error', () => {})
  child.unref()
}
