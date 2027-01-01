import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { cleanText } from './sanitizer.mjs'
import { gitCall, preview, shellIntents, teamMcpIntent } from './team-command-intent.mjs'
import { commandObservedEnd } from './team-command-evidence.mjs'
import { findRepo } from './readers.mjs'
import { commandRepo, currentBranch, gitFolder, refTip } from './team-command-repo.mjs'
import { printed } from './team-command-result.mjs'
import { repositoryOf } from './team-hooks.mjs'
import { clock } from './team-notice.mjs'
import { folderAt, shellCommands } from './team-shell.mjs'
import { wikiGit } from './wiki-upkeep.mjs'

const comparison = {
  database: '운영 DB와 시험 DB의 이행 장부에서 빠진 번호가 있는지 읽기 전용으로 대조하세요.',
  deploy: '운영 배포였다면 운영에 올라간 판과 시험 환경의 판을 대조하고, 시험 환경에 빠진 병합이 있는지 확인하세요.',
}
const BUDGET = 250 // git을 기다리는 시간(ms). 읽은 것을 추리는 시간까지 0.3초를 넘기지 않게 한다.
const SHOWN = 3

// 성공을 알리는 모양이 엔진마다 다르다. Claude는 명령이 성공했을 때만 이 시점을 부르고, 종료값 없이 출력과 멈췄는지만 준다.
// Codex는 실패해도 부르고 출력 글자만 준다. 성공했는지는 앱의 대화 기록에 먼저 적히므로, 알릴 말이 있는 명령일 때만 그 기록을 읽는다.
function completed(result, host) {
  if (typeof result === 'string') {
    return /^(?:Chunk ID: [^\n]+\n)?(?:Wall time: [^\n]+\n)?(?:Process exited with code|Exit code:) 0(?:\n|$)/u.test(result) ||
      !!host && commandObservedEnd(host.env, { channel: 'codex', session: host.payload.session_id, transcript: host.payload.transcript_path,
        id: host.payload.tool_use_id, at: Date.now() })?.successful === true
  }
  if (!result || typeof result !== 'object' || result.is_error || result.error || result.session_id != null || result.sessionId != null ||
      result.backgroundTaskId || result.isRunning || result.running || result.status === 'running') return false
  const codes = [result.exit_code, result.exitCode, result.ExitCode].filter(Number.isInteger)
  return codes.length ? codes.every(code => code === 0) : result.interrupted === false && typeof result.stdout === 'string'
}

const read = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }

/** git의 이동 기록에서 마지막 줄. 앞 커밋, 뒤 커밋, 때(ms), 까닭. */
function lastMove(folder, ref = 'HEAD') {
  const log = read(path.join(folder, 'logs', ref)).trimEnd()
  const [, from, to, at, why = ''] = /^(\w+) (\w+) [^\t]*> (\d+) [^\t]*(?:\t(.*))?$/u.exec(log.slice(log.lastIndexOf('\n') + 1)) ?? []
  return { from, to, at: Number(at ?? 0) * 1000, why }
}

const JUST = 10 * 60_000 // 이보다 앞선 이동은 방금 끝난 명령이 한 것이 아니다. 받을 것이 없던 pull은 기록을 남기지 않는다.

/** 다른 가지를 지금 가지에 합쳤는지. 자기 원격 가지를 앞으로 감기만 한 pull은 병합이 아니다. */
function brought({ why, at }, sub, branch) {
  if (Date.now() - at > JUST) return false
  if (sub !== 'pull') return /^(?:merge |commit \(merge\))/u.test(why)
  const asked = /^pull\b(.*): Fast-forward/u.exec(why)?.[1].split(' ').filter(word => word && !word.startsWith('-')).slice(1) ?? []
  return /^pull\b.*: Merge made by /u.test(why) || asked.some(ref => ref.replace(/^\+?(?:refs\/heads\/)?/u, '').split(':')[0] !== branch)
}

/** 셸 명령이 지금 가지에 다른 가지를 합쳤으면 그 사본. 충돌을 풀고 커밋으로 끝낸 병합도 본다. */
function mergedHere(command, cwd, home) {
  if (!/\b(?:merge|commit|pull)\b/u.test(command)) return null
  for (const { words, dir, env } of shellCommands(command, { dir: cwd, home })) {
    if (words[0].split('/').at(-1) !== 'git') continue
    const { sub, place } = gitCall(words.slice(1), dir, env)
    const root = ['merge', 'commit', 'pull'].includes(sub) && commandRepo(place, cwd)?.root
    if (root && brought(lastMove(gitFolder(root)), sub, currentBranch(root))) return root
  }
  return null
}

