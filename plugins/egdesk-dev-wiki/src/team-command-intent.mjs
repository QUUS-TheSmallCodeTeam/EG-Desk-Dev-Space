// Classify executable shell words, without expanding or running the shell.
import { folderAt, HOLE, shellCommands } from './team-shell.mjs'

export const preview = /^(?:-n|-h|--(?:dry-run|help|version|preview|local|plan|test|auto|disable-auto|undo|build-only))(?:=|$)/u
const toMain = /^(?:\+?[^: ]*:)?(?:refs\/heads\/)?main$/u

export function teamShellArgv(args) {
  return args.every(arg => typeof arg === 'string') ? args.map(arg => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ') : ''
}

/** 옵션이 아닌 말과 옵션을 나눈다. valued는 값이 다음 말로 오는 옵션이다. */
function split(args, valued = []) {
  const names = [], options = new Map()
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') return { names: names.concat(args.slice(i + 1)), options }
    const [, key, value] = /^(--?[^=]+)(?:=(.*))?$/su.exec(args[i]) ?? []
    if (key) options.set(key, value ?? (valued.includes(key) ? args[++i] ?? '' : ''))
    else names.push(args[i])
  }
  return { names, options }
}

const flag = (options, ...keys) => keys.map(key => options.get(key)).find(value => value !== undefined)

/** git 뒤의 말에서 하위 명령과 그 일이 향하는 자리를 가린다. args에는 하위 명령 뒤의 말만 남는다. */
export function gitCall(args, dir, env) {
  const place = { dir, gitDir: env.GIT_DIR }
  while (/^-/u.test(args[0] ?? '')) {
    const option = args.shift()
    const [key, value] = option.split(/=(.*)/su)
    if (key === '-C') place.dir = folderAt(place.dir, args.shift())
    else if (key === '--git-dir') place.gitDir = value ?? args.shift()
    else if (['-c', '--work-tree', '--namespace', '--config-env'].includes(key) && value === undefined) args.shift()
  }
  return { place, sub: args.shift() }
}

function gitWork(args, dir, env) {
  const { place, sub } = gitCall(args, dir, env)
  if (sub !== 'push') return null
  const { names, options } = split(args, ['-o', '--push-option', '--receive-pack', '--exec', '--repo'])
  // 짧은 옵션은 -nu처럼 붙여 쓸 수 있다. n은 실제로 올리지 않는다는 뜻이다.
  if ([...options.keys()].some(key => /^-[a-z46]*[nh]/iu.test(key))) return null
  const [remote = flag(options, '--repo'), ...refs] = names
  const ref = refs.find(name => toMain.test(name))
  const everything = ['--all', '--branches', '--mirror'].some(key => options.has(key))
  // 이름을 적지 않으면 지금 브랜치가 올라간다. 어느 브랜치인지는 저장소를 찾은 뒤에 본다.
  const current = !everything && (refs.length ? refs.some(name => name === 'HEAD' || name === '@') : !options.has('--tags'))
  if (!ref && !everything && !current) return null
  const source = ref?.includes(':') ? ref.split(':')[0].replace(/^\+/u, '') : ref || everything ? 'main' : 'HEAD'
  return { resource: 'main', kind: 'merge', place: { ...place, remote }, ...(!ref && !everything && { current }),
    push: { remote: remote ?? 'origin', source: options.has('--delete') || options.has('-d') ? '' : source } }
}

// 값을 받는 옵션. 같은 글자라도 하는 일마다 다르다: merge의 -m은 합치는 방법이고 create의 -m은 이정표 이름이다.
const PULL_REQUEST = {
  merge: ['-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit'],
  create: ['-b', '--body', '-F', '--body-file', '-t', '--title', '-a', '--assignee', '-B', '--base', '-H', '--head', '-l', '--label',
    '-m', '--milestone', '-p', '--project', '-r', '--reviewer', '-T', '--template', '--recover'],
  ready: [],
}

