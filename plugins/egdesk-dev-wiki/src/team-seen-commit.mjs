// 공동 판의 글이 어느 판을 보고 쓴 것인지. 늦게 온 답은 그 사이 고쳐진 코드를 두고 한 말일 수 있다. 공동 판의 칸은 그대로 두고
// 글 끝에 한 줄로 적으므로, 이 줄을 모르는 다른 기기에서도 글로 읽힌다.
import { execFile } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { wikiGit } from './wiki-upkeep.mjs'

// 훅이 아니라 도구가 부르므로, 맥이 바쁠 때 git이 늦어도 없는 커밋이라고 잘못 말하지 않게 넉넉히 기다린다.
const git = (root, ...args) => wikiGit(root, args, { timeout: 5000 })?.trim()
const MARK = /\n\n\[본 커밋 ([0-9a-f]{7,40})\]$/
export const COMMIT = /^(?:HEAD|[0-9a-f]{7,40})$/

/** 글 끝에 본 커밋을 적는다. 이 저장소에 없는 커밋이면 null이다. */
export function withCommit(root, body, commit) {
  const seen = COMMIT.test(commit) && git(root, 'rev-parse', '--verify', '--quiet', '--short=12', commit + '^{commit}')
  return seen ? `${body.trimEnd()}\n\n[본 커밋 ${seen}]` : null
}

/** 글쓴이가 본 커밋과 지금 이 폴더의 커밋이 다르면 어느 쪽에 몇 개가 더 있는지 한 줄. 같거나 적히지 않았으면 빈 글이다. */
export function sinceCommit(root, body) {
  const seen = MARK.exec(body ?? '')?.[1]
  if (!seen) return ''
  const counts = /^(\d+)\t(\d+)$/.exec(git(root, 'rev-list', '--count', '--left-right', `${seen}...HEAD`) ?? '')
  if (!counts) return `글쓴이가 본 커밋 ${seen}은 이 폴더의 저장소에 없어 얼마나 지났는지 몰라요.`
  const [theirs, ours] = [Number(counts[1]), Number(counts[2])]
  if (theirs) return `글쓴이가 본 커밋 ${seen}에는 이 폴더에 없는 커밋 ${theirs}개가 있${ours ? `고, 이 폴더에는 그쪽이 못 본 커밋 ${ours}개가 있` : ''}어요.`
  return ours ? `글쓴이가 본 커밋 ${seen} 뒤로 이 폴더에 커밋 ${ours}개가 더 들어왔어요. 그 사이 바뀐 것인지 보세요.` : ''
}

/** 그 폴더의 HEAD가 언제 어느 커밋으로 움직였는지. git이 사본마다 남기는 기록이라 git을 띄우지 않고 읽는다. */
function headMoves(folder) {
  const dot = path.join(folder, '.git')
  const dir = statSync(dot).isDirectory() ? dot : path.resolve(folder, /^gitdir: (.+)$/m.exec(readFileSync(dot, 'utf8'))[1])
  return Array.from(readFileSync(path.join(dir, 'logs/HEAD'), 'utf8').matchAll(/^[0-9a-f]+ ([0-9a-f]{40,64}) .*?> (\d+) [+-]\d{4}(?:\t|$)/gm), ([, to, at]) => ({ to, at: at * 1000 }))
}

const run = promisify(execFile)
// 훅이 부르므로 여러 줄을 나란히 세고 0.4초 넘게 기다리지 않는다. 세지 못하면 0이다.
const count = (root, range) => run('git', ['-C', root, 'rev-list', '--count', range], { timeout: 400, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } }).then(({ stdout }) => Number(stdout), () => 0)

/**
 * T3로 맡긴 일이 끝난 뒤 커밋이 더 들어왔는지 말하는 함수. here는 이 대화의 폴더다. 그 답은 끝난 때 그 폴더에 있던 커밋을 보고 한 말이다.
 * 그 폴더가 그대로면 이 대화의 폴더에 그 답이 못 본 커밋이 있는지 본다. 모르면 빈 글이다.
 */
export function sinceAnswer(here) {
  const known = new Map()
  const moves = folder => {
    if (!known.has(folder)) { try { known.set(folder, headMoves(folder)) } catch { known.set(folder, []) } }
    return known.get(folder)
  }
  return async (folder, at) => {
    const then = root => root && moves(root).findLast(move => move.at <= at)?.to
    const root = then(folder) ? folder : here // 일이 끝나 치운 폴더면 이 폴더가 그때 있던 커밋부터 센다.
    const seen = then(root)
    if (!seen) return ''
    const now = moves(root).at(-1).to
    const added = seen === now ? 0 : await count(root, `${seen}..${now}`)
    if (added) return `끝난 뒤 ${root === here ? '이' : '그'} 폴더에 커밋 ${added.toLocaleString('en-US')}개가 더 들어옴`
    const missed = here && root !== here ? await count(here, `${seen}..HEAD`) : 0
    return missed ? `이 폴더에 이 답이 못 본 커밋 ${missed.toLocaleString('en-US')}개가 있음` : ''
  }
}