/** T3 Code나 GitHub의 PR 도구로 합치는 호출인지 */
export const mergesPullRequest = (tool, input) => teamMcpIntent(tool, input)?.kind === 'merge'

/** 운영으로 돌린 배포 스크립트가 놓인 폴더. 시험 삼아 돌렸거나 그런 스크립트가 아니면 없다. */
function productionScript({ words }) {
  const file = /^(?:.*\/)?(?:ba|z)?sh$/u.test(words[0]) ? words[1] : words[0]
  return /(?:^|\/)deploy\.sh$/u.test(file) && words.includes('--prod') && !words.some(word => preview.test(word)) && path.dirname(file)
}

/** 방금 끝난 명령이나 도구가 병합, 배포, DB 변경이면 배포와 DB 변경 가운데 무엇인지(kinds)와 견줄 병합(merge), 마이그레이션(migrations). 아니면 null. */
export function operationComparison({ tool, command = '', input, result, cwd, env, host }) {
  if (input?.run_in_background || input?.background || input?.RunInBackground) return null
  if (!command) {
    const root = mergesPullRequest(tool, input) && commandRepo({ dir: cwd, repo: repositoryOf(input.arguments ?? input) }, cwd)?.root
    // 합치기를 예약하거나 줄에 세운 것은 아직 합친 것이 아니다. 결과를 주지 않는 엔진에서는 실패하지 않았으면 합친 것으로 본다.
    const said = printed(result)?.replaceAll('\\"', '"')
    return root && (said === undefined || /"state"\s*:\s*"merged"|"merged"\s*:\s*true/u.test(said)) ? { kinds: [], merge: { root, remote: true, about: teamMcpIntent(tool, input).about } } : null
  }
  if (typeof command !== 'string') return null
  const { works } = shellIntents(command, { cwd, home: env.HOME, locate: place => commandRepo(place, cwd), branch: repo => currentBranch(repo.root) })
  const script = command.includes('deploy.sh') && shellCommands(command, { dir: cwd, home: env.HOME }).find(productionScript)
  const deploy = works.find(work => work.kind === 'deploy') ?? (script ? { root: commandRepo({ dir: folderAt(script.dir, productionScript(script)) }, cwd)?.root } : null)
  const database = works.find(work => work.kind === 'database')
  const here = mergedHere(command, cwd, env.HOME)
  const landed = works.find(work => work.kind === 'merge')
  if (!(deploy || database || here || landed) || !completed(result, host)) return null
  const root = here ?? landed?.root ?? deploy?.root
  return {
    kinds: [database && 'database', deploy && 'deploy'].filter(Boolean),
    ...(root && { merge: { root, here: !!here, pushed: !!landed?.push, remote: !!landed && !landed.push, about: landed?.about, deployed: !!deploy,
      branch: deploy && /(?:^|\s)--(?:git-)?(?:branch|ref)(?:=|\s+)["']?([^\s"';&|]+)/u.exec(command)?.[1] } }),
    ...(database && { migrations: { root: database.root } }),
  }
}

/** 원격 가지를 마지막으로 받은 때(ms). 다른 작업 사본에서 받았는데 그대로였던 때는 세지 않는다. */
function fetchedAt(root, commonDir, ref) {
  const branch = ref.replace(/^refs\/remotes\/[^/]+\//u, '')
  const got = [commonDir, gitFolder(root)].map(folder => path.join(folder, 'FETCH_HEAD')).filter(file => read(file).includes(`branch '${branch}' of `))
  return Math.max(lastMove(commonDir, ref).at, ...got.map(file => fs.statSync(file).mtimeMs))
}

/** 견줄 두 가지, 곧 지금 가지(name)나 명령에 적힌 가지와 원격 main. 견줄 것이 없으면 null. basis는 원격을 언제 받았는지다. */
function twoBranches(root, name = currentBranch(root)) {
  const { commonDir } = findRepo(root)
  const tip = ref => refTip(commonDir, ref)
  const own = name && ['refs/heads/' + name, 'refs/remotes/origin/' + name].find(tip)
  const main = own && [tip('refs/remotes/origin/HEAD'), 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main']
    .find(ref => ref && ref !== own && tip(ref))
  if (!main) return null
  const title = main.replace(/^refs\/(?:remotes|heads)\//u, ''), at = title === 'main' ? 0 : fetchedAt(root, commonDir, main)
  return { name, main: title, refs: { ahead: own, behind: main }, tips: { ahead: tip(own), behind: tip(main) },
    basis: title === 'main' ? '' : `${at ? clock(at) + '에' : '마지막으로'} 받은 ${title} 기준`,
    scope: createHash('sha256').update(JSON.stringify([root, name, title])).digest('hex').slice(0, 16) + ':' }
}

/** 두 가지에서 저마다 한쪽에만 있는 커밋. 제때 읽지 못하면 null. */
function onlyIn(root, { refs, tips }) {
  const only = { ahead: new Map(), behind: new Map() }
  if (tips.ahead === tips.behind) return only
  const log = wikiGit(root, ['log', '--no-show-signature', '--left-right', '--format=%m%H %P%x09%s', refs.behind + '...' + refs.ahead, '--'],
    { timeout: BUDGET, maxBuffer: 16 * 1024 * 1024 })
  if (log === null) return null
  for (const line of log.split('\n')) {
    const [ids, title] = line.slice(1).split(/\t(.*)/su)
    const [id, ...parents] = ids.split(' ')
    if (id) only[line[0] === '>' ? 'ahead' : 'behind'].set(id, { id, parents, title })
  }
  return only
}

/** 가지의 끝에서 거슬러 가며 만나는 병합. 가져온 커밋이 저쪽에도 있으면 빠진 것이 아니다. told는 앞에서 이미 본 끝이다. */
function merges(rows, tip, told) {
  const found = []
  for (let row = rows.get(tip); row && row.id !== told; row = rows.get(row.parents[0])) {
    if (row.parents.length > 1 ? row.parents.slice(1).some(id => rows.has(id)) : /\(#\d+\)$/u.test(row.title)) found.push(row)
  }
  return found
}

const brackets = parts => parts.some(Boolean) ? `(${parts.filter(Boolean).join(', ')})` : ''

/**
 * 병합이나 배포가 끝난 뒤, 원격 main과 지금 가지(배포한 가지) 가운데 한쪽에 빠진 병합의 수와 제목. git으로 읽기만 한다.
 * 한 대화에는 처음에 모두를, 그다음에는 새로 빠진 것만 알린다. 방금 합친 것은 세지 않는다. 배포는 앞의 병합 때 알렸어도 처음에 모두를 알린다.
 * none은 배포한 가지에 빠진 것이 없다고 말한 것이다.
 */
function missingMerges({ root, here, about, pushed, remote, deployed, branch }, { store, delivery }) {
  const pair = twoBranches(root, branch || undefined)
  if (!pair) return {}
  const only = onlyIn(root, pair), scope = 'choice:missing:' + pair.scope
  if (!only) {
    return { text: delivery.once(scope + 'unread') ? `${pair.main}과 ${pair.name}에서 서로 빠진 병합을 제때 읽지 못했습니다. ` +
      `git log --merges --first-parent ${pair.name}..${pair.main} 으로 볼 수 있습니다.` : '' }
  }
  const seen = delivery.recording ? store.deliveries(delivery.sessionId, delivery.agentKey).map(row => row.key) : []
  const { from } = lastMove(gitFolder(root))
  const now = about && new RegExp(about + '(?!\\d)', 'u')
  let basis = pair.basis, first = true
  // PR은 서버에서 합쳐져 받아 둔 main이 뒤처져 있을 수 있다. 그때 이 가지에만 있어 보이는 것은 방금 합쳐진 것일 수 있어 말하지 않는다.
  const lines = (here || pushed || !remote ? ['behind', 'ahead'] : ['behind']).map(side => {
    const key = scope + (deployed ? 'deploy:' : '') + side + ':', tip = pair.tips[side]
    const told = seen.findLast(row => row.startsWith(key))?.slice(key.length)
    const made = row => side === 'ahead' ? here && row.id === tip && row.parents[0] === from : now?.test(row.title)
    const all = merges(only[side], tip, told), list = all.filter(row => !made(row))
    first &&= !told
    delivery.once(key + tip)
    if (deployed) delivery.once(scope + side + ':' + tip)
    if (!list.length) return ''
    const [where, whose] = side === 'ahead' ? [pair.main, pair.name] : [(deployed ? '배포한 ' : '') + pair.name, pair.main]
    const titles = [...new Set(list.map(row => cleanText(row.title, 60, { singleLine: true })).filter(Boolean))].slice(0, SHOWN)
    const line = `${where}에는 ${whose}의 병합 ${list.length}개가 ${told ? '새로 빠져 있습니다' : '아직 없습니다'}` +
      `${brackets([all.length > list.length && '방금 합친 것 제외', basis])}. 최근 것: ${titles.map(title => `“${title}”`).join(', ')}`
    basis = ''
    return line
  }).filter(Boolean)
  const none = !!deployed && first && !lines.length
  return { none, text: none ? `배포한 ${pair.name}에도 ${pair.main}에도 빠진 병합 없음${brackets([pair.basis])}` : lines.join('\n') }
}

// 도구마다 마이그레이션 파일을 두는 자리. 원격 main에서는 어느 깊이에 있든 찾고, 이 폴더에만 새로 생긴 것은 흔한 자리에서 찾는다.
const MIGRATIONS = /^(?:.*\/)?(?:migrations|db\/migration|drizzle)\//u
const USUAL = ['supabase/migrations/', 'prisma/migrations/', 'migrations/', 'db/migrations/', 'db/migration/', 'src/main/resources/db/migration/', 'drizzle/']
const migration = file => MIGRATIONS.test(file) && file.endsWith('.sql')

/** DB 변경이 끝난 뒤, 이 폴더와 원격 main에서 서로 어긋난 마이그레이션 파일의 수와 이름. 막 만들어 커밋하지 않은 것도 DB에는 올라갔으므로 센다. */
function migrationGap({ root }, { delivery }) {
  const pair = twoBranches(root)
  const tree = pair && wikiGit(root, ['ls-tree', '-r', '-z', pair.tips.behind], { timeout: BUDGET, maxBuffer: 16 * 1024 * 1024 })
  if (!tree) return ''
  const theirs = new Map(tree.split('\0').map(row => /^\d+ blob (\w+)\t(.*)$/su.exec(row)?.slice(1).reverse()).filter(row => row && migration(row[0])))
  const folders = new Set([...theirs.keys()].map(file => MIGRATIONS.exec(file)[0]).concat(USUAL))
  const mine = new Set([...folders].flatMap(folder => {
    try {
      return fs.readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
        .map(entry => path.relative(root, path.join(entry.parentPath, entry.name)))
    } catch { return [] }
  }).filter(migration))
  if (!theirs.size && !mine.size) return ''
  const changed = file => {
    const id = theirs.get(file), body = fs.readFileSync(path.join(root, file))
    return createHash(id.length === 64 ? 'sha256' : 'sha1').update(`blob ${body.length}\0`).update(body).digest('hex') !== id
  }
  const gap = [[pair.name + '에만', [...mine].filter(file => !theirs.has(file))], [pair.main + '에만', [...theirs.keys()].filter(file => !mine.has(file))],
    ['내용이 다른 것', [...mine].filter(file => theirs.has(file) && changed(file))]].filter(([, files]) => files.length)
  if (!delivery.once('choice:migrations:' + pair.scope + createHash('sha256').update(JSON.stringify(gap)).digest('hex').slice(0, 16))) return ''
  if (!gap.length) return `마이그레이션 파일은 ${pair.name}에도 ${pair.main}에도 똑같이 있습니다${brackets([pair.basis])}.`
  const name = file => cleanText(file.replace(MIGRATIONS, '').replace(/\/migration\.sql$/u, ''), 80, { singleLine: true })
  return `마이그레이션 파일이 서로 다릅니다${brackets([pair.basis])}. ` + gap.map(([where, files]) =>
    `${where} ${files.length}개: ${files.map(name).sort().reverse().slice(0, SHOWN).join(', ')}${files.length > SHOWN ? ' 등' : ''}`).join(' / ')
}

/** 끝난 일에 붙일 글. first는 이 대화에서 처음 하는 배포나 DB 변경이라 무엇을 대조할지도 말할 때다. */
export function comparisonText({ kinds, merge, migrations }, context, first) {
  const { text, none } = merge ? missingMerges(merge, context) : {}
  const asks = first ? kinds.filter(kind => !(none && kind === 'deploy')).map(kind => comparison[kind]) : []
  return [text, migrations && migrationGap(migrations, context), ...asks].filter(Boolean).join('\n')
}