function pullRequestWork(args, dir, env) {
  const where = ['-R', '--repo']
  const [group, action] = split(args, where).names
  if (group !== 'pr' || !Object.hasOwn(PULL_REQUEST, action)) return null
  const { names: [, , target], options } = split(args, [...where, ...PULL_REQUEST[action]])
  if (action === 'create' && (options.has('--web') || options.has('-w'))) return null // 화면만 연다.
  const [, from, linked] = /^https?:\/\/([^/]+\/[^/]+\/[^/]+)\/pull\/([1-9]\d{0,11})(?:[/?#]|$)/u.exec(target ?? '') ?? []
  const number = linked ?? /^#?([1-9]\d{0,11})$/u.exec(action === 'create' ? '' : target ?? '')?.[1]
  const about = number && { about: '#' + number }
  const place = { dir, repo: from ?? flag(options, ...where) ?? env.GH_REPO }
  if (action === 'ready') return { kind: 'pr-ready', ...about, place }
  if (action === 'create') return { kind: 'pr-open', place, draft: options.has('--draft') || options.has('-d') }
  // 합치는 방법을 적어야 묻지 않고 바로 합친다. 적지 않고 끝난 것은 줄에 세운 것일 수 있다.
  return { resource: 'main', kind: 'merge', ...about, place, direct: ['-m', '--merge', '-s', '--squash', '-r', '--rebase'].some(key => options.has(key)) }
}

/** 한 명령이 차례가 필요한 일이면 그 일, 글자만으로 모르면 candidate, 아니면 null. */
function workOf({ words, dir, env }) {
  const program = words[0].split('/').at(-1)
  if (program === 'npx' || program === 'bunx' || (['pnpm', 'yarn', 'bun'].includes(program) && words[1] === 'dlx')) {
    const rest = words.slice(program === 'npx' || program === 'bunx' ? 1 : 2)
    while (['--', '-y', '--yes'].includes(rest[0])) rest.shift()
    return rest.length && !['npx', 'bunx'].includes(rest[0]) ? workOf({ words: rest, dir, env }) : null
  }
  if (words.some(word => preview.test(word))) return null
  if (program === 'git') return gitWork(words.slice(1), dir, env)
  if (program === 'gh') return pullRequestWork(words.slice(1), dir, env)
  const { names: [sub, action], options } = split(words.slice(1),
    ['-C', '--dir', '--prefix', '--cwd', '--workdir', '--project-ref', '-c', '--config', '--token', '-t', '--scope', '-S', '--target', '--project', '-P', '--schema'])
  const moved = flag(options, ...{ npm: ['--prefix'], pnpm: ['-C', '--dir', '--prefix'], yarn: ['--cwd'], bun: ['--cwd'],
    vercel: ['--cwd'], supabase: ['--workdir'], make: ['-C'] }[program] ?? [])
  const place = { dir: moved === undefined ? dir : folderAt(dir, moved) }
  const tool = { deploy: { resource: 'main', kind: 'deploy', place }, database: { resource: 'db', kind: 'database', place } }
  if ((program === 'prisma' && sub === 'migrate' && action === 'deploy') || (program === 'supabase' && sub === 'db' && action === 'push') ||
    (program === 'flyway' && sub === 'migrate')) return { ...tool.database, tool: program }
  if (program === 'vercel') {
    const live = options.has('--prod') || options.get('--target') === 'production'
    return live && (sub === undefined || sub === 'deploy' || /^[./]/u.test(sub)) ? { ...tool.deploy, tool: program } : null
  }
  if (['firebase', 'fly', 'flyctl'].includes(program) && sub === 'deploy') return { ...tool.deploy, tool: program }
  if (program === 'supabase' && sub === 'functions' && action === 'deploy') return { ...tool.deploy, tool: 'supabase functions' }
  if (['npm', 'pnpm', 'yarn'].includes(program) && sub === 'run' && action === 'deploy') return { ...tool.deploy, tool: program + ' run deploy' }
  return isOpaque(program, words) ? { candidate: words, place } : null
}

/** `team wait`로 차례를 기다리는 명령이면 그 차례 */
function turnOf(words) {
  const [program, group, action, resource, ...rest] = words[0].endsWith('node') ? words.slice(1) : words
  return /(?:^|\/)egdesk-dev-wiki(?:\.mjs)?$/u.test(program) && group === 'team' && action === 'wait' && !rest.length ? resource : null
}

/**
 * 셸 명령에서 차례가 필요한 일을 찾는다. locate는 그 일이 향하는 저장소를 주고, 우리 저장소가 아니면 null을 준다.
 * intents는 차례마다 하나로 합친 것이고, works는 끝난 뒤 무엇을 했는지 말할 때 쓰는 낱낱의 일이다.
 * waited는 그 일보다 앞에서 `team wait`로 기다리는 차례이다.
 */
export function shellIntents(command, { cwd = null, home, locate = () => ({}), branch = () => null } = {}) {
  const intents = new Map()
  const candidates = []
  const works = []
  const backgroundKeys = new Set()
  const waited = new Set()
  let backgroundCandidate = false
  let shown = false // 이미 있던 PR의 주소를 찍는 명령이 함께 있는지
  for (const part of shellCommands(command, { dir: cwd, home })) {
    if (part.words[0].includes(HOLE)) continue
    const turn = turnOf(part.words)
    if (turn && !part.background && !intents.has(turn)) waited.add(turn)
    const work = workOf(part)
    shown ||= !work && /(?:^|\/)gh$/u.test(part.words[0]) && part.words.some(word => /^edit$|\burl\b/iu.test(word))
    const repo = work && locate(work.place)
    if (!repo || (work.current && branch(repo) !== 'main')) continue
    if (work.candidate) {
      candidates.push(work.candidate)
      backgroundCandidate ||= part.background
      continue
    }
    const { kind, resource, about, tool, push, draft, direct } = work
    const key = resource ?? kind
    if (part.background) backgroundKeys.add(key)
    works.push({ key, kind, about, tool, push, draft, direct, root: repo.root, sure: part.sure, background: part.background })
    const previous = intents.get(key)
    // A deploy preserves the existing 120-second window for the same resource.
    if (!previous || kind === 'deploy' || (!previous.about && about && previous.kind === kind)) {
      intents.set(key, { ...(resource && { resource }), kind, ...(about && { about }) })
    }
  }
  if (shown) for (const work of works) work.shown = true
  return { intents: [...intents.values()], candidates, backgroundKeys, backgroundCandidate, waited, works }
}

function isOpaque(base, words) {
  const [script, first, second] = words
  const task = ['run', 'exec'].includes(first) ? second : first
  const readOnly = /^(?:test|lint|typecheck|check|validate|format|search|find|list|show|status|info|help|verify|read|cat|build|dev)(?:[.:-]|$)/iu
  if (readOnly.test(task ?? '') || readOnly.test(base)) return false
  return (base === 'make' && !!first) ||
    (['npm', 'pnpm', 'yarn', 'bun'].includes(base) && ['run', 'exec'].includes(first) && !!second && !/(?:^|:)preview(?:$|:)/u.test(second)) ||
    (/^\.\.?\//u.test(script)) ||
    (['bash', 'sh', 'zsh', 'node', 'python', 'python3', 'ruby', 'deno'].includes(base) && /\.(?:[cm]?js|ts|sh|py|rb)$/u.test(first ?? '') && !/(?:^|\/)(?:test|lint|check|verify|search)[.:-]/iu.test(first))
}

// Tool titles and their non-private text can supplement known tool names.
export function teamMcpIntent(name, args) {
  if (typeof name !== 'string' || !/^mcp[_\.]/u.test(name)) return null
  const input = args?.arguments ?? args
  if (input && Object.entries(input).some(([key, value]) =>
    /^(?:dry_?run|preview|help|local|plan)$/iu.test(key) && (value === true || value === 'true') ||
    /^(?:environment|target)$/iu.test(key) && /^(?:preview|staging|local|test|development)$/iu.test(value))) return null
  const tool = (typeof args?.name === 'string' && /(?:__|_)tool_call$/u.test(name) ? args.name : name).replaceAll('-', '_')
  if (/(?:^|[_\.])(?:merge_pull_request|pull_request_merge|merge_pr|pr_merge)$/u.test(tool)) {
    const n = input?.pullNumber ?? input?.pull_number ?? input?.number
    return { resource: 'main', kind: 'merge', ...(/^[1-9]\d{0,11}$/u.test(n) ? { about: '#' + n } : {}) }
  }
  if (/(?:^|[_\.])(?:pull_request_create|create_pull_request)$/u.test(tool)) return { kind: 'pr-open' }
  if (/(?:^|[_\.])pull_request_update$/u.test(tool) && input?.ready === true) {
    return { kind: 'pr-ready', ...(/^[1-9]\d{0,11}$/u.test(input.number) ? { about: '#' + input.number } : {}) }
  }
  if (/(?:^|[_\.])(?:deploy_production|production_deploy|deploy_to_production|vercel_deploy|deploy_to_vercel)$/u.test(tool)) return { resource: 'main', kind: 'deploy' }
  if (/(?:^|[_\.])(?:apply_migration|database_migrate|db_push)$/u.test(tool)) return { resource: 'db', kind: 'database' }
  if (/(?:^|[_\.])(?:\w+_)?(?:merge|deploy|migration|migrate|promote|publish|execute_sql|apply_sql)(?:[_\.]\w+)?$/u.test(tool) &&
    !/(?:^|[_\.])(?:get|list|read|preview|status|validate|check|dry_run|wiki|search)(?:[_\.]|$)/u.test(tool)) return { candidate: tool }
  return null
}
